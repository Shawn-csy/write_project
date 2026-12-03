import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock apiFetch before importing sitemap ────────────────────────────────────
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(),
}));

import { apiFetch } from "@/lib/api";
import { STATIC_PAGES_LASTMOD } from "@/lib/publicSeoModel";
import type { PublicScript } from "@/lib/types";

const BASE = "https://open-scripts.shawnup.com";

function makeScript(overrides: Partial<PublicScript> = {}): PublicScript {
  return {
    id: "script-1",
    title: "Test Script",
    persona: { id: "persona-1", displayName: "Author A" },
    owner: { id: "owner-1" },
    organization: { id: "org-1", name: "Test Org" },
    series: { id: "s1", name: "Epic Series" },
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("sitemap", () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockResolvedValue([makeScript()]);
  });

  async function getSitemap() {
    // Re-import each time to avoid module cache from previous tests.
    const mod = await import("../sitemap");
    return mod.default();
  }

  it("includes homepage", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/`);
  });

  it("includes static pages", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/about`);
    expect(urls).toContain(`${BASE}/authors`);
    expect(urls).toContain(`${BASE}/help`);
    expect(urls).toContain(`${BASE}/license`);
    expect(urls).toContain(`${BASE}/privacy`);
    expect(urls).toContain(`${BASE}/terms`);
  });

  it("includes public script read pages", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/read/script-1`);
  });

  it("falls back to lastModified when updatedAt is missing", async () => {
    vi.mocked(apiFetch).mockResolvedValue([
      makeScript({
        updatedAt: undefined,
        lastModified: Date.parse("2026-02-03T04:05:06Z"),
      }),
    ]);

    const entries = await getSitemap();
    const scriptEntry = entries.find((entry) => entry.url === `${BASE}/read/script-1`);
    const authorEntry = entries.find((entry) => entry.url === `${BASE}/author/persona-1`);
    const orgEntry = entries.find((entry) => entry.url === `${BASE}/org/org-1`);
    const seriesEntry = entries.find((entry) => entry.url === `${BASE}/series/${encodeURIComponent("Epic Series")}`);

    expect(scriptEntry?.lastModified).toBe("2026-02-03T04:05:06.000Z");
    expect(authorEntry?.lastModified).toBe("2026-02-03T04:05:06.000Z");
    expect(orgEntry?.lastModified).toBe("2026-02-03T04:05:06.000Z");
    expect(seriesEntry?.lastModified).toBe("2026-02-03T04:05:06.000Z");
  });

  it("uses stable lastmod dates instead of the request time", async () => {
    const entries = await getSitemap();
    const home = entries.find((e) => e.url === `${BASE}/`);
    const about = entries.find((e) => e.url === `${BASE}/about`);
    expect(home?.lastModified).toBe("2026-01-01T00:00:00.000Z"); // newest content date
    expect(about?.lastModified).toBe(STATIC_PAGES_LASTMOD);
    expect(await getSitemap()).toEqual(entries);
  });

  it("omits changefreq/priority, which search engines ignore", async () => {
    const entries = await getSitemap();
    expect(entries.every((e) => e.changeFrequency === undefined && e.priority === undefined)).toBe(true);
  });

  it("includes canonical persona author pages", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/author/persona-1`);
  });

  it("lists the canonical handle and keeps UUIDs for authors with a shared handle", async () => {
    vi.mocked(apiFetch).mockImplementation(async (path) => path === "/public-scripts"
      ? [
          makeScript({ id: "s1", persona: { id: "persona-1" } }),
          makeScript({ id: "s2", persona: { id: "persona-2" } }),
        ]
      : { personas: [
          { id: "persona-1", displayName: "Author A", links: [{ url: "https://x.com/UniqueFixture" }] },
          { id: "persona-2", displayName: "Author B", website: "https://x.com/SharedFixture" },
          { id: "persona-3", displayName: "Author C", website: "https://twitter.com/sharedfixture" },
        ] } as never);
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/author/UniqueFixture`);
    expect(urls).not.toContain(`${BASE}/author/persona-1`);
    expect(urls).toContain(`${BASE}/author/persona-2`);
    expect(urls).not.toContain(`${BASE}/author/SharedFixture`);
  });

  it("excludes owner-fallback author URLs (personaId === ownerId)", async () => {
    vi.mocked(apiFetch).mockResolvedValue([
      makeScript({ persona: { id: "owner-1" }, owner: { id: "owner-1" } }),
    ]);
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).not.toContain(`${BASE}/author/owner-1`);
  });

  it("includes org pages", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/org/org-1`);
  });

  it("includes series pages", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls).toContain(`${BASE}/series/${encodeURIComponent("Epic Series")}`);
  });

  it("lists production people on their identity page, never on retired resource addresses", async () => {
    vi.mocked(apiFetch).mockImplementation(async (path) => path === "/public-scripts"
      ? [makeScript()]
      : { productionResources: [
        { id: "person-one", personaId: "person-one", legacyIds: ["credit-one"], works: [{ id: "work-1", publishedAt: Date.parse("2026-11-10T00:00:00Z") }] },
        { id: "empty", personaId: "empty", works: [] },
      ] } as never);
    const urls = (await getSitemap()).map((entry) => entry.url);
    expect(urls).toContain(`${BASE}/author/person-one`);
    expect(urls).not.toContain(`${BASE}/author/empty`);
    expect(urls.some((url) => url.includes("/resources/"))).toBe(false);
  });

  it("lists public voice portfolios once, including voice actors without demos", async () => {
    const publishedAt = Date.parse("2026-10-01T00:00:00Z");
    const works = [{ id: "voice-work", creditRole: "voice_actor", publishedAt }];
    vi.mocked(apiFetch).mockImplementation(async (path) => path === "/public-scripts"
      ? [makeScript()]
      : { personas: [
        { id: "voice-only", displayName: "公開聲演", roles: ["voice_actor"], workParticipations: works },
        { id: "persona-1", displayName: "作者兼聲演", roles: ["scriptwriter", "voice_actor"], workParticipations: works },
        { id: "hidden", displayName: "隱藏聲演", voiceActorHidden: true, workParticipations: works },
        { id: "empty", displayName: "尚無作品", roles: ["voice_actor"], workParticipations: [] },
      ] } as never);
    const entries = await getSitemap();
    expect(entries.find((entry) => entry.url === `${BASE}/author/voice-only`)?.lastModified).toBe("2026-10-01T00:00:00.000Z");
    expect(entries.filter((entry) => entry.url === `${BASE}/author/persona-1`)).toHaveLength(1);
    expect(entries.some((entry) => /\/author\/(hidden|empty)$/.test(entry.url))).toBe(false);
  });

  it("excludes /gallery", async () => {
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls.some((u) => u.includes("/gallery"))).toBe(false);
  });

  it("does not include tag pages by default", async () => {
    vi.mocked(apiFetch).mockResolvedValue([makeScript({ tags: [{ id: "t1", name: "配音" }] })]);
    const urls = (await getSitemap()).map((e) => e.url);
    expect(urls.some((u) => u.includes("/tag/"))).toBe(false);
  });

  it("fails closed when API fails instead of returning a static-only sitemap", async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error("network error"));
    await expect(getSitemap()).rejects.toThrow("network error");
  });

  it("de-duplicates persona entries across multiple scripts", async () => {
    vi.mocked(apiFetch).mockResolvedValue([
      makeScript({ id: "s1", persona: { id: "persona-1" }, owner: { id: "o1" } }),
      makeScript({ id: "s2", persona: { id: "persona-1" }, owner: { id: "o1" } }),
    ]);
    const urls = (await getSitemap()).map((e) => e.url);
    const authorUrls = urls.filter((u) => u.includes("/author/persona-1"));
    expect(authorUrls).toHaveLength(1);
  });
});
