import type { MetadataRoute } from "next";
import { demoDetailHref } from "@write/public-ui/demo-detail-href";
import { apiFetch } from "@/lib/api";
import type { ExternalPublicScript, PublicDemoSubmission, PublicPersona, PublicScript } from "@/lib/types";
import type { ProductionResource } from "./resources/ResourcesClient";
import { externalEntityHref } from "@/lib/externalEntity";
import { buildDemoCatalog } from "@/lib/demoCatalog";
import { buildAuthorSlugMap } from "@/lib/authorSlug";
import { gameResourceProfiles } from "@/lib/gameCatalog";
import {
  homeUrl,
  readUrl,
  authorUrl,
  orgUrl,
  seriesUrl,
  staticPageUrl,
  STATIC_PUBLIC_PAGES,
  STATIC_PAGES_LASTMOD,
  isPersonaSitemapEligible,
  toSitemapDate,
} from "@/lib/publicSeoModel";
import { BASE_URL } from "@/lib/seo";

// force-dynamic keeps `next build` from prerendering against an unavailable backend.
// The upstream fetches below are cached in Next's data cache instead, so crawler
// hits do not each cost a backend round trip. /api/revalidate expires the
// "public-scripts" and "public-bundle" tags these fetches carry.
export const dynamic = "force-dynamic";
const SITEMAP_DATA_REVALIDATE_SECONDS = process.env.CF_STATIC_EXPORT === "1" ? false : 600;

