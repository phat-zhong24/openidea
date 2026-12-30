/**
 * Caret Effects preset picker: choosing a built-in Winc preset stages every
 * caret animation setting at once, and the control shows the matching preset
 * (or Custom) from the current staged/applied appearance settings.
 */
import { useMemo } from "react";
import { T } from "@/ui";
import { presetAppearance } from "@/editor/core/cm/caretFx/config";
import { CARET_FX_DEFAULTS } from "@/editor/core/cm/caretFx/defaults";
import { WINC_CARET_PRESETS } from "@/editor/core/cm/caretFx/presets";
import { Row, Select } from "../../components/Form";
import { usePageContext, useStagedValue } from "../../components/context";
import { stage } from "../../model/staging";
import styles from "./Editor.module.css";

const APPEARANCE_KEY = "editor.appearance";
const APPEARANCE_PREFIX = `${APPEARANCE_KEY}.`;
const LEGACY_DEFAULTS: Record<string, unknown> = { smoothCaretMovement: false, caretMovementStyle: "snappy" };
const PRESET_OPTIONS = [
  { value: "custom", label: "Custom" },
  ...WINC_CARET_PRESETS.map((preset) => ({ value: preset.id, label: preset.name })),
];

export default function CaretEffectsSettings() {
  const { pageId, scope } = usePageContext();
  const appearance = useStagedValue(scope, APPEARANCE_KEY) as Record<string, unknown> | undefined;
  const matched = useMemo(() => {
    if (!appearance) return null;
    return (
      WINC_CARET_PRESETS.find((preset) =>
        Object.entries(presetAppearance(preset)).every(([key, value]) => {
          const current =
            appearance[key] ??
            (key in LEGACY_DEFAULTS ? LEGACY_DEFAULTS[key] : (CARET_FX_DEFAULTS as Record<string, unknown>)[key]);
          return current === value;
        }),
      ) ?? null
    );
  }, [appearance]);
  const apply = (id: string) => {
    const preset = WINC_CARET_PRESETS.find((candidate) => candidate.id === id);
    if (!preset) return;
    for (const [key, value] of Object.entries(presetAppearance(preset))) {
      stage(pageId, scope, `${APPEARANCE_PREFIX}${key}`, value);
    }
  };
  return (
    <>
      <Row label="Preset" hint="Apply a built-in Winc-style cursor animation preset.">
        <Select
          value={matched?.id ?? "custom"}
          options={PRESET_OPTIONS}
          onChange={apply}
          searchable
          aria-label="Caret effect preset"
        />
      </Row>
      {matched && (
        <div className={styles.note}>
          <T>{`${matched.nameZh} (${matched.name})`}</T>
        </div>
      )}
    </>
  );
}
