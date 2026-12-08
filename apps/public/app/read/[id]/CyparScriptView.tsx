"use client";

import React from "react";
import type { CyparTextLine } from "@write/script-engine";

export const CYPAR_MARKER_IDS = {
  scene: "cypar-scene",
  position: "cypar-position",
  sfx: "cypar-sfx",
  amb: "cypar-amb",
  bgm: "cypar-bgm",
  pause: "cypar-pause",
  tone: "cypar-tone",
  reaction: "cypar-reaction",
} as const;

export const CYPAR_READER_MARKER_CONFIGS = [
  { id: CYPAR_MARKER_IDS.scene, label: "場景：場景" },
  { id: CYPAR_MARKER_IDS.position, label: "方位：方位" },
  { id: CYPAR_MARKER_IDS.sfx, label: "SE：音效" },
  { id: CYPAR_MARKER_IDS.amb, label: "AMB：環境音" },
  { id: CYPAR_MARKER_IDS.bgm, label: "BGM：背景音樂" },
  { id: CYPAR_MARKER_IDS.pause, label: "停頓：秒數" },
  { id: CYPAR_MARKER_IDS.tone, label: "（）語氣／演出指示" },
  { id: CYPAR_MARKER_IDS.reaction, label: "【】人聲反應" },
] as const;

export function getActiveCyparMarkerConfigs(lines: CyparTextLine[]) {
  const present = new Set<string>();
  for (const line of lines) {
    if (line.kind === "scene") present.add(CYPAR_MARKER_IDS.scene);
    else if (line.kind === "position") present.add(CYPAR_MARKER_IDS.position);
    else if (line.kind === "sfx") present.add(CYPAR_MARKER_IDS.sfx);
    else if (line.kind === "amb") present.add(CYPAR_MARKER_IDS.amb);
    else if (line.kind === "bgm") present.add(CYPAR_MARKER_IDS.bgm);
    else if (line.kind === "pause") present.add(CYPAR_MARKER_IDS.pause);
    else if (line.kind === "direction") {
      if (line.text.startsWith("【")) present.add(CYPAR_MARKER_IDS.reaction);
      else present.add(CYPAR_MARKER_IDS.tone);
    } else if (line.kind === "dialogue") {
      if (/（[^）]*）/.test(line.text)) present.add(CYPAR_MARKER_IDS.tone);
      if (/【[^】]*】/.test(line.text)) present.add(CYPAR_MARKER_IDS.reaction);
    }
  }
  const filtered = CYPAR_READER_MARKER_CONFIGS.filter((cfg) => present.has(cfg.id));
  return filtered.length > 0 ? filtered : [...CYPAR_READER_MARKER_CONFIGS];
}

interface CyparScriptViewProps {
  lines: CyparTextLine[];
  hiddenMarkerIds?: string[];
  fontSize?: number;
  lineHeight?: number;
  readingFontFamily?: string;
  className?: string;
}

function isLineHidden(line: CyparTextLine, hidden: ReadonlySet<string>): boolean {
  if (line.kind === "scene") return hidden.has(CYPAR_MARKER_IDS.scene);
  if (line.kind === "position") return hidden.has(CYPAR_MARKER_IDS.position);
  if (line.kind === "sfx") return hidden.has(CYPAR_MARKER_IDS.sfx);
  if (line.kind === "amb") return hidden.has(CYPAR_MARKER_IDS.amb);
  if (line.kind === "bgm") return hidden.has(CYPAR_MARKER_IDS.bgm);
  if (line.kind === "pause") return hidden.has(CYPAR_MARKER_IDS.pause);
  if (line.kind === "direction") {
    return line.text.startsWith("【")
      ? hidden.has(CYPAR_MARKER_IDS.reaction)
      : hidden.has(CYPAR_MARKER_IDS.tone);
  }
  return false;
}

function renderDialogueRuns(text: string, hidden: ReadonlySet<string>): React.ReactNode {
  const parts = text.split(/(（[^）]*）|【[^】]*】)/g);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("（") && part.endsWith("）")) {
      if (hidden.has(CYPAR_MARKER_IDS.tone)) return null;
      return (
        <span key={idx} className="italic text-muted-foreground">
          {part}
        </span>
      );
    }
    if (part.startsWith("【") && part.endsWith("】")) {
      if (hidden.has(CYPAR_MARKER_IDS.reaction)) return null;
      return (
        <span key={idx} className="font-semibold text-rose-700 dark:text-rose-300">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function lineClassName(line: CyparTextLine): string {
  switch (line.kind) {
    case "chapter":
      return "mt-6 mb-2 text-[1.12em] font-bold text-teal-700 dark:text-teal-300";
    case "scene":
      return "font-semibold text-amber-800 dark:text-amber-300";
    case "position":
      return "font-semibold text-teal-700 dark:text-teal-300";
    case "sfx":
      return "text-amber-700 dark:text-amber-300";
    case "amb":
    case "bgm":
      return "italic text-amber-700 dark:text-amber-300";
    case "pause":
      return "italic text-muted-foreground";
    case "direction":
      return line.text.startsWith("【")
        ? "font-semibold text-rose-700 dark:text-rose-300"
        : "italic text-muted-foreground";
    case "blank":
      return "select-none";
    case "dialogue":
    default:
      return "text-foreground";
  }
}

export function CyparScriptView({
  lines,
  hiddenMarkerIds = [],
  fontSize,
  lineHeight,
  readingFontFamily,
  className,
}: CyparScriptViewProps) {
  const hiddenSet = React.useMemo(() => new Set(hiddenMarkerIds), [hiddenMarkerIds]);

  return (
    <article
      data-cypar-view="true"
      className={`script-renderer space-y-1.5 whitespace-pre-wrap break-words${className ? ` ${className}` : ""}`}
      style={{
        fontSize: fontSize ? `${fontSize}px` : undefined,
        lineHeight: lineHeight ?? undefined,
        fontFamily: readingFontFamily || undefined,
      }}
    >
      {lines.map((line, index) => {
        if (isLineHidden(line, hiddenSet)) return null;
        if (line.kind === "blank") {
          return (
            <div
              key={index}
              data-cypar-kind="blank"
              aria-hidden="true"
              className="select-none"
              style={{ height: "1.1em" }}
            />
          );
        }
        return (
          <div key={index} data-cypar-kind={line.kind} className={lineClassName(line)}>
            {line.kind === "dialogue"
              ? renderDialogueRuns(line.text, hiddenSet)
              : line.text}
          </div>
        );
      })}
    </article>
  );
}
