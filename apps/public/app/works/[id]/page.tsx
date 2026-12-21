import { notFound } from "next/navigation";
import { getWorkCatalog } from "@/lib/workPageData";
import { dlsiteCodeFromUrl, workHref } from "@/lib/workIdentity";
import { BASE_URL, TITLE_SUFFIX } from "@/lib/seo";
import { LiveWorkDetail } from "../LiveWorkDetail";
import { WorkDetail } from "../WorkDetail";

export const revalidate = 300;
export const dynamicParams = true;
type Props = { params: Promise<{ id: string }> };

// Older audio cards keep resolving without adding a second item to the catalog.
function aliases(work: { kind: string; links: { href: string }[]; legacyAudioIds?: string[] }) {
  if (work.kind !== "audio") return [];
  return (work.legacyAudioIds ?? []).concat(work.links.flatMap(({ href }) => {
    const code = /^https:\/\/www\.dlsite\.com\//i.test(href) && dlsiteCodeFromUrl(href);
    return code ? [code] : [];
  }));
}

async function resolveWork(id: string) {
  const catalog = await getWorkCatalog();
  return catalog.get(id) ?? (/^(?:RJ[0-9]{6,8}|audio-[a-zA-Z0-9_-]{1,100})$/.test(id)
    ? [...catalog.values()].find(work => aliases(work).includes(id)) : undefined);
}

export async function generateStaticParams() {
  if (process.env.CF_STATIC_EXPORT !== "1") return [];
  const catalog = await getWorkCatalog();
  const ids = new Set(catalog.keys());
  for (const work of catalog.values()) for (const code of aliases(work)) ids.add(code);
  return Array.from(ids, id => ({ id }));
}

export async function generateMetadata({ params }: Props) {
  const work = await resolveWork((await params).id);
  if (work) return { title: `${work.title}｜作品卡｜${TITLE_SUFFIX}`, alternates: { canonical: BASE_URL + workHref(work.id) } };
}

export default async function WorkPage({ params }: Props) {
  const work = await resolveWork((await params).id);
  if (!work) notFound();
  return process.env.CF_STATIC_EXPORT === "1" ? <LiveWorkDetail id={work.id} initial={work} /> : <WorkDetail work={work} />;
}
