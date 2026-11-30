import type { AstNode } from "./astTypes";

export const POSITION_MARKER_ID = "rule-position";

export const positionDirections = {
  front: "正面", frontRight: "右前", right: "右", backRight: "右後",
  back: "後", backLeft: "左後", left: "左", frontLeft: "左前",
} as const;

export const positionDistances = { ear: "貼耳", near: "近", normal: "一般", far: "遠" } as const;
export const positionHeights = { high: "高", level: "平", low: "低" } as const;

export interface PositionPoint {
  direction: keyof typeof positionDirections;
  distance?: keyof typeof positionDistances;
  height?: keyof typeof positionHeights;
}

export type PositionCue =
  | { mode: "fixed"; point: PositionPoint }
  | { mode: "move"; from: PositionPoint; to: PositionPoint };

export interface PositionSpan {
  startLine: number;
  endLine: number;
  cue: PositionCue;
}

function lookup<T extends string>(values: Record<T, string>, text: string): T | undefined {
  return (Object.keys(values) as T[]).find((key) => values[key] === text);
}

function parsePoint(text: string): PositionPoint | undefined {
  const [name, ...parts] = text.split(/[・·]/).map((part) => part.trim());
  const earSide = name === "左耳" ? "left" : name === "右耳" ? "right" : undefined;
  const direction = earSide ?? lookup(positionDirections, name);
  if (!direction) return undefined;
  const point: PositionPoint = earSide ? { direction, distance: "ear" } : { direction };
  for (const part of parts) {
    const distance = lookup(positionDistances, part);
    const height = lookup(positionHeights, part);
    if (distance && !point.distance) point.distance = distance;
    else if (height && !point.height) point.height = height;
    else return undefined;
  }
  return point;
}

export function parsePositionCue(text: string): PositionCue | undefined {
  const [start, end, ...extra] = text.split(/→|->/);
  if (extra.length) return undefined;
  const from = parsePoint(start);
  if (!from) return undefined;
  if (end === undefined) return { mode: "fixed", point: from };
  const to = parsePoint(end);
  return to ? { mode: "move", from, to } : undefined;
}

function formatPoint({ direction, distance, height }: PositionPoint): string {
  return [
    positionDirections[direction],
    distance && positionDistances[distance],
    height && positionHeights[height],
  ].filter(Boolean).join("・");
}

export function formatPositionCue(cue: PositionCue): string {
  return cue.mode === "fixed" ? formatPoint(cue.point) : `${formatPoint(cue.from)} → ${formatPoint(cue.to)}`;
}

export function readPositionSpans(root: Pick<AstNode, "children">): PositionSpan[] {
  const boundaries: AstNode[] = [];
  let lastLine = 0;
  const pending = [...(root.children ?? [])];
  while (pending.length) {
    const node = pending.pop()!;
    lastLine = Math.max(lastLine, node.lineEnd ?? node.lineStart ?? 0);
    if (node.positionCue !== undefined || node.type === "scene_heading") boundaries.push(node);
    for (const child of node.children ?? []) pending.push(child);
    if (node.startNode) pending.push(node.startNode);
    if (node.endNode) pending.push(node.endNode);
  }

  let active: PositionSpan | undefined;
  const spans: PositionSpan[] = [];
  for (const node of boundaries.sort((a, b) => (a.lineStart ?? 0) - (b.lineStart ?? 0))) {
    if (!node.lineStart) continue;
    if (active) active.endLine = node.lineStart - 1;
    active = node.positionCue
      ? { startLine: node.lineStart, endLine: lastLine, cue: node.positionCue }
      : undefined;
    if (active) spans.push(active);
  }
  return spans;
}

export function positionAtLine(spans: readonly PositionSpan[], line: number): PositionSpan | undefined {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (spans[mid].startLine <= line) low = mid + 1;
    else high = mid;
  }
  const span = spans[low - 1];
  return span && line <= span.endLine ? span : undefined;
}
