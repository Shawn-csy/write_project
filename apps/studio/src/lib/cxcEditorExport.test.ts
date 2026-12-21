import { describe, expect, it, vi } from "vitest";
import { buildCxcEditorExport, copyCxcExportToClipboard } from "./cxcEditorExport";
import type { MarkerConfig } from "../types/script";

const CXC_TEST_MARKERS: MarkerConfig[] = [
  {
    id: "bold",
    label: "粗體",
    type: "inline",
    matchMode: "enclosure",
    start: "**",
    end: "**",
    priority: 100,
    style: { fontWeight: "bold" },
  },
  {
    id: "italic",
    label: "斜體",
    type: "inline",
    matchMode: "enclosure",
    start: "*",
    end: "*",
    priority: 90,
    style: { fontStyle: "italic" },
  },
  {
    id: "underline",
    label: "底線",
    type: "inline",
    matchMode: "enclosure",
    start: "__",
    end: "__",
    priority: 95,
    style: { textDecoration: "underline" },
  },
  {
    id: "strike",
    label: "刪除線",
    type: "inline",
    matchMode: "enclosure",
    start: "~~",
    end: "~~",
    priority: 94,
    style: { textDecoration: "line-through" },
  },
  {
    id: "quote",
    label: "引言",
    type: "block",
    isBlock: true,
    matchMode: "prefix",
    start: "> ",
    priority: 80,
    style: { borderLeft: "2px solid currentColor", paddingLeft: "8px" },
  },
  {
    id: "center",
    label: "置中",
    type: "block",
    isBlock: true,
    matchMode: "prefix",
    start: ":: ",
    priority: 75,
    style: { textAlign: "center" },
  },
  {
    id: "hr",
    label: "水平線",
    type: "block",
    isBlock: true,
    matchMode: "prefix",
    start: "---",
    priority: 85,
    style: { borderBottom: "1px solid currentColor" },
  },
];

describe("buildCxcEditorExport", () => {
  it("converts inline bold, italic, underline, and strikethrough markers into clean semantic HTML", () => {
    const content = "這是**粗體**、*斜體*、__底線__與~~刪除線~~測試。";
    const result = buildCxcEditorExport(content, CXC_TEST_MARKERS);

    expect(result.html).toBe(
      "<p>這是<strong>粗體</strong>、<em>斜體</em>、<u>底線</u>與<s>刪除線</s>測試。</p>"
    );
    expect(result.plainText).toBe("這是粗體、斜體、底線與刪除線測試。");
    expect(result.paragraphCount).toBe(1);
  });

  it("groups consecutive blockquote lines, supports alignment, horizontal rules, and blank lines", () => {
    const content = [
      ":: 序章",
      "",
      "> 第一行引言",
      "> 第二行**重點**引言",
      "---",
      "正文 <script>alert(1)</script>",
    ].join("\n");

    const result = buildCxcEditorExport(content, CXC_TEST_MARKERS);

    expect(result.html).toBe(
      [
        '<p style="text-align: center;">序章</p>',
        "<p><br></p>",
        "<blockquote><p>第一行引言</p><p>第二行<strong>重點</strong>引言</p></blockquote>",
        "<hr>",
        "<p>正文 &lt;script&gt;alert(1)&lt;/script&gt;</p>",
      ].join("\n")
    );
    expect(result.plainText).toBe(
      ["序章", "", "第一行引言\n第二行重點引言", "---", "正文 <script>alert(1)</script>"].join("\n")
    );
  });

  it("can omit blank lines when preserveBlankLines is false", () => {
    const result = buildCxcEditorExport("第一段\n\n第二段", CXC_TEST_MARKERS, {
      preserveBlankLines: false,
    });

    expect(result.html).toBe("<p>第一段</p>\n<p>第二段</p>");
    expect(result.plainText).toBe("第一段\n第二段");
  });

  it("strips theme colors and CSS variables while preserving semantic styles", () => {
    const customMarkers: MarkerConfig[] = [
      {
        id: "post",
        label: "後製",
        type: "inline",
        matchMode: "enclosure",
        start: "【",
        end: "】",
        priority: 100,
        style: {
          color: "var(--marker-color-crimson)",
          backgroundColor: "#FEF3C7",
          fontWeight: "bold",
          textDecoration: "underline",
        },
        renderer: { template: "【{{content}}】" },
      },
    ];

    const result = buildCxcEditorExport("台詞【混響】", customMarkers);
    expect(result.html).toBe("<p>台詞<strong><u>【混響】</u></strong></p>");
  });
});

describe("copyCxcExportToClipboard", () => {
  it("does not report a rich copy when only plain text is available", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      await expect(copyCxcExportToClipboard({
        html: "<p>文字</p>", plainText: "文字", paragraphCount: 1,
      })).rejects.toThrow("Rich clipboard unavailable");
      expect(writeText).not.toHaveBeenCalled();
    } finally {
      if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("writes both text/html and text/plain via ClipboardItem when available", async () => {
    const write = vi.fn(async () => {});
    const originalClipboard = navigator.clipboard;
    const originalClipboardItem = globalThis.ClipboardItem;

    class MockClipboardItem {
      items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }

    Object.defineProperty(navigator, "clipboard", {
      value: { write },
      configurable: true,
    });
    Object.defineProperty(globalThis, "ClipboardItem", {
      value: MockClipboardItem,
      configurable: true,
    });

    try {
      await copyCxcExportToClipboard({
        html: "<p><strong>哈囉</strong></p>",
        plainText: "哈囉",
        paragraphCount: 1,
      });

      expect(write).toHaveBeenCalledTimes(1);
      const [items] = write.mock.calls[0] as unknown as [[MockClipboardItem]];
      expect(Object.keys(items[0].items)).toEqual(["text/html", "text/plain"]);
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      });
      Object.defineProperty(globalThis, "ClipboardItem", {
        value: originalClipboardItem,
        configurable: true,
      });
    }
  });
});
