"""Cross-store comparison is advisory. Only a reviewed decision can add a listing."""
import re
import unicodedata
from collections import defaultdict
from difflib import SequenceMatcher

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

import models
from services.management_audit import record
from services.work_participations import SOURCE_ROLES

Work = models.PublicAudioWorkSubmission
Link = models.AudioPurchaseLink


def purchase_urls(db, works, *, merged_ids=None):
    result = {w.id: [w.url] for w in works}
    if result:
        for link in db.query(Link).filter(Link.audioWorkId.in_(result)).order_by(Link.productKey):
            result[link.audioWorkId].append(link.url)
            if merged_ids is not None and link.mergedFromId:
                merged_ids.setdefault(link.audioWorkId, []).append(link.mergedFromId)
    return result


def normalized(text):
    text = unicodedata.normalize("NFKC", text).casefold().replace("踨", "蹤").replace("踪", "蹤")
    return "".join(c for c in text if c.isalnum())


def title_key(title):
    stripped = re.sub(r"【[^】]*】|\[[^\]]*\]", "", title)
    return normalized(stripped) or normalized(title)


def catalog(db, organization_id):
    works = db.query(Work).filter_by(organizationId=organization_id, status="approved").order_by(Work.id).all()
    if not works:
        return []
    credits = defaultdict(lambda: defaultdict(set))
    for c in db.query(models.AudioWorkCredit).filter(models.AudioWorkCredit.audioWorkId.in_([w.id for w in works])):
        role = SOURCE_ROLES.get(c.role)
        if role in ("scriptwriter", "voice_actor", "cover_art"):
            credits[c.audioWorkId][role].add(c.creditedAs)
    return [{"id": w.id, "title": w.title, "url": w.url, "accessType": w.accessType,
             "credits": {role: sorted(names) for role, names in credits[w.id].items()}} for w in works]


def compare(item, works):
    key = title_key(item["title"])
    incoming = item.get("sourceCredits") or {"voice_actor": [item["creditLine"]]}
    matches = []
    for work in works:
        other = title_key(work["title"])
        ratio = SequenceMatcher(None, key, other, autojunk=False).ratio() if key and other else 0
        shared = []
        for role, names in work["credits"].items():
            if any(normalized(a) == normalized(b) and normalized(a)
                   for a in names for b in incoming.get(role, [])):
                shared.append(role)
        similar = ratio >= .78 or (min(len(key), len(other)) >= 6 and (key in other or other in key))
        if similar or len(shared) >= 3 or (shared and ratio >= .48):
            matches.append({**work, "titleSimilarity": round(ratio, 3), "matchingRoles": sorted(shared),
                            "sameAccess": item["accessType"] == work["accessType"]})
    return sorted(matches, key=lambda m: (-m["titleSimilarity"], m["id"]))


def attach(db, actor, target_id, item, evidence, *, archived=None):
    from scripts.check_audio_work_releases import product_token

    target = db.query(Work).filter_by(id=target_id, status="approved").with_for_update().one_or_none()
    key = item["productId"]
    url = item["sourceUrl"]
    if (not target or not target.organizationId or target.organizationId != item["organizationId"]
            or target.accessType != item["accessType"] or not evidence.strip()
            or not re.fullmatch(r"https://www\.dlsite\.com/[a-z]+/work/=/product_id/RJ[0-9]{6,8}\.html", url)
            or product_token(url) != key):
        raise HTTPException(409, "作品、販售類型或來源不符")
    if archived is not None:
        if (archived.id == target.id or archived.status != "approved" or archived.url != url
                or archived.organizationId != target.organizationId or archived.accessType != target.accessType
                or db.query(Link).filter_by(audioWorkId=archived.id).first()):
            raise HTTPException(409, "重複作品狀態不符")
    if db.get(Link, key) or any(product_token(u) == key and (archived is None or wid != archived.id)
                               for wid, u in db.query(Work.id, Work.url).filter(Work.url.ilike(f"%{key}%"))):
        raise HTTPException(409, "商品已存在")
    if archived is not None:
        archived.status = "merged"
    source_id = archived.id if archived is not None else None
    db.add(Link(productKey=key, audioWorkId=target.id, url=url, evidence=evidence, mergedFromId=source_id))
    record(db, actor, "merge_audio", "audio_work", target.id, {"url": target.url},
           {"url": target.url, "purchaseUrl": url, "mergedFromId": source_id, "evidence": evidence})
    try:
        db.flush()
    except IntegrityError as exc:
        raise HTTPException(409, "商品已被關聯") from exc
