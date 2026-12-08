import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PreviewPanel } from "./PreviewPanel";

vi.mock("../../contexts/I18nContext", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock("../../contexts/SettingsContext", () => ({
  useSettings: () => ({ presentationLayoutConfig: undefined }),
}));

vi.mock("../../hooks/useReaderPreferences", () => ({
  useReaderPreferences: () => ({
    typography: { bodyFontSize: 14, dialogueFontSize: 14, readingFontFamily: "serif", lineHeight: 1.4 },
    markers: { showMarkers: true },
    guides: { showLineUnderline: false },
    presentation: { enabled: false },
  }),
}));

vi.mock("./ScriptSurface", () => ({
  default: ({ text, viewerProps }: { text?: string; viewerProps?: { markerConfigs?: Array<{ readingLayout?: string }> } }) => (
    <div
      data-testid="mock-script-surface"
      data-cue-sheet={String(Boolean(viewerProps?.markerConfigs?.some((c) => c.readingLayout === "cue-sheet")))}
    >
      {text}
    </div>
  ),
}));

describe("PreviewPanel view mode toggle", () => {
  it("switches between original content and CYPAR format non-destructively", () => {
    const originalContent = "1. 躲雨\n@右・貼耳\n歡迎光臨。";
    render(
      <PreviewPanel
        show
        readOnly={false}
        title="躲雨"
        content={originalContent}
      />
    );

    const surface = screen.getByTestId("mock-script-surface");
    expect(surface).toHaveTextContent("1. 躲雨");
    expect(surface).toHaveAttribute("data-cue-sheet", "false");

    const cyparBtn = screen.getByRole("button", { name: "previewPanel.viewModeCypar" });
    fireEvent.click(cyparBtn);

    expect(surface).toHaveTextContent("第1章 躲雨");
    expect(surface).toHaveTextContent("方位：右耳");
    expect(surface).toHaveTextContent("歡迎光臨。");
    expect(surface).toHaveAttribute("data-cue-sheet", "true");
    expect(screen.getByRole("button", { name: "previewPanel.copyCypar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "previewPanel.downloadCyparTxt" })).toBeInTheDocument();

    const originalBtn = screen.getByRole("button", { name: "previewPanel.viewModeOriginal" });
    fireEvent.click(originalBtn);

    expect(surface).toHaveTextContent("1. 躲雨");
    expect(surface).toHaveAttribute("data-cue-sheet", "false");
  });
});
