"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, Copy, Download } from "lucide-react";
import { downloadText } from "@write/browser-download";
import type { PublicScript } from "@/lib/types";
import { convertAstToCyparText, type AstNode, type TocEntry, type MarkerConfig } from "@write/script-engine";
import {
  useReaderState,
  createLocalStorageReaderStorage,
  resolveReaderFontFamily,
  type ReaderTheme,
} from "@write/script-reader-ui";
import { PublicReaderShell } from "@write/public-ui";
import { ScriptContentRenderer } from "./ScriptContentRenderer";
import { CyparScriptView, getActiveCyparMarkerConfigs } from "./CyparScriptView";
import { ReaderToolbar } from "./ReaderToolbar";
import { usePublicReaderActions } from "./usePublicReaderActions";
import { useSeriesChapterNav } from "./useSeriesChapterNav";
import { useSeriesProgress } from "./useSeriesProgress";
import { SeriesChapterNavigation } from "./SeriesChapterNavigation";
import { ReadWorkHeader } from "./ReadWorkHeader";
import { buildReadWorkHeaderModel } from "@/lib/readWorkHeaderModel";
import { usePublicExport } from "./usePublicExport";
import { usePublicReaderShare } from "./usePublicReaderShare";
import { createAppearanceReaderStorage } from "@/lib/createAppearanceReaderStorage";
import { usePublicAppearance } from "@/components/PublicAppearanceContext";
import { decodeCrawlSafePayload } from "@/lib/crawl-safe-payload";

interface Props {
  scriptId: string;
  initialScript: PublicScript;
  scriptAst: AstNode;
  markerConfigs: MarkerConfig[];
  toc: TocEntry[];
}

