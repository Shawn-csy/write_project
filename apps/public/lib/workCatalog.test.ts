import { describe, expect, it } from "vitest";
import { buildWorkCatalog, cardsForPersona } from "./workCatalog";
import type { PublicAudioWork, PublicPersona, PublicWorkParticipation } from "./types";

describe("public work cards", () => {
  const work = (id: string): PublicAudioWork => ({ id, title: "同名作品", url: `https://example.com/${id}` });
  it("carries uploaded cover crops and saved designs from internal scripts", () => {
    const coverCrop = { cx: 0.25, cy: 0.6, zoom: 2 };
    const coverDesign = {
      bg: { type: "solid", colorA: "#e9bfaa" },
      title: { text: "自訂封面文字", direction: "horizontal", font: "serif", size: "md",
        letterSpacing: 0, effect: "none", color: "#222222", x: 0.5, y: 0.5 },
    } as const;
    const catalog = buildWorkCatalog({ scripts: [{ id: "s1", title: "台本",
      coverUrl: "/media/cover.webp", coverCrop, coverDesign }] });
    expect(catalog.get("script-s1")).toMatchObject({ cover: "/media/cover.webp", coverCrop, coverDesign });
  });

  it("keeps both verified purchase links on one audio card", () => {
    const url = "https://cxc.today/zh/@circle/item/99";
    const other = "https://www.dlsite.com/maniax/work/=/product_id/RJ123456.html";
    const catalog = buildWorkCatalog({ audioWorks: [{ ...work("main"), url, purchaseUrls: [url, other] }] });
    expect(catalog.get("audio-main")?.links).toEqual([{ href: url, label: "CxC" }, { href: other, label: "DLsite" }]);
  });

  it("keeps the archived card address and distinguishes CxC formats", () => {
    const url = "https://cxc.today/zh/@circle/album/22";
    const download = "https://cxc.today/zh/@circle/item/21";
    const catalog = buildWorkCatalog({ audioWorks: [{
      ...work("kept"), url, purchaseUrls: [url, download], mergedFromIds: ["old", "../invalid"],
    }] });
    expect(catalog.get("audio-kept")?.legacyAudioIds).toEqual(["audio-old"]);
    expect(catalog.has("audio-old")).toBe(false);
    expect(catalog.get("audio-kept")?.links.map(l => l.label)).toEqual(["CxC 線上收聽", "CxC 下載"]);
  });

  it("groups only confirmed editions, keeping each platform and the free excerpt", () => {
    const paid = work("ab1beed0-1359-4b1c-94aa-a61f44795023");
    const free = work("84de9b5e-4827-4b76-8476-f3705349a5cb");
    const separate = work("another-recording");
    const catalog = buildWorkCatalog({ audioWorks: [free, separate, paid] });
    expect(catalog.get(`audio-${paid.id}`)?.links).toEqual([
      { href: paid.url, label: "example.com" }, { href: free.url, label: "example.com · 免費版（前半部）" },
    ]);
    expect(catalog.get(`audio-${separate.id}`)?.links).toHaveLength(1);
  });

  it("reuses a card referenced by URL without publishing a missing card or guessing an identity", () => {
    const participation = (id: string, url: string): PublicWorkParticipation => ({ id, url, title: "舊標題", creditedAs: "署名", creditRole: "post_production", coverUrl: "" });
    const person: PublicPersona = { id: "person", displayName: "署名", workParticipations: [
      participation("found", "https://open-scripts.shawnup.com/works/audio-recording"),
      participation("missing", "https://open-scripts.shawnup.com/works/audio-withdrawn"),
    ] };
    const catalog = buildWorkCatalog({ audioWorks: [work("recording")], personas: [person, { id: "namesake", displayName: "署名" }] });
    expect(cardsForPersona(catalog, person.id).map(card => [card.id,card.title])).toEqual([["audio-recording", "同名作品"]]);
    expect(cardsForPersona(catalog, "namesake")).toEqual([]);
  });

  it("keeps soundtrack credits on the soundtrack and links the published Steam parent", () => {
    const catalog = buildWorkCatalog({});
    expect(catalog.get("steam-3033250")?.kind).toBe("soundtrack");
    expect(catalog.get("steam-3033250")?.links).toContainEqual({ label: "本篇遊戲", href: "/games/2976870" });
  });

  it("normalizes and deduplicates equivalent scriptwriter and recording roles for the same persona", () => {
    const person: PublicPersona = {
      id: "writer-1",
      displayName: "風蓮",
      workParticipations: [
        { id: "p1", audioWorkId: "aw-1", url: "https://example.com/aw-1", title: "作品甲", creditedAs: "風蓮", creditRole: "scriptwriter", coverUrl: "" },
        { id: "p2", audioWorkId: "aw-1", url: "https://example.com/aw-1", title: "作品甲", creditedAs: "風蓮", creditRole: "recording_studio", coverUrl: "" },
      ],
    };
    const aw: PublicAudioWork = {
      id: "aw-1",
      title: "作品甲",
      url: "https://example.com/aw-1",
      credits: [
        { role: "scriptwriter", sourceRole: "劇本", creditedAs: "風蓮/Hong Liân", personaId: "writer-1", provenance: "official_page", sourceUrl: "https://example.com/aw-1" },
        { role: "recording", sourceRole: "錄音師", creditedAs: "風蓮/Hong Liân", personaId: "writer-1", provenance: "official_page", sourceUrl: "https://example.com/aw-1" },
      ],
    };
    const catalog = buildWorkCatalog({ audioWorks: [aw], personas: [person] });
    const roles = catalog.get("audio-aw-1")?.credits.filter((c) => c.personaId === "writer-1").map((c) => c.role);
    expect(roles).toEqual(["台本", "錄音"]);
  });

  it("keeps the sourced game cast credit when a profile lists the same role", () => {
    const id = "da53e2d9-d47f-43e6-92d7-2ff3f92a734c";
    const catalog = buildWorkCatalog({ personas: [{
      id, displayName: "紗耶", workParticipations: [{
        id: "credit", title: "末代君主", url: "https://store.steampowered.com/app/1741040/",
        coverUrl: "", creditRole: "voice_actor", creditedAs: "紗耶", characterName: "凱拉、米婭",
      }],
    }] });
    const credits = catalog.get("steam-1741040")?.credits.filter((credit) => credit.personaId === id);
    expect(credits).toEqual([expect.objectContaining({ role: "配音", name: "紗耶（凱拉、米婭）", source: expect.any(String) })]);
  });

  it("uses DLsite RJ codes for audio work IDs and unique Twitter handles for author hrefs", () => {
    const person: PublicPersona = {
      id: "3c62fbd1-e653-4b84-9d9c-d33efbe2b898",
      displayName: "海聶",
      website: "https://x.com/nightingalto",
    };
    const aw: PublicAudioWork = {
      id: "uuid-dlsite-1",
      title: "中文音聲圈大拜拜 2026",
      url: "https://www.dlsite.com/maniax/work/=/product_id/RJ01623884.html",
      credits: [
        { role: "scriptwriter", sourceRole: "劇本", creditedAs: "海聶", personaId: person.id, provenance: "official_page", sourceUrl: "https://www.dlsite.com/maniax/work/=/product_id/RJ01623884.html" },
      ],
    };
    const catalog = buildWorkCatalog({ audioWorks: [aw], personas: [person] });
    const card = catalog.get("RJ01623884");
    expect(card?.title).toBe("中文音聲圈大拜拜 2026");
    expect(card?.credits[0]?.href).toBe("/author/nightingalto");
    expect(card?.credits[0]?.personaId).toBe(person.id);
  });
});
