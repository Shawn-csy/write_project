import { useRef, useState, type CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import { positionDirections, positionDistances, type PositionPoint } from "@write/script-engine";
import { SeatedListener } from "./SeatedListener";
import { createSpatialProjection, type SpatialView } from "./spatialProjection";

type Direction = PositionPoint["direction"];
type Distance = NonNullable<PositionPoint["distance"]>;
type Height = NonNullable<PositionPoint["height"]>;
type Point2D = { x: number; y: number };

const directions = Object.keys(positionDirections) as Direction[];
const distances = Object.keys(positionDistances) as Distance[];
const heights: Height[] = ["high", "level", "low"];
const radius: Record<Distance, number> = { ear: 10, near: 19, normal: 28, far: 37 };
const elevation: Record<Height, number> = { high: 25, level: 0, low: -25 };
const initialView = { yaw: -25, pitch: 37 };
const radians = Math.PI / 4;

function segment(from: Point2D, to: Point2D): CSSProperties {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return {
    left: `${from.x}%`,
    top: `${from.y}%`,
    width: `${Math.hypot(dx, dy)}%`,
    transform: `rotate(${Math.atan2(dy, dx)}rad)`,
  };
}

function at({ x, y }: Point2D): CSSProperties {
  return { left: `${x}%`, top: `${y}%` };
}

function rotate(view: SpatialView, dx: number, dy: number): SpatialView {
  return { yaw: (view.yaw + dx) % 360, pitch: Math.max(18, Math.min(90, view.pitch + dy)) };
}

interface Props {
  point: PositionPoint;
  movement?: readonly [PositionPoint, PositionPoint];
  onPick: (point: PositionPoint) => void;
  directionLabel: (direction: Direction) => string;
  t: (key: string) => string;
}

export function SpatialPositionMap({ point, movement, onPick, directionLabel, t }: Props) {
  const [view, setView] = useState<SpatialView>(initialView);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; view: SpatialView } | null>(null);
  const layer = point.height ?? "level";
  const activeDistance = point.distance ?? "normal";
  const projectSpatialPoint = createSpatialProjection(view);
  function project(direction: Direction, distance: number, height: Height): Point2D {
    const angle = directions.indexOf(direction) * radians;
    const point = projectSpatialPoint([Math.sin(angle) * distance, elevation[height], Math.cos(angle) * distance]);
    return { x: 50 + point.x, y: 50 + point.y };
  }
  const projectPoint = (item: PositionPoint) =>
    project(item.direction, radius[item.distance ?? "normal"], item.height ?? "level");
  const markers = (movement ?? [point]).map(projectPoint);
  const viewButton = "rounded border border-border bg-background px-2 py-1 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-accent";

  return (
    <fieldset className="mt-3 min-w-0">
      <legend className="sr-only">{t("label")}</legend>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div role="group" aria-label={t("height")} className="flex gap-1">
          {heights.map((height) => (
            <button key={height} type="button" aria-pressed={height === layer} className={viewButton}
              onClick={() => onPick({ ...point, height })}>
              {t(height)}
            </button>
          ))}
        </div>
        <div role="group" aria-label={t("view")} className="flex gap-1">
          <button type="button" aria-pressed={view.pitch === 90} className={viewButton}
            onClick={() => setView({ yaw: 0, pitch: 90 })}>{t("topView")}</button>
          <button type="button" aria-pressed={view.pitch === 18} className={viewButton}
            onClick={() => setView({ yaw: 0, pitch: 18 })}>{t("eyeView")}</button>
          <button type="button" className={viewButton} aria-label={t("resetView")} title={t("resetView")}
            onClick={() => setView(initialView)}><RotateCcw className="size-3.5" aria-hidden="true" /></button>
        </div>
      </div>
      <div className="relative mx-auto mt-2 aspect-square w-full max-w-[21rem] overflow-hidden rounded-xl border border-border bg-muted/25">
        <button
          type="button"
          aria-label={t("rotateMap")}
          className={`absolute inset-0 touch-none outline-offset-[-3px] [-webkit-user-select:none] [user-select:none] ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            drag.current = { x: event.clientX, y: event.clientY, view };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (!dragging && Math.hypot(dx, dy) < 4) return;
            setDragging(true);
            setView(rotate(start.view, dx * 0.75, -dy * 0.65));
          }}
          onLostPointerCapture={() => { drag.current = null; setDragging(false); }}
          onDoubleClick={() => setView(initialView)}
          onKeyDown={(event) => {
            const deltas: Record<string, readonly [number, number]> = {
              ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, 8], ArrowDown: [0, -8],
            };
            const delta = deltas[event.key];
            if (!delta) return;
            event.preventDefault();
            setView((current) => rotate(current, ...delta));
          }}
        />
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
          {heights.flatMap((height) => {
            const selected = height === layer;
            if (!selected && view.pitch === 90) return [];
            return (selected ? distances : ["far"] as const).flatMap((distance) => {
              const corners = directions.map((direction) => project(direction, radius[distance], height));
              return corners.map((corner, index) => (
                <span key={`${height}-${distance}-${index}`} style={segment(corner, corners[(index + 1) % corners.length])}
                  className={`absolute h-px origin-left ${selected ? "bg-primary/40" : "bg-muted-foreground/20"}`} />
              ));
            });
          })}
          {(["front", "right", "back", "left"] as const).map((direction) => (
            <span key={direction} style={at(project(direction, 45, layer))}
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded bg-popover/90 px-1 text-[10px] font-medium text-popover-foreground">
              {directionLabel(direction)}
            </span>
          ))}
          <SeatedListener view={view} label={t("listener")} />
          {movement && (
            <span style={segment(markers[0], markers[1])} className="absolute h-0.5 origin-left bg-primary" />
          )}
        </div>
        {distances.flatMap((distance) => directions.map((direction) => {
          const selected = point.direction === direction && activeDistance === distance;
          const label = `${directionLabel(direction)} · ${t(distance)} · ${t(layer)}`;
          return (
            <button key={`${direction}-${distance}`} type="button" tabIndex={-1} aria-label={label} aria-pressed={selected}
              title={label} style={at(project(direction, radius[distance], layer))}
              className="group absolute grid size-[19px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full"
              onClick={() => onPick({ direction, distance, height: layer })}>
              <span aria-hidden="true"
                className="size-2 rounded-full border border-primary/70 bg-popover group-hover:size-3 group-hover:bg-primary group-aria-pressed:size-3 group-aria-pressed:bg-primary group-aria-pressed:outline group-aria-pressed:outline-2 group-aria-pressed:outline-offset-2 group-aria-pressed:outline-primary" />
            </button>
          );
        }))}
        {movement && markers.map((marker, index) => (
          <span key={index} aria-hidden="true" style={at(marker)}
            className={`pointer-events-none absolute grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-[10px] font-bold ring-1 ring-popover ${index ? "bg-foreground text-background" : "bg-primary text-primary-foreground"}`}>
            {index + 1}
          </span>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{t("mapHelp")}</p>
    </fieldset>
  );
}
