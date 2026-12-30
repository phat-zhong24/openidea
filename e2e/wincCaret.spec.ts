import type { Page } from "@playwright/test";
import { expect, openFromTree, test } from "./fixtures";

/** Authoritative appearance keys for the Winc-style caret effects, in the plain-browser store. */
async function enableWincCaret(page: Page, appearance: Record<string, unknown> = {}) {
  await page.evaluate(async (extra) => {
    const projectModule = "/src/platform/project.ts";
    const { useProject } = await import(/* @vite-ignore */ projectModule);
    useProject.setState({
      settings: {
        editor: {
          appearance: {
            smoothCaretEffects: true,
            smoothCaretMovement: true,
            caretMovementStyle: "gliding",
            smoothCaretDuration: 180,
            smoothCaretTrail: true,
            smoothCaretTrailSize: 2,
            smoothCaretAfterimage: 0,
            smoothCaretTrailGradient: false,
            smoothCaretGlow: 0,
            smoothCaretSpring: "critical",
            ...extra,
          },
        },
      },
    });
  }, appearance);
}

/** Bounding box and pixel count of the overlay canvas' painted pixels. */
async function paintedBounds(page: Page) {
  return page.evaluate(async () => {
    const controllerModule = "/src/editor/core/controller.ts";
    const { editorController, useEditorStatus } = await import(/* @vite-ignore */ controllerModule);
    const path = useEditorStatus.getState().status!.path;
    const view = editorController().manager.get(path)!.primarySlot()!.view!;
    const canvas = view.dom.querySelector<HTMLCanvasElement>("canvas.cm-openidea-caretFxCanvas");
    if (!canvas) return null;
    const ctx = canvas.getContext("2d")!;
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    let count = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3]! > 8) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return {
      width: maxX >= minX ? maxX - minX + 1 : 0,
      height: maxY >= minY ? maxY - minY + 1 : 0,
      count,
      cssWidth: canvas.clientWidth,
      cssHeight: canvas.clientHeight,
      display: getComputedStyle(canvas).display,
    };
  });
}

const moveCaret = (page: Page, where: "end" | "start") =>
  page.evaluate(async (where) => {
    const controllerModule = "/src/editor/core/controller.ts";
    const { editorController, useEditorStatus } = await import(/* @vite-ignore */ controllerModule);
    const path = useEditorStatus.getState().status!.path;
    const view = editorController().manager.get(path)!.primarySlot()!.view!;
    const doc = view.state.doc;
    const pos = where === "end" ? doc.length : 0;
    view.dispatch({ selection: { anchor: pos } });
    view.focus();
  }, where);

/** Sample painted bounds over a short window and return the largest extent seen. */
async function sampleDuring(page: Page, ms: number) {
  const samples: Array<{ width: number; height: number; count: number }> = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const bounds = await paintedBounds(page);
    if (bounds) samples.push(bounds);
    await page.waitForTimeout(15);
  }
  return {
    maxWidth: Math.max(0, ...samples.map((s) => s.width)),
    maxHeight: Math.max(0, ...samples.map((s) => s.height)),
    maxCount: Math.max(0, ...samples.map((s) => s.count)),
    samples,
  };
}

/** Replace the open document with a tall block so a start-to-end jump has visible distance. */
const setDocument = (page: Page, lines: number) =>
  page.evaluate(async (count) => {
    const controllerModule = "/src/editor/core/controller.ts";
    const { editorController, useEditorStatus } = await import(/* @vite-ignore */ controllerModule);
    const path = useEditorStatus.getState().status!.path;
    const view = editorController().manager.get(path)!.primarySlot()!.view!;
    const text = Array.from({ length: count }, (_, index) => `const line${index} = ${index};`).join("\n");
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
    view.focus();
  }, lines);

const nextFrames = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );

test("Winc caret overlay draws a spring trail and hides the native cursor", async ({ workbench: page }) => {
  const editor = await openFromTree(page, "App.tsx");
  await enableWincCaret(page);
  await editor.locator(".cm-content").click();
  await page.waitForTimeout(400);
  await page.waitForTimeout(300);
  await expect(editor).toHaveClass(/cm-openidea-caretFx/);
  await expect(editor.locator("canvas.cm-openidea-caretFxCanvas")).toBeVisible();
  await expect(editor.locator(".cm-cursorLayer")).toHaveCSS("opacity", "0");

  await setDocument(page, 24);
  await page.waitForTimeout(800);
  const before = await paintedBounds(page);
  expect(before?.count ?? 0).toBeGreaterThan(0);
  expect(before!.width).toBeLessThan(16);
  expect(before!.height).toBeLessThan(40);

  // Jump to a line far away: the stretched quad spans the movement for a few frames.
  await moveCaret(page, "end");
  await nextFrames(page);
  const during = await sampleDuring(page, 320);
  expect(during.maxCount, JSON.stringify(during.samples.slice(0, 6))).toBeGreaterThan(before!.count);
  expect(during.maxHeight, JSON.stringify(during.samples.slice(0, 6))).toBeGreaterThan(before!.height + 100);

  // Once settled, only the caret itself remains.
  await page.waitForTimeout(700);
  const after = await paintedBounds(page);
  expect(after!.height).toBeLessThan(40);

  // Blur hands the caret back to the native cursor.
  await page.getByRole("tree").getByRole("treeitem").first().click();
  await expect(editor).not.toHaveClass(/cm-openidea-caretFx/);
});

test("Winc caret glow, afterimage and ripple paint extra pixels", async ({ workbench: page }) => {
  const editor = await openFromTree(page, "App.tsx");
  await enableWincCaret(page, {
    smoothCaretGlow: 1.2,
    smoothCaretGlowColor: "#FF6B35",
    smoothCaretAfterimage: 5,
    smoothCaretTrailGradient: true,
    smoothCaretTrailChain: 3,
    smoothCaretMomentum: 1,
    smoothCaretStretch: 0.8,
    smoothCaretTrailCore: 0.7,
    smoothCaretTrailTaper: 0.6,
    smoothCaretRoundCaps: 0.8,
    smoothCaretHighlight: 0.6,
    smoothCaretAfterglow: 1,
    smoothCaretClickRipple: 1.5,
    smoothCaretSelectionAnchors: 0.8,
    smoothCaretSelectionFade: 0.8,
    cursorColor: "#7DF9FF",
  });
  await editor.locator(".cm-content").click();
  await page.waitForTimeout(400);
  await expect(editor).toHaveClass(/cm-openidea-caretFx/);
  await setDocument(page, 24);
  await page.waitForTimeout(800);
  await moveCaret(page, "end");
  await nextFrames(page);
  const during = await sampleDuring(page, 320);
  // Glow, afterimage and chain extend the painted area far beyond a single caret.
  expect(during.maxCount, JSON.stringify(during.samples.slice(0, 6))).toBeGreaterThan(800);
  expect(during.maxHeight, JSON.stringify(during.samples.slice(0, 6))).toBeGreaterThan(200);
  expect(during.maxWidth, JSON.stringify(during.samples.slice(0, 6))).toBeGreaterThan(6);
});

test("Caret Effects settings expose presets and apply a built-in animation", async ({ workbench: page }) => {
  const editor = await openFromTree(page, "App.tsx");
  await page.keyboard.press("Meta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("textbox", { name: "Search settings" }).fill("Caret Effects");
  await dialog.getByRole("treeitem", { name: "Appearance", exact: true }).click();

  const master = dialog.getByRole("checkbox", {
    name: "Use advanced caret effects (Winc-style cursor animation)",
    exact: true,
  });
  await expect(master).toBeVisible();
  await master.check();
  const preset = dialog.locator('[aria-label="Caret effect preset"]');
  await expect(preset).toBeVisible();
  await preset.click();
  await page.getByRole("option", { name: "Cyber Comet", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "Show caret trail", exact: true })).toBeChecked();
  await expect(dialog.getByRole("textbox", { name: "Caret effect duration", exact: true })).toHaveValue("200");
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toHaveCount(0);
  await editor.locator(".cm-content").click();
  await page.waitForTimeout(400);
  await expect(editor).toHaveClass(/cm-openidea-caretFx/);
});
