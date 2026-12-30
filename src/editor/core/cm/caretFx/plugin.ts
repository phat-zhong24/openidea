/**
 * CodeMirror integration for the Winc-style caret animation.
 *
 * A transparent canvas overlays the scroller. Caret geometry is read from
 * CodeMirror on demand, moved through the spring-quad engine, and painted with
 * trails, glow, afterimages and the other effects. The native cursor layer is
 * hidden while the overlay owns the caret and restored for IME composition,
 * blur, Vim mode and non-focused panes.
 */
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { ViewPlugin, type PluginValue } from "@codemirror/view";
import type { CaretFxConfig, CaretFrame, CaretPose, CaretTarget, CaretTheme, Color, Rect } from "./types";
import { resolveCaretFxConfig } from "./config";
import { CaretMotions, motionParams } from "./engine";
import { paintCaretFrame } from "./painter";
import { autoContrast, parseColor, relativeLuminance } from "./color";
import type { EditorExtras } from "@/platform/editorSettings";

const MAX_AFTERIMAGES = 12;
const MAX_TRAIL_CHAIN = 4;
const RIPPLE_LIFETIME = 0.22;
const CARET_REDUCED_MIN_QUALITY = 0.25;
const BLINK_STOP_MS = 10_000;
const BREATH_PERIOD_SEC = 2.6;
const SELECTION_FADE_MS = 180;
const SCROLL_TRAIL_GRACE_MS = 160;
const MAX_DOC_IDS = 100_000;

