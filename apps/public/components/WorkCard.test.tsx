import { render, screen, within } from "@testing-library/react";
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
