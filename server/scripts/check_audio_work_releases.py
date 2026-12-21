"""Deterministic Dev audio-work discovery. No LLM and no automatic publication.

Run inside the Dev API container:
    python -m scripts.check_audio_work_releases --state /data/audio-discovery/state.json --apply

The JSON report is written to stdout. ``--apply`` persists already reported
candidate keys, so a scheduled run alerts only once for each new source item.
The approved catalog is read-only; review and publication remain in Studio.
"""

import argparse
from difflib import SequenceMatcher
import json
import os
import re
import sys
import unicodedata
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

from bs4 import BeautifulSoup

from database import SessionLocal
from models import AudioPurchaseLink, Organization, PublicAudioWorkSubmission


STUDIOS = {
    "bedtime": {"id": "39189f92-73b3-47fd-8f59-343f9367a443", "name": "被談聲聆"},
    "hrlab": {"id": "0fc64473-8492-5197-8cbd-76eaf58b2e2c", "name": "風橙實驗室 HR Lab."},
    "purelysilk": {"id": "b10dfcb3-ea6b-5ad0-8d5e-f3ff6cb3f533", "name": "雪白薄紗 Purelysilk Voice"},
    "neon": {"id": "87048680-532d-40db-9450-16617351b77b", "name": "NEON VOICE 霓聲工作室"},
}
SOURCES = {
    "bedtime_cxc": ("bedtime", "cxc", 6409, "BedtimeStory", "file"),
    "hrlab_cxc": ("hrlab", "cxc", 6472, "honglian", "sound"),
    "hrlab_official": ("hrlab", "portaly", "https://portaly.cc/hclab"),
    "purelysilk_official": ("purelysilk", "portaly", "https://purelysilkvoice.com/"),
    "neon_youtube": ("neon", "youtube", "UCgdHDM5sO-gxO7zLJbM35BA"),
}
# Catalog organizations whose public website is somewhere other than their DLsite circle.
DLSITE_CIRCLES = {
    "RG01001551": ("bedtime", "maniax"),
    "RG01001621": ("bedtime", "maniax"),  # Night Story
    "RG01036219": ("bedtime", "maniax"),  # Short-time Story
    "RG01012045": ("hrlab", "maniax"),
    "RG01009187": ("purelysilk", "maniax"),
    "RG65763": ("neon", "maniax"),
    "RG01024116": ("6b0b3a47-b8ce-59e6-96fa-88c4ece26f4a", "maniax"),  # 芽瑪
    "RG01008451": ("1e9da030-1391-5ce9-b7ba-43e03a7f75eb", "girls"),  # 男色研究所
    "RG01039262": ("9355832b-fa33-52fe-80c4-abeaf75d929a", "maniax"),  # 香水百合
}
DLSITE_CIRCLE_PATH = re.compile(r"/(maniax|girls|bl|home)/circle/profile/=/maker_id/(RG\d{5,8})\.html/?")
DLSITE_PRODUCT_PATH = re.compile(r"/(?:maniax|girls|bl|home)/work/=/product_id/(RJ\d{6,8})\.html/?")
PRODUCT_ID = re.compile(r"RJ\d{6,8}(?!\d)|(?:[?&]gid=)(\d+)", re.I)
CATALOG_STATUSES = ("approved", "pending")
TITLE_SUFFIX = re.compile(r"[【\[][^】\]]*(?:中文|音聲|聲音|ASMR|R[－-]?18|成人向)[^】\]]*[】\]]", re.I)


def get_text(url: str, headers: dict[str, str] | None = None) -> str:
    request = Request(url, headers={"User-Agent": "OpenScriptsAudioDiscovery/1.0", **(headers or {})})
    with urlopen(request, timeout=25) as response:
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status} from {url}")
        return response.read(8_000_000).decode("utf-8")


def normalize_title(value: str) -> str:
    value = TITLE_SUFFIX.sub("", unicodedata.normalize("NFKC", value).casefold())
    return "".join(char for char in value if char.isalnum())


def titles_match(left: str, right: str) -> bool:
    if not left or not right:
        return False
    if left == right:
        return True
    if min(len(left), len(right)) >= 8 and (left in right or right in left):
        return True
    return min(len(left), len(right)) >= 12 and SequenceMatcher(None, left, right).ratio() >= 0.94


def product_token(url: str) -> str:
    match = PRODUCT_ID.search(url)
    if not match:
        return ""
    return (match.group(1) or match.group(0)).upper()


