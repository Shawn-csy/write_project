import { useId, useState, type RefObject } from "react";
import { LocateFixed, MoveRight, X } from "lucide-react";
import {
  formatPositionCue, positionDirections, positionDistances, positionHeights,
  type PositionCue, type PositionPoint, type PositionSpan,
} from "@write/script-engine";
import { useI18n } from "../../contexts/I18nContext";
import { SpatialPositionMap } from "./SpatialPositionMap";

interface Props {
  panelRef: RefObject<HTMLElement | null>;
  active?: PositionSpan;
  onChange: (cue: PositionCue) => void;
  onClose: () => void;
}

export function PositionMapPanel({ panelRef, active, onChange, onClose }: Props) {
  const { t } = useI18n();
  const headingId = useId();
  const tr = (key: string) => t(`liveEditor.positionMap.${key}`);
  const directionLabel = (direction: PositionPoint["direction"]) =>
    t(`liveEditor.markerPicker.direction.${direction}`);
  const cue = active?.cue ?? { mode: "fixed", point: { direction: "front" } } satisfies PositionCue;
  const [endpoint, setEndpoint] = useState<"from" | "to">("from");
  const point = cue.mode === "move" ? cue[endpoint] : cue.point;

  function setMode(mode: PositionCue["mode"]) {
    if (mode === cue.mode) return;
    setEndpoint("from");
    onChange(cue.mode === "fixed"
      ? { mode: "move", from: cue.point, to: { ...cue.point, direction: cue.point.direction === "right" ? "left" : "right" } }
      : { mode: "fixed", point });
  }

  function setPoint(next: PositionPoint) {
    onChange(cue.mode === "move" ? { ...cue, [endpoint]: next } : { mode: "fixed", point: next });
  }

  const inputClass = "mt-1 w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm";
  const toggleClass = "rounded-md border border-border px-2.5 py-1.5 text-xs aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground";
  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="absolute right-2 top-2 z-20 max-h-[calc(100%-1rem)] w-[min(26rem,calc(100%-1rem))] overflow-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={headingId} className="flex items-center gap-2 text-sm font-semibold">
          <LocateFixed className="size-4" aria-hidden="true" />
          {tr("label")}
        </h2>
        <button type="button" aria-label={tr("close")} onClick={onClose} className="rounded p-1 hover:bg-muted">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {active
          ? `${tr("active")} ${formatPositionCue(active.cue)} · ${tr("lines")} ${active.startLine}–${active.endLine}`
          : tr("empty")}
      </p>

      <fieldset className="mt-3 flex gap-1">
        <legend className="sr-only">{tr("mode")}</legend>
        <button type="button" className={toggleClass} aria-pressed={cue.mode === "fixed"} onClick={() => setMode("fixed")}>
          {tr("fixed")}
        </button>
        <button type="button" className={toggleClass} aria-pressed={cue.mode === "move"} onClick={() => setMode("move")}>
          {tr("move")}
        </button>
      </fieldset>

      {cue.mode === "move" && (
        <fieldset className="mt-2 flex items-center gap-1">
          <legend className="sr-only">{tr("endpoint")}</legend>
          <button type="button" className={toggleClass} aria-pressed={endpoint === "from"} onClick={() => setEndpoint("from")}>
            {tr("from")}
          </button>
          <MoveRight className="mx-1 size-4 text-muted-foreground" aria-hidden="true" />
          <button type="button" className={toggleClass} aria-pressed={endpoint === "to"} onClick={() => setEndpoint("to")}>
            {tr("to")}
          </button>
        </fieldset>
      )}

      <SpatialPositionMap point={point} movement={cue.mode === "move" ? [cue.from, cue.to] : undefined}
        onPick={setPoint} directionLabel={directionLabel} t={tr} />

      <div className="mt-2 grid grid-cols-3 gap-2">
        <div>
          <label htmlFor={`${headingId}-direction`} className="text-xs font-medium">{tr("direction")}</label>
          <select id={`${headingId}-direction`} className={inputClass} value={point.direction}
            onChange={(event) => {
              const direction = event.currentTarget.value as PositionPoint["direction"];
              setPoint({ ...point, direction });
            }}>
            {(Object.keys(positionDirections) as PositionPoint["direction"][]).map((value) => (
              <option key={value} value={value}>{directionLabel(value)}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${headingId}-distance`} className="text-xs font-medium">{tr("distance")}</label>
          <select id={`${headingId}-distance`} className={inputClass} value={point.distance ?? ""}
            onChange={(event) => {
              const distance = (event.currentTarget.value || undefined) as PositionPoint["distance"];
              setPoint({ ...point, distance });
            }}>
            <option value="">{tr("unspecified")}</option>
            {Object.keys(positionDistances).map((value) => <option key={value} value={value}>{tr(value)}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${headingId}-height`} className="text-xs font-medium">{tr("height")}</label>
          <select id={`${headingId}-height`} className={inputClass} value={point.height ?? ""}
            onChange={(event) => {
              const height = (event.currentTarget.value || undefined) as PositionPoint["height"];
              setPoint({ ...point, height });
            }}>
            <option value="">{tr("unspecified")}</option>
            {Object.keys(positionHeights).map((value) => <option key={value} value={value}>{tr(value)}</option>)}
          </select>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <output className="text-xs font-medium">{formatPositionCue(cue)}</output>
        <span className="text-xs text-muted-foreground">{tr("writesImmediately")}</span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{tr("scope")}</p>
    </section>
  );
}
