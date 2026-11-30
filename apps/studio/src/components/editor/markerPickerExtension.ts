import {
  buildFlexiblePattern, formatPositionCue, normalizeMarkerConfigsSchema, parsePositionCue,
  POSITION_MARKER_ID, positionDirections, positionDistances, positionHeights,
  type PositionCue, type PositionPoint,
} from "@write/script-engine";
import { EditorSelection, Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, showTooltip, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { MarkerConfig } from "../../types/script";
import { drawSeatedListener, seatedListenerAlignment } from "./SeatedListener";
import { backgroundEndId, backgroundStartId, getMarkerPairEnds, pairedMarkerDeletion } from "./pairedMarkerDeletion";

type Translate = (key: string) => string;

interface InsertOption {
  label: string;
  recentId: string;
  start: string;
  position?: PositionCue;
  end?: string;
  pairedEnd?: string;
  placement: "inline" | "line" | "beforeLine";
}

type MarkerOption = InsertOption
  | { label: string; openPositionMap: true }
  | { label: string; cue: PositionCue; endpoint?: "from" | "to" };

interface PickerGroup {
  label: string;
  options: MarkerOption[];
  initialOption?: number;
  isRecent?: boolean;
  heightPreview?: boolean;
}

interface PositionTarget {
  from: number;
  to: number;
  line: number;
  prefix: string;
  cue: PositionCue;
}

interface PickerSelection {
  groups: PickerGroup[];
  recentOptions: readonly InsertOption[];
  target?: PositionTarget;
  category: number;
  option: number;
  pos: number;
}

const categories = ["position", "sound", "performance", "background", "chapter", "writing", "other"] as const;
type Category = (typeof categories)[number];

const recentLimit = 9;
const fullPositionPrefix = "position:";

export const recordPositionMarker = StateEffect.define<{ cue: PositionCue; line: number; inserted?: boolean }>();

function positionRecentId(cue: PositionCue): string {
  if (cue.mode === "fixed" && !cue.point.distance && !cue.point.height) {
    return JSON.stringify([POSITION_MARKER_ID, cue.point.direction]);
  }
  return fullPositionPrefix + formatPositionCue(cue);
}

const quickDirections: PositionPoint["direction"][] = [
  "left", "front", "right", "frontLeft", "frontRight", "backLeft", "backRight", "back",
];
const compassDirections = Object.keys(positionDirections) as PositionPoint["direction"][];
const previewRadius = { ear: 18, near: 24, normal: 34, far: 43 };
// The listener's ears are centered on the middle guide.
const previewHeightLevel = { high: 35, level: 50, low: 65 };

function placePreviewPoint(element: HTMLElement, point: PositionPoint) {
  const angle = compassDirections.indexOf(point.direction) * Math.PI / 4;
  const radius = previewRadius[point.distance ?? "normal"];
  element.style.left = `${50 + Math.sin(angle) * radius}%`;
  element.style.top = `${50 - Math.cos(angle) * radius}%`;
  element.dataset.direction = point.direction;
  element.dataset.distance = point.distance ?? "normal";
  element.textContent = point.height === "high" ? "↑" : point.height === "low" ? "↓" : "";
}

function placeHeightPreviewPoint(element: HTMLElement, point: PositionPoint, horizontal: number) {
  element.style.left = `${horizontal}%`;
  element.style.top = `${previewHeightLevel[point.height ?? "level"]}%`;
  delete element.dataset.distance;
  element.textContent = "";
}

function buildGroups(
  configs: MarkerConfig[], pairEnds: Map<string, string>, t: Translate, hasPositionMap: boolean,
): PickerGroup[] {
  const optionsByCategory = new Map<Category, MarkerOption[]>();

  for (const marker of configs) {
    const { id, matchMode, start, end, isBlock, v2EventKind, parseAs } = marker;
    if (id === "dialogue" && parseAs === "dialogue") continue;
    if (id === backgroundEndId && pairEnds.has(backgroundStartId)) continue;
    const pairedEnd = pairEnds.get(id);
    const recentId = JSON.stringify([id]);
    const label = marker.label || id;
    let category: Category = "other";
    let options: MarkerOption[];

    if (id === POSITION_MARKER_ID && matchMode === "prefix" && start) {
      category = "position";
      options = quickDirections.map((direction) => ({
        label: t(`liveEditor.markerPicker.direction.${direction}`),
        recentId: JSON.stringify([id, direction]),
        start: `${start}${positionDirections[direction]}`,
        placement: "beforeLine",
        position: { mode: "fixed", point: { direction } },
      }));
      if (hasPositionMap) options.push({
        label: t("liveEditor.positionMap.label"), openPositionMap: true,
      });
    } else if (matchMode === "prefix" && start) {
      options = [{ label, recentId, start: `${start.trimEnd()} `, pairedEnd, placement: "line" }];
    } else if (matchMode === "enclosure" && start && end) {
      options = [{ label, recentId, start, end, placement: isBlock ? "line" : "inline" }];
    } else if (matchMode === "range" && start) {
      options = [{ label, recentId, start: `${start.trimEnd()} `, pairedEnd, placement: "line" }];
      if (typeof marker.pause === "string" && marker.pause) {
        options.push({
          label: `${label} · ${marker.pauseLabel || t("liveEditor.markerPicker.pause")}`,
          recentId: JSON.stringify([id, "pause"]),
          start: `${marker.pause.trimEnd()} `,
          placement: "line",
        });
      }
    } else {
      continue;
    }

    if (v2EventKind === "sfx") category = "sound";
    else if (v2EventKind === "bgm") category = "background";
    else if (parseAs === "scene_heading") category = "chapter";
    else if (parseAs === "character" || parseAs === "dialogue") category = "writing";
    else if (category === "other" && matchMode === "enclosure" && !isBlock) category = "performance";

    optionsByCategory.set(category, [...(optionsByCategory.get(category) || []), ...options]);
  }

  return categories.flatMap((category) => {
    const options = optionsByCategory.get(category);
    return options ? [{ label: t(`liveEditor.markerPicker.category.${category}`), options }] : [];
  });
}

function insertMarker(view: EditorView, option: InsertOption) {
  const { state } = view;
  const selection = state.selection.main;
  const line = state.doc.lineAt(selection.head);

  if (option.pairedEnd) {
    const breakLine = state.lineBreak;
    if (!selection.empty) {
      const first = state.doc.lineAt(selection.from);
      const last = state.doc.lineAt(selection.to - 1);
      const selected = state.sliceDoc(first.from, last.to);
      return {
        changes: { from: first.from, to: last.to, insert: option.start + breakLine + selected + breakLine + option.pairedEnd },
        selection: EditorSelection.cursor(first.from + option.start.length),
      };
    }
    const hasText = Boolean(line.text.trim());
    const from = hasText ? line.to : line.from;
    return {
      changes: {
        from, to: line.to,
        insert: (hasText ? breakLine : "") + option.start + breakLine + breakLine + option.pairedEnd,
      },
      selection: EditorSelection.cursor(from + (hasText ? 1 : 0) + option.start.length),
    };
  }

  if (option.placement === "beforeLine") {
    const insert = option.start + state.lineBreak;
    const changes = state.changes({ from: line.from, insert });
    return { changes, selection: state.selection.map(changes, 1) };
  }

  if (option.placement === "line") {
    // Line markers start on their own line so a prefix can't consume existing dialogue.
    const hasText = Boolean(line.text.trim());
    const prefix = hasText ? state.lineBreak : "";
    const start = hasText ? line.to : line.from;
    return {
      changes: { from: start, to: line.to, insert: prefix + option.start + (option.end ?? "") },
      selection: EditorSelection.cursor(start + (hasText ? 1 : 0) + option.start.length),
    };
  }

  return state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    return {
      changes: { from: range.from, to: range.to, insert: option.start + selected + (option.end ?? "") },
      range: EditorSelection.cursor(range.from + option.start.length + range.to - range.from),
    };
  });
}

