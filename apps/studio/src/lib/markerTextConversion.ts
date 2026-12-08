import {
  normalizeMarkerConfigsSchema,
  parseInline,
  parseScreenplay,
  splitTitleAndBody,
  type AstNode,
  type MarkerConfig,
} from "@write/script-engine";
import { readProductionWordRule } from "./productionScriptExport";

type RangeRole = NonNullable<AstNode["rangeRole"]>;

interface MarkerSpan {
  rule: MarkerConfig;
  role?: RangeRole;
  raw: string;
  payload?: string;
  inline?: TextPart[];
}

interface UsedMarker {
  rule: MarkerConfig;
  roles: Set<RangeRole>;
  midline: boolean;
  hasSuffix: boolean;
}

type TextPart = string | MarkerSpan;
export type MarkerTextMapping = ReadonlyMap<string, { target: MarkerConfig; template?: string }>;

function compileRegex(rule: MarkerConfig) {
  const raw = rule.regex?.trim();
  if (!raw) return undefined;
  const literal = /^\/([\s\S]*)\/([a-z]*)$/i.exec(raw);
  try {
    return literal ? new RegExp(literal[1], literal[2].replace(/[gy]/g, "")) : new RegExp(raw);
  } catch {
    return undefined;
  }
}

export function textConversionRules(configs: unknown) {
  return normalizeMarkerConfigsSchema(configs).filter((rule) => rule.id && (
    (rule.matchMode === "regex" && rule.regex) ||
    (rule.matchMode === "prefix" && rule.start) ||
    (rule.matchMode === "enclosure" && rule.start && rule.end) ||
    (rule.matchMode === "range" && rule.start && rule.end)
  ));
}

function markerStart(rule: MarkerConfig, role?: RangeRole) {
  if (rule.matchMode === "range" && role === "end") return rule.end ?? "";
  if (rule.matchMode === "range" && role === "pause") return rule.pause ?? "";
  return rule.start ?? "";
}

function markerPayload(raw: string, rule: MarkerConfig, role?: RangeRole) {
  if (rule.matchMode === "regex") {
    const pattern = compileRegex(rule);
    const match = pattern?.exec(raw);
    // A single capture provides a payload without dropping other captured fields.
    if (match?.[0] !== raw) return undefined;
    if (match.length === 2) return match[1];
    const literal = raw.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const fixedPattern = pattern?.source.replace(/^\^|\$$/g, "");
    return fixedPattern === literal ? "" : undefined;
  }
  const start = markerStart(rule, role);
  const end = rule.matchMode === "enclosure" ? rule.end ?? "" : "";
  return raw.slice(start.length, raw.length - end.length);
}

export function prepareMarkerText(source: string, configs: unknown) {
  const rules = textConversionRules(configs);
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));
  const lines = source.split(/(\r\n|\n|\r)/);
  const normalized = lines.filter((_, i) => i % 2 === 0).join("\n");
  const { bodyStartLine } = splitTitleAndBody(normalized);
  const { ast } = parseScreenplay(normalized, configs);
  const blockMarkers = new Map<number, AstNode>();
  const nodes = [ast];
  while (nodes.length) {
    const node = nodes.pop()!;
    if (node.lineStart && (node.markerId || node.layerType)) blockMarkers.set(node.lineStart, node);
    if (node.startNode) nodes.push(node.startNode);
    if (node.endNode) nodes.push(node.endNode);
    node.children?.forEach((child) => nodes.push(child));
  }

  const markers = new Map<string, UsedMarker>();
  const parts: TextPart[] = [];
  const makeMarker = (rule: MarkerConfig, raw: string, midline: boolean, hasSuffix: boolean, role?: RangeRole): MarkerSpan => {
    let used = markers.get(rule.id);
    if (!used) {
      used = { rule, roles: new Set(), midline: false, hasSuffix: false };
      markers.set(rule.id, used);
    }
    if (role) used.roles.add(role);
    used.midline ||= midline;
    used.hasSuffix ||= hasSuffix;
    return { rule, role, raw, payload: markerPayload(raw, rule, role) };
  };
  const inlineParts = (line: string, hasPreviousText = false) => {
    let offset = 0;
    return parseInline(line, rules, { preserveDelimiters: true }).map((token): TextPart => {
      const raw = token.raw ?? token.content;
      const rule = token.id ? rulesById.get(token.id) : undefined;
      // Protect prefix-like text in the middle of a word or a URL.
      const marker = rule && (rule.matchMode !== "prefix" || offset === 0 || /\s/u.test(line[offset - 1]))
        ? makeMarker(rule, raw, hasPreviousText, Boolean(line.slice(offset + raw.length).trim()))
        : raw;
      offset += raw.length;
      hasPreviousText ||= Boolean(raw.trim());
      return marker;
    });
  };

  lines.forEach((line, index) => {
    const lineNumber = index / 2 + 1;
    if (index % 2 !== 0 || lineNumber < bodyStartLine || !line.trim()) {
      parts.push(line);
      return;
    }
    const block = blockMarkers.get(lineNumber);
    if (block) {
      const rule = rulesById.get(block.markerId ?? block.layerType ?? "");
      if (!rule) {
        parts.push(line);
        return;
      }
      const start = line.length - line.trimStart().length;
      const trimmed = line.trim();
      const match = rule.matchMode === "regex" ? compileRegex(rule)?.exec(trimmed) : undefined;
      const offset = match?.index ?? 0;
      const raw = match?.[0] ?? trimmed;
      parts.push(line.slice(0, start + offset));
      const suffix = line.slice(start + offset + raw.length);
      const marker = makeMarker(rule, raw, offset > 0, Boolean(suffix.trim()), block.rangeRole);
      if (rule.matchMode !== "regex" && marker.payload && block.inline?.some((token) => token.id)) {
        marker.inline = inlineParts(marker.payload, true);
      }
      parts.push(marker);
      parts.push(suffix);
      return;
    }

    inlineParts(line).forEach((part) => parts.push(part));
  });
  return { parts, markers: [...markers.values()] };
}

