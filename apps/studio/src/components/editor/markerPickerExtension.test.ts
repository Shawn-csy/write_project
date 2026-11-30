import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../i18n/locales/zh-TW";
import { defaultMarkerConfigs } from "../../constants/defaultMarkerRules";
import { markerPickerExtension } from "./markerPickerExtension";
import { drawSeatedListener } from "./SeatedListener";

vi.mock("./SeatedListener", async (importOriginal) => ({
  ...await importOriginal<typeof import("./SeatedListener")>(),
  drawSeatedListener: vi.fn(),
}));

function translate(key: string) {
  return key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown>)[part], messages) as string;
}

describe("marker picker keyboard workflow", () => {
  let view: EditorView;

  function openEditor(doc: string, anchor: number, head = anchor, scriptId?: string) {
    view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: { anchor, head },
        extensions: markerPickerExtension(defaultMarkerConfigs, translate, undefined, scriptId),
      }),
    });
    view.focus();
  }

  function press(key: string, options: KeyboardEventInit = {}) {
    return !view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true, ...options,
    }));
  }

  function activeOption() {
    return document.querySelector('[role="option"][aria-selected="true"]')?.textContent;
  }

  afterEach(() => {
    view.destroy();
  });

  it("moves through categories and options, then wraps the selected text and keeps focus", () => {
    openEditor("先等等", 1, 3);
    expect(press("Tab")).toBe(true);
    expect(document.querySelector(".cm-marker-picker-empty")?.textContent).toBe("還沒有用過的標記");
    press("ArrowRight");
    expect(activeOption()).toBe("左");
    press("ArrowRight");
    expect(activeOption()).toBe("單獨效果音");
    expect(document.querySelector(".cm-marker-picker-preview")).toHaveAttribute("hidden");
    press("ArrowRight");
    press("ArrowDown");
    expect(activeOption()).toBe("一般語氣/動作指示");
    press("Enter");
    expect(activeOption()).toBeUndefined();
    expect(view.state.doc.toString()).toBe("先(等等)");
    expect(document.activeElement).toBe(view.contentDOM);
    const { from } = view.state.selection.main;
    view.dispatch({ changes: { from, insert: "一下" } });
    expect(view.state.doc.toString()).toBe("先(等等一下)");
  });

  it("applies the chosen position above the dialogue and resumes at the start of that dialogue", () => {
    openEditor("你好", 0);
    press("Tab");
    press("ArrowRight");
    const options = [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
    expect(options).not.toContain("左耳");
    expect(options).not.toContain("右耳");
    const listener = document.querySelector(".cm-marker-picker-listener");
    expect(listener).toBeInstanceOf(HTMLCanvasElement);
    expect(drawSeatedListener).toHaveBeenCalledWith(listener, { yaw: 0, pitch: 60 }, true);
    expect(document.querySelector(".cm-marker-picker-dot-active")).toHaveAttribute("data-direction", "left");
    press("ArrowDown");
    press("ArrowDown");
    expect(activeOption()).toBe("右");
    expect(document.querySelector(".cm-marker-picker-listener")).toBe(listener);
    expect(document.querySelector(".cm-marker-picker-dot-active")).toHaveAttribute("data-direction", "right");
    expect(view.state.doc.toString()).toBe("你好");
    press("Enter");
    expect(document.querySelector(".cm-marker-picker-preview")).toBeNull();
    expect(view.state.doc.toString()).toBe("@右\n你好");
    expect(view.state.selection.main.head).toBe("@右\n".length);
  });

  it("opens only position options on the second Tab and updates the same cue", () => {
    openEditor("你好", 2);
    press("Tab");
    press("ArrowRight");
    press("Tab");
    expect(view.state.doc.toString()).toBe("@左\n你好");
    expect(activeOption()).toBe("未指定");
    expect(document.querySelector('[role="listbox"]')).toHaveAttribute("aria-label", "距離");
    expect(document.querySelector(".cm-marker-picker-categories")?.textContent).not.toContain("音效");
    press("ArrowDown");
    press("ArrowDown");
    press("Enter");
    expect(view.state.doc.toString()).toBe("@左・近\n你好");

    press("Tab");
    press("ArrowRight");
    press("ArrowDown");
    expect(document.querySelector(".cm-marker-picker-caption")?.textContent).toBe("左・近・高");
    expect(view.state.doc.toString()).toBe("@左・近\n你好");
    press("Enter");
    expect(document.querySelector(".cm-marker-picker-preview")).toBeNull();
    expect(view.state.doc.toString()).toBe("@左・近・高\n你好");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it("shows the listener from behind and highlights the selected height", () => {
    openEditor("@左・近\n你好", 1);
    press("Tab");
    const compass = document.querySelector(".cm-marker-picker-compass");
    const listener = compass?.querySelector("canvas");
    expect(compass).toHaveAttribute("data-view", "direction");
    press("ArrowRight");
    expect(compass).toHaveAttribute("data-view", "height");
    expect(drawSeatedListener).toHaveBeenCalledWith(listener, { yaw: 0, pitch: 0 }, false);
    expect(compass?.querySelector(".cm-marker-picker-height-guides")?.textContent).toBe("高平低");
    expect(compass?.querySelector('[data-selected="true"]')).toHaveTextContent("平");
    press("ArrowDown");
    expect(compass?.querySelector('[data-selected="true"]')).toHaveTextContent("高");
    press("ArrowDown");
    press("ArrowDown");
    expect(compass?.querySelector('[data-selected="true"]')).toHaveTextContent("低");
    press("ArrowRight");
    expect(compass).toHaveAttribute("data-view", "direction");
    expect(compass?.querySelector(".cm-marker-picker-height-guides")).toHaveAttribute("hidden");
  });

  it("keeps keyboard previews current while the pointer rests on a different height", () => {
    openEditor("@左\n你好", 1);
    press("Tab");
    press("ArrowRight");
    const list = document.querySelector('[role="listbox"]')!;
    const low = () => list.querySelectorAll('[role="option"]')[3];
    const markedHeight = () => document.querySelector('.cm-marker-picker-height-guide[data-selected="true"]');

    low().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 50, clientY: 100 }));
    expect(markedHeight()).toHaveTextContent("低");
    press("ArrowDown");
    low().dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse", clientX: 50, clientY: 100 }));
    low().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 50, clientY: 100 }));
    expect(markedHeight()).toHaveTextContent("高");

    press("ArrowDown");
    expect(markedHeight()).toHaveTextContent("平");
    low().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 51, clientY: 100 }));
    expect(markedHeight()).toHaveTextContent("低");
    list.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    expect(markedHeight()).toHaveTextContent("平");
  });

  it("keeps left and at-ear distance as separate values in the preview and script", () => {
    openEditor("你好", 2);
    press("Tab");
    press("ArrowRight");
    press("Tab");
    press("ArrowDown");
    expect(activeOption()).toBe("貼耳");
    expect(document.querySelector(".cm-marker-picker-caption")?.textContent).toBe("左・貼耳");
    press("Enter");
    expect(view.state.doc.toString()).toBe("@左・貼耳\n你好");
    expect(view.dom.querySelector(".cm-position-cue-text")?.textContent).toBe("@左・貼耳");
  });

  it("writes the explicit distance when confirming a legacy ear cue", () => {
    openEditor("@左耳\n你好", 1);
    press("Tab");
    expect(activeOption()).toBe("貼耳");
    press("Enter");
    expect(view.state.doc.toString()).toBe("@左・貼耳\n你好");
  });

  it("edits a movement endpoint on a position line without changing the other endpoint", () => {
    openEditor("　＠左・近 → 右・遠\n你好", 3);
    press("Tab");
    expect(document.querySelector('[role="listbox"]')).toHaveAttribute("aria-label", "起點 · 距離");
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowRight");
    expect(document.querySelector('[role="listbox"]')).toHaveAttribute("aria-label", "終點 · 距離");
    press("ArrowUp");
    press("Enter");
    expect(view.state.doc.toString()).toBe("　＠左・近 → 右・一般\n你好");
  });

  it("opens a separate line for a standalone effect without splitting the dialogue", () => {
    openEditor("你好", 1);
    press("Tab");
    press("ArrowRight");
    press("ArrowRight");
    press("Enter");
    expect(view.state.doc.toString()).toBe("你好\n#SE ");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it("inserts continuous sound markers around selected lines and leaves the caret at the sound name", () => {
    const doc = "開場\n第一句\n第二句\n結尾";
    openEditor(doc, doc.indexOf("第一句"), doc.indexOf("結尾"));
    press("Tab");
    press("ArrowRight");
    press("ArrowRight");
    press("ArrowDown");
    expect(activeOption()).toBe("持續音效");
    expect(document.querySelector(".cm-marker-picker-help")?.textContent).toContain("一次插入開始和結束");
    press("Enter");
    expect(view.state.doc.toString()).toBe("開場\n>>SE \n第一句\n第二句\n<<SE\n結尾");
    expect(view.state.selection.main.head).toBe("開場\n>>SE ".length);
  });

  it("creates a start and end for the configured background sound rules", () => {
    openEditor("你好", 2);
    press("Tab");
    for (let step = 0; step < 4; step++) press("ArrowRight");
    expect(activeOption()).toBe("背景音開始");
    press("Enter");
    expect(view.state.doc.toString()).toBe("你好\n//BG \n\n" + defaultMarkerConfigs.find((marker: { id: string }) => marker.id === "rule-bg-end").start);
  });

  it("deletes only the matching nested range boundaries when a whole start line is removed", () => {
    openEditor("開場\n>>SE 外\n>>SE 內\n台詞\n<<SE 內\n<<SE 外\n結尾", 0);
    const start = view.state.doc.line(3);
    view.dispatch({ changes: { from: start.from, to: start.to + 1 }, userEvent: "delete.line" });
    expect(view.state.doc.toString()).toBe("開場\n>>SE 外\n台詞\n<<SE 外\n結尾");
  });

  it("removes the matching start when an end is deleted, without pairing an orphan or a description edit", () => {
    openEditor("<<SE 舊標記\n>>SE 風\n台詞\n<<SE", 0);
    const start = view.state.doc.line(2);
    view.dispatch({ changes: { from: start.to - 1, to: start.to }, userEvent: "delete.backward" });
    expect(view.state.doc.line(4).text).toBe("<<SE");
    const end = view.state.doc.line(4);
    view.dispatch({ changes: { from: end.from - 1, to: end.to }, userEvent: "delete.line" });
    expect(view.state.doc.toString()).toBe("<<SE 舊標記\n台詞");
  });

  it("deletes a paired cue at the marker without selecting the line", () => {
    const doc = "開場\n>>SE 風聲\n台詞\n<<SE 停止\n結尾";
    openEditor(doc, doc.indexOf("<<SE") + 1);
    expect(press("Delete")).toBe(true);
    expect(view.state.doc.toString()).toBe("開場\n台詞\n結尾");
    expect(press("Delete", { repeat: true })).toBe(true);
    expect(view.state.doc.toString()).toBe("開場\n台詞\n結尾");
  });

  it("lets the user backspace inside cue text, while a blank start marker is directly removable", () => {
    const doc = ">>SE 風聲\n台詞\n<<SE";
    openEditor(doc, ">>SE 風聲".length);
    expect(press("Backspace")).toBe(false);
    expect(view.state.doc.toString()).toBe(doc);
    view.dispatch({ changes: { from: ">>SE ".length, to: ">>SE 風聲".length } });
    expect(press("Backspace")).toBe(true);
    expect(view.state.doc.toString()).toBe("台詞");
  });

  it("omits the built-in dialogue shortcut from the script group and from saved recents", () => {
    const scriptId = "hide-dialogue-test";
    const key = `studio.markerPicker.recent:${scriptId}`;
    localStorage.setItem(key, JSON.stringify([JSON.stringify(["dialogue"]), JSON.stringify(["character"])]));
    try {
      openEditor("#D 台詞", 5, 5, scriptId);
      press("Tab");
      expect(document.querySelector('[aria-keyshortcuts="1"]')?.textContent).toBe("角色1");
      expect(document.querySelectorAll('[aria-keyshortcuts]')).toHaveLength(1);
      const scriptGroup = [...document.querySelectorAll<HTMLElement>(".cm-marker-picker-categories button")]
        .find((button) => button.textContent === "台本");
      scriptGroup?.click();
      expect(document.querySelector('[role="listbox"]')).toHaveAttribute("aria-label", "台本");
      expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(["角色"]);
      expect(view.state.doc.toString()).toBe("#D 台詞");
    } finally {
      localStorage.removeItem(key);
    }
  });

  it("opens recent markers first and restores numbered shortcuts for the same script", () => {
    const scriptId = "recent-marker-test";
    const storageKey = `studio.markerPicker.recent:${scriptId}`;
    try {
      openEditor("你好", 2, 2, scriptId);
      press("Tab");
      press("ArrowRight");
      press("ArrowRight");
      press("Enter");
      press("Tab");
      press("ArrowRight");
      press("ArrowRight");
      press("ArrowDown");
      press("Enter");

      view.destroy();
      openEditor("新的台詞", 4, 4, scriptId);
      press("Tab");
      const recent = document.querySelector('[role="listbox"][aria-label="最近使用"]');
      expect(recent?.querySelector('[aria-keyshortcuts="1"]')?.textContent).toBe("持續音效1");
      expect(recent?.querySelector('[aria-keyshortcuts="2"]')?.textContent).toBe("單獨效果音2");
      expect(press("2")).toBe(true);
      expect(press("2", { repeat: true })).toBe(true);
      expect(view.state.doc.toString()).toBe("新的台詞\n#SE ");
      press("Tab");
      expect(document.querySelector('[aria-keyshortcuts="1"]')?.textContent).toBe("單獨效果音1");
      expect(document.querySelectorAll('[aria-keyshortcuts]')).toHaveLength(2);
    } finally {
      localStorage.removeItem(storageKey);
    }
  });

  it("recalls the finished position preset, with its distance and height, after reopening the script", () => {
    const scriptId = "recent-position-test";
    const storageKey = `studio.markerPicker.recent:${scriptId}`;
    try {
      openEditor("你好", 2, 2, scriptId);
      press("Tab");
      press("ArrowRight");
      press("Tab");
      press("ArrowDown");
      press("Enter");
      press("Tab");
      press("ArrowRight");
      press("ArrowDown");
      press("Enter");
      expect(view.state.doc.toString()).toBe("@左・貼耳・高\n你好");

      view.destroy();
      openEditor("下一句", 3, 3, scriptId);
      press("Tab");
      expect(document.querySelector('[aria-keyshortcuts="1"]')?.textContent).toBe("左・貼耳・高1");
      expect(document.querySelectorAll('[aria-keyshortcuts]')).toHaveLength(1);
      press("1");
      expect(view.state.doc.toString()).toBe("@左・貼耳・高\n下一句");

      // Changing this replayed cue keeps the previously used preset available.
      press("Tab");
      press("ArrowRight");
      press("ArrowDown");
      press("Enter");
      view.destroy();
      openEditor("第三句", 3, 3, scriptId);
      press("Tab");
      expect(document.querySelector('[aria-keyshortcuts="1"]')?.textContent).toBe("左・貼耳・平1");
      expect(document.querySelector('[aria-keyshortcuts="2"]')?.textContent).toBe("左・貼耳・高2");
    } finally {
      localStorage.removeItem(storageKey);
    }
  });

  it("recalls the saved position from dialogue even when the last position's details are visible", () => {
    openEditor("你好", 2);
    press("Tab");
    press("ArrowRight");
    press("Tab");
    press("ArrowDown");
    press("Enter");
    press("Tab");
    press("ArrowRight");
    press("ArrowDown");
    press("Enter");
    const completed = "@左・貼耳・高";
    expect(view.state.doc.toString()).toBe(`${completed}\n你好`);

    press("Tab");
    expect(document.querySelector('[role="listbox"]')).toHaveAttribute("aria-label", "距離");
    expect(document.querySelector(".cm-marker-picker-help:last-child")?.textContent).toContain("按 1–9");
    expect(press("1")).toBe(true);
    expect(view.state.doc.toString()).toBe(`${completed}\n${completed}\n你好`);
    expect(view.state.selection.main.head).toBe(view.state.doc.length);

    view.dispatch({ selection: { anchor: 1 } });
    press("Tab");
    expect(document.querySelector('[role="listbox"]')).toHaveAttribute("aria-label", "距離");
    expect(press("1")).toBe(false);
    expect(view.state.doc.toString()).toBe(`${completed}\n${completed}\n你好`);
  });

  it("cancels without modifying the selection or intercepting composition", () => {
    openEditor("你好", 1);
    expect(press("Tab", { isComposing: true })).toBe(false);
    expect(activeOption()).toBeUndefined();
    press("Tab");
    expect(press("Enter", { isComposing: true })).toBe(false);
    press("Escape");
    expect(activeOption()).toBeUndefined();
    expect(view.state.doc.toString()).toBe("你好");
    expect(view.state.selection.main.head).toBe(1);
  });
});
