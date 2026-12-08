import React, { useCallback } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { Loader2, LocateFixed, Redo2, Undo2 } from "lucide-react";
import { useLiveEditorState } from "../../hooks/editor/useLiveEditorState";
import { EditorHeader } from "./EditorHeader";
import { PreviewPanel } from "./PreviewPanel";
import { PositionMapPanel } from "./PositionMapPanel";
import { MarkerRulesPanel } from "./MarkerRulesPanel";
import { StatsPanelOverlay } from "./StatsPanelOverlay";
import type { BaseScriptApi } from "../../types/api";
import { useI18n } from "../../contexts/I18nContext";

interface LiveEditorScriptData {
  id: string;
  type?: string;
  title?: string;
  content?: string;
  lastModified?: string | number | Date;
}

interface LiveEditorProps {
  scriptId: string;
  initialData?: LiveEditorScriptData | null;
  onClose: () => void;
  onOpenConvertedScript?: (script: BaseScriptApi) => void;
  initialSceneId?: string | null;
  defaultShowPreview?: boolean;
  readOnly?: boolean;
  onRequestEdit?: () => void;
  onOpenMarkerSettings?: () => void;
  contentScrollRef?: React.RefObject<HTMLElement | null>;
  isSidebarOpen?: boolean;
  onSetSidebarOpen?: (open: boolean) => void;
  onTitleHtml?: (html: string) => void;
  onHasTitle?: (has: boolean) => void;
  onTitleNote?: (note: string) => void;
  onTitleSummary?: (summary: string) => void;
  onTitleName?: (name: string) => void;
  showHeader?: boolean;
  onPersistMarkerTheme?: (themeId: string) => Promise<boolean | void>;
  hiddenMarkerIds?: string[];
  onToggleMarkerVisibility?: (id: string) => void;
}

