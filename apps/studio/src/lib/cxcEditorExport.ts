import { toRenderBlocks } from "@write/script-engine";
import type { InlineRun, LayerBlock, RangeBlock, RenderBlock } from "@write/script-engine";
import { parseScreenplay } from "./screenplayAST";
import type { MarkerConfig } from "../types/script";

export interface CxcInlineStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

export interface CxcEditorExportOptions {
  preserveBlankLines?: boolean;
}

export interface CxcEditorExport {
  html: string;
  plainText: string;
  paragraphCount: number;
}

type CxcAlign = "center" | "right" | "justify";

interface StyledRun extends CxcInlineStyle {
  text: string;
}

interface EmittedBlock {
  kind: "paragraph" | "blockquote" | "hr" | "blank";
  align?: CxcAlign;
  html: string;
  plainText: string;
}

const HR_ONLY_TEXT = /^[-*_─—=~・\s]*$/;

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const extractInlineStyle = (style?: Record<string, unknown>): CxcInlineStyle => {
  const src = style || {};
  const fontWeight = String(src["fontWeight"] ?? src["font-weight"] ?? "").trim().toLowerCase();
  const fontStyle = String(src["fontStyle"] ?? src["font-style"] ?? "").trim().toLowerCase();
  const textDecoration = String(
    src["textDecoration"] ?? src["text-decoration"] ?? src["text-decoration-line"] ?? ""
  )
    .trim()
    .toLowerCase();

  return {
    bold: fontWeight === "bold" || Number(fontWeight) >= 600,
    italic: fontStyle === "italic",
    underline: textDecoration.includes("underline"),
    strike: textDecoration.includes("line-through"),
  };
};

const mergeInlineStyle = (base: CxcInlineStyle, override: CxcInlineStyle): CxcInlineStyle => ({
  bold: base.bold || override.bold,
  italic: base.italic || override.italic,
  underline: base.underline || override.underline,
  strike: base.strike || override.strike,
});

const extractAlign = (style?: Record<string, unknown>): CxcAlign | undefined => {
  const raw = String(style?.["textAlign"] ?? style?.["text-align"] ?? "").trim().toLowerCase();
  if (raw === "center" || raw === "right" || raw === "justify") return raw;
  return undefined;
};

const hasBorderLeft = (style?: Record<string, unknown>): boolean => {
  const raw = String(style?.["borderLeft"] ?? style?.["border-left"] ?? "").trim().toLowerCase();
  return Boolean(raw && raw !== "none" && raw !== "0" && raw !== "0px");
};

const hasHorizontalBorder = (style?: Record<string, unknown>): boolean => {
  const bottom = String(style?.["borderBottom"] ?? style?.["border-bottom"] ?? "").trim().toLowerCase();
  const top = String(style?.["borderTop"] ?? style?.["border-top"] ?? "").trim().toLowerCase();
  const isBorder = (v: string) => Boolean(v && v !== "none" && v !== "0" && v !== "0px");
  return isBorder(bottom) || isBorder(top);
};

const mergeConsecutiveRuns = (runs: StyledRun[]): StyledRun[] => {
  const merged: StyledRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.bold === run.bold &&
      prev.italic === run.italic &&
      prev.underline === run.underline &&
      prev.strike === run.strike
    ) {
      prev.text += run.text;
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
};

const renderStyledRunsHtml = (runs: StyledRun[]): string =>
  mergeConsecutiveRuns(runs)
    .map((run) => {
      let out = escapeHtml(run.text);
      if (run.strike) out = `<s>${out}</s>`;
      if (run.underline) out = `<u>${out}</u>`;
      if (run.italic) out = `<em>${out}</em>`;
      if (run.bold) out = `<strong>${out}</strong>`;
      return out;
    })
    .join("");

const inlineRunsToStyled = (runs: InlineRun[], baseStyle: CxcInlineStyle): StyledRun[] =>
  runs.map((run) => ({
    text: run.text,
    ...mergeInlineStyle(baseStyle, extractInlineStyle(run.style as Record<string, unknown> | undefined)),
  }));

const wrapParagraph = (innerHtml: string, align?: CxcAlign): string => {
  const alignAttr = align ? ` style="text-align: ${align};"` : "";
  return `<p${alignAttr}>${innerHtml || "<br>"}</p>`;
};