function positionGroups(cue: PositionCue, t: Translate, hasPositionMap: boolean): PickerGroup[] {
  const mapLabel = (key: string) => t(`liveEditor.positionMap.${key}`);
  const directionLabel = (key: string) => t(`liveEditor.markerPicker.direction.${key}`);
  const groups: PickerGroup[] = [];

  function forPoint(point: PositionPoint, update: (point: PositionPoint) => PositionCue, endpoint?: "from" | "to") {
    const groupLabel = (key: string) => endpoint ? `${mapLabel(endpoint)} · ${mapLabel(key)}` : mapLabel(key);

    function group<K extends keyof PositionPoint>(
      key: K,
      values: PositionPoint[K][],
      getLabel: (value: string) => string,
    ) {
      groups.push({
        label: groupLabel(key),
        heightPreview: key === "height",
        initialOption: Math.max(0, values.indexOf(point[key])),
        options: values.map((value) => ({
          label: value ? getLabel(value) : mapLabel("unspecified"),
          cue: update({ ...point, [key]: value }),
          endpoint,
        })),
      });
    }

    group("distance", [undefined, ...Object.keys(positionDistances) as NonNullable<PositionPoint["distance"]>[]], mapLabel);
    group("height", [undefined, ...Object.keys(positionHeights) as NonNullable<PositionPoint["height"]>[]], mapLabel);
    group("direction", compassDirections, directionLabel);
  }

  if (cue.mode === "fixed") {
    forPoint(cue.point, (point) => ({ mode: "fixed", point }));
  } else {
    forPoint(cue.from, (from) => ({ ...cue, from }), "from");
    forPoint(cue.to, (to) => ({ ...cue, to }), "to");
  }
  if (hasPositionMap) groups.push({
    label: mapLabel("label"),
    options: [{ label: mapLabel("label"), openPositionMap: true }],
  });
  return groups;
}