export default function LiveEditor({
  scriptId, initialData, onClose, onOpenConvertedScript, initialSceneId, defaultShowPreview = false,
  readOnly = false, onRequestEdit, onOpenMarkerSettings, contentScrollRef,
  isSidebarOpen, onSetSidebarOpen, onTitleHtml, onHasTitle, onTitleNote, onTitleSummary, onTitleName,
  showHeader = true, onPersistMarkerTheme,
  hiddenMarkerIds = [], onToggleMarkerVisibility = () => {},
}: LiveEditorProps) {
  const { t } = useI18n();
  const s = useLiveEditorState({
    scriptId, initialData, onClose, initialSceneId, defaultShowPreview,
    readOnly, contentScrollRef, onTitleName,
    onPersistMarkerTheme, hiddenMarkerIds, toggleMarkerVisibility: onToggleMarkerVisibility, t,
  });

  const handleToggleRules = useCallback(() => s.setShowRules(prev => !prev), [s.setShowRules]);
  const handleToggleStats = useCallback(() => s.setShowStats(true), [s.setShowStats]);
  const handleTogglePreview = useCallback(() => s.setShowPreview(prev => !prev), [s.setShowPreview]);
  const handleScriptUpdate = useCallback((updated: { title?: unknown; [key: string]: unknown }) => {
    const nextTitle = String(updated.title || "");
    if (nextTitle && nextTitle !== s.title) s.handleTitleUpdate(nextTitle);
  }, [s.title, s.handleTitleUpdate]);
  if (s.loading) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-background relative z-0">
      {showHeader && (
        <div ref={s.headerRef}>
          <EditorHeader
            readOnly={readOnly}
            scriptText={readOnly ? undefined : s.content}
            onOpenConvertedScript={onOpenConvertedScript}
            title={s.title}
            onBack={s.handleBack}
            onManualSave={s.handleManualSave}
            saveStatus={s.saveStatus}
            lastSaved={s.lastSaved}
            showRules={s.showRules}
            onToggleRules={handleToggleRules}
            downloadOptions={s.normalizedDownloadOptions}
            onToggleStats={handleToggleStats}
            showPreview={s.showPreview}
            onTogglePreview={handleTogglePreview}
            isSidebarOpen={isSidebarOpen}
            onSetSidebarOpen={onSetSidebarOpen}
            onTitleChange={s.handleTitleUpdate}
            markerConfigs={s.markerConfigs}
            markerThemes={s.markerThemes}
            currentThemeId={s.currentThemeId}
            onSwitchMarkerTheme={s.handleSwitchMarkerTheme}
            hiddenMarkerIds={s.hiddenMarkerIds}
            onToggleMarker={s.toggleMarkerVisibility}
            script={initialData ? { ...initialData } : undefined}
            onScriptUpdate={handleScriptUpdate}
          />
        </div>
      )}

      <div ref={s.editorPreviewContainerRef} className="flex-1 overflow-hidden relative flex flex-col sm:flex-row">
        {!readOnly && (
          <div
            ref={s.editorPaneRef}
            className={`${
              s.showPreview
                ? "h-1/2 w-full sm:h-full sm:w-auto sm:shrink-0 sm:basis-[var(--editor-pane-width,50%)] border-b sm:border-b-0 sm:border-r border-border"
                : "h-full w-full"
            } ${s.isResizing ? "transition-none" : "transition-[flex-basis,width,height] duration-150"} relative min-h-0 flex flex-col`}
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-xs text-muted-foreground">
              <div className="flex items-center gap-1">
                <button type="button" disabled={!s.canUndo} onClick={s.handleUndo}
                  className="flex items-center gap-1 rounded px-1.5 py-1 enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-50">
                  <Undo2 className="size-3.5" aria-hidden="true" />
                  {t("liveEditor.undo")}
                </button>
                <button type="button" disabled={!s.canRedo} onClick={s.handleRedo}
                  className="flex items-center gap-1 rounded px-1.5 py-1 enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-50">
                  <Redo2 className="size-3.5" aria-hidden="true" />
                  {t("liveEditor.redo")}
                </button>
              </div>
              {s.hasMarkerPicker && <span className="hidden sm:inline">{t("liveEditor.markerPicker.hint")}</span>}
            </div>
            <div className="relative min-h-0 flex-1 overflow-hidden">
              <CodeMirror
                value={s.content}
                height="100%"
                theme={s.editorTheme as "light" | "dark" | "none" | import("@codemirror/state").Extension}
                onCreateEditor={s.handleEditorCreate}
                extensions={s.extensions}
                indentWithTab={!s.hasMarkerPicker}
                onChange={s.handleChange}
                onUpdate={s.handleViewUpdate}
                className="live-editor-cm min-h-0 h-full text-base font-mono flex-1 overflow-hidden"
                basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: false }}
              />
              {s.positionPrefix && s.positionMapLine !== null && (
                <PositionMapPanel
                  panelRef={s.positionMapRef}
                  active={s.activePosition}
                  onChange={s.updatePositionCue}
                  onClose={s.closePositionMap}
                />
              )}
            </div>
            {s.positionPrefix && (
              <div className="flex shrink-0 justify-end border-t border-border px-3 py-1 text-xs text-muted-foreground">
                <button type="button" aria-expanded={s.positionMapLine !== null}
                  className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 hover:bg-muted hover:text-foreground"
                  onClick={() => s.positionMapLine === null ? s.openPositionMap() : s.closePositionMap()}>
                  <LocateFixed className="size-3.5" aria-hidden="true" />
                  {t("liveEditor.positionMap.label")}
                </button>
              </div>
            )}
          </div>
        )}

        {!readOnly && s.showPreview && (
          <div
            className="hidden sm:flex w-2 shrink-0 items-center justify-center bg-muted/20 hover:bg-muted/40 cursor-col-resize transition-colors"
            role="separator"
            aria-orientation="vertical"
            aria-label={t("liveEditor.resizePreview")}
            onPointerDown={s.handleResizerPointerDown}
            onPointerMove={s.handleResizerPointerMove}
            onPointerUp={s.handleResizerPointerUp}
            onPointerCancel={s.handleResizerPointerUp}
            onDoubleClick={s.handleResizerDoubleClick}
          >
            <div className={`h-12 w-[2px] rounded-full ${s.isResizing ? "bg-primary" : "bg-border"}`} />
          </div>
        )}

        <PreviewPanel
          ref={s.setPreviewContainerRef}
          show={s.showPreview}
          readOnly={readOnly}
          content={s.deferredContent}
          title={s.title}
          type={String(initialData?.type || "script")}
          theme={s.isDarkMode ? "dark" : "light"}
          fontSize={s.fontSize}
          bodyFontSize={s.bodyFontSize}
          dialogueFontSize={s.dialogueFontSize}
          lineHeight={s.lineHeight}
          accentColor={s.accentConfig?.accent}
          markerConfigs={s.markerConfigs}
          onTitleName={s.handleTitleUpdate}
          onTitleHtml={onTitleHtml}
          onHasTitle={onHasTitle}
          onTitleNote={onTitleNote}
          onTitleSummary={onTitleSummary}
          onRawHtml={s.captureRenderedHtml ? s.setRawRenderedHtml : undefined}
          onProcessedHtml={s.captureRenderedHtml ? s.setProcessedRenderedHtml : undefined}
          initialSceneId={initialSceneId}
          onScenes={s.setScenes}
          onRequestEdit={readOnly ? onRequestEdit : undefined}
          hiddenMarkerIds={s.hiddenMarkerIds}
          onContentClick={s.handlePreviewLineClick}
          outerClassName={`${
            readOnly
              ? "w-full h-full"
              : s.showPreview
                ? "w-full h-1/2 sm:h-full sm:w-auto sm:grow sm:min-w-[280px]"
                : "hidden"
          } overflow-hidden bg-background flex flex-col`}
          scrollClassName="h-full overflow-y-auto overflow-x-hidden scrollbar-hide px-4 pt-8 pb-28"
        />

        <StatsPanelOverlay
          show={s.showStats}
          isMobile={s.isMobile}
          onClose={() => s.setShowStats(false)}
          rawScript={s.deferredContent}
          scriptAst={s.ast}
          onLocateText={s.handleLocateText}
          scriptId={scriptId}
        />

        <MarkerRulesPanel
          show={s.showRules}
          onClose={() => s.setShowRules(false)}
          markerConfigs={s.markerConfigs}
          readOnly={readOnly}
          onOpenMarkerSettings={onOpenMarkerSettings}
        />
      </div>

    </div>
  );
}