const docIds = new WeakMap<object, number>();
let nextDocId = 1;
function docIdOf(doc: object): number {
  let id = docIds.get(doc);
  if (id === undefined) {
    if (nextDocId >= MAX_DOC_IDS) nextDocId = 1;
    id = nextDocId++;
    docIds.set(doc, id);
  }
  return id;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const TAU = Math.PI * 2;
const smoothstep = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/** Winc's adaptive quality step (0.25..1). */
function nextQuality(current: number, elapsedMs: number, budgetMs: number): number {
  const cur = clamp(current, CARET_REDUCED_MIN_QUALITY, 1);
  const budget = Math.max(budgetMs, 4);
  if (elapsedMs > budget * 0.75) return Math.max(CARET_REDUCED_MIN_QUALITY, cur - 0.15);
  if (elapsedMs < budget * 0.35) return Math.min(1, cur + (1 - cur) * 0.1);
  return cur;
}

const TRANSPARENT: Color = { r: 0, g: 0, b: 0, a: 0 };

interface ResolvedColors {
  theme: CaretTheme;
  base: Color;
}

export class CaretFxView implements PluginValue {
  private readonly config: CaretFxConfig;
  private readonly motions = new CaretMotions();
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly probe: HTMLSpanElement;
  private readonly probeCtx: CanvasRenderingContext2D | null;
  private readonly colorCanvas: HTMLCanvasElement;
  private readonly colorCtx: CanvasRenderingContext2D | null;
  private readonly cleanups: (() => void)[] = [];
  private readonly resizeObserver?: ResizeObserver;
  private readonly themeObserver?: MutationObserver;

  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastFrameAt = 0;
  private quality = 1;
  private reduced = false;
  private themeDirty = true;
  private colors: ResolvedColors = {
    theme: { caret: TRANSPARENT, accent: TRANSPARENT, background: TRANSPARENT, dark: true },
    base: TRANSPARENT,
  };
  private blinkEpoch = performance.now();
  private lastSelectionEmpty = true;
  private selectionAlpha = 1;
  private selectionAnimating = false;
  private selectionStart: number | undefined;
  private selectionLayer: HTMLElement | null = null;
  private pendingRipple = false;
  private ripple: { x: number; y: number; start: number } | null = null;
  private lastWheelAt = -Infinity;
  private scrollTrailUntil = -Infinity;
  private lastWidth = 0;
  private lastHeight = 0;
  private lastDpr = 0;
  private disposed = false;

  constructor(
    private readonly view: EditorView,
    prefs: EditorExtras,
  ) {
    this.config = resolveCaretFxConfig(prefs.appearance as unknown as Record<string, unknown>);
    this.reduced = this.resolveReduced();
    this.canvas = view.dom.ownerDocument.createElement("canvas");
    this.canvas.className = "cm-openidea-caretFxCanvas";
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.style.cssText =
      "position:absolute;pointer-events:none;z-index:150;left:0;top:0;width:0;height:0;display:none;";
    this.ctx = this.canvas.getContext("2d");
    this.colorCanvas = view.dom.ownerDocument.createElement("canvas");
    this.colorCanvas.width = 1;
    this.colorCanvas.height = 1;
    this.colorCtx = this.colorCanvas.getContext("2d", { willReadFrequently: true });
    this.probe = view.dom.ownerDocument.createElement("span");
    this.probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;color:transparent;";
    this.probe.setAttribute("aria-hidden", "true");
    this.probeCtx = this.probe.ownerDocument.createElement("canvas").getContext("2d");
    view.dom.appendChild(this.probe);
    view.dom.appendChild(this.canvas);

    const on = <K extends keyof HTMLElementEventMap>(
      target: EventTarget,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler as EventListener, options);
      this.cleanups.push(() => target.removeEventListener(type, handler as EventListener, options));
    };

    on(view.contentDOM, "keydown", () => {
      this.blinkEpoch = performance.now();
      this.wake();
    });
    on(view.contentDOM, "pointerdown", (event) => {
      if (event.button !== 0) return;
      this.blinkEpoch = performance.now();
      if (this.config.clickRipple > 0) this.pendingRipple = true;
      this.wake();
    });
    on(view.contentDOM, "mousedown", (event) => {
      if (event.button !== 0) return;
      if (this.config.clickRipple > 0) this.pendingRipple = true;
    });
    on(view.contentDOM, "compositionstart", () => this.wake());
    on(view.contentDOM, "compositionend", () => this.wake());
    on(
      view.scrollDOM,
      "wheel",
      () => {
        this.lastWheelAt = performance.now();
      },
      { passive: true },
    );
    on(
      view.scrollDOM,
      "scroll",
      () => {
        const now = performance.now();
        if (now - this.lastWheelAt < SCROLL_TRAIL_GRACE_MS) this.scrollTrailUntil = now + SCROLL_TRAIL_GRACE_MS;
        this.wake();
      },
      { passive: true },
    );
    on(view.dom, "focusin", () => {
      this.blinkEpoch = performance.now();
      this.wake();
    });
    on(view.dom, "focusout", () => this.wake());
    on(view.dom.ownerDocument.defaultView ?? window, "resize", () => this.wake());
    on(view.dom.ownerDocument.defaultView ?? window, "blur", () => this.wake());

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.wake();
      });
      this.resizeObserver.observe(view.scrollDOM);
    }
    if (typeof MutationObserver !== "undefined") {
      this.themeObserver = new MutationObserver(() => {
        this.themeDirty = true;
        this.wake();
      });
      const opts = { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-color-scheme"] };
      this.themeObserver.observe(view.dom.ownerDocument.documentElement, opts);
      const body = view.dom.ownerDocument.body;
      if (body) this.themeObserver.observe(body, opts);
    }
    this.wake();
  }

  private resolveReduced(): boolean {
    const mode = this.config.reducedMotion;
    if (mode === "on") return true;
    if (mode === "auto") {
      const win = this.view.dom.ownerDocument.defaultView ?? window;
      return win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    }
    return false;
  }

  update(update: ViewUpdate): void {
    if (update.selectionSet) {
      const now = performance.now();
      this.blinkEpoch = now;
      const main = update.state.selection.main;
      const pointer = update.transactions.some((tr) => tr.isUserEvent("select.pointer"));
      if (this.config.selectionFade > 0 && !this.reduced) {
        const empty = main.empty;
        if (empty) {
          this.selectionAnimating = false;
          this.selectionStart = undefined;
          this.selectionAlpha = 1;
          this.restoreSelectionLayer();
        } else if (this.lastSelectionEmpty) {
          // Selection appears: fade it in unless this is a drag (pointer selection already draws it).
          this.selectionAnimating = !pointer;
          this.selectionStart = pointer ? undefined : now;
          this.selectionAlpha = pointer ? 1 : 0;
          if (pointer) this.restoreSelectionLayer();
        }
        this.lastSelectionEmpty = empty;
      }
    }
    if (update.docChanged) this.blinkEpoch = performance.now();
    if (update.focusChanged) {
      if (update.view.hasFocus) this.blinkEpoch = performance.now();
    }
    if (
      update.docChanged ||
      update.selectionSet ||
      update.focusChanged ||
      update.viewportChanged ||
      update.geometryChanged
    )
      this.wake();
  }

  destroy(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const off of this.cleanups) off();
    this.cleanups.length = 0;
    this.resizeObserver?.disconnect();
    this.themeObserver?.disconnect();
    this.restoreSelectionLayer();
    this.canvas.remove();
    this.probe.remove();
    this.view.dom.classList.remove("cm-openidea-caretFx");
  }

  private restoreSelectionLayer(): void {
    if (this.selectionLayer) {
      this.selectionLayer.style.opacity = "";
      this.selectionLayer = null;
    }
  }

  /** Schedule a frame now (used for edits, scroll, focus, settings). */
  private wake(): void {
    if (this.disposed) return;
    if (this.raf || this.timer !== undefined) {
      if (this.raf) return;
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    this.raf = 0;
    if (this.disposed) return;
    this.draw(now);
    const elapsed = this.lastFrameAt > 0 ? Math.min(now - this.lastFrameAt, 100) : 16.67;
    this.lastFrameAt = now;
    if (this.disposed) return;
    if (this.config.adaptiveQuality) this.quality = nextQuality(this.quality, elapsed, 1000 / 60);
    if (this.needsAnimation(now)) {
      this.raf = requestAnimationFrame(this.frame);
    } else if (this.canBlink()) {
      this.timer = setTimeout(
        () => {
          this.timer = undefined;
          this.wake();
        },
        Math.max(8, this.msToNextBlink(now)),
      );
    }
  };

  private needsAnimation(now: number): boolean {
    if (this.motions.moving()) return true;
    if (this.ripple && now - this.ripple.start < RIPPLE_LIFETIME * 1000) return true;
    if (this.selectionAnimating) return true;
    if (this.config.idleBreath > 0 && !this.reduced) return true;
    if (this.config.softBlink > 0 && this.config.blink && !this.reduced && now - this.blinkEpoch < BLINK_STOP_MS)
      return true;
    return false;
  }

  private canBlink(): boolean {
    return this.config.enabled && this.config.blink && this.view.hasFocus && !this.view.compositionStarted;
  }

  private msToNextBlink(now: number): number {
    const elapsed = now - this.blinkEpoch;
    if (elapsed >= BLINK_STOP_MS) return 1000;
    const full = this.config.blinkPeriodMs * 2;
    const phase = elapsed % full;
    return full - phase + 1;
  }

  private blinkAlpha(now: number): number {
    if (!this.config.blink) return 1;
    if (this.reduced) {
      const elapsed = now - this.blinkEpoch;
      if (elapsed >= BLINK_STOP_MS) return 1;
      return elapsed % (this.config.blinkPeriodMs * 2) < this.config.blinkPeriodMs ? 1 : 0;
    }
    const strength = this.config.softBlink;
    if (strength <= 0) {
      const elapsed = now - this.blinkEpoch;
      if (elapsed >= BLINK_STOP_MS) return 1;
      return elapsed % (this.config.blinkPeriodMs * 2) < this.config.blinkPeriodMs ? 1 : 0;
    }
    const elapsed = now - this.blinkEpoch;
    if (elapsed >= BLINK_STOP_MS) return 1;
    const half = this.config.blinkPeriodMs;
    const phase = elapsed % (half * 2);
    if (phase < half) return 1;
    const offset = phase - half;
    const fade = 90;
    const envelope = Math.min(smoothstep(offset / fade), smoothstep((half - offset) / fade));
    const minimum = 1 - 0.85 * strength;
    return 1 - (1 - minimum) * envelope;
  }

  /** Convert a CSS colour (possibly currentColor) to RGBA through a 1x1 canvas/probe. */
  private resolveCssColor(raw: string, fallback: Color): Color {
    const parsed = parseColor(raw);
    if (parsed) return parsed;
    const ctx = this.probeCtx;
    if (!ctx) return fallback;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = raw;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return { r: data[0]! / 255, g: data[1]! / 255, b: data[2]! / 255, a: data[3]! / 255 };
  }

  /** Resolve a CSS custom property value (with fallbacks) through the probe element. */
  private probeColor(css: string, fallback: Color): Color {
    const doc = this.view.dom.ownerDocument;
    const win = doc.defaultView ?? window;
    this.probe.style.color = css;
    const computed = win.getComputedStyle(this.probe).color;
    if (!computed || computed === "rgba(0, 0, 0, 0)" || computed === "transparent") {
      return fallback;
    }
    // Convert through the canvas so any CSS colour space (oklch, color-mix, ...) lands in sRGB.
    if (this.colorCtx) {
      this.colorCtx.clearRect(0, 0, 1, 1);
      this.colorCtx.fillStyle = computed;
      this.colorCtx.fillRect(0, 0, 1, 1);
      const d = this.colorCtx.getImageData(0, 0, 1, 1).data;
      return { r: d[0]! / 255, g: d[1]! / 255, b: d[2]! / 255, a: d[3]! / 255 };
    }
    return this.resolveCssColor(computed, fallback);
  }

  private resolveColors(): ResolvedColors {
    if (!this.themeDirty) return this.colors;
    this.themeDirty = false;
    const background = this.probeColor("var(--bg-editor, var(--bg-island, var(--bg-app, #1e1e1e)))", {
      r: 0.12,
      g: 0.12,
      b: 0.12,
      a: 1,
    });
    const dark = relativeLuminance(background) < 0.45;
    const accent = this.probeColor("var(--accent, #2f81f7)", { r: 0.18, g: 0.51, b: 0.97, a: 1 });
    const themeCaret = this.probeColor("var(--caret, var(--fg-strong, #d4d4d4))", {
      r: 0.85,
      g: 0.85,
      b: 0.85,
      a: 1,
    });
    const override = dark
      ? this.config.cursorColorDark || this.config.cursorColor
      : this.config.cursorColorLight || this.config.cursorColor;
    let base = override ? (parseColor(override) ?? themeCaret) : themeCaret;
    if (this.config.autoContrast > 0) base = autoContrast(base, background, this.config.autoContrast);
    base = { ...base, a: base.a > 0 ? base.a : 1 };
    this.colors = { base, theme: { caret: base, accent, background, dark } };
    return this.colors;
  }

  private overlayGeometry(): { left: number; top: number; width: number; height: number } | null {
    const scroll = this.view.scrollDOM;
    const width = scroll.clientWidth;
    const height = scroll.clientHeight;
    if (!width || !height) return null;
    const box = scroll.getBoundingClientRect();
    const editor = this.view.dom.getBoundingClientRect();
    const sx = this.view.scaleX || 1;
    const sy = this.view.scaleY || 1;
    return {
      left: (box.left - editor.left) / sx + scroll.clientLeft,
      top: (box.top - editor.top) / sy + scroll.clientTop,
      width,
      height,
    };
  }

  private markerMetrics(): { stroke: number; margin: number } {
    const scroll = this.view.scrollDOM;
    const sx = this.view.scaleX || 1;
    const marker = scroll.querySelector<HTMLElement>(":scope > .cm-cursorLayer > .cm-cursor");
    if (marker) {
      const width = marker.getBoundingClientRect().width / sx;
      const margin = parseFloat(getComputedStyle(marker).marginLeft) || 0;
      if (width > 0) return { stroke: width, margin };
    }
    return { stroke: 2, margin: -1 };
  }

  private measureTargets(): CaretTarget[] {
    const view = this.view;
    const scroll = view.scrollDOM;
    const width = scroll.clientWidth;
    const height = scroll.clientHeight;
    if (!width || !height) return [];
    const box = scroll.getBoundingClientRect();
    const sx = view.scaleX || 1;
    const sy = view.scaleY || 1;
    const clientX = box.left + scroll.clientLeft * sx;
    const clientY = box.top + scroll.clientTop * sy;
    const { ranges, main } = view.state.selection;
    const visible = (pos: number) => view.visibleRanges.some(({ from, to }) => from <= pos && pos <= to);
    const metrics = this.markerMetrics();
    const block = this.config.blockCaret;
    const style = block ? "block" : "line";
    const docId = docIdOf(view.state.doc);
    const targets: CaretTarget[] = [];
    const selectionAnchors = this.reduced ? 0 : this.config.selectionAnchors;
    const measure = (pos: number, tier: "head" | "anchor"): Rect | null => {
      if (!visible(pos)) return null;
      const coords = view.coordsAtPos(pos, 1);
      if (!coords || coords.bottom <= coords.top) return null;
      const top = (coords.top - clientY) / sy;
      const bottom = (coords.bottom - clientY) / sy;
      const h = bottom - top;
      if (h <= 0) return null;
      if (tier === "anchor" || block) {
        const charWidth = block ? Math.max(1, view.defaultCharacterWidth) : metrics.stroke;
        const x = (coords.left - clientX) / sx;
        if (x + charWidth <= 0 || x >= width || top + h <= 0 || top >= height) return null;
        if (block) return { x, y: top, w: charWidth, h };
        return { x: x + metrics.margin, y: top + 1, w: metrics.stroke, h: Math.max(1, h - 2) };
      }
      const x = (coords.left - clientX) / sx + metrics.margin;
      if (x + metrics.stroke <= 0 || x >= width || top + h <= 0 || top >= height) return null;
      return { x, y: top + 1, w: metrics.stroke, h: Math.max(1, h - 2) };
    };
    for (let index = 0; index < ranges.length; index++) {
      const range = ranges[index]!;
      const isPrimary = range === main;
      const rect = measure(range.head, "head");
      if (!rect) {
        if (isPrimary) continue;
        continue;
      }
      targets.push({
        key: { doc: docId, pane: 0, pos: range.head },
        slot: isPrimary ? 0 : index + 1,
        rect,
        style,
        opacity: 1,
        durationScale: 1,
        primary: isPrimary,
      });
      if (selectionAnchors > 0 && !range.empty) {
        const anchorRect = measure(range.anchor, "anchor");
        if (anchorRect) {
          targets.push({
            key: { doc: docId, pane: 0, pos: range.anchor },
            slot: 100_000 + index,
            rect: anchorRect,
            style: "line",
            opacity: 0.45 * selectionAnchors,
            durationScale: 0.65,
            primary: false,
          });
        }
      }
    }
    return targets;
  }

  private staticFrame(targets: CaretTarget[]): CaretFrame {
    return {
      poses: targets.map<CaretPose>((target) => ({
        rect: target.rect,
        corners: undefined,
        afterimages: new Array(MAX_AFTERIMAGES).fill(null),
        chain: new Array(MAX_TRAIL_CHAIN).fill(null),
        direction: [1, 0],
        style: target.style,
        opacity: target.opacity,
        energy: 0,
        afterglow: 0,
        primary: target.primary,
      })),
      fades: [],
    };
  }

  private effectQuality(): number {
    const scroll = this.view.scrollDOM;
    const pixels = scroll.clientWidth * scroll.clientHeight * (window.devicePixelRatio || 1) ** 2;
    const sizeFactor = pixels > 6_000_000 ? 0.35 : pixels > 3_500_000 ? 0.6 : 1;
    const cores = navigator.hardwareConcurrency ?? 4;
    const cpuFactor = cores <= 2 ? 0.6 : 1;
    const adaptive = this.config.adaptiveQuality ? this.quality : 1;
    return clamp(sizeFactor * cpuFactor * adaptive, 0.25, 1);
  }

  private draw(now: number): void {
    const view = this.view;
    const config = this.config;
    const scroll = view.scrollDOM;
    const composing = view.compositionStarted || view.composing;
    const vim = scroll.classList.contains("cm-vimMode");
    const show = config.enabled && view.hasFocus && !composing && !vim;
    view.dom.classList.toggle("cm-openidea-caretFx", show);
    if (!show) {
      if (this.motions.moving()) this.motions.clear();
      this.clearCanvas();
      return;
    }
    const geom = this.overlayGeometry();
    if (!geom) {
      this.clearCanvas();
      return;
    }
    const dpr = Math.min(view.dom.ownerDocument.defaultView?.devicePixelRatio || 1, 2);
    if (geom.width !== this.lastWidth || geom.height !== this.lastHeight || dpr !== this.lastDpr) {
      this.lastWidth = geom.width;
      this.lastHeight = geom.height;
      this.lastDpr = dpr;
      this.canvas.width = Math.max(1, Math.round(geom.width * dpr));
      this.canvas.height = Math.max(1, Math.round(geom.height * dpr));
    }
    this.canvas.style.left = `${geom.left}px`;
    this.canvas.style.top = `${geom.top}px`;
    this.canvas.style.width = `${geom.width}px`;
    this.canvas.style.height = `${geom.height}px`;
    this.canvas.style.display = "block";

    const targets = this.measureTargets();
    if (!targets.length) {
      if (this.motions.moving()) this.motions.clear();
      this.clearCanvas();
      this.updateSelectionLayer(now);
      return;
    }

    const reduced = this.reduced;
    const quality = this.effectQuality();
    let frame: CaretFrame;
    if (reduced || config.movement === "off") {
      if (this.motions.moving()) this.motions.clear();
      frame = this.staticFrame(targets);
    } else {
      const scrollLag = now < this.scrollTrailUntil;
      const params = motionParams(config, { reduced, quality, scrollLag });
      frame = this.motions.advance(targets, params, now);
    }

    // Click ripple starts at the primary caret after the click's selection update lands.
    if (this.pendingRipple) {
      const primary = targets.find((t) => t.primary) ?? targets[0];
      if (primary) {
        this.ripple = {
          x: primary.rect.x + primary.rect.w / 2,
          y: primary.rect.y + primary.rect.h / 2,
          start: now,
        };
      }
      this.pendingRipple = false;
    }
    let ripple = null;
    if (this.ripple) {
      const age = (now - this.ripple.start) / 1000;
      if (age >= RIPPLE_LIFETIME) this.ripple = null;
      else ripple = { x: this.ripple.x, y: this.ripple.y, ageSec: age };
    }

    const { theme } = this.resolveColors();
    const elapsed = now - this.blinkEpoch;
    const breath =
      config.idleBreath > 0 && !reduced
        ? config.idleBreath * (0.5 - 0.5 * Math.cos((elapsed / 1000) * (TAU / BREATH_PERIOD_SEC)))
        : 0;
    const ctx = this.ctx;
    if (ctx) {
      paintCaretFrame(ctx, frame, config, {
        width: geom.width,
        height: geom.height,
        blinkAlpha: this.blinkAlpha(now),
        breath,
        scale: dpr,
        quality,
        reduced,
        theme,
        ripple,
        nowSec: elapsed / 1000,
      });
    }
    this.updateSelectionLayer(now);
  }

  private updateSelectionLayer(now: number): void {
    if (this.config.selectionFade <= 0 || this.reduced) {
      this.restoreSelectionLayer();
      return;
    }
    if (!this.selectionAnimating || this.selectionStart === undefined) {
      this.restoreSelectionLayer();
      return;
    }
    if (!this.selectionLayer || !this.selectionLayer.isConnected) {
      this.selectionLayer = this.view.scrollDOM.querySelector<HTMLElement>(":scope > .cm-selectionLayer");
    }
    if (!this.selectionLayer) {
      // No selection layer to fade (e.g. a viewer): stop animating instead of spinning frames.
      this.selectionAnimating = false;
      this.selectionStart = undefined;
      return;
    }
    this.selectionAlpha = clamp((now - this.selectionStart) / SELECTION_FADE_MS, 0, 1);
    this.selectionLayer.style.opacity = String(this.selectionAlpha);
    if (this.selectionAlpha >= 1) {
      this.selectionAnimating = false;
      this.selectionStart = undefined;
      this.restoreSelectionLayer();
    }
  }

  private clearCanvas(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.style.display = "none";
  }
}

/** Extension factory. Callers gate it on `appearance.smoothCaretEffects`. */
export function caretFxExtension(prefs: EditorExtras) {
  return ViewPlugin.fromClass(
    class extends CaretFxView {
      constructor(view: EditorView) {
        super(view, prefs);
      }
    },
  );
}
