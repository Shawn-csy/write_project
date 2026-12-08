import type { AstNode, MarkerConfig } from "../document/astTypes";
import {
  parsePositionCue,
  positionDirections,
  positionDistances,
  positionHeights,
  type PositionCue,
  type PositionPoint,
} from "../document/positionCue";
import { defaultMarkerConfigs } from "../marker-theme/defaultRules";
import { normalizeMarkerConfigsSchema } from "../marker-theme/normalize";
import { buildFlexiblePattern, parseInline } from "../parser/inlineParser";
import { parseScreenplay } from "../parser/parseScreenplay";
import { splitTitleAndBody } from "../parser/titlePageParser";

export type CyparSemanticTarget =
  | "preserve"
  | "chapter"
  | "scene"
  | "speaker"
  | "dialogue"
  | "pause"
  | "position"
  | "effect"
  | "continuousEffect"
  | "background"
  | "bgm"
  | "performance"
  | "postEffect";

export type CyparLineKind =
  | "chapter"
  | "scene"
  | "position"
  | "sfx"
  | "amb"
  | "bgm"
  | "pause"
  | "direction"
  | "dialogue"
  | "blank";

export interface CyparTextLine {
  kind: CyparLineKind;
  text: string;
}

export interface CyparAstConversionResult {
  lines: CyparTextLine[];
  copyText: string;
  convertedCount: number;
  isAlreadyCypar: boolean;
}

export interface CyparTextConversionResult extends CyparAstConversionResult {
  /** Preserves any OpenScript title page lines so ScriptViewer metadata/title stays intact. */
  previewText: string;
}

const VALID_TARGETS = new Set<CyparSemanticTarget>([
  "preserve", "chapter", "scene", "speaker", "dialogue", "pause",
  "position", "effect", "continuousEffect", "background", "bgm", "performance", "postEffect",
]);

const CHAPTER_HEADING_RE = /^(?:第[零〇一二三四五六七八九十百千兩萬0-9０-９]+章|Track\s+\d+|Part\s+\d+)/i;

const POSITION_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/^(?:中間|正前方)$/, "正面"],
  [/^左邊$/, "左"],
  [/^右邊$/, "右"],
  [/^背後$/, "後"],
];

function readConfiguredTarget(rule: MarkerConfig): CyparSemanticTarget | undefined {
  const pw = rule.productionWord as { target?: unknown } | undefined;
  const target = typeof pw?.target === "string" ? (pw.target as CyparSemanticTarget) : undefined;
  return target && VALID_TARGETS.has(target) ? target : undefined;
}

function formatCyparPoint(point: PositionPoint): string {
  if (!point.height && (point.distance === "ear" || point.distance === "near")) {
    if (point.direction === "left") return "左耳";
    if (point.direction === "right") return "右耳";
  }
  return [
    positionDirections[point.direction],
    point.distance && positionDistances[point.distance],
    point.height && positionHeights[point.height],
  ].filter(Boolean).join("・");
}

function normalizePositionAlias(raw: string): string {
  const trimmed = raw.trim();
  for (const [pattern, replacement] of POSITION_ALIASES) {
    if (pattern.test(trimmed)) return replacement;
  }
  return trimmed;
}

export function formatCyparPosition(rawText: string, cue?: PositionCue | null): string {
  const trimmed = rawText.trim();
  if (!trimmed && !cue) return "";

  const resolvedCue = cue ?? parsePositionCue(trimmed);
  if (resolvedCue) {
    if (resolvedCue.mode === "move") {
      return `→${formatCyparPoint(resolvedCue.to)}`;
    }
    return formatCyparPoint(resolvedCue.point);
  }

  const moveMatch = /^(?:.*?(?:→|->))\s*(.+)$/.exec(trimmed);
  if (moveMatch) {
    const destText = moveMatch[1].trim();
    const destCue = parsePositionCue(destText);
    if (destCue && destCue.mode === "fixed") {
      return `→${formatCyparPoint(destCue.point)}`;
    }
    return `→${normalizePositionAlias(destText)}`;
  }

  return normalizePositionAlias(trimmed);
}

function formatCyparPause(rawText: string): string {
  const normalized = rawText.normalize("NFKC").trim();
  if (!normalized) return "";
  const match = /(\d+(?:\.\d+)?)/.exec(normalized);
  if (match) return `停頓：${match[1]}秒`;
  return `停頓：${rawText.trim()}`;
}

