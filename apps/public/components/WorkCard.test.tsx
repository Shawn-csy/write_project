import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkCard } from "./WorkCard";

describe("profile work card credits", () => {
  it("shows the voice role once, and preserves other roles and distinct performers", () => {
    render(<WorkCard personaId="saya" work={{
      id: "work",
      kind: "game",
      title: "遊戲作品",
      links: [],
      demos: [],
      credits: [
        { personaId: "saya", role: "配音", name: "紗耶（角色）", href: "/author/saya" },
        { personaId: "saya", role: "聲演", name: "紗耶", href: "/author/saya" },
        { personaId: "saya", role: "聲音導演", name: "紗耶", href: "/author/saya" },
        { personaId: "other", role: "配音", name: "紗耶", href: "/author/other" },
      ],
    }} />);

    expect(screen.getAllByText("聲演", { exact: true, selector: "p" })).toHaveLength(1);
    expect(screen.getByText("· 聲音導演")).toBeTruthy();
    const cast = within(screen.getByRole("list", { name: "聲演名單" }));
    expect(cast.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/author/saya", "/author/other",
    ]);
  });
});


describe("script artwork", () => {
  const work = {
    id: "script-1",
    kind: "script",
    title: "微小告白",
    coverDesign: {
      bg: { type: "solid", colorA: "#e9bfaa" },
      title: {
        text: "自訂封面文字", direction: "horizontal", font: "serif", size: "md",
        letterSpacing: 0, effect: "none", color: "#222222", x: 0.5, y: 0.5,
      },
    },
    links: [],
    credits: [],
    demos: [],
  } satisfies import("@/lib/workCardModel").CatalogWork;

  it("draws the saved design in standard and compact work cards", () => {
    const { rerender } = render(<WorkCard work={work} />);
    expect(screen.getByText("自訂封面文字")).toBeTruthy();
    rerender(<WorkCard work={work} compact />);
    expect(screen.getByText("自訂封面文字")).toBeTruthy();
  });

  it("uses the saved design when the uploaded cover fails to load", () => {
    render(<WorkCard work={{ ...work, cover: "https://example.com/cover.jpg" }} />);
    fireEvent.error(screen.getByRole("img", { name: "微小告白封面" }));
    expect(screen.getByText("自訂封面文字")).toBeTruthy();
  });
});
