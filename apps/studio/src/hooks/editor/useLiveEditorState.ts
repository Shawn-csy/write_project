import { useState, useCallback, useMemo, useRef, useEffect, useDeferredValue } from "react";
import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { ExternalChange } from "@uiw/react-codemirror";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { formatPositionCue, positionAtLine, POSITION_MARKER_ID, readPositionSpans, parseScreenplay as parsePositionDocument, type PositionCue } from "@write/script-engine";
import { parseScreenplay } from "../../lib/screenplayAST";
import type { AstNode } from "../../lib/statistics/ScriptAnalyzer";
import {
  buildScriptDocumentV2FromAst,
  applyMarkerSemanticRoutes,
  cloneDefaultLayoutConfig,
  normalizeLayoutConfig,
  orchestrateDocument,
} from "../../lib/v2";
import { useSettings } from "../../contexts/SettingsContext";
import { useScriptView } from "../../contexts/ScriptViewContext";
import { useEditorSync } from "../useEditorSync";
import { useEditorResize } from "./useEditorResize";
import { useLiveEditorPersistence } from "./useLiveEditorPersistence";
import { usePreviewLineNavigation } from "../usePreviewLineNavigation";
import { useLiveEditorDownloadOptions } from "./useLiveEditorDownloadOptions";
import type { RefObject } from "react";
import { markerPickerExtension, recordPositionMarker } from "../../components/editor/markerPickerExtension";

const ignoreExternalHistory = EditorState.transactionExtender.of((transaction) =>
  transaction.annotation(ExternalChange) ? { annotations: Transaction.addToHistory.of(false) } : null,
);

interface LiveEditorScriptData {
  id: string;
  type?: string;
  title?: string;
  content?: string;
  lastModified?: string | number | Date;
  author?: string;
  draftDate?: string;
  synopsis?: string;
  contentRating?: string | null;
  customMetadata?: unknown[];
  tags?: Array<string | { name?: string }>;
  organization?: { name?: string; displayName?: string } | null;
  persona?: { displayName?: string; name?: string; defaultLicenseCommercial?: string; defaultLicenseDerivative?: string; defaultLicenseNotify?: string } | null;
  owner?: { displayName?: string; name?: string } | null;
  series?: { name?: string } | null;
  seriesOrder?: string | number | null;
  licenseCommercial?: string;
  licenseDerivative?: string;
  licenseNotify?: string;
  coverUrl?: string | null;
}

interface Props {
  scriptId: string;
  initialData?: LiveEditorScriptData | null;
  onClose: () => void;
  initialSceneId?: string | null;
  defaultShowPreview?: boolean;
  readOnly?: boolean;
  onRequestEdit?: () => void;
  contentScrollRef?: RefObject<HTMLElement | null>;
  isSidebarOpen?: boolean;
  onSetSidebarOpen?: (open: boolean) => void;
  onTitleHtml?: (html: string) => void;
  onHasTitle?: (has: boolean) => void;
  onTitleNote?: (note: string) => void;
  onTitleSummary?: (summary: string) => void;
  onTitleName?: (name: string) => void;
  onPersistMarkerTheme?: (themeId: string) => Promise<boolean | void>;
  hiddenMarkerIds?: string[];
  toggleMarkerVisibility?: (id: string) => void;
  t: (key: string) => string;
}