export function canMapTextMarker(source: UsedMarker, target: MarkerConfig) {
  if (source.rule.matchMode === "range" || target.matchMode === "range") {
    return source.rule.matchMode === "range" && target.matchMode === "range" &&
      [...source.roles].every((role) => Boolean(markerStart(target, role)));
  }
  return (!target.isBlock || (!source.midline && !source.hasSuffix)) &&
    (target.matchMode !== "prefix" || source.rule.matchMode === "prefix" || !source.hasSuffix);
}

function semanticKind(rule: MarkerConfig) {
  const configured = readProductionWordRule(rule).target;
  if (configured && configured !== "auto" && configured !== "preserve") {
    return configured === "chapter" ? "scene_heading" : configured;
  }
  const start = rule.start?.toLowerCase();
  if (["<t>", "#h"].includes(start ?? "")) return "scene_heading";
  if (["@", "/d"].includes(start ?? "")) return "position";
  if (["#se", "/sfx"].includes(start ?? "")) return "effect";
  if (rule.parseAs) return rule.parseAs;
  if (rule.v2EventKind === "bgm") return "bgm";
  if (rule.v2EventKind === "sfx") return rule.matchMode === "range" ? "continuousEffect" : "effect";
  return undefined;
}

export function suggestTextMarker(source: UsedMarker, targets: MarkerConfig[]) {
  const compatible = targets.filter((target) => canMapTextMarker(source, target) && (target.matchMode !== "regex" || typeof target.textConversionTemplate === "string"));
  const kind = semanticKind(source.rule);
  return compatible.find((target) => target.id === source.rule.id) ??
    compatible.find((target) => source.rule.start && target.matchMode === source.rule.matchMode &&
      target.start === source.rule.start && target.end === source.rule.end && target.pause === source.rule.pause) ??
    (kind ? uniqueMatch(compatible.filter((target) => semanticKind(target) === kind)) : undefined);
}

function uniqueMatch(matches: MarkerConfig[]) {
  return matches.length === 1 ? matches[0] : undefined;
}

function convertSpan(part: MarkerSpan, target: MarkerConfig, payload: string, occurrence: number, template?: string) {
  if (target.matchMode === "regex") {
    const pattern = compileRegex(target);
    const value = payload.trim();
    if (!template && pattern?.exec(value)?.[0] === value) return value;
    const outputTemplate = template ?? (typeof target.textConversionTemplate === "string" ? target.textConversionTemplate : undefined);
    if (!outputTemplate) return undefined;
    const output = outputTemplate.replace(/\{\{index\}\}/g, String(occurrence)).replace(/\{\{content\}\}/g, () => value).trimEnd();
    const match = pattern?.exec(output);
    if (match?.[0] !== output || (payload.trim() && !outputTemplate.includes("{{content}}"))) return undefined;
    const trailing = payload.trim() ? /\s*$/u.exec(payload)?.[0] ?? "" : "";
    return output + trailing;
  }
  const start = markerStart(target, part.role);
  const end = target.matchMode === "enclosure" ? target.end ?? "" : "";
  if (end && payload.normalize("NFKC").toLowerCase().includes(end.normalize("NFKC").toLowerCase())) return undefined;
  const gap = !end && /[\p{L}\p{N}]$/u.test(start) && /^\S/u.test(payload) &&
    start !== markerStart(part.rule, part.role) ? " " : "";
  if (part.rule.matchMode === "prefix" && end && payload.trim()) {
    const trailing = /\s*$/u.exec(payload)?.[0] ?? "";
    return start + payload.trimEnd() + end + trailing;
  }
  return start + gap + payload + end;
}

export function convertMarkerText(parts: TextPart[], mapping: MarkerTextMapping) {
  let preserved = 0;
  const occurrences = new Map<string, number>();
  const convertPart = (part: TextPart): string => {
    if (typeof part === "string") return part;
    const choice = mapping.get(part.rule.id);
    const payload = part.inline?.map(convertPart).join("") ?? part.payload;
    const occurrence = choice ? (occurrences.get(choice.target.id) ?? 0) + 1 : 0;
    if (choice) occurrences.set(choice.target.id, occurrence);
    const output = choice && payload !== undefined ? convertSpan(part, choice.target, payload, occurrence, choice.template) : undefined;
    if (output !== undefined) return output;
    preserved++;
    if (!part.inline) return part.raw;
    const start = markerStart(part.rule, part.role).length;
    return part.raw.slice(0, start) + payload + part.raw.slice(start + (part.payload?.length ?? 0));
  };
  return { text: parts.map(convertPart).join(""), preserved };
}