const renderBlocksToEmitted = (
  blocks: RenderBlock[],
  inBlockquote = false,
  inheritedStyle: CxcInlineStyle = { bold: false, italic: false, underline: false, strike: false }
): EmittedBlock[] => {
  const out: EmittedBlock[] = [];

  for (const block of blocks) {
    const styleObj = (block.style as Record<string, unknown> | undefined) || {};
    const baseStyle = mergeInlineStyle(inheritedStyle, extractInlineStyle(styleObj));
    const align = extractAlign(styleObj);
    const blockquote = inBlockquote || hasBorderLeft(styleObj);

    switch (block.kind) {
      case "scene_heading": {
        const runs: StyledRun[] = [{ text: block.text, ...mergeInlineStyle(baseStyle, { bold: true, italic: false, underline: false, strike: false }) }];
        const inner = renderStyledRunsHtml(runs);
        out.push({
          kind: blockquote ? "blockquote" : "paragraph",
          align,
          html: wrapParagraph(inner, align),
          plainText: block.text,
        });
        break;
      }

      case "character": {
        const runs: StyledRun[] = [{ text: block.text, ...mergeInlineStyle(baseStyle, { bold: true, italic: false, underline: false, strike: false }) }];
        const inner = renderStyledRunsHtml(runs);
        out.push({
          kind: blockquote ? "blockquote" : "paragraph",
          align,
          html: wrapParagraph(inner, align),
          plainText: block.text,
        });
        break;
      }

      case "dialogue":
      case "action":
      case "parenthetical":
      case "transition":
      case "centered": {
        const resolvedAlign = block.kind === "centered" ? align ?? "center" : align;
        for (const lineRuns of block.lines) {
          const styledRuns = inlineRunsToStyled(lineRuns, baseStyle);
          const plain = styledRuns.map((r) => r.text).join("");
          const inner = renderStyledRunsHtml(styledRuns);
          out.push({
            kind: blockquote ? "blockquote" : "paragraph",
            align: resolvedAlign,
            html: wrapParagraph(inner, resolvedAlign),
            plainText: plain,
          });
        }
        break;
      }

      case "blank": {
        out.push({
          kind: "blank",
          html: "<p><br></p>",
          plainText: "",
        });
        break;
      }

      case "layer": {
        const lb = block as LayerBlock;
        const styledRuns = inlineRunsToStyled(lb.labelRuns, baseStyle);
        const plain = styledRuns.map((r) => r.text).join("");
        if (hasHorizontalBorder(styleObj) && HR_ONLY_TEXT.test(plain)) {
          out.push({
            kind: "hr",
            html: "<hr>",
            plainText: "---",
          });
        } else if (styledRuns.length > 0) {
          const inner = renderStyledRunsHtml(styledRuns);
          out.push({
            kind: blockquote ? "blockquote" : "paragraph",
            align,
            html: wrapParagraph(inner, align),
            plainText: plain,
          });
        }
        if (lb.children && lb.children.length > 0) {
          out.push(...renderBlocksToEmitted(lb.children, blockquote, baseStyle));
        }
        break;
      }

      case "range": {
        const rb = block as RangeBlock;
        if (rb.startBlock) {
          out.push(...renderBlocksToEmitted([rb.startBlock], blockquote, baseStyle));
        }
        out.push(...renderBlocksToEmitted(rb.children, blockquote, baseStyle));
        if (rb.endBlock) {
          out.push(...renderBlocksToEmitted([rb.endBlock], blockquote, baseStyle));
        }
        break;
      }

      case "unknown": {
        if (block.text) {
          const runs: StyledRun[] = [{ text: block.text, ...baseStyle }];
          out.push({
            kind: blockquote ? "blockquote" : "paragraph",
            align,
            html: wrapParagraph(renderStyledRunsHtml(runs), align),
            plainText: block.text,
          });
        }
        break;
      }
    }
  }

  return out;
};

export function buildCxcEditorExport(
  content: string,
  markerConfigs: MarkerConfig[] = [],
  options: CxcEditorExportOptions = {}
): CxcEditorExport {
  const preserveBlankLines = options.preserveBlankLines ?? true;
  const safeMarkerConfigs = Array.isArray(markerConfigs) ? markerConfigs : [];
  const { ast } = parseScreenplay(content || "", safeMarkerConfigs);
  const renderBlocks = toRenderBlocks(ast, safeMarkerConfigs);
  const emitted = renderBlocksToEmitted(renderBlocks).filter(
    (item) => preserveBlankLines || item.kind !== "blank"
  );

  const htmlParts: string[] = [];
  const plainParts: string[] = [];
  let paragraphCount = 0;

  let i = 0;
  while (i < emitted.length) {
    const item = emitted[i];
    if (item.kind === "blockquote") {
      const innerHtml: string[] = [];
      const innerPlain: string[] = [];
      while (i < emitted.length && emitted[i].kind === "blockquote") {
        innerHtml.push(emitted[i].html);
        innerPlain.push(emitted[i].plainText);
        paragraphCount += 1;
        i += 1;
      }
      htmlParts.push(`<blockquote>${innerHtml.join("")}</blockquote>`);
      plainParts.push(innerPlain.join("\n"));
      continue;
    }

    htmlParts.push(item.html);
    plainParts.push(item.plainText);
    if (item.kind === "paragraph") paragraphCount += 1;
    i += 1;
  }

  return {
    html: htmlParts.join("\n"),
    plainText: plainParts.join("\n"),
    paragraphCount,
  };
}

export async function copyCxcExportToClipboard(exported: CxcEditorExport): Promise<void> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    const htmlBlob = new Blob([exported.html], { type: "text/html" });
    const plainBlob = new Blob([exported.plainText], { type: "text/plain" });
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": htmlBlob,
        "text/plain": plainBlob,
      }),
    ]);
    return;
  }

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const container = document.createElement("div");
    container.setAttribute("contenteditable", "true");
    container.style.position = "fixed";
    container.style.left = "-99999px";
    container.style.top = "0";
    container.style.opacity = "0";
    container.innerHTML = exported.html;
    document.body.appendChild(container);
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(container);
      selection?.removeAllRanges();
      selection?.addRange(range);
      const copied = typeof document.execCommand === "function" && document.execCommand("copy");
      selection?.removeAllRanges();
      if (copied) return;
    } finally {
      document.body.removeChild(container);
    }
  }

  // The dialog promises rich text. Leave the preview available for manual
  // copying instead of silently overwriting the clipboard with plain text.
  throw new Error("Rich clipboard unavailable");
}