def cxc_items(store_id: int, store_name: str, reader_type: str) -> list[dict]:
    headers = {"device": "server", "uuid": str(uuid.uuid4()), "lang": "zh", "timezone": "Asia/Taipei"}
    result = []
    page = 1
    while True:
        url = f"https://api.cxc.today/v2/store/{store_id}/books?page={page}&per_page=48&sort_by=updated_at"
        payload = json.loads(get_text(url, headers))
        if payload.get("code") != 0 or not isinstance(payload.get("data", {}).get("books"), list):
            raise RuntimeError(f"Unexpected CxC response for {store_name}, page {page}")
        data = payload["data"]
        books = data["books"]
        for book in books:
            if book.get("reader_type") != reader_type:
                continue
            chapter = book.get("chapter") or {}
            if chapter.get("is_published") != 1:
                continue
            if book.get("store_id") != store_id or not book.get("id") or not book.get("name"):
                continue
            kind = "item" if reader_type == "file" else "album"
            result.append({
                "key": f"cxc:{store_id}:{book['id']}",
                "title": book["name"].strip(),
                "url": f"https://cxc.today/zh/@{store_name}/{kind}/{book['id']}",
                "signal": "released",
                "sourcePublishedAt": chapter.get("publish_at"),
            })
        if len(books) < data.get("per_page", 48) or page * data.get("per_page", 48) >= data.get("total", 0):
            break
        page += 1
        if page > 20:
            raise RuntimeError(f"CxC pagination exceeded limit for {store_name}")
    return result


class NextDataParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.active = False
        self.parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("id") == "__NEXT_DATA__":
            self.active = True

    def handle_data(self, data):
        if self.active:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag == "script":
            self.active = False


def portaly_items(url: str) -> list[dict]:
    parser = NextDataParser()
    parser.feed(get_text(url))
    if not parser.parts:
        raise RuntimeError(f"Portaly page has no embedded data: {url}")
    page = json.loads("".join(parser.parts))["props"]["pageProps"]["data"]
    links = page.get("links") or {}
    result: dict[str, dict] = {}
    sections = [("", page.get("blocks") or [])]
    for subpage in (page.get("pages") or {}).values():
        blocks = subpage.get("blocks") or {}
        sections.append((subpage.get("title") or "", blocks.values() if isinstance(blocks, dict) else blocks))
    for section_title, blocks in sections:
        for block in blocks:
            if block.get("hidden") is True:
                continue
            for item in block.get("items") or []:
                target = (links.get(item.get("linkId")) or {}).get("url") or ""
                host = urlparse(target).hostname or ""
                if host not in {"www.dlsite.com", "dlaf.jp", "www.myacg.com.tw"}:
                    continue
                token = product_token(target)
                if not token:
                    continue
                text = unescape(item.get("text") or item.get("label") or "").strip()
                title = text if len(text) > 12 else f"{section_title} {text}".strip()
                # Purelysilk's product pages also link limited merchandise.
                if "purelysilkvoice.com" in url and not re.search(r"ASMR|音聲|音声|語音|聲音", title, re.I):
                    continue
                result.setdefault(token, {
                    "key": f"official:{token}", "title": title or token,
                    "url": target, "signal": "official-product-link",
                    "sourcePublishedAt": None,
                })
                if len(title) > len(result[token]["title"]):
                    result[token]["title"] = title
    return list(result.values())


def dlsite_pages(category: str, maker_id: str, start: int = 1):
    """A single MCP call consumes one page. The local job consumes the whole iterator."""
    seen_products = set()
    for page in range(start, 21):
        result = {}
        url = (f"https://www.dlsite.com/{category}/circle/profile/=/order%5B0%5D/release_d/"
               f"per_page/50/show_type/3/page/{page}/maker_id/{maker_id}.html?locale=zh_TW")
        soup = BeautifulSoup(get_text(url), "html.parser")
        works = soup.select("#search_result_list [data-component='search-result-item']")
        if not works:
            raise RuntimeError(f"DLsite circle list has no work rows for {maker_id}, page {page}")
        page_products = {work.get("data-list_item_product_id") for work in works}
        if page_products <= seen_products:
            raise RuntimeError(f"DLsite repeated a work list for {maker_id}, page {page}")
        seen_products.update(page_products)
        for work in works:
            # SOU is DLsite's Voice/ASMR category. The maker field rules out suggested works.
            attributes = work.select_one("input.__product_attributes")
            fields = attributes.get("value", "").split(",") if attributes else []
            if not fields or fields[0] != maker_id or "SOU" not in fields:
                continue
            link = work.select_one("a[data-component='search-result-title-link'][href]")
            if not link:
                raise RuntimeError(f"DLsite audio work is missing a title link for {maker_id}, page {page}")
            product_url = urlparse(link["href"])
            match = DLSITE_PRODUCT_PATH.fullmatch(product_url.path)
            title = link.get_text(" ", strip=True)
            if (product_url.hostname != "www.dlsite.com" or not match or
                    match[1] != work.get("data-list_item_product_id") or not title):
                raise RuntimeError(f"Invalid DLsite audio work for {maker_id}, page {page}")
            price = work.select_one(".work_price .work_price_base")
            credits = work.select_one(".author")
            result[match[1]] = {
                "sourcePrice": price.get_text(strip=True) if price else "",
                "creditLine": credits.get_text(" ", strip=True)[:500] if credits else "",
                "key": f"dlsite:{match[1]}",
                "title": title,
                "url": f"https://www.dlsite.com{product_url.path}",
                "signal": "released",
                "sourcePublishedAt": None,
            }
        has_next = any(
            f"/page/{page + 1}/" in urlparse(link["href"]).path
            or str(page + 1) in parse_qs(urlparse(link["href"]).query).get("page", [])
            for link in soup.select(".global_pagination a[href]")
        )
        if has_next and page == 20:
            raise RuntimeError(f"DLsite pagination exceeded limit for {maker_id}")
        yield list(result.values()), page + 1 if has_next else None
        if not has_next:
            return


