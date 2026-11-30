import { useId, useMemo, useRef, useState, type RefObject } from "react";
import type { MarkerConfig } from "@write/script-engine";
import { useI18n } from "../../contexts/I18nContext";
import {
  canMapTextMarker,
  convertMarkerText,
  prepareMarkerText,
  suggestTextMarker,
  textConversionRules,
} from "../../lib/markerTextConversion";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";

interface ThemeOption {
  id: string;
  name?: string;
  configs?: MarkerConfig[];
}

interface Props {
  content?: string;
  loadError?: boolean;
  sourceConfigs: MarkerConfig[];
  themes: ThemeOption[];
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}

const inputClass = "min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function markerLabel(rule: MarkerConfig) {
  const syntax = rule.regex || [rule.start, rule.pause, rule.end].filter(Boolean).join(" … ");
  return rule.label ? `${rule.label} (${syntax})` : syntax;
}

export function ScriptTextConversionDialog({ content, loadError, sourceConfigs, themes, triggerRef, onClose }: Props) {
  const { t } = useI18n();
  const id = useId();
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const availableThemes = themes.filter((theme) => theme.configs?.length);
  const selectedSource = availableThemes.find((theme) => theme.id === sourceId);
  const selectedTarget = availableThemes.find((theme) => theme.id === targetId);
  const sourceRules = selectedSource?.configs ?? sourceConfigs;
  const targets = useMemo(() => textConversionRules(selectedTarget?.configs), [selectedTarget?.configs]);
  const prepared = useMemo(() => content === undefined ? undefined : prepareMarkerText(content, sourceRules), [content, sourceRules]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto"
        onCloseAutoFocus={(event) => {
          if (triggerRef.current) {
            event.preventDefault();
            triggerRef.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("scriptTextConversion.title")}</DialogTitle>
          <DialogDescription>{t("scriptTextConversion.description")}</DialogDescription>
        </DialogHeader>
        {prepared ? <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <label className="text-sm font-medium" htmlFor={`${id}-source`}>{t("scriptTextConversion.source")}</label>
            <select id={`${id}-source`} className={inputClass} value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
              <option value="">{t("scriptTextConversion.currentStyle")}</option>
              {availableThemes.map((theme) => <option key={theme.id} value={theme.id}>{theme.name || theme.id}</option>)}
            </select>
          </div>
          <div className="grid gap-1">
            <label className="text-sm font-medium" htmlFor={`${id}-target`}>{t("scriptTextConversion.target")}</label>
            <select id={`${id}-target`} className={inputClass} value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="" disabled>{t("scriptTextConversion.chooseTarget")}</option>
              {availableThemes.map((theme) => <option key={theme.id} value={theme.id}>{theme.name || theme.id}</option>)}
            </select>
          </div>
        </div> : (
          <p role={loadError ? "alert" : "status"} className="text-sm text-muted-foreground">
            {t(loadError ? "scriptTextConversion.loadError" : "scriptTextConversion.loading")}
          </p>
        )}

        {prepared && selectedTarget ? (
          <ConversionPreview
            key={JSON.stringify([sourceId, targetId])}
            prepared={prepared}
            targets={targets}
            onClose={onClose}
          />
        ) : (
          <DialogFooter><Button variant="outline" onClick={onClose}>{t("scriptTextConversion.close")}</Button></DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConversionPreview({ prepared, targets, onClose }: {
  prepared: ReturnType<typeof prepareMarkerText>;
  targets: MarkerConfig[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const previewRef = useRef<HTMLTextAreaElement>(null);
  const [overrides, setOverrides] = useState(() => new Map<string, string>());
  const [templates, setTemplates] = useState(() => new Map<string, string>());
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed" | "">("");
  const rows = useMemo(() => prepared.markers.map((marker) => {
    const options = targets.filter((target) => canMapTextMarker(marker, target));
    const targetId = overrides.get(marker.rule.id) ?? suggestTextMarker(marker, options)?.id;
    const target = options.find((option) => option.id === targetId);
    return { rule: marker.rule, options, target };
  }), [prepared, targets, overrides]);
  const converted = useMemo(() => convertMarkerText(prepared.parts, new Map(rows.flatMap(({ rule, target }) =>
    target ? [[rule.id, { target, template: templates.get(rule.id) }]] : [],
  ))), [prepared, rows, templates]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(converted.text);
      setCopyStatus("copied");
    } catch {
      previewRef.current?.focus();
      previewRef.current?.select();
      setCopyStatus("failed");
    }
  }

  return (
    <>
      {rows.length > 0 ? (
        <fieldset className="min-w-0 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium">{t("scriptTextConversion.mapping")}</legend>
          <div className="grid max-h-44 gap-2 overflow-y-auto p-1">
            {rows.map(({ rule, options, target }, index) => {
              const selectId = `${id}-map-${index}`;
              const templateId = `${selectId}-template`;
              return (
                <div key={rule.id} className="grid items-center gap-1 sm:grid-cols-2">
                  <label htmlFor={selectId} className="break-words text-sm">{markerLabel(rule)}</label>
                  <select
                    id={selectId}
                    className={inputClass}
                    value={target?.id ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      setOverrides((previous) => new Map(previous).set(rule.id, value));
                      setTemplates((previous) => { const next = new Map(previous); next.delete(rule.id); return next; });
                      setCopyStatus("");
                    }}
                  >
                    <option value="">{t("scriptTextConversion.preserve")}</option>
                    {options.map((option) => <option key={option.id} value={option.id}>{markerLabel(option)}</option>)}
                  </select>
                  {target?.matchMode === "regex" && (
                    <div className="grid gap-1 sm:col-span-2">
                      <label htmlFor={templateId} className="text-xs text-muted-foreground">{t("scriptTextConversion.template")}</label>
                      <input
                        id={templateId}
                        className={inputClass}
                        value={templates.get(rule.id) ?? ""}
                        placeholder="{{content}}"
                        onChange={(event) => {
                          const value = event.target.value;
                          setTemplates((previous) => new Map(previous).set(rule.id, value));
                          setCopyStatus("");
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>
      ) : <p className="text-sm text-muted-foreground">{t("scriptTextConversion.noMarkers")}</p>}

      <div className="grid gap-1">
        <label className="text-sm font-medium" htmlFor={`${id}-preview`}>{t("scriptTextConversion.preview")}</label>
        {converted.preserved > 0 && (
          <p id={`${id}-preserved`} className="text-sm text-muted-foreground">
            {t("scriptTextConversion.preservedCount").replace("{count}", String(converted.preserved))}
          </p>
        )}
        <textarea
          ref={previewRef}
          id={`${id}-preview`}
          aria-describedby={converted.preserved ? `${id}-preserved` : undefined}
          className={`${inputClass} h-40 resize-y py-2 font-mono`}
          readOnly
          value={converted.text}
        />
      </div>

      <div role="status" className="text-sm text-muted-foreground">
        {copyStatus && t(`scriptTextConversion.${copyStatus}`)}
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={onClose}>{t("scriptTextConversion.close")}</Button>
        <Button onClick={copy} disabled={!converted.text}>{t("scriptTextConversion.copy")}</Button>
      </DialogFooter>
    </>
  );
}