export function useLiveEditorState({
  scriptId, initialData, onClose, initialSceneId, defaultShowPreview = false,
  readOnly = false, contentScrollRef,
  onTitleName,
  onPersistMarkerTheme, hiddenMarkerIds = [], toggleMarkerVisibility = () => {}, t,
}: Props) {
  const {
    theme = "system", fontSize, bodyFontSize, dialogueFontSize, lineHeight,
    accentConfig, markerConfigs, markerThemes = [], currentThemeId = "default", presentationLayoutConfig,
    switchTheme = () => {}, usePresentationRenderer,
  } = useSettings();
  const scriptView = useScriptView();
  const activeMarkerConfigs = (scriptView?.markerConfigs && scriptView.markerConfigs.length > 0)
    ? scriptView.markerConfigs
    : markerConfigs;

  const [content, setContent] = useState(initialData?.content || "");
  const deferredContent = useDeferredValue(content);
  const [title, setTitle] = useState(initialData?.title || t("liveEditor.untitled"));
  const [loading, setLoading] = useState(!initialData);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "unsaved" | "error" | "local-saved">("saved");
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const lastSavedContent = useRef(initialData?.content || "");
  const lastSavedTitle = useRef(initialData?.title || "Untitled");

  const [showPreview, setShowPreview] = useState(defaultShowPreview || readOnly);
  const [showStats, setShowStats] = useState(false);
  const [showRules, setShowRules] = useState(false);

  const headerRef = useRef<HTMLDivElement | null>(null);
  const editorPaneRef = useRef<HTMLDivElement | null>(null);

  const [systemPrefersDark, setSystemPrefersDark] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });

  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 640;
  });

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches);
    setSystemPrefersDark(media.matches);
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  const isDarkMode = theme === "dark" || (theme === "system" && systemPrefersDark);
  const editorTheme = isDarkMode ? oneDark : "light";

  const [rawRenderedHtml, setRawRenderedHtml] = useState<string>("");
  const [processedRenderedHtml, setProcessedRenderedHtml] = useState<string>("");
  const [captureRenderedHtml, setCaptureRenderedHtml] = useState<boolean>(false);
  const renderedHtmlRef = useRef({ raw: "", processed: "" });
  const htmlResolverRef = useRef<((html: string) => void) | null>(null);
  const htmlTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    renderedHtmlRef.current = { raw: rawRenderedHtml, processed: processedRenderedHtml };
    const html = processedRenderedHtml || rawRenderedHtml;
    if (html && htmlResolverRef.current) {
      const resolve = htmlResolverRef.current;
      htmlResolverRef.current = null;
      if (htmlTimeoutRef.current) { window.clearTimeout(htmlTimeoutRef.current); htmlTimeoutRef.current = null; }
      setCaptureRenderedHtml(false);
      resolve(html);
    }
  }, [rawRenderedHtml, processedRenderedHtml]);

  useEffect(() => {
    renderedHtmlRef.current = { raw: "", processed: "" };
    setRawRenderedHtml("");
    setProcessedRenderedHtml("");
  }, [content, activeMarkerConfigs, hiddenMarkerIds]);

  const ensureRenderedHtml = useCallback((): Promise<string> => {
    const existing = renderedHtmlRef.current.processed || renderedHtmlRef.current.raw;
    if (existing) return Promise.resolve(existing);
    if (!showPreview && !readOnly) setShowPreview(true);
    setCaptureRenderedHtml(true);
    const timeout = Math.min(800 + Math.floor((content?.length || 0) / 5000) * 200, 5000);
    return new Promise<string>((resolve) => {
      htmlResolverRef.current = resolve;
      htmlTimeoutRef.current = window.setTimeout(() => {
        htmlTimeoutRef.current = null;
        if (htmlResolverRef.current === resolve) {
          htmlResolverRef.current = null;
          setCaptureRenderedHtml(false);
          resolve("");
        }
      }, timeout);
    });
  }, [readOnly, showPreview, content]);

  const { ast } = useMemo<{ ast: AstNode | null }>(() => {
    if (!showStats) return { ast: null };
    return parseScreenplay(deferredContent || "", activeMarkerConfigs) as { ast: AstNode | null };
  }, [deferredContent, activeMarkerConfigs, showStats]);

  const {
    previewRef, editorViewRef, scrollSyncExtension, highlightExtension,
    handleViewUpdate, handleEditorScroll, setEditorReady,
    scrollEditorToLine, highlightEditorLine, clearHighlightLine,
  } = useEditorSync({ readOnly, showPreview });

  const {
    editorPreviewContainerRef, editorPaneWidth: _editorPaneWidth, isResizing,
    handleResizerPointerDown, handleResizerPointerMove, handleResizerPointerUp, handleResizerDoubleClick,
  } = useEditorResize({ readOnly, showPreview });

  const [scenes, setScenes] = useState<Array<{ id?: string; [key: string]: unknown }>>([]);

  const { handleChange, handleTitleUpdate, handleBack, handleManualSave } = useLiveEditorPersistence({
    scriptId, initialData, readOnly, content, title, onClose, onTitleName, t,
    setContent, setTitle, setLoading, setSaveStatus, setLastSaved,
    lastSavedContentRef: lastSavedContent, lastSavedTitleRef: lastSavedTitle,
  });

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (content !== lastSavedContent.current || title !== lastSavedTitle.current) {
        e.preventDefault();
        e.returnValue = t("liveEditor.leaveWarning");
        return e.returnValue;
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [content, title, t]);

  const orchestratedDoc = useMemo(() => {
    // Only the presentation renderer / table export consumes this; skip the
    // parse + build + orchestrate pipeline entirely when it's disabled.
    if (!usePresentationRenderer) return null;
    const layoutConfig = applyMarkerSemanticRoutes(
      normalizeLayoutConfig(presentationLayoutConfig || cloneDefaultLayoutConfig()),
      activeMarkerConfigs as any
    );
    const parsed = parseScreenplay(deferredContent || "", activeMarkerConfigs) as { ast?: { children?: Array<Record<string, unknown>> } };
    const v2doc = buildScriptDocumentV2FromAst(parsed.ast, { layoutConfig, markerConfigs: activeMarkerConfigs as any });
    return orchestrateDocument(v2doc);
  }, [deferredContent, activeMarkerConfigs, presentationLayoutConfig, usePresentationRenderer]);

  const normalizedDownloadOptions = useLiveEditorDownloadOptions({
    t, title, content, renderedHtmlRef, ensureRenderedHtml, markerConfigs: activeMarkerConfigs as any,
    orchestratedDoc,
    isPresentationRendererEnabled: !!usePresentationRenderer,
    metadataSource: { ...(initialData || {}), title },
  });

  const { handleLocateText, handlePreviewLineClick } = usePreviewLineNavigation({
    content, readOnly, previewRef, scrollEditorToLine, highlightEditorLine, clearHighlightLine,
  });

  const setPreviewContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      previewRef.current = node;
      if (contentScrollRef) contentScrollRef.current = node;
    },
    [previewRef, contentScrollRef]
  );

  useEffect(() => {
    if (readOnly) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (String(event.key || "").toLowerCase() !== "s") return;
      event.preventDefault();
      handleManualSave();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleManualSave, readOnly]);

  const positionPrefix = activeMarkerConfigs.find((marker) =>
    marker.id === POSITION_MARKER_ID && marker.matchMode === "prefix" && marker.start)?.start;
  const [positionMapLine, setPositionMapLine] = useState<number | null>(null);
  const isPositionMapOpen = positionMapLine !== null && Boolean(positionPrefix) && !readOnly;
  const positionMapRef = useRef<HTMLElement | null>(null);
  const openPositionMap = useCallback((view = editorViewRef.current, line?: number) => {
    if (!view) return;
    setPositionMapLine(line ?? view.state.doc.lineAt(view.state.selection.main.head).number);
    positionMapRef.current?.focus();
  }, [editorViewRef]);

  useEffect(() => {
    if (isPositionMapOpen) positionMapRef.current?.focus();
  }, [isPositionMapOpen]);

  useEffect(() => {
    if (!positionPrefix || readOnly) setPositionMapLine(null);
  }, [positionPrefix, readOnly]);

  const closePositionMap = useCallback(() => {
    setPositionMapLine(null);
    editorViewRef.current?.focus();
  }, [editorViewRef]);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const syncHistory = useCallback((view: EditorView) => {
    setCanUndo(undoDepth(view.state) > 0);
    setCanRedo(redoDepth(view.state) > 0);
  }, []);

  const handleUndo = useCallback(() => {
    const view = editorViewRef.current;
    if (view && undo(view)) view.focus();
  }, [editorViewRef]);

  const handleRedo = useCallback(() => {
    const view = editorViewRef.current;
    if (view && redo(view)) view.focus();
  }, [editorViewRef]);

  const handleEditorUpdate = useCallback((update: ViewUpdate) => {
    handleViewUpdate(update);
    if (update.transactions.length) syncHistory(update.view);
    if (!isPositionMapOpen || !(update.selectionSet || update.docChanged) ||
      update.transactions.some((transaction) => transaction.isUserEvent("input.positionMap"))) return;
    const { doc, selection } = update.state;
    setPositionMapLine(doc.lineAt(selection.main.head).number);
  }, [handleViewUpdate, isPositionMapOpen, syncHistory]);

  const positionDocument = useMemo(() => {
    if (!isPositionMapOpen) return null;
    const { ast, toc } = parsePositionDocument(content, activeMarkerConfigs);
    return { spans: readPositionSpans(ast), chapterLines: new Set(toc.map((chapter) => chapter.lineStart)) };
  }, [activeMarkerConfigs, content, isPositionMapOpen]);

  const activePosition = positionMapLine === null || !positionDocument
    ? undefined
    : positionAtLine(positionDocument.spans, positionMapLine);

  const updatePositionCue = useCallback((cue: PositionCue) => {
    const view = editorViewRef.current;
    if (!view || view.state.readOnly || !positionPrefix || positionMapLine === null) return;
    const { state } = view;
    if (positionMapLine > state.doc.lines) return;
    const line = state.doc.line(activePosition?.startLine ?? positionMapLine);
    const source = positionPrefix + formatPositionCue(cue);
    const afterChapter = !activePosition && positionDocument?.chapterLines.has(line.number);
    const replacement = (line.text.match(/^\s*/)?.[0] ?? "") + source;
    if (activePosition && line.text === replacement) return;
    const changes = state.changes(activePosition
      ? { from: line.from, to: line.to, insert: replacement }
      : afterChapter
        ? { from: line.to, insert: state.lineBreak + source }
        : { from: line.from, insert: source + state.lineBreak });

    view.dispatch({
      changes,
      selection: state.selection.map(changes, 1),
      effects: recordPositionMarker.of({ cue, line: line.number + (afterChapter ? 1 : 0), inserted: !activePosition }),
      userEvent: "input.positionMap",
    });
    if (afterChapter) setPositionMapLine(line.number + 1);
  }, [activePosition, editorViewRef, positionDocument, positionMapLine, positionPrefix]);

  const markerPicker = useMemo(
    () => markerPickerExtension(activeMarkerConfigs, t, positionPrefix ? openPositionMap : undefined, scriptId),
    [activeMarkerConfigs, openPositionMap, positionPrefix, scriptId, t],
  );
  const extensions = useMemo(() => [
    EditorView.lineWrapping,
    ignoreExternalHistory,
    scrollSyncExtension,
    highlightExtension,
    markerPicker,
    EditorView.theme({
      ".cm-gutters": {
        backgroundColor: "hsl(var(--muted) / 0.3)",
        color: "hsl(var(--muted-foreground) / 0.6)",
        borderRight: "1px solid hsl(var(--border) / 0.6)",
        userSelect: "none",
        minWidth: "30px",
      },
      ".cm-lineNumbers .cm-gutterElement": { paddingLeft: "4px", cursor: "default", userSelect: "none" },
      ".cm-scroller": { scrollbarWidth: "none", msOverflowStyle: "none" },
      ".cm-scroller::-webkit-scrollbar": { display: "none" },
    }),
  ], [scrollSyncExtension, highlightExtension, markerPicker]);

  const handleEditorCreate = useCallback((view: EditorView) => {
    editorViewRef.current = view;
    setEditorReady(true);
    syncHistory(view);
    handleEditorScroll();
  }, [setEditorReady, handleEditorScroll, syncHistory]);

  const handleSwitchMarkerTheme = useCallback(async (themeId: string) => {
    const nextId = String(themeId || "default");
    const prevId = String(currentThemeId || "default");
    if (nextId === prevId) return;
    switchTheme(nextId);
    if (!onPersistMarkerTheme) return;
    const ok = await onPersistMarkerTheme(nextId);
    if (ok === false) switchTheme(prevId);
  }, [currentThemeId, onPersistMarkerTheme, switchTheme]);

  return {
    // settings
    theme, fontSize, bodyFontSize, dialogueFontSize, lineHeight, accentConfig,
    markerConfigs: activeMarkerConfigs, markerThemes, currentThemeId, hiddenMarkerIds, toggleMarkerVisibility,
    // state
    content, title, loading, saveStatus, lastSaved,
    showPreview, setShowPreview, showStats, setShowStats, showRules, setShowRules,
    isMobile, isDarkMode, editorTheme, deferredContent,
    captureRenderedHtml, setRawRenderedHtml, setProcessedRenderedHtml,
    ast, scenes, setScenes,
    // refs
    headerRef, editorPaneRef,
    editorPreviewContainerRef, previewRef,
    initialSceneId,
    // resize
    isResizing, handleResizerPointerDown, handleResizerPointerMove,
    handleResizerPointerUp, handleResizerDoubleClick,
    // handlers
    handleChange, handleTitleUpdate, handleBack, handleManualSave,
    handleEditorCreate, handleViewUpdate: handleEditorUpdate, handleSwitchMarkerTheme,
    handleLocateText, handlePreviewLineClick, setPreviewContainerRef,
    normalizedDownloadOptions, extensions, hasMarkerPicker: markerPicker.length > 0,
    canUndo, canRedo, handleUndo, handleRedo,
    positionPrefix, positionMapLine, positionMapRef, openPositionMap, closePositionMap, updatePositionCue, activePosition,
  };
}