def dlsite_items(category: str, maker_id: str) -> list[dict]:
    return list({item["key"]: item for rows, _ in dlsite_pages(category, maker_id) for item in rows}.values())


def neon_youtube_items(channel_id: str) -> list[dict]:
    root = ET.fromstring(get_text(f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"))
    ns = {"a": "http://www.w3.org/2005/Atom", "m": "http://search.yahoo.com/mrss/"}
    recent = datetime.now(timezone.utc) - timedelta(days=120)
    result: dict[str, dict] = {}
    for entry in root.findall("a:entry", ns):
        published = entry.findtext("a:published", default="", namespaces=ns)
        if not published or datetime.fromisoformat(published) < recent:
            continue
        description = entry.findtext("m:group/m:description", default="", namespaces=ns)
        # A video is only a lead when the creator says a complete work is for sale.
        if not re.search(r"購買完整版|購買連結|購買作品", description):
            continue
        titles = re.findall(r"【[^】]{1,35}】[^\n]{2,80}", description)
        title = next((title for title in titles if "音聲" in title or "ASMR" in title), "")
        if not title:
            continue
        key = normalize_title(title)
        if key:
            result.setdefault(key, {
                "key": f"youtube:{key}", "title": title.strip(),
                "url": entry.find("a:link", ns).get("href"),
                "signal": "official-video-lead", "sourcePublishedAt": None,
            })
    return list(result.values())


def load_dlsite_catalog(db) -> tuple[dict, dict, set[str]]:
    studios = {key: details.copy() for key, details in STUDIOS.items()}
    sources = {}
    reviewed_products = set()
    aliases = {details["id"]: key for key, details in studios.items()}
    for org in db.query(Organization.id, Organization.name, Organization.website).order_by(Organization.id):
        studio = aliases.get(org.id, org.id)
        studios.setdefault(studio, {"id": org.id, "name": org.name})
        url = urlparse(org.website or "")
        match = DLSITE_CIRCLE_PATH.fullmatch(url.path)
        if url.hostname == "www.dlsite.com" and match:
            category, maker_id = match.groups()
            sources[f"dlsite_{maker_id}"] = (studio, "dlsite", category, maker_id)

    # These reviewed imports also record circles and products present in the production catalog.
    data_dir = Path(__file__).with_name("data")
    # Verified against the published catalog. Dev may lag behind production.
    verified = json.loads((data_dir / "dlsite_audio_discovery_2026-12-21.json").read_text())
    reviewed_products.update(item["id"] for item in verified["items"])
    roundup = json.loads((data_dir / "ptt_chinese_audio_circles_2026-11-18.json").read_text())
    handoru = json.loads((data_dir / "handoru_audio_2026-11-11.json").read_text())
    hansei = json.loads((data_dir / "hansei_saiwa_audio_2026-11-10.json").read_text())
    handoru_category, handoru_id = DLSITE_CIRCLE_PATH.fullmatch(urlparse(handoru["sourceCircle"]).path).groups()
    imported_circles = [*roundup["circles"], {
        "url": handoru["sourceCircle"], "name": handoru["organization"]["name"],
        "category": handoru_category, "makerId": handoru_id,
        "productIds": [item["id"] for item in handoru["items"]],
    }]
    for circle in imported_circles:
        maker_id = circle["makerId"]
        studio = str(uuid.uuid5(uuid.NAMESPACE_URL, circle["url"]))
        studios.setdefault(studio, {"id": studio, "name": circle["name"]})
        sources.setdefault(f"dlsite_{maker_id}", (studio, "dlsite", circle["category"], maker_id))
        reviewed_products.update(circle["productIds"])
    # DLsite lists this circle's BL and otome releases in different storefronts.
    category, maker_id = DLSITE_CIRCLE_PATH.fullmatch(
        urlparse(hansei["organization"]["alternateStore"]).path
    ).groups()
    hansei_studio = str(uuid.uuid5(uuid.NAMESPACE_URL, hansei["source"]))
    if hansei_studio in studios:
        sources[f"dlsite_{maker_id}_{category}"] = (hansei_studio, "dlsite", category, maker_id)
    for maker_id, (studio, category) in DLSITE_CIRCLES.items():
        if studio in studios:
            sources[f"dlsite_{maker_id}"] = (studio, "dlsite", category, maker_id)
    return studios, sources, reviewed_products


def load_catalog(db, studios) -> tuple[dict[str, dict[str, set[str]]], set[str]]:
    catalog = {}
    all_tokens = {key for key, in db.query(AudioPurchaseLink.productKey)}
    for row in db.query(PublicAudioWorkSubmission.organizationId, PublicAudioWorkSubmission.url,
                        PublicAudioWorkSubmission.title).filter(PublicAudioWorkSubmission.status.in_(CATALOG_STATUSES)):
        existing = catalog.setdefault(row.organizationId, {"urls": set(), "tokens": set(), "titles": set()})
        existing["urls"].add(row.url)
        if token := product_token(row.url):
            existing["tokens"].add(token)
            all_tokens.add(token)
        if title := normalize_title(row.title):
            existing["titles"].add(title)
    empty = {"urls": set(), "tokens": set(), "titles": set()}
    return {key: catalog.get(details["id"], empty) for key, details in studios.items()}, all_tokens


def is_in_catalog(item: dict, existing: dict[str, set[str]]) -> bool:
    token = product_token(item["url"])
    title = normalize_title(item["title"])
    return (
        item["url"] in existing["urls"]
        or bool(token and token in existing["tokens"])
        or any(titles_match(title, known) for known in existing["titles"])
    )


def scan(state_path: Path, apply: bool) -> dict:
    state = json.loads(state_path.read_text()) if state_path.exists() else {"version": 1, "seen": {}}
    if state.get("version") != 1 or not isinstance(state.get("seen"), dict):
        raise RuntimeError("Unsupported discovery state format")
    checked_at = datetime.now(timezone.utc).isoformat()
    report = {"checkedAt": checked_at, "studios": {}, "newCandidates": [], "errors": []}
    candidate_tokens = set()
    with SessionLocal() as db:
        studios, dlsite_sources, reviewed_products = load_dlsite_catalog(db)
        catalog, catalog_tokens = load_catalog(db, studios)
        for source, config in {**SOURCES, **dlsite_sources}.items():
            studio, kind, *args = config
            try:
                if kind == "cxc":
                    items = cxc_items(*args)
                elif kind == "portaly":
                    items = portaly_items(*args)
                elif kind == "dlsite":
                    items = dlsite_items(*args)
                else:
                    items = neon_youtube_items(*args)
                if not items and kind != "dlsite":
                    raise RuntimeError("Source returned no candidate works")
                seen = state["seen"].setdefault(source, {})
                new_count = 0
                for item in items:
                    token = product_token(item["url"])
                    if kind == "dlsite" and (token in reviewed_products or token in catalog_tokens):
                        continue
                    if is_in_catalog(item, catalog[studio]) or item["key"] in seen:
                        continue
                    title = normalize_title(item["title"])
                    if token in candidate_tokens or any(
                        candidate["studio"] == studio and titles_match(title, normalize_title(candidate["title"]))
                        for candidate in report["newCandidates"]
                    ):
                        seen[item["key"]] = checked_at
                        continue
                    item.update({"studio": studio, "studioName": studios[studio]["name"], "source": source})
                    report["newCandidates"].append(item)
                    if token:
                        candidate_tokens.add(token)
                    seen[item["key"]] = checked_at
                    new_count += 1
                report["studios"][source] = {"checked": len(items), "new": new_count}
                if kind == "dlsite":
                    report["studios"][source]["studioName"] = studios[studio]["name"]
            except Exception as exc:
                report["errors"].append({"source": source, "error": str(exc)[:300]})
        state["lastRunAt"] = checked_at
    if apply:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        temp = state_path.with_suffix(".tmp")
        temp.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n")
        temp.replace(state_path)
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, default=Path("/data/audio-discovery/state.json"))
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if "write_project_dev" not in os.getenv("DATABASE_URL", ""):
        raise SystemExit("Refusing to scan a database outside write_project_dev")
    report = scan(args.state, args.apply)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report["errors"]:
        sys.exit(2)


if __name__ == "__main__":
    main()