function formatCyparContinuous(prefix: "SE" | "BGM", name: string, role?: AstNode["rangeRole"]): string {
  const cleaned = name.trim();
  if (!cleaned) return "";
  if (role === "end" || role === "pause") {
    const base = cleaned.replace(/[・·]?(?:結束|開始)$/, "").trim();
    return `${prefix}：${base || cleaned}・結束`;
  }
  if (cleaned.endsWith("・開始") || cleaned.endsWith("・結束")) {
    return `${prefix}：${cleaned}`;
  }
  return `${prefix}：${cleaned}・開始`;
}

function resolveSemanticTarget(rule: MarkerConfig | undefined): CyparSemanticTarget | undefined {
  if (!rule) return undefined;
  const configured = readConfiguredTarget(rule);
  if (configured) return configured;

  if (rule.parseAs === "scene_heading") return "chapter";
  if (rule.parseAs === "character") return "speaker";
  if (rule.parseAs === "dialogue") return "dialogue";

  const start = rule.start?.trim() ?? "";
  const startLower = start.toLowerCase();
  const label = String(rule.label ?? "").trim();

  if (rule.id === "cypar-scene" || start === "場景：") return "scene";
  if (rule.id === "cypar-amb" || startLower === "amb：") return "background";
  if (rule.id === "cypar-bgm" || startLower === "bgm：" || rule.v2EventKind === "bgm") return "bgm";
  if (rule.id === "cypar-pause" || start === "停頓：" || startLower === "/p") return "pause";
  if (rule.id === "rule-position" || start === "@" || startLower === "/d" || start === "方位：") return "position";
  if (startLower === "#se" || startLower === "/sfx" || startLower === "se：") return "effect";
  if (startLower === "<t>") return label.includes("場景") ? "scene" : "chapter";
  if (start === "/>" || (start === "/*" && rule.end === "*/")) return "performance";
  if (start === "|" && rule.end === "|") return "postEffect";

  if (rule.v2EventKind === "sfx" || rule.v2TrackId === "sfx") {
    return rule.matchMode === "range" ? "continuousEffect" : "effect";
  }

  // Fallback heuristics by marker label when productionWord.target is not explicitly configured
  if (/停頓|留白/.test(label)) return "pause";
  if (/方位|位置/.test(label)) return "position";
  if (/場景/.test(label)) return "scene";
  if (/章節/.test(label)) return "chapter";
  if (/背景音樂|BGM/i.test(label)) return "bgm";
  if (/環境音|環境聲|背景音|AMB/i.test(label)) return "background";
  if (/聲反|人聲反應/.test(label)) return "postEffect";
  if (/情緒|語氣|演繹|演出|註解/.test(label)) return "performance";
  if (/音效/.test(label)) return rule.matchMode === "range" ? "continuousEffect" : "effect";

  return undefined;
}

function flattenBody(root: AstNode): AstNode[] {
  const body: AstNode[] = [];
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type !== "root" && node.type !== "range") body.push(node);
    if (node.endNode) pending.push(node.endNode);
    for (const child of [...(node.children ?? [])].reverse()) pending.push(child);
    if (node.startNode) pending.push(node.startNode);
  }
  return body.sort((a, b) => (a.lineStart ?? 0) - (b.lineStart ?? 0));
}

function extractLeadingPrefixPayload(text: string, rule: MarkerConfig): string | undefined {
  if (!rule.start) return undefined;
  const match = new RegExp(`^${buildFlexiblePattern(rule.start)}`, "i").exec(text);
  return match ? text.slice(match[0].length).trim() : undefined;
}

