import React, { forwardRef, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { downloadText } from "@write/browser-download";
import ScriptSurface from "./ScriptSurface";
import { useReaderPreferences } from "../../hooks/useReaderPreferences";
import { useSettings } from "../../contexts/SettingsContext";
import { useI18n } from "../../contexts/I18nContext";
import { CYPAR_MARKER_THEME } from "../../constants/builtInMarkerThemes";
import { convertScriptToCyparText } from "../../lib/cyparTextConverter";
import type { MarkerConfig } from "../../types/script";

type PreviewViewMode = "original" | "cypar";

interface PreviewPanelProps {
  show: boolean;
  readOnly: boolean;
  content: string;
  title?: string;
  type?: string;
  theme?: string;
  fontSize?: number;
  bodyFontSize?: number;
  dialogueFontSize?: number;
  lineHeight?: number;
  accentColor?: string;
  markerConfigs?: MarkerConfig[];
  onTitleHtml?: (html: string) => void;
  onHasTitle?: (has: boolean) => void;
  onTitleNote?: (note: string) => void;
  onTitleSummary?: (summary: string) => void;
  onTitleName?: (name: string) => void;
  onRawHtml?: (html: string) => void;
  onProcessedHtml?: (html: string) => void;
  initialSceneId?: string | null;
  onScenes?: (scenes: Array<{ id?: string; [key: string]: unknown }>) => void;
  onRequestEdit?: () => void;
  hiddenMarkerIds?: string[];
  onContentClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  outerClassName?: string;
  scrollClassName?: string;
}

function safeTxtFilename(title?: string): string {
  const cleaned = String(title || "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim();
  return `${cleaned || "script"}_CYPAR.txt`;
}

export const PreviewPanel = forwardRef(function PreviewPanel({
  show,
  readOnly,
  content,
  title,
  type,
  theme,
  fontSize,
  bodyFontSize,
  dialogueFontSize,
  lineHeight,
  accentColor,
  markerConfigs,
  onTitleHtml,
  onHasTitle,
  onTitleNote,
  onTitleSummary,
  onTitleName,
  onRawHtml,
  onProcessedHtml,
  initialSceneId,
  onScenes,
  onRequestEdit,
  hiddenMarkerIds,
  onContentClick,
  outerClassName,
  scrollClassName
}: PreviewPanelProps, ref: React.ForwardedRef<HTMLDivElement>) {
  const { t } = useI18n();
  const { presentationLayoutConfig } = useSettings();
  const [viewMode, setViewMode] = useState<PreviewViewMode>("original");
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
  }, []);

  const preferenceOverrides = useMemo(
    () => ({
      typography: {
        bodyFontSize: bodyFontSize ?? fontSize,
        dialogueFontSize,
        lineHeight,
      },
    }),
    [bodyFontSize, fontSize, dialogueFontSize, lineHeight]
  );
  const readerPreferences = useReaderPreferences(preferenceOverrides);

  const cyparConverted = useMemo(() => {
    if (viewMode !== "cypar") return null;
    return convertScriptToCyparText(content, markerConfigs);
  }, [viewMode, content, markerConfigs]);

  const activeText = viewMode === "cypar" && cyparConverted ? cyparConverted.previewText : content;
  const activeMarkerConfigs = viewMode === "cypar" ? CYPAR_MARKER_THEME.configs : markerConfigs;

  const viewerProps = useMemo(
    () => ({
      type,
      onTitle: onTitleHtml,
      onHasTitle,
      onTitleNote,
      onSummary: onTitleSummary,
      onTitleName: viewMode === "cypar" ? undefined : onTitleName,
      onRawHtml,
      onProcessedHtml,
      scrollToScene: initialSceneId,
      onScenes,
      displayPreferences: readerPreferences,
      usePresentationRenderer: viewMode === "cypar" ? false : readerPreferences.presentation.enabled,
      presentationLayoutConfig,
      theme,
      accentColor,
      markerConfigs: activeMarkerConfigs,
      hiddenMarkerIds: viewMode === "cypar" ? [] : (hiddenMarkerIds || []),
    }),
    [
      type, onTitleHtml, onHasTitle, onTitleNote, onTitleSummary, onTitleName,
      onRawHtml, onProcessedHtml, initialSceneId, onScenes, readerPreferences,
      presentationLayoutConfig, theme, accentColor, activeMarkerConfigs, hiddenMarkerIds, viewMode,
    ]
  );

  const handleCopyCypar = async () => {
    const textToCopy = cyparConverted?.copyText ?? "";
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleDownloadCypar = () => {
    const textToDownload = cyparConverted?.copyText ?? "";
    if (!textToDownload) return;
    downloadText(textToDownload, safeTxtFilename(title), "text/plain;charset=utf-8");
  };

  if (!show && !readOnly) return null;

  const containerClassName =
    outerClassName || `${readOnly ? "w-full" : "w-full sm:w-1/2"} h-full overflow-hidden bg-background flex flex-col`;

  return (
    <div className={containerClassName}>
      {Boolean(content.trim()) && (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1 text-xs text-muted-foreground"
          role="toolbar"
          aria-label={t("previewPanel.viewModeLabel")}
        >
          <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === "original"}
              onClick={() => setViewMode("original")}
              className={`rounded px-2 py-0.5 text-xs transition-colors ${
                viewMode === "original"
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("previewPanel.viewModeOriginal")}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "cypar"}
              onClick={() => setViewMode("cypar")}
              className={`rounded px-2 py-0.5 text-xs transition-colors ${
                viewMode === "cypar"
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("previewPanel.viewModeCypar")}
            </button>
          </div>
          {viewMode === "cypar" && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleCopyCypar}
                className="inline-flex items-center gap-1 rounded px-1.5 py-1 hover:bg-muted hover:text-foreground"
              >
                {copied ? <Check className="size-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                <span>{copied ? t("previewPanel.copiedCypar") : t("previewPanel.copyCypar")}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadCypar}
                className="inline-flex items-center gap-1 rounded px-1.5 py-1 hover:bg-muted hover:text-foreground"
              >
                <Download className="size-3.5" aria-hidden="true" />
                <span>{t("previewPanel.downloadCyparTxt")}</span>
              </button>
            </div>
          )}
        </div>
      )}
      <ScriptSurface
        show={show}
        readOnly={readOnly}
        outerClassName="min-h-0 flex-1 overflow-hidden bg-background flex flex-col"
        scrollClassName={scrollClassName || "h-full overflow-y-auto px-4 py-8"}
        contentClassName=""
        scrollRef={ref}
        onDoubleClick={() => {
          if (readOnly && onRequestEdit) onRequestEdit();
        }}
        onContentClick={viewMode === "cypar" ? undefined : onContentClick}
        text={activeText}
        emptyMessage={
          readOnly
            ? t("previewPanel.emptyReadOnly")
            : t("previewPanel.emptyEditable")
        }
        viewerProps={viewerProps}
      />
    </div>
  );
});
