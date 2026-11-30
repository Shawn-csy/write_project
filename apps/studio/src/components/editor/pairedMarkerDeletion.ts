import { buildFlexiblePattern, parseScreenplay, type AstNode, type MarkerConfig } from "@write/script-engine";
import { isolateHistory } from "@codemirror/commands";
import { EditorState, Prec, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const backgroundStartId = "rule-bg-start";
export const backgroundEndId = "rule-bg-end";

export function getMarkerPairEnds(configs: MarkerConfig[]) {
  const ends = new Map<string, string>();
  for (const marker of configs) {
    if (marker.matchMode === "range" && marker.start?.trim() && marker.end?.trim()) {
      ends.set(marker.id, marker.end.trimEnd());
    }
  }
  const backgroundStart = configs.find((marker) => marker.id === backgroundStartId && marker.matchMode === "prefix");
  const backgroundEnd = configs.find((marker) => marker.id === backgroundEndId && marker.matchMode === "prefix");
  if (backgroundStart?.start?.trim() && backgroundEnd?.start?.trim()) {
    ends.set(backgroundStartId, backgroundEnd.start.trimEnd());
  }
  return ends;
}

function readPairs(root: AstNode, pairEnds: Map<string, string>) {
  const pairs: Array<[number, number]> = [];
  const backgroundLines: Array<{ line: number; start: boolean }> = [];
  const pending = [...(root.children ?? [])];

  while (pending.length) {
    const node = pending.pop()!;
    const { startNode, endNode } = node;
    if (node.type === "range" && startNode?.lineStart && endNode?.lineStart &&
      startNode.layerType && pairEnds.has(startNode.layerType)) {
      pairs.push([startNode.lineStart, endNode.lineStart]);
    }
    if (pairEnds.has(backgroundStartId) && node.type === "layer" && node.lineStart &&
      (node.layerType === backgroundStartId || node.layerType === backgroundEndId)) {
      backgroundLines.push({ line: node.lineStart, start: node.layerType === backgroundStartId });
    }
    for (const child of node.children ?? []) pending.push(child);
  }

  const backgroundStarts: number[] = [];
  for (const { line, start } of backgroundLines.sort((a, b) => a.line - b.line)) {
    if (start) backgroundStarts.push(line);
    else {
      const matchedStart = backgroundStarts.pop();
      if (matchedStart !== undefined) pairs.push([matchedStart, line]);
    }
  }
  return pairs;
}

function deleteLines(doc: Text, numbers: Iterable<number>) {
  const changes: { from: number; to: number }[] = [];
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const line = doc.line(number);
    const removal = line.to < doc.length
      ? { from: line.from, to: line.to + 1 }
      : { from: Math.max(0, line.from - 1), to: line.to };
    const previous = changes[changes.length - 1];
    if (previous && previous.to >= removal.from) previous.to = Math.max(previous.to, removal.to);
    else changes.push(removal);
  }
  return changes;
}

export function pairedMarkerDeletion(configs: MarkerConfig[], pairEnds: Map<string, string>, announcement: string) {
  if (!pairEnds.size) return [];
  const tokens = [...pairEnds.values(), ...configs.filter((marker) => pairEnds.has(marker.id)).map((marker) => marker.start!)];
  tokens.sort((a, b) => b.length - a.length);
  const startsWithBoundary = new RegExp(`^\\s*(?:${tokens.map((token) => buildFlexiblePattern(token.trimEnd())).join("|")})`, "i");
  const heldDelete = new WeakMap<EditorView, string>();

  function pairsIn(state: EditorState) {
    return readPairs(parseScreenplay(state.sliceDoc(), configs).ast, pairEnds);
  }

  const deleteAtMarker = Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.repeat) return heldDelete.get(view) === event.key;
      heldDelete.delete(view);
      if ((event.key !== "Backspace" && event.key !== "Delete") ||
        event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
        event.isComposing || event.keyCode === 229 || view.composing) return false;

      const { state } = view;
      const { main, ranges } = state.selection;
      if (state.readOnly || !main.empty || ranges.length !== 1) return false;
      const line = state.doc.lineAt(main.head);
      const tokenEnd = startsWithBoundary.exec(line.text)?.[0].length;
      if (tokenEnd === undefined) return false;
      const offset = main.head - line.from;
      const indent = line.length - line.text.trimStart().length;
      // A new cue may have a trailing space ready for its description.
      const editableBoundaryEnd = line.text.trimEnd().length === tokenEnd ? line.length : tokenEnd;
      if (offset < indent || offset > editableBoundaryEnd) return false;

      const pair = pairsIn(state).find(([start, end]) => start === line.number || end === line.number);
      if (!pair) return false;
      const changes = state.changes(deleteLines(state.doc, pair));
      view.dispatch({
        changes,
        selection: state.selection.map(changes),
        effects: EditorView.announce.of(announcement),
        annotations: isolateHistory.of("full"),
        userEvent: "delete.pairedMarker",
        scrollIntoView: true,
      });
      heldDelete.set(view, event.key);
      return true;
    },
  }));

  const deleteSelectedMarker = EditorState.transactionFilter.of((transaction) => {
    if (!transaction.docChanged || !transaction.isUserEvent("delete") ||
      transaction.isUserEvent("delete.cut") || transaction.isUserEvent("delete.pairedMarker")) {
      return transaction;
    }
    const { doc } = transaction.startState;
    if (!transaction.newDoc.length) return transaction;

    const removedLines = new Set<number>();
    let pureDeletion = true;
    transaction.changes.iterChanges((from, to, _fromNew, _toNew, insert) => {
      if (insert.length) {
        pureDeletion = false;
        return;
      }
      const last = doc.lineAt(to).number;
      for (let number = doc.lineAt(from).number; number <= last; number++) {
        const line = doc.line(number);
        if (startsWithBoundary.test(line.text) &&
          from <= line.from + line.length - line.text.trimStart().length &&
          to >= line.from + line.text.trimEnd().length) {
          removedLines.add(number);
        }
      }
    });
    if (!pureDeletion || !removedLines.size) return transaction;

    const partners = new Set<number>();
    for (const [start, end] of pairsIn(transaction.startState)) {
      if (removedLines.has(start) && !removedLines.has(end)) partners.add(end);
      if (removedLines.has(end) && !removedLines.has(start)) partners.add(start);
    }
    if (!partners.size) return transaction;

    return [transaction, {
      changes: deleteLines(doc, partners),
      effects: EditorView.announce.of(announcement),
      annotations: isolateHistory.of("full"),
    }];
  });
  return [deleteAtMarker, deleteSelectedMarker];
}