export function convertAstToCyparText(
  ast: AstNode | null | undefined,
  markerConfigs: MarkerConfig[] = defaultMarkerConfigs,
): CyparAstConversionResult {
  const configs = normalizeMarkerConfigsSchema(markerConfigs);
  const isAlreadyCypar = configs.some((rule) => rule.readingLayout === "cue-sheet");
  if (!ast) {
    return { lines: [], copyText: "", convertedCount: 0, isAlreadyCypar };
  }

  const rulesById = new Map(configs.map((rule) => [rule.id, rule]));
  const targetsById = new Map<string, CyparSemanticTarget>();
  for (const rule of configs) {
    const target = resolveSemanticTarget(rule);
    if (target) targetsById.set(rule.id, target);
  }

  let chapterIndex = 0;
  let convertedCount = 0;
  const activeRanges = new Map<string, string>();
  const lines: CyparTextLine[] = [];

  const pushLine = (kind: CyparLineKind, text: string) => {
    lines.push({ kind: text ? kind : "blank", text });
  };

  const convertInlineText = (text: string): string => {
    const tokens = parseInline(text, configs, { preserveDelimiters: true });
    return tokens.map((token, index) => {
      const rule = token.id ? rulesById.get(token.id) : undefined;
      const target = token.id ? targetsById.get(token.id) : undefined;
      if (rule?.matchMode === "prefix" && index > 0) return token.raw ?? token.content;
      if (!target || target === "preserve") return token.raw ?? token.content;
      if (target === "performance") {
        convertedCount++;
        return `（${token.content}）`;
      }
      if (target === "postEffect") {
        convertedCount++;
        return `【${token.content}】`;
      }
      return token.raw ?? token.content;
    }).join("");
  };

  const emitTarget = (
    target: CyparSemanticTarget,
    payload: string,
    node: AstNode,
    rule?: MarkerConfig,
  ) => {
    const trimmed = payload.trim();
    switch (target) {
      case "preserve":
        pushLine("dialogue", node.raw ?? node.text ?? "");
        return;
      case "chapter": {
        chapterIndex++;
        convertedCount++;
        const numberedMatch = /^(\d{1,3})[\.．、]\s*(.*)$/.exec(trimmed);
        if (CHAPTER_HEADING_RE.test(trimmed)) {
          pushLine("chapter", trimmed);
        } else if (numberedMatch) {
          const num = Number(numberedMatch[1]);
          const headingTitle = numberedMatch[2].trim();
          pushLine("chapter", headingTitle ? `第${num}章 ${headingTitle}` : `第${num}章`);
        } else {
          pushLine("chapter", trimmed ? `第${chapterIndex}章 ${trimmed}` : `第${chapterIndex}章`);
        }
        return;
      }
      case "scene":
        convertedCount++;
        pushLine("scene", trimmed ? `場景：${trimmed}` : "");
        return;
      case "position": {
        convertedCount++;
        const formatted = formatCyparPosition(trimmed, node.positionCue);
        pushLine("position", formatted ? `方位：${formatted}` : "");
        return;
      }
      case "effect":
        convertedCount++;
        pushLine("sfx", trimmed ? `SE：${trimmed}` : "");
        return;
      case "continuousEffect": {
        convertedCount++;
        const key = rule?.id || node.layerType || node.markerId || "continuousEffect";
        if (node.rangeRole === "end" || node.rangeRole === "pause") {
          const name = trimmed || activeRanges.get(key) || rule?.label || "";
          if (node.rangeRole === "end") activeRanges.delete(key);
          pushLine("sfx", formatCyparContinuous("SE", name, node.rangeRole));
        } else {
          if (trimmed) activeRanges.set(key, trimmed);
          pushLine("sfx", formatCyparContinuous("SE", trimmed || rule?.label || "", "start"));
        }
        return;
      }
      case "background": {
        convertedCount++;
        const key = rule?.id || node.layerType || node.markerId || "background";
        if (node.rangeRole === "end" || node.rangeRole === "pause") {
          activeRanges.delete(key);
          if (trimmed) pushLine("amb", `AMB：${trimmed}`);
          return;
        }
        if (trimmed) activeRanges.set(key, trimmed);
        pushLine("amb", trimmed ? `AMB：${trimmed}` : "");
        return;
      }
      case "bgm": {
        convertedCount++;
        const key = rule?.id || node.layerType || node.markerId || "bgm";
        if (rule?.matchMode === "range" || node.rangeRole) {
          if (node.rangeRole === "end" || node.rangeRole === "pause") {
            const name = trimmed || activeRanges.get(key) || rule?.label || "";
            if (node.rangeRole === "end") activeRanges.delete(key);
            pushLine("bgm", formatCyparContinuous("BGM", name, node.rangeRole));
          } else {
            if (trimmed) activeRanges.set(key, trimmed);
            pushLine("bgm", formatCyparContinuous("BGM", trimmed || rule?.label || "", "start"));
          }
          return;
        }
        pushLine("bgm", trimmed ? `BGM：${trimmed}` : "");
        return;
      }
      case "pause":
        convertedCount++;
        pushLine("pause", formatCyparPause(trimmed));
        return;
      case "performance":
        convertedCount++;
        pushLine("direction", trimmed ? `（${trimmed}）` : "");
        return;
      case "postEffect":
        convertedCount++;
        pushLine("direction", trimmed ? `【${trimmed}】` : "");
        return;
      case "speaker":
        pushLine("dialogue", trimmed || rule?.label || node.raw || "");
        return;
      case "dialogue":
        pushLine("dialogue", convertInlineText(payload));
        return;
    }
  };

  let prevLineEnd: number | undefined;
  for (const node of flattenBody(ast)) {
    const nodeStart = node.lineStart;
    if (prevLineEnd !== undefined && nodeStart !== undefined && nodeStart > prevLineEnd + 1) {
      const gap = Math.min(nodeStart - prevLineEnd - 1, 3);
      for (let i = 0; i < gap; i++) {
        pushLine("blank", "");
      }
    }
    if (node.lineEnd !== undefined || nodeStart !== undefined) {
      prevLineEnd = node.lineEnd ?? nodeStart;
    }

    if (node.type === "blank") {
      pushLine("blank", "");
      continue;
    }

    const blockId = node.markerId || node.layerType;
    const blockRule = blockId ? rulesById.get(blockId) : undefined;
    const blockTarget = blockId ? targetsById.get(blockId) : undefined;

    if (blockTarget) {
      const rawNodeText = node.text ?? "";
      const payload =
        blockRule?.matchMode === "prefix" && blockRule.start
          ? (extractLeadingPrefixPayload(rawNodeText, blockRule) ?? rawNodeText)
          : rawNodeText;
      emitTarget(blockTarget, payload, node, blockRule);
      continue;
    }

    if (node.positionCue) {
      emitTarget("position", node.text ?? "", node, blockRule);
      continue;
    }

    if (node.type === "scene_heading") {
      const rawHeading = node.text ?? "";
      const headingRule = blockRule ?? configs.find((rule) => rule.parseAs === "scene_heading" && rule.matchMode === "prefix" && rule.start);
      const strippedHeading =
        headingRule?.matchMode === "prefix" && headingRule.start
          ? (extractLeadingPrefixPayload(rawHeading, headingRule) ?? rawHeading)
          : rawHeading;
      emitTarget("chapter", strippedHeading, node, headingRule);
      continue;
    }

    const rawText = node.text ?? node.raw ?? "";
    if (node.type === "action") {
      const spans = parseInline(rawText, configs, { preserveDelimiters: true });
      const firstRule = spans[0]?.id ? rulesById.get(spans[0].id) : undefined;
      const firstTarget = firstRule ? targetsById.get(firstRule.id) : undefined;

      if (spans.length === 1 && firstRule && firstTarget && firstTarget !== "preserve") {
        emitTarget(firstTarget, spans[0].content, node, firstRule);
        continue;
      }

      if (firstRule?.matchMode === "prefix" && firstTarget && firstTarget !== "preserve" && firstTarget !== "dialogue") {
        const payload = extractLeadingPrefixPayload(rawText, firstRule);
        if (payload !== undefined) {
          emitTarget(firstTarget, payload, node, firstRule);
          continue;
        }
      }

      // Direct prefix fallback (e.g. inline prefix markers without space like /p1 or /d中距離)
      const directPrefixRule = configs.find((rule) => {
        if (rule.matchMode !== "prefix" || !rule.start) return false;
        const target = targetsById.get(rule.id);
        if (!target || target === "preserve" || target === "dialogue") return false;
        return extractLeadingPrefixPayload(rawText.trimStart(), rule) !== undefined;
      });
      if (directPrefixRule) {
        const target = targetsById.get(directPrefixRule.id)!;
        const payload = extractLeadingPrefixPayload(rawText.trimStart(), directPrefixRule)!;
        emitTarget(target, payload, node, directPrefixRule);
        continue;
      }
    }

    pushLine("dialogue", convertInlineText(rawText));
  }

  return {
    lines,
    copyText: lines.map((line) => line.text).join("\n"),
    convertedCount,
    isAlreadyCypar,
  };
}

export function convertScriptToCyparText(
  source: string,
  markerConfigs: MarkerConfig[] = defaultMarkerConfigs,
): CyparTextConversionResult {
  const configs = normalizeMarkerConfigsSchema(markerConfigs);
  const isAlreadyCypar = configs.some((rule) => rule.readingLayout === "cue-sheet");
  const normalized = source.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) {
    return { previewText: "", copyText: "", lines: [], convertedCount: 0, isAlreadyCypar };
  }

  const { titleLines } = splitTitleAndBody(normalized);
  const { ast } = parseScreenplay(normalized.replace(/\n$/, ""), configs);
  const result = convertAstToCyparText(ast, configs);
  const titleHeader = titleLines.length ? `${titleLines.join("\n")}\n\n` : "";

  return {
    ...result,
    previewText: `${titleHeader}${result.copyText}`,
  };
}