export function markerPickerExtension(
  configs: MarkerConfig[],
  t: Translate,
  openPositionMap?: (view: EditorView, line?: number) => void,
  scriptId?: string,
) {
  const normalizedConfigs = normalizeMarkerConfigsSchema(configs);
  const pairEnds = getMarkerPairEnds(normalizedConfigs);
  const groups = buildGroups(normalizedConfigs, pairEnds, t, Boolean(openPositionMap));
  if (!groups.length) return [];
  const insertOptions = new Map<string, InsertOption>();
  for (const group of groups) {
    for (const option of group.options) {
      if ("recentId" in option) insertOptions.set(option.recentId, option);
    }
  }
  const recentStorageKey = scriptId ? `studio.markerPicker.recent:${scriptId}` : undefined;
  let recentIds: string[] | undefined;
  let lastPositionUse: { line: number; id: string; replaceable: boolean } | undefined;
  const handledKeys = new Set<string>();

  function readRecentIds(view: EditorView): string[] {
    if (recentIds) return recentIds;
    if (recentStorageKey) {
      try {
        const storage = view.dom.ownerDocument.defaultView?.localStorage;
        const saved: unknown = JSON.parse(storage?.getItem(recentStorageKey) ?? "[]");
        if (Array.isArray(saved)) {
          return recentIds = [...new Set(saved.filter((item): item is string => typeof item === "string"))]
            .slice(0, recentLimit);
        }
      } catch {
        // Keep recent items available for this editor when storage is unavailable.
      }
    }
    return recentIds = [];
  }

  function recordRecent(view: EditorView, id: string, replacedId?: string) {
    const previous = readRecentIds(view);
    if (previous[0] === id && (!replacedId || id === replacedId)) return;
    recentIds = [id, ...previous.filter((previousId) => previousId !== id && previousId !== replacedId)].slice(0, recentLimit);
    if (recentStorageKey) {
      try {
        view.dom.ownerDocument.defaultView?.localStorage.setItem(recentStorageKey, JSON.stringify(recentIds));
      } catch {
        // The in-memory shortcuts still work.
      }
    }
  }

  const positionPrefix = normalizedConfigs.find((marker) =>
    marker.id === POSITION_MARKER_ID && marker.matchMode === "prefix" && marker.start)?.start;
  const positionStartPattern = positionPrefix ? new RegExp(`^\\s*${buildFlexiblePattern(positionPrefix)}\\s*`, "i") : undefined;

  function recentGroup(view: EditorView) {
    const options: InsertOption[] = [];
    for (const id of readRecentIds(view)) {
      const option = insertOptions.get(id);
      if (option) {
        options.push(option);
        continue;
      }
      if (!positionPrefix || !id.startsWith(fullPositionPrefix)) continue;
      const cue = parsePositionCue(id.slice(fullPositionPrefix.length));
      if (!cue) continue;
      const label = formatPositionCue(cue);
      options.push({
        label, recentId: id, start: positionPrefix + label, position: cue, placement: "beforeLine",
      });
    }
    return { label: t("liveEditor.markerPicker.recent"), options, isRecent: true };
  }

  const trackPositionUse = EditorView.updateListener.of((update) => {
    for (const transaction of update.transactions) {
      const use = transaction.effects.find((effect) => effect.is(recordPositionMarker))?.value;
      if (!use) {
        if (transaction.docChanged) lastPositionUse = undefined;
        continue;
      }
      const id = positionRecentId(use.cue);
      const previous = !use.inserted && lastPositionUse?.line === use.line ? lastPositionUse : undefined;
      // Refining one new cue replaces its intermediate preset, while previously used presets stay available.
      const replaceable = !readRecentIds(update.view).includes(id) || (previous?.id === id && previous.replaceable);
      recordRecent(update.view, id, previous?.replaceable ? previous.id : undefined);
      lastPositionUse = { line: use.line, id, replaceable };
    }
  });

  function readPositionTarget(view: EditorView, at: number): PositionTarget | undefined {
    const { from, to, number, text } = view.state.doc.lineAt(at);
    const prefix = positionStartPattern?.exec(text)?.[0];
    if (!prefix) return undefined;
    const cue = parsePositionCue(text.slice(prefix.length));
    return cue && { from, to, prefix, cue, line: number };
  }

  const cueLine = Decoration.line({ class: "cm-position-cue-line" });
  const cueText = Decoration.mark({ class: "cm-position-cue-text" });

  function decorateCues(view: EditorView) {
    const ranges = [];
    let lastLine = 0;
    for (const { from, to } of view.visibleRanges) {
      const endLine = view.state.doc.lineAt(to).number;
      for (let number = Math.max(lastLine + 1, view.state.doc.lineAt(from).number); number <= endLine; number++) {
        const line = view.state.doc.line(number);
        const cue = readPositionTarget(view, line.from);
        if (cue) ranges.push(cueLine.range(line.from), cueText.range(line.from, line.to));
      }
      lastLine = endLine;
    }
    return Decoration.set(ranges, true);
  }

  const positionCueDecorations = ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = decorateCues(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = decorateCues(update.view);
    }
  }, { decorations: (plugin) => plugin.decorations });

  const rememberPosition = StateEffect.define<number | null>();
  const recentPosition = StateField.define<number | null>({
    create: () => null,
    update(current, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(rememberPosition)) return effect.value;
      }
      return transaction.docChanged || !transaction.newSelection.eq(transaction.startState.selection) ? null : current;
    },
  });
  const setSelection = StateEffect.define<PickerSelection | null>();
  const field = StateField.define<PickerSelection | null>({
    create: () => null,
    update(current, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(setSelection)) return effect.value;
      }
      return transaction.docChanged || !transaction.newSelection.eq(transaction.startState.selection) ? null : current;
    },
    provide: (stateField) => showTooltip.from(stateField, (selection) =>
      selection && { pos: selection.pos, create: createTooltip },
    ),
  });

  function apply(view: EditorView, selection: PickerSelection, option: MarkerOption) {
    if (view.state.readOnly) return;
    const { target } = selection;
    if ("openPositionMap" in option) {
      view.dispatch({ effects: setSelection.of(null) });
      openPositionMap?.(view, target?.line);
      return;
    }
    if ("cue" in option) {
      if (!target) return;
      const label = formatPositionCue(option.cue);
      const insert = target.prefix + label;
      const effects = [
        setSelection.of(null), rememberPosition.of(target.from),
        recordPositionMarker.of({ cue: option.cue, line: target.line }), EditorView.announce.of(label),
      ];
      if (view.state.sliceDoc(target.from, target.to) === insert) {
        view.dispatch({ effects });
        return;
      }
      const changes = view.state.changes({
        from: target.from, to: target.to, insert,
      });
      view.dispatch({
        changes,
        selection: view.state.selection.map(changes, 1),
        effects,
        userEvent: "input.marker",
      });
      return;
    }
    const positionLine = option.position ? view.state.doc.lineAt(view.state.selection.main.head) : null;
    const effects: StateEffect<unknown>[] = [setSelection.of(null), rememberPosition.of(positionLine?.from ?? null)];
    if (option.position && positionLine) {
      effects.push(
        recordPositionMarker.of({ cue: option.position, line: positionLine.number, inserted: true }),
        EditorView.announce.of(formatPositionCue(option.position)),
      );
    }
    if (option.pairedEnd) effects.push(EditorView.announce.of(t("liveEditor.markerPicker.pairInserted")));
    view.dispatch({
      ...insertMarker(view, option),
      effects,
      userEvent: "input.marker",
      scrollIntoView: true,
    });
    if (!option.position) recordRecent(view, option.recentId);
  }

  function select(view: EditorView, selection: PickerSelection) {
    const group = selection.groups[selection.category];
    const option = group.options[selection.option];
    view.dispatch({
      effects: [
        setSelection.of(selection),
        EditorView.announce.of(`${group.label} · ${option?.label ?? t("liveEditor.markerPicker.recentEmpty")}`),
      ],
    });
  }

  function openPicker(view: EditorView) {
    const pos = view.state.selection.main.head;
    const lastPosition = view.state.field(recentPosition);
    const positionAtCursor = readPositionTarget(view, pos);
    const target = positionAtCursor ??
      (lastPosition === null ? undefined : readPositionTarget(view, lastPosition));

    // Nearby position details can stay open while the caret is on dialogue.
    // The number shortcuts belong to the caret's line, independently of the visible groups.
    const recent = positionAtCursor ? undefined : recentGroup(view);
    const available: PickerGroup[] = target
      ? positionGroups(target.cue, t, Boolean(openPositionMap))
      : recent ? [recent, ...groups] : groups;
    select(view, {
      groups: available,
      recentOptions: recent?.options ?? [],
      target,
      pos,
      category: 0,
      option: available[0].initialOption ?? 0,
    });
  }

  function createTooltip(view: EditorView) {
    const dom = view.dom.ownerDocument.createElement("div");
    dom.className = "cm-marker-picker";
    const initial = view.state.field(field)!;
    if (initial.target) {
      const heading = dom.appendChild(dom.ownerDocument.createElement("div"));
      heading.className = "cm-marker-picker-help";
      heading.style.borderTop = "none";
      heading.textContent = `${t("liveEditor.markerPicker.category.position")} · ${formatPositionCue(initial.target.cue)}`;
    }
    const categoryBar = dom.appendChild(dom.ownerDocument.createElement("div"));
    categoryBar.className = "cm-marker-picker-categories";
    const body = dom.appendChild(dom.ownerDocument.createElement("div"));
    body.className = "cm-marker-picker-body";
    const list = body.appendChild(dom.ownerDocument.createElement("div"));
    list.className = "cm-marker-picker-options";
    list.setAttribute("role", "listbox");
    const preview = body.appendChild(dom.ownerDocument.createElement("div"));
    preview.className = "cm-marker-picker-preview";
    preview.setAttribute("aria-hidden", "true");
    preview.hidden = true;
    const compass = preview.appendChild(dom.ownerDocument.createElement("div"));
    compass.className = "cm-marker-picker-compass";
    let listenerCanvas: HTMLCanvasElement | undefined;
    let paintedHeightPreview: boolean | undefined;
    const heightGuides = compass.appendChild(dom.ownerDocument.createElement("div"));
    heightGuides.className = "cm-marker-picker-height-guides";
    heightGuides.hidden = true;
    const heightLabels = (Object.keys(previewHeightLevel) as (keyof typeof previewHeightLevel)[]).map((height) => {
      const guide = heightGuides.appendChild(dom.ownerDocument.createElement("div"));
      guide.className = "cm-marker-picker-height-guide";
      guide.style.top = `${previewHeightLevel[height]}%`;
      guide.dataset.height = height;
      const label = guide.appendChild(dom.ownerDocument.createElement("span"));
      label.textContent = t(`liveEditor.positionMap.${height}`);
      return guide;
    });
    const front = compass.appendChild(dom.ownerDocument.createElement("span"));
    front.className = "cm-marker-picker-front";
    front.textContent = t("liveEditor.markerPicker.direction.front");
    const otherPoint = compass.appendChild(dom.ownerDocument.createElement("span"));
    otherPoint.className = "cm-marker-picker-dot cm-marker-picker-dot-other";
    const activePoint = compass.appendChild(dom.ownerDocument.createElement("span"));
    activePoint.className = "cm-marker-picker-dot cm-marker-picker-dot-active";
    const caption = preview.appendChild(dom.ownerDocument.createElement("div"));
    caption.className = "cm-marker-picker-caption";
    const help = dom.appendChild(dom.ownerDocument.createElement("div"));
    help.className = "cm-marker-picker-help";
    dom.addEventListener("mousedown", (event) => event.preventDefault());

    function previewOption(option: MarkerOption | undefined, target?: PositionTarget, heightPreview = false) {
      const cue = option && "cue" in option ? option.cue
        : option && "position" in option ? option.position ?? target?.cue
          : target?.cue;
      preview.hidden = !cue;
      body.classList.toggle("cm-marker-picker-body-with-preview", Boolean(cue));
      if (!cue) return;
      if (!listenerCanvas) {
        listenerCanvas = dom.ownerDocument.createElement("canvas");
        listenerCanvas.className = "cm-marker-picker-listener";
        heightGuides.after(listenerCanvas);
      }
      if (paintedHeightPreview !== heightPreview) {
        drawSeatedListener(listenerCanvas, { yaw: 0, pitch: heightPreview ? 0 : 60 }, !heightPreview);
        paintedHeightPreview = heightPreview;
      }
      compass.dataset.view = heightPreview ? "height" : "direction";
      heightGuides.hidden = !heightPreview;
      front.hidden = heightPreview;
      const endpoint = option && "endpoint" in option && option.endpoint === "to" ? "to" : "from";
      const point = cue.mode === "fixed" ? cue.point : cue[endpoint];
      const alternate = cue.mode === "move" ? cue[endpoint === "from" ? "to" : "from"] : undefined;
      otherPoint.hidden = !alternate;
      if (heightPreview) {
        const height = point.height ?? "level";
        heightLabels.forEach((guide) => {
          guide.dataset.selected = String(guide.dataset.height === height);
        });
        placeHeightPreviewPoint(activePoint, point, 88);
        if (alternate) placeHeightPreviewPoint(otherPoint, alternate, 70);
      } else {
        placePreviewPoint(activePoint, point);
        if (alternate) placePreviewPoint(otherPoint, alternate);
      }
      caption.textContent = formatPositionCue(cue);
    }

    let pointerPosition: { x: number; y: number } | undefined;
    let hoveredOption: MarkerOption | undefined;

    function showPointerPreview(optionIndex?: number) {
      const selection = view.state.field(field, false);
      if (!selection) return;
      const group = selection.groups[selection.category];
      const option = optionIndex === undefined ? undefined : group.options[optionIndex];
      const candidate = option && ("position" in option || "cue" in option) ? option : undefined;
      if (candidate === hoveredOption) return;
      hoveredOption = candidate;
      previewOption(candidate ?? group.options[selection.option], selection.target, group.heightPreview);
    }

    list.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse") return;
      const { clientX: x, clientY: y } = event;
      // Rebuilding or scrolling rows beneath a stationary pointer must not override keyboard selection.
      if (pointerPosition?.x === x && pointerPosition?.y === y) return;
      pointerPosition = { x, y };
      const row = (event.target as Element).closest<HTMLElement>("[data-option-index]");
      showPointerPreview(row && list.contains(row) ? Number(row.dataset.optionIndex) : undefined);
    });
    list.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "mouse") return;
      pointerPosition = undefined;
      showPointerPreview();
    });

    function render(selection: PickerSelection | null) {
      if (!selection) return;
      hoveredOption = undefined;
      categoryButtons.forEach((button, index) => {
        button.setAttribute("aria-pressed", String(index === selection.category));
      });
      const group = selection.groups[selection.category];
      const selected = group.options[selection.option];
      const keys = t("liveEditor.markerPicker.keys");
      previewOption(selected, selection.target, group.heightPreview);
      const hint = selected && "position" in selected && selected.position
        ? t("liveEditor.positionMap.detailsShortcut")
        : selected && "pairedEnd" in selected && selected.pairedEnd
          ? t("liveEditor.markerPicker.pairHint")
          : "";
      const shortcut = selection.recentOptions.length
        ? t("liveEditor.markerPicker.recentShortcut")
        : "";
      help.textContent = [shortcut, hint, keys].filter(Boolean).join(" · ");
      list.setAttribute("aria-label", group.label);
      if (!group.options.length) {
        list.removeAttribute("role");
        const empty = dom.ownerDocument.createElement("div");
        empty.className = "cm-marker-picker-empty";
        empty.textContent = t("liveEditor.markerPicker.recentEmpty");
        list.replaceChildren(empty);
        return;
      }
      list.setAttribute("role", "listbox");
      list.replaceChildren(...group.options.map((option, index) => {
        const row = dom.ownerDocument.createElement("button");
        row.type = "button";
        row.tabIndex = -1;
        row.setAttribute("role", "option");
        row.dataset.optionIndex = String(index);
        row.setAttribute("aria-selected", String(index === selection.option));
        row.textContent = option.label;
        if (group.isRecent) {
          const number = String(index + 1);
          row.className = "cm-marker-picker-recent-option";
          row.setAttribute("aria-keyshortcuts", number);
          const badge = dom.ownerDocument.createElement("kbd");
          badge.textContent = number;
          badge.setAttribute("aria-hidden", "true");
          row.appendChild(badge);
        }
        row.addEventListener("click", () => apply(view, selection, option));
        return row;
      }));
      const active = list.children[selection.option] as HTMLElement;
      if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop;
      const overflow = active.offsetTop + active.offsetHeight - list.clientHeight;
      if (overflow > list.scrollTop) list.scrollTop = overflow;
    }

    const categoryButtons = initial.groups.map((group, index) => {
      const button = categoryBar.appendChild(dom.ownerDocument.createElement("button"));
      button.type = "button";
      button.tabIndex = -1;
      button.textContent = group.label;
      button.addEventListener("click", () => {
        const current = view.state.field(field);
        if (current) select(view, { ...current, category: index, option: group.initialOption ?? 0 });
      });
      return button;
    });
    render(view.state.field(field));

    return {
      dom,
      update(update: ViewUpdate) {
        const current = update.state.field(field, false);
        if (current && current !== update.startState.field(field, false)) render(current);
      },
    };
  }

  return [
    field,
    recentPosition,
    trackPositionUse,
    positionStartPattern ? positionCueDecorations : [],
    pairedMarkerDeletion(normalizedConfigs, pairEnds, t("liveEditor.markerPicker.pairRemoved")),
    Prec.highest(EditorView.domEventHandlers({
      keydown(event, view) {
        if (view.state.readOnly || event.isComposing || event.keyCode === 229 || view.composing) return false;
        if (event.repeat && handledKeys.has(event.key)) return true;
        if (!event.repeat) handledKeys.delete(event.key);
        const current = view.state.field(field);
        if (!current) {
          if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
          openPicker(view);
          handledKeys.add("Tab");
          return true;
        }

        if (event.altKey || event.ctrlKey || event.metaKey) return false;
        const { key } = event;
        const activeGroups = current.groups;
        const options = activeGroups[current.category].options;
        const selected = options[current.option];
        const count = options.length;
        if (/^[1-9]$/.test(key)) {
          const recent = current.recentOptions[Number(key) - 1];
          if (recent) {
            apply(view, current, recent);
            handledKeys.add(key);
            return true;
          }
        }
        if (key === "Tab" && !event.shiftKey && selected && "position" in selected && selected.position) {
          apply(view, current, selected);
          openPicker(view);
          handledKeys.add("Tab");
          return true;
        }
        if (key === "Tab" || key === "Escape") {
          view.dispatch({ effects: setSelection.of(null) });
          if (key === "Escape") view.setTabFocusMode(2000);
          return key === "Escape";
        }
        if (key === "ArrowLeft" || key === "ArrowRight") {
          const delta = key === "ArrowLeft" ? -1 : 1;
          const category = (current.category + delta + activeGroups.length) % activeGroups.length;
          select(view, { ...current, category, option: activeGroups[category].initialOption ?? 0 });
          return true;
        }
        if (key === "ArrowUp" || key === "ArrowDown" || key === "Home" || key === "End") {
          if (!count) return true;
          const delta = key === "ArrowUp" ? -1 : 1;
          const option = key === "Home" ? 0 : key === "End" ? count - 1 : (current.option + delta + count) % count;
          select(view, { ...current, option });
          return true;
        }
        if (key === "Enter" && selected) {
          apply(view, current, selected);
          return true;
        }
        if (key === "Enter") {
          view.dispatch({ effects: setSelection.of(null) });
          return false;
        }
        if (key.length === 1 || key === "Backspace" || key === "Delete") {
          view.dispatch({ effects: setSelection.of(null) });
        }
        return false;
      },
      keyup(event) {
        handledKeys.delete(event.key);
        return false;
      },
      blur(_event, view) {
        handledKeys.clear();
        if (view.state.field(field, false)) view.dispatch({ effects: setSelection.of(null) });
      },
      mousedown(_event, view) {
        if (view.state.field(field) || view.state.field(recentPosition) !== null) {
          view.dispatch({ effects: [setSelection.of(null), rememberPosition.of(null)] });
        }
        return false;
      },
    })),
    EditorView.theme({
      ".cm-line.cm-position-cue-line": {
        boxShadow: "inset 3px 0 hsl(var(--primary))",
        backgroundColor: "hsl(var(--primary) / 0.1)",
      },
      ".cm-position-cue-text": {
        color: "hsl(var(--foreground))", fontWeight: "700",
        backgroundColor: "hsl(var(--primary) / 0.16)", borderRadius: "0.25rem",
      },
      ".cm-tooltip.cm-marker-picker": {
        width: "max-content",
        maxWidth: "min(24rem, calc(100vw - 1.5rem))",
        padding: "0.375rem",
        border: "1px solid hsl(var(--border))",
        borderRadius: "0.5rem",
        backgroundColor: "hsl(var(--card))",
        color: "hsl(var(--card-foreground))",
        boxShadow: "0 6px 18px rgb(0 0 0 / 0.18)",
        fontFamily: "inherit",
        fontSize: "0.8125rem",
      },
      ".cm-marker-picker-categories": {
        display: "flex", flexWrap: "wrap", gap: "0.125rem", paddingBottom: "0.25rem",
        borderBottom: "1px solid hsl(var(--border))",
      },
      ".cm-marker-picker-body-with-preview": {
        display: "grid", gridTemplateColumns: "minmax(5.5rem, 1fr) 7.75rem", alignItems: "start",
      },
      ".cm-marker-picker-preview": {
        marginLeft: "0.3rem", padding: "0.4rem 0.25rem 0.2rem",
        borderLeft: "1px solid hsl(var(--border))", textAlign: "center", pointerEvents: "none",
      },
      ".cm-marker-picker-compass": {
        position: "relative", aspectRatio: "1", width: "5.5rem", margin: "0.6rem auto 0.4rem",
        borderRadius: "50%",
        background: `radial-gradient(circle,
          hsl(var(--muted-foreground) / 0.6) 0 2px, transparent 2px 22%,
          hsl(var(--border)) 22% 24%, transparent 24% 46%,
          hsl(var(--border)) 46% 48%, transparent 48% 69%,
          hsl(var(--border)) 69% 71%, transparent 71%),
          linear-gradient(90deg, transparent 49%, hsl(var(--border)) 49% 51%, transparent 51%),
          linear-gradient(transparent 49%, hsl(var(--border)) 49% 51%, transparent 51%)`,
      },
      '.cm-marker-picker-compass[data-view="height"]': {
        borderRadius: "0.4rem", background: "hsl(var(--muted) / 0.45)",
      },
      ".cm-marker-picker-height-guides": {
        position: "absolute", inset: "0",
      },
      ".cm-marker-picker-height-guide": {
        position: "absolute", left: "0.2rem", right: "0.2rem", transform: "translateY(-50%)",
        display: "flex", gap: "0.15rem", alignItems: "center",
        color: "hsl(var(--muted-foreground))", fontSize: "0.68rem",
      },
      ".cm-marker-picker-height-guide::after": {
        content: '""', flex: "1", borderTop: "1px dashed hsl(var(--muted-foreground) / 0.5)",
      },
      '.cm-marker-picker-height-guide[data-selected="true"]': {
        color: "hsl(var(--card-foreground))", fontWeight: "700",
      },
      '.cm-marker-picker-height-guide[data-selected="true"]::after': {
        borderTop: "2px solid hsl(var(--primary))",
      },
      ".cm-marker-picker-listener": {
        position: "absolute", left: "50%", top: "50%", width: "3.35rem", height: "3.35rem",
        transform: seatedListenerAlignment, filter: "drop-shadow(0 1px 2px rgb(0 0 0 / 0.35))",
      },
      ".cm-marker-picker-front": {
        position: "absolute", left: "50%", top: "-0.55rem", transform: "translateX(-50%)", whiteSpace: "nowrap",
        color: "hsl(var(--card-foreground))", fontSize: "0.7rem", fontWeight: "600",
      },
      ".cm-marker-picker-dot": {
        position: "absolute", width: "0.6rem", height: "0.6rem", borderRadius: "50%",
        transform: "translate(-50%, -50%)", lineHeight: "0.6rem", fontSize: "0.6rem", fontWeight: "bold",
      },
      ".cm-marker-picker-dot-active": {
        width: "1rem", height: "1rem", lineHeight: "1rem", fontSize: "0.75rem",
        backgroundColor: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))",
        outline: "2px solid hsl(var(--primary))", outlineOffset: "2px",
        boxShadow: "0 0 0 6px hsl(var(--primary) / 0.22)",
      },
      '.cm-marker-picker-dot-active[data-distance="ear"]': {
        width: "0.8rem", height: "0.8rem", lineHeight: "0.8rem",
        outlineOffset: "1px", boxShadow: "0 0 0 3px hsl(var(--primary) / 0.22)",
      },
      ".cm-marker-picker-dot-other": { backgroundColor: "hsl(var(--muted-foreground))", color: "hsl(var(--background))" },
      ".cm-marker-picker-caption": {
        display: "inline-block", padding: "0.15rem 0.45rem", borderRadius: "0.35rem",
        backgroundColor: "hsl(var(--primary))", color: "hsl(var(--primary-foreground))",
        fontSize: "0.75rem", fontWeight: "700", lineHeight: "1.3", overflowWrap: "anywhere",
      },
      "@media (forced-colors: active)": {
        ".cm-marker-picker-dot-active": { outlineColor: "Highlight", border: "1px solid CanvasText" },
        ".cm-position-cue-text": { outline: "1px solid Highlight" },
      },
      ".cm-marker-picker-options": {
        position: "relative", display: "grid", maxHeight: "min(12rem, 32vh)", overflowY: "auto",
        paddingBlock: "0.25rem",
      },
      ".cm-marker-picker-empty": {
        padding: "0.3rem 0.45rem", color: "hsl(var(--muted-foreground))",
      },
      ".cm-marker-picker-recent-option": {
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.75rem",
      },
      ".cm-marker-picker-recent-option kbd": {
        minWidth: "1.25rem", flexShrink: "0", paddingInline: "0.2rem",
        border: "1px solid hsl(var(--border))", borderRadius: "0.25rem", textAlign: "center",
        backgroundColor: "hsl(var(--card))", color: "hsl(var(--card-foreground))",
      },
      ".cm-marker-picker button": {
        padding: "0.2rem 0.45rem", borderRadius: "0.25rem", textAlign: "start",
      },
      ".cm-marker-picker button:hover": { backgroundColor: "hsl(var(--muted))" },
      ".cm-marker-picker button[aria-pressed=true], .cm-marker-picker button[aria-selected=true]": {
        backgroundColor: "hsl(var(--accent))", color: "hsl(var(--accent-foreground))", fontWeight: "600",
      },
      ".cm-marker-picker-help": {
        borderTop: "1px solid hsl(var(--border))", padding: "0.35rem 0.45rem 0.1rem",
        color: "hsl(var(--muted-foreground))", fontSize: "0.75rem",
      },
    }),
  ];
}