function sitemapDateTimestamp(value: string | Date | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function dedupeSitemapEntries(entries: MetadataRoute.Sitemap): MetadataRoute.Sitemap {
  const entriesByUrl = new Map<string, MetadataRoute.Sitemap[number]>();
  for (const entry of entries) {
    const url = new URL(entry.url, BASE_URL).href;
    const normalizedEntry = { ...entry, url };
    const current = entriesByUrl.get(url);
    if (!current || sitemapDateTimestamp(entry.lastModified) >= sitemapDateTimestamp(current.lastModified)) {
      entriesByUrl.set(url, normalizedEntry);
    }
  }
  return Array.from(entriesByUrl.values());
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Fetch all public scripts — they drive every dynamic URL in the sitemap.
  //
  // Important: do not silently fall back to a static-only sitemap. The public
  // reader's SEO contract depends on /read/* URLs being discoverable. Returning
  // a partial sitemap during a transient backend failure can be cached by
  // Next/nginx/crawlers and effectively hide every work page until the next
  // successful crawl.
  const [scripts, externalBundle] = await Promise.all([
    apiFetch<PublicScript[]>("/public-scripts", {
      next: { revalidate: SITEMAP_DATA_REVALIDATE_SECONDS, tags: ["public-scripts"] },
    }),
    apiFetch<{ externalPublicScripts?: ExternalPublicScript[]; personas?: PublicPersona[]; demoSubmissions?: PublicDemoSubmission[]; productionResources?: ProductionResource[] }>("/public-bundle?sections=externalPublicScripts,personas,demoSubmissions,productionResources", {
      next: { revalidate: SITEMAP_DATA_REVALIDATE_SECONDS, tags: ["public-bundle"] },
    }),
  ]);
  const externalScripts = Array.isArray(externalBundle?.externalPublicScripts)
    ? externalBundle.externalPublicScripts.filter((item) => item.status === "published")
    : [];

  // Fallback for records without a usable date. Real content dates are used
  // wherever they exist: a lastmod that changes on every request teaches
  // crawlers to ignore lastmod for the whole sitemap.
  const now = STATIC_PAGES_LASTMOD;

  // ── Static pages ────────────────────────────────────────────────────────────
  // The homepage lastmod is derived from the newest work further below.
  const staticEntries: MetadataRoute.Sitemap = STATIC_PUBLIC_PAGES.map((path) => ({
    url: staticPageUrl(path),
    lastModified: STATIC_PAGES_LASTMOD,
  }));

  // ── Script read pages ────────────────────────────────────────────────────────
  const scriptEntries: MetadataRoute.Sitemap = scripts.map((s) => ({
    url: readUrl(s.id),
    lastModified: toSitemapDate(s.updatedAt ?? s.lastModified, now),
  }));
  const demoEntries: MetadataRoute.Sitemap = buildDemoCatalog({
    scripts, externalPublicScripts: externalScripts, demoSubmissions: externalBundle?.demoSubmissions,
  }).groups.map((group) => ({
    url: staticPageUrl(demoDetailHref(group.key)),
    lastModified: toSitemapDate(group.sortAt || undefined, now),
  }));

  // ── Author pages — canonical personas only ───────────────────────────────────
  const personaMap = new Map<string, string>(); // personaId → updatedAt
  for (const s of scripts) {
    const personaId = s.persona?.id;
    const ownerId = s.owner?.id;
    if (!personaId) continue;
    if (!isPersonaSitemapEligible(personaId, ownerId)) continue;
    const ts = toSitemapDate(s.updatedAt ?? s.lastModified, now);
    // Keep the most-recent timestamp for this persona.
    if (!personaMap.has(personaId) || ts > personaMap.get(personaId)!) {
      personaMap.set(personaId, ts);
    }
  }
  const demoVoiceActorIds = new Set<string>();
  const demoVoiceActorDates = new Map<string, string>();
  for (const demo of externalBundle?.demoSubmissions || []) {
    for (const actor of demo.manualVoiceActors || []) {
      if (!actor.personaId) continue;
      demoVoiceActorIds.add(actor.personaId);
      const timestamp = toSitemapDate(demo.createdAt, now);
      if (!demoVoiceActorDates.has(actor.personaId) || timestamp > demoVoiceActorDates.get(actor.personaId)!) {
        demoVoiceActorDates.set(actor.personaId, timestamp);
      }
    }
  }
  for (const persona of externalBundle?.personas || []) {
    if (!persona.displayName?.trim() || persona.voiceActorHidden || !isPersonaSitemapEligible(persona.id, persona.ownerId)) continue;
    const voiceWorks = (persona.workParticipations || []).filter((work) => work.creditRole === "voice_actor");
    const isVoiceActor = persona.roles?.includes("voice_actor")
      || (persona.tags || []).some((tag) => /聲演|配音|voice[\s-]?actor/i.test(String(tag)));
    if (voiceWorks.length || (isVoiceActor && demoVoiceActorIds.has(persona.id))) {
      const newest = Math.max(0, ...voiceWorks.map((work) => work.publishedAt || 0));
      const dates = [personaMap.get(persona.id), demoVoiceActorDates.get(persona.id), newest ? toSitemapDate(newest, now) : undefined];
      const latest = dates.filter((date): date is string => Boolean(date)).sort().at(-1);
      personaMap.set(persona.id, latest || now);
    }
  }
  // External writers linked to an identity and production people share the identity page.
  for (const item of externalScripts) {
    if (!item.authorPersonaId) continue;
    const ts = toSitemapDate(item.updatedAt ?? item.createdAt, now);
    if (!personaMap.has(item.authorPersonaId) || ts > personaMap.get(item.authorPersonaId)!) personaMap.set(item.authorPersonaId, ts);
  }
  for (const item of externalBundle?.productionResources || []) {
    if (!item.personaId || !item.works?.length) continue;
    const newest = Math.max(0, ...item.works.map((work) => Number((work as { publishedAt?: number }).publishedAt) || 0));
    const ts = toSitemapDate(newest || undefined, now);
    if (!personaMap.has(item.personaId) || ts > personaMap.get(item.personaId)!) personaMap.set(item.personaId, ts);
  }
  const authorSlugs = buildAuthorSlugMap([...(externalBundle?.personas ?? []), ...gameResourceProfiles]);
  const authorEntries: MetadataRoute.Sitemap = Array.from(personaMap.entries()).map(([id, ts]) => ({
    url: authorUrl(id, authorSlugs.get(id)),
    lastModified: ts,
  }));

  // ── Org pages ────────────────────────────────────────────────────────────────
  const orgMap = new Map<string, string>(); // orgId → updatedAt
  for (const s of scripts) {
    const orgId = s.organization?.id;
    if (!orgId) continue;
    const ts = toSitemapDate(s.updatedAt ?? s.lastModified, now);
    if (!orgMap.has(orgId) || ts > orgMap.get(orgId)!) {
      orgMap.set(orgId, ts);
    }
  }
  const orgEntries: MetadataRoute.Sitemap = Array.from(orgMap.entries()).map(([id, ts]) => ({
    url: orgUrl(id),
    lastModified: ts,
  }));

  // ── Series pages ─────────────────────────────────────────────────────────────
  const seriesMap = new Map<string, string>(); // seriesName → updatedAt
  for (const s of scripts) {
    const name = s.series?.name;
    if (!name) continue;
    const ts = toSitemapDate(s.updatedAt ?? s.lastModified, now);
    if (!seriesMap.has(name) || ts > seriesMap.get(name)!) {
      seriesMap.set(name, ts);
    }
  }
  for (const item of externalScripts) {
    const name = item.seriesName?.trim();
    if (!name) continue;
    const ts = toSitemapDate(item.updatedAt ?? item.mountedAt ?? item.createdAt, now);
    if (!seriesMap.has(name) || ts > seriesMap.get(name)!) {
      seriesMap.set(name, ts);
    }
  }
  const seriesEntries: MetadataRoute.Sitemap = Array.from(seriesMap.entries()).map(([name, ts]) => ({
    url: seriesUrl(name),
    lastModified: ts,
  }));

  // ── External author / organization pages ───────────────────────────────────
  const externalAuthorMap = new Map<string, { name: string; profileUrl?: string; ts: string }>();
  const externalOrgMap = new Map<string, { name: string; profileUrl?: string; ts: string }>();
  for (const item of externalScripts) {
    const ts = toSitemapDate(item.updatedAt ?? item.createdAt, now);
    if (item.authorName?.trim() && !item.authorPersonaId) {
      const name = item.authorName.trim();
      const key = name.toLocaleLowerCase();
      const current = externalAuthorMap.get(key);
      if (!current || ts > current.ts) externalAuthorMap.set(key, { name, profileUrl: item.authorUrl, ts });
    }
    if (item.organizationName?.trim()) {
      const name = item.organizationName.trim();
      const key = name.toLocaleLowerCase();
      const current = externalOrgMap.get(key);
      if (!current || ts > current.ts) externalOrgMap.set(key, { name, profileUrl: item.organizationUrl, ts });
    }
  }
  const externalAuthorEntries: MetadataRoute.Sitemap = Array.from(externalAuthorMap.values()).map(({ name, profileUrl, ts }) => ({
    url: `${BASE_URL}${externalEntityHref("author", name, profileUrl)}`,
    lastModified: ts,
  }));
  const externalOrgEntries: MetadataRoute.Sitemap = Array.from(externalOrgMap.values()).map(({ name, profileUrl, ts }) => ({
    url: `${BASE_URL}${externalEntityHref("org", name, profileUrl)}`,
    lastModified: ts,
  }));

  // Tags excluded by default (shouldIncludeTagsInSitemap() === false).

  const contentEntries = [
    ...scriptEntries,
    ...demoEntries,
    ...authorEntries,
    ...orgEntries,
    ...externalAuthorEntries,
    ...externalOrgEntries,
    ...seriesEntries,
  ];
  const newestContentTimestamp = contentEntries.reduce(
    (latest, entry) => Math.max(latest, sitemapDateTimestamp(entry.lastModified)),
    0,
  );
  const homeEntry: MetadataRoute.Sitemap[number] = {
    url: homeUrl(),
    lastModified: newestContentTimestamp > 0 ? new Date(newestContentTimestamp).toISOString() : STATIC_PAGES_LASTMOD,
  };

  return dedupeSitemapEntries([
    homeEntry,
    ...staticEntries,
    ...contentEntries,
  ]);
}
