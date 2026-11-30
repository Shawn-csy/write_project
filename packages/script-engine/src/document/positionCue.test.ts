import { describe, expect, it } from "vitest";
import { parseScreenplay } from "../parser/parseScreenplay";
import { formatPositionCue, parsePositionCue, positionAtLine, readPositionSpans } from "./positionCue";

describe("spatial position cues", () => {
  it("keeps legacy ear cues and round-trips explicit movement", () => {
    expect(parsePositionCue("左耳")).toEqual({ mode: "fixed", point: { direction: "left", distance: "ear" } });
    const cue = parsePositionCue("左耳 -> 右後・遠・低")!;
    expect(cue).toEqual({
      mode: "move", from: { direction: "left", distance: "ear" },
      to: { direction: "backRight", distance: "far", height: "low" },
    });
    expect(formatPositionCue(cue)).toBe("左・貼耳 → 右後・遠・低");
    expect(formatPositionCue({ mode: "fixed", point: { direction: "right", distance: "ear" } })).toBe("右・貼耳");
    expect(parsePositionCue("左・近・遠")).toBeUndefined();
    expect(parsePositionCue("左 →")).toBeUndefined();
  });

  it("keeps original script line numbers, stops at chapters or standalone cues, and ignores inline mentions", () => {
    const content = [
      "Title: Position test", "", "1. 開場", "＠左耳", "第一句 @右",
      "@這句隨意", ">>SE 風", "@左・近・高 → 右・遠・低", "第二句", "<<SE",
      "2. 下一幕", "第三句", "@後・一般", "最後一句",
    ].join("\n");
    const { ast } = parseScreenplay(content);
    const spans = readPositionSpans(ast);
    expect(spans.map(({ startLine, endLine }) => [startLine, endLine])).toEqual([[4, 5], [8, 10], [13, 14]]);
    expect(positionAtLine(spans, 5)?.cue).toEqual(parsePositionCue("左耳"));
    expect(positionAtLine(spans, 6)).toBeUndefined();
    expect(positionAtLine(spans, 9)?.cue).toEqual(parsePositionCue("左・近・高 → 右・遠・低"));
    expect(positionAtLine(spans, 11)).toBeUndefined();
    expect(positionAtLine(spans, 12)).toBeUndefined();
  });

  it("uses the active theme prefix and leaves competing block rules alone", () => {
    const text = "@左耳\n!近\n!左・近\n#D 我在右邊";
    const { ast } = parseScreenplay(text, [
      { id: "rule-position", matchMode: "prefix", start: "!", isBlock: true },
      { id: "dialogue", matchMode: "prefix", start: "#D", parseAs: "dialogue" },
    ]);
    expect(readPositionSpans(ast).map(({ startLine, endLine }) => [startLine, endLine])).toEqual([[3, 4]]);
    expect(readPositionSpans(parseScreenplay("@左", []).ast)).toEqual([]);
  });
});