export function ScriptReaderClient({
  scriptId,
  initialScript: encodedInitialScript,
  scriptAst: encodedScriptAst,
  markerConfigs: encodedMarkerConfigs,
  toc: encodedToc,
}: Props) {
  const initialScript = useMemo(
    () => decodeCrawlSafePayload(encodedInitialScript),
    [encodedInitialScript],
  );
  const scriptAst = useMemo(
    () => decodeCrawlSafePayload(encodedScriptAst),
    [encodedScriptAst],
  );
  const markerConfigs = useMemo(
    () => decodeCrawlSafePayload(encodedMarkerConfigs),
    [encodedMarkerConfigs],
  );
  const toc = useMemo(
    () => decodeCrawlSafePayload(encodedToc),
    [encodedToc],
  );

  const actions = usePublicReaderActions(
    scriptId,
    initialScript.views ?? 0,
    initialScript.likes ?? 0,
  );

  const storage = useMemo(
    () => createLocalStorageReaderStorage(`public-reader:${scriptId}`),
    [scriptId]
  );

  const globalStorage = useMemo(
    () => createLocalStorageReaderStorage("public-reader"),
    []
  );

  const appearanceStorage = useMemo(
    () => createAppearanceReaderStorage(globalStorage),
    [globalStorage]
  );

  const readerState = useReaderState({
    markerConfigs,
    toc,
    storage,
    preferencesStorage: appearanceStorage,
  });

  // Typography + theme from PublicAppearanceContext — reactive when appearance menu changes.
  // ThemeProvider is the sole document.documentElement theme writer; reader does not touch it.
  const { prefs: appearancePrefs, setTheme: setAppearanceTheme } = usePublicAppearance();
  const fontSize = appearancePrefs.readerFontSize;
  const lineHeight = appearancePrefs.readerLineHeight;
  const readingFontFamily = resolveReaderFontFamily(appearancePrefs.readerFontFamily);

  // Patch readerState.preferences so the ReaderPreferencesPanel theme buttons
  // wire to PublicAppearanceContext (which drives ThemeProvider) instead of
  // local useReaderState state that has no path to document.documentElement.
  const patchedPreferences = useMemo(() => ({
    ...readerState.preferences,
    preferences: {
      ...readerState.preferences.preferences,
      theme: appearancePrefs.theme as ReaderTheme,
    },
    setTheme: (t: ReaderTheme) => setAppearanceTheme(t as typeof appearancePrefs.theme),
  }), [readerState.preferences, appearancePrefs.theme, setAppearanceTheme]);

  const seriesNav = useSeriesChapterNav(initialScript);
  const { hasNewChapter, markSeen } = useSeriesProgress(scriptId, seriesNav);

  // Mark this series as seen (record last-read + seen latest) on mount
  useEffect(() => {
    if (seriesNav) markSeen();
  }, [seriesNav, markSeen]);

  const headerStats = useMemo(() => ({
    views: actions.views,
    likes: actions.likes,
    liked: actions.liked,
  }), [actions.views, actions.likes, actions.liked]);

  const headerModel = useMemo(
    () => buildReadWorkHeaderModel(initialScript, headerStats),
    [initialScript, headerStats],
  );

  const { handleExportPdf, pdfReady } = usePublicExport(initialScript);
  const { handleShare, copied } = usePublicReaderShare();

  const [viewMode, setViewMode] = useState<"original" | "cypar">("original");
  const [cyparHiddenMarkerIds, setCyparHiddenMarkerIds] = useState<string[]>([]);
  const [cyparCopied, setCyparCopied] = useState(false);
  const cyparCopyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (cyparCopyTimerRef.current) window.clearTimeout(cyparCopyTimerRef.current);
  }, []);

  const cyparResult = useMemo(() => {
    if (viewMode !== "cypar") return null;
    return convertAstToCyparText(scriptAst, markerConfigs);
  }, [viewMode, scriptAst, markerConfigs]);

  const cyparMarkerConfigs = useMemo(
    () => (cyparResult ? getActiveCyparMarkerConfigs(cyparResult.lines) : []),
    [cyparResult],
  );

  const cyparMarkerVisibility = useMemo(() => {
    const hiddenSet = new Set(cyparHiddenMarkerIds);
    const totalCount = cyparMarkerConfigs.length;
    const visibleCount = cyparMarkerConfigs.filter((cfg) => !hiddenSet.has(cfg.id)).length;
    return {
      hiddenMarkerIds: cyparHiddenMarkerIds,
      isHidden: (id: string) => hiddenSet.has(id),
      toggleMarker: (id: string) => {
        setCyparHiddenMarkerIds((prev) =>
          prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
        );
      },
      showAll: () => setCyparHiddenMarkerIds([]),
      hideAll: () => setCyparHiddenMarkerIds(cyparMarkerConfigs.map((cfg) => cfg.id)),
      visibleCount,
      totalCount,
    };
  }, [cyparHiddenMarkerIds, cyparMarkerConfigs]);

  const toolbarReaderState = useMemo(() => {
    const base = { ...readerState, preferences: patchedPreferences };
    if (viewMode !== "cypar") return base;
    return {
      ...base,
      markerConfigs: cyparMarkerConfigs,
      markerVisibility: cyparMarkerVisibility,
    };
  }, [readerState, patchedPreferences, viewMode, cyparMarkerConfigs, cyparMarkerVisibility]);

  const handleCopyCypar = async () => {
    const text = cyparResult?.copyText ?? "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCyparCopied(true);
      if (cyparCopyTimerRef.current) window.clearTimeout(cyparCopyTimerRef.current);
      cyparCopyTimerRef.current = window.setTimeout(() => setCyparCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const handleDownloadCyparTxt = () => {
    const text = cyparResult?.copyText ?? "";
    if (!text) return;
    const safeTitle = String(initialScript.title || "")
      .replace(/[\\/:*?"<>|]/g, "_")
      .trim();
    downloadText(text, `${safeTitle || "script"}_CYPAR.txt`, "text/plain;charset=utf-8");
  };

  return (
    <PublicReaderShell
      coverUrl={initialScript.coverUrl}
      contentWidth="presentation"
      toolbar={
        <ReaderToolbar
          readerState={toolbarReaderState}
          title={initialScript.title}
          onShare={handleShare}
          copied={copied}
          onExportPdf={handleExportPdf}
          pdfReady={pdfReady}
          viewModeControl={{
            label: "檢視模式",
            options: [
              { value: "original", label: "原樣式" },
              { value: "cypar", label: "CYPAR 格式" },
            ],
            value: viewMode,
            onChange: (next) => setViewMode(next === "cypar" ? "cypar" : "original"),
          }}
        />
      }
      header={
        <>
          {seriesNav && (
            <SeriesChapterNavigation
              nav={seriesNav}
              hasNewChapter={hasNewChapter}
              variant="header"
            />
          )}
          <ReadWorkHeader
            model={headerModel}
            actions={{
              onLike: actions.handleLike,
            }}
          />
        </>
      }
      footer={
        <footer className="mt-12 pt-6 border-t border-border">
          {seriesNav && (
            <SeriesChapterNavigation
              nav={seriesNav}
              hasNewChapter={hasNewChapter}
              variant="footer"
            />
          )}
          {!seriesNav && initialScript.series?.name && (
            <div className="mb-4">
              <a
                href={`/series/${encodeURIComponent(initialScript.series.name)}`}
                className="text-sm text-link hover:underline"
              >
                ← 查看系列：{initialScript.series.name}
              </a>
            </div>
          )}
          <Link
            href="/"
            className="text-sm text-muted-foreground hover:text-foreground underline mt-4 inline-block"
          >
            ← 返回台本列表
          </Link>
        </footer>
      }
    >
      <section id="script-body">
        {viewMode === "cypar" && cyparResult ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 pb-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">CYPAR 書寫格式檢視</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyCypar}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                >
                  {cyparCopied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
                  <span>{cyparCopied ? "已複製" : "複製純文字"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCyparTxt}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  <span>下載 .txt</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("original")}
                  className="inline-flex items-center rounded-md border border-border/70 px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  切回原樣式
                </button>
              </div>
            </div>
            <CyparScriptView
              lines={cyparResult.lines}
              hiddenMarkerIds={cyparHiddenMarkerIds}
              fontSize={fontSize}
              lineHeight={lineHeight}
              readingFontFamily={readingFontFamily}
              className="pt-4"
            />
          </>
        ) : (
          <ScriptContentRenderer
            ast={scriptAst}
            markerConfigs={markerConfigs}
            hiddenMarkerIds={readerState.markerVisibility.hiddenMarkerIds}
            fontSize={fontSize}
            lineHeight={lineHeight}
            readingFontFamily={readingFontFamily}
            className="border-t border-border pt-6"
          />
        )}
      </section>
    </PublicReaderShell>
  );
}
