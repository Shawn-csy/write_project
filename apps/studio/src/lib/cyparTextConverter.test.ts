import { describe, expect, it } from "vitest";
import { convertScriptToCyparText, formatCyparPosition } from "./cyparTextConverter";
import type { MarkerConfig } from "@write/script-engine";

describe("formatCyparPosition", () => {
  it("normalizes aliases, ear positions, and movement to destination-only", () => {
    expect(formatCyparPosition("中間")).toBe("正面");
    expect(formatCyparPosition("正前方")).toBe("正面");
    expect(formatCyparPosition("左邊")).toBe("左");
    expect(formatCyparPosition("背後")).toBe("後");
    expect(formatCyparPosition("左・貼耳")).toBe("左耳");
    expect(formatCyparPosition("右・近")).toBe("右耳");
    expect(formatCyparPosition("正面 → 左")).toBe("→左");
    expect(formatCyparPosition("左・貼耳 → 右・貼耳")).toBe("→右耳");
    expect(formatCyparPosition("→右")).toBe("→右");
  });
});

describe("convertScriptToCyparText", () => {
  it("converts custom markers bound in settings to CYPAR writing format", () => {
    const customRules: MarkerConfig[] = [
      { id: "ch", start: "<t>", matchMode: "prefix", isBlock: true, productionWord: { target: "chapter" } },
      { id: "sc", start: "/sc", matchMode: "prefix", isBlock: true, productionWord: { target: "scene" } },
      { id: "amb", start: "/amb", matchMode: "prefix", isBlock: true, productionWord: { target: "background" } },
      { id: "bgm", start: "<bgm>", end: "</bgm>", matchMode: "range", productionWord: { target: "bgm" } },
      { id: "sfx", start: "/sfx", matchMode: "prefix", isBlock: true, productionWord: { target: "effect" } },
      { id: "cs", start: "<cs>", end: "</cs>", matchMode: "range", productionWord: { target: "continuousEffect" } },
      { id: "pos", start: "/d", matchMode: "prefix", isBlock: true, productionWord: { target: "position" } },
      { id: "pause", start: "/p", matchMode: "prefix", isBlock: true, productionWord: { target: "pause" } },
      { id: "tone", start: "/*", end: "*/", matchMode: "enclosure", productionWord: { target: "performance" } },
      { id: "react", start: "|", end: "|", matchMode: "enclosure", productionWord: { target: "postEffect" } },
    ];

    const source = [
      "Title: 雨天的耳朵小店",
      "",
      "<t> 躲雨",
      "/sc 雨天的小店門口",
      "/amb 雨聲",
      "<bgm> 鋼琴",
      "/sfx 門鈴",
      "/d 正前方",
      "歡迎光臨。外面雨很大吧？",
      "/*遞毛巾*/",
      "/p 3",
      "/d 右・貼耳",
      "<cs> 掏耳",
      "|輕笑|/*小聲*/先坐這邊，我幫你清一下。",
      "</cs>",
      "/d 右・貼耳 → 左・貼耳",
      "換這一邊。",
      "</bgm>",
    ].join("\n");

    const result = convertScriptToCyparText(source, customRules);

    expect(result.copyText).toBe([
      "第1章 躲雨",
      "場景：雨天的小店門口",
      "AMB：雨聲",
      "BGM：鋼琴・開始",
      "SE：門鈴",
      "方位：正面",
      "歡迎光臨。外面雨很大吧？",
      "（遞毛巾）",
      "停頓：3秒",
      "方位：右耳",
      "SE：掏耳・開始",
      "【輕笑】（小聲）先坐這邊，我幫你清一下。",
      "SE：掏耳・結束",
      "方位：→左耳",
      "換這一邊。",
      "BGM：鋼琴・結束",
    ].join("\n"));

    expect(result.previewText).toContain("Title: 雨天的耳朵小店");
    expect(result.previewText).toContain("第1章 躲雨");
    expect(result.convertedCount).toBeGreaterThan(0);
    expect(result.isAlreadyCypar).toBe(false);
  });

  it("converts default numbered chapters and preserves existing Chinese chapter headings", () => {
    const numbered = convertScriptToCyparText("1. 躲雨\n@左耳\n你好");
    expect(numbered.copyText).toBe([
      "第1章 躲雨",
      "方位：左耳",
      "你好",
    ].join("\n"));

    const existing = convertScriptToCyparText(
      "#H 第一章 躲雨\n@左耳\n你好",
      [
        { id: "h", start: "#H", matchMode: "prefix", isBlock: true, parseAs: "scene_heading" },
        { id: "rule-position", start: "@", matchMode: "prefix", isBlock: true },
      ],
    );
    expect(existing.copyText).toBe([
      "第一章 躲雨",
      "方位：左耳",
      "你好",
    ].join("\n"));
  });

  it("auto-infers /p, /d, <t>, /sfx, |...| and /*...*/ even when productionWord is not explicitly set", () => {
    const legacyAudioTheme: MarkerConfig[] = [
      { id: "emotion", label: "情緒", type: "inline", matchMode: "enclosure", start: "/*", end: "*/", isBlock: false },
      { id: "music-1", label: "持續性音效", type: "block", matchMode: "range", start: "<cs>", end: "</cs>", isBlock: true, v2TrackId: "sfx" },
      { id: "space-blank", label: "留白", type: "inline", matchMode: "prefix", start: "/p", isBlock: false },
      { id: "env-tag", label: "場景", type: "block", matchMode: "prefix", start: "<t>", isBlock: true },
      { id: "sfx", label: "一般音效", type: "inline", matchMode: "prefix", start: "/sfx", isBlock: false, v2TrackId: "sfx" },
      { id: "sound-react", label: "聲反", type: "inline", matchMode: "enclosure", start: "|", end: "|", isBlock: false },
      { id: "hint", label: "聲演註解", type: "inline", matchMode: "prefix", start: "/>", isBlock: false },
      { id: "direction", label: "距離方位&", type: "inline", matchMode: "prefix", start: "/d", isBlock: false },
    ];

    const source = [
      "<t>Inside.套房.Night",
      "/SFX 勝利的號角聲",
      "/P1",
      "",
      "/d 中距離，右邊",
      "/D中距離，正前，轉到聽者正面",
      "|長吐氣|哈啊——|笑|打完了。",
      "/*小聲*/好累...",
      "/> 稍微放慢語速",
    ].join("\n");

    const result = convertScriptToCyparText(source, legacyAudioTheme);
    expect(result.copyText).toBe([
      "場景：Inside.套房.Night",
      "SE：勝利的號角聲",
      "停頓：1秒",
      "",
      "方位：中距離，右邊",
      "方位：中距離，正前，轉到聽者正面",
      "【長吐氣】哈啊——【笑】打完了。",
      "（小聲）好累...",
      "（稍微放慢語速）",
    ].join("\n"));
  });
});
