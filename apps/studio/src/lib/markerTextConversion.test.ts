import { CYPAR_MARKER_THEME } from "../constants/builtInMarkerThemes";
import { describe, expect, it } from "vitest";
import { defaultMarkerConfigs } from "../constants/defaultMarkerRules";
import { canMapTextMarker, convertMarkerText, prepareMarkerText, suggestTextMarker, textConversionRules } from "./markerTextConversion";

const custom = [
  { id: "chapter", start: "<t>", isBlock: true },
  { id: "sound", start: "/sfx" },
  { id: "direction", start: "/d" },
  { id: "breath", start: "|", end: "|" },
  { id: "long", matchMode: "range", start: "/begin", pause: "/hold", end: "/end", v2EventKind: "sfx" },
];

function suggest(source: ReturnType<typeof prepareMarkerText>, targetConfigs: unknown) {
  const targets = textConversionRules(targetConfigs);
  return new Map(source.markers.flatMap((marker) => {
    const target = suggestTextMarker(marker, targets);
    return target ? [[marker.rule.id, { target }] as const] : [];
  }));
}

describe("marker text conversion", () => {
  it("converts chapter headings into numbered CYPAR chapters and preserves existing numbers", () => {
    const source = prepareMarkerText("#H 開場\n你好\n#H 第二章　接續\n@左・近", defaultMarkerConfigs);
    const out = convertMarkerText(source.parts, suggest(source, CYPAR_MARKER_THEME.configs));
    expect(out).toEqual({ text: "第1章　開場\n你好\n第二章　接續\n方位：左・近", preserved: 0 });
  });

  it("converts both ways while preserving dialogue, position payloads, metadata and line breaks", () => {
    const original = "Title: /sfx 標題\r\n\r\n  <t> 開場\r\n/sfx 門鈴  \r\n/d 左・貼耳・高\r\n原本的台詞 |吐氣|\r\n";
    const source = prepareMarkerText(original, custom);

    expect(convertMarkerText(source.parts, new Map())).toEqual({ text: original, preserved: 4 });
    const converted = convertMarkerText(source.parts, suggest(source, defaultMarkerConfigs));
    expect(converted).toEqual({
      text: "Title: /sfx 標題\r\n\r\n  #H 開場\r\n#SE 門鈴  \r\n@ 左・貼耳・高\r\n原本的台詞 |吐氣|\r\n",
      preserved: 1,
    });

    const reverse = prepareMarkerText(converted.text, defaultMarkerConfigs);
    expect(convertMarkerText(reverse.parts, suggest(reverse, custom)).text).toBe(original);
  });

  it("maps inline enclosures without swallowing adjacent dialogue", () => {
    const source = prepareMarkerText("你 |吐氣| 好", custom);
    const breath = source.markers[0];
    const targets = textConversionRules(defaultMarkerConfigs);
    const effect = targets.find((rule) => rule.id === "rule-se-single")!;
    const tone = targets.find((rule) => rule.id === "rule-tone-general")!;
    expect(canMapTextMarker(breath, effect)).toBe(false);
    expect(convertMarkerText(source.parts, new Map([["breath", { target: tone }]])).text).toBe("你 (吐氣) 好");
  });

  it("converts start, pause and end with a single range mapping", () => {
    const source = prepareMarkerText("/begin 風聲\n台詞\n/hold 變強\n/end 退場", custom);
    expect(convertMarkerText(source.parts, suggest(source, defaultMarkerConfigs))).toEqual({
      text: ">>SE 風聲\n台詞\n><SE 變強\n<<SE 退場",
      preserved: 0,
    });
    const [noPause] = textConversionRules([{ id: "range", matchMode: "range", start: "start", end: "end" }]);
    expect(canMapTextMarker(source.markers[0], noPause)).toBe(false);
  });

  it("keeps regex markers whose payload cannot be determined and verifies target templates", () => {
    const rules = [
      { id: "one", regex: "^~ (.+)$", isBlock: true },
      { id: "multiple", regex: "^! (.+): (.+)$", isBlock: true },
      { id: "literal", regex: "^/p1$", isBlock: true },
    ];
    const source = prepareMarkerText("~ 轉身\n! Alice: 你好\n/p1", rules);
    const [target] = textConversionRules([{ id: "target", regex: "^<([^>]*)>$", isBlock: true }]);
    const mapping = new Map(rules.map(({ id }) => [id, { target, template: "<{{content}}>" }]));
    expect(convertMarkerText(source.parts, mapping)).toEqual({ text: "<轉身>\n! Alice: 你好\n<>", preserved: 1 });
    mapping.set("one", { target, template: "{{content}}" });
    expect(convertMarkerText(source.parts, mapping).text).toBe("~ 轉身\n! Alice: 你好\n<>");
  });
});
