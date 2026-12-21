"""Apply an externally verified list of CxC / DLsite pairs, atomically. Dry run by default."""
import argparse
import json
import sys

import models
from database import SessionLocal
from services.audio_listings import attach
from services.work_participations import catalog_participants, finalize_catalog_import, record_catalog_participant


def merge(db, pairs):
    work = models.PublicAudioWorkSubmission
    touched = []
    for pair in pairs:
        product, url = pair["productId"], pair["sourceUrl"]
        target = db.query(work).filter_by(url=pair["targetUrl"], status="approved").with_for_update().one()
        if not target.url.startswith("https://cxc.today/") or target.title != pair["targetTitle"]:
            raise ValueError("Target changed")
        existing = db.get(models.AudioPurchaseLink, product)
        if existing:
            if (existing.audioWorkId, existing.url, existing.mergedFromId) != (target.id, url, pair["archiveId"]):
                raise ValueError("Existing listing conflicts with review")
            continue
        archive = db.query(work).filter_by(url=url).with_for_update().one_or_none()
        if (archive.id if archive else None) != pair["archiveId"]:
            raise ValueError("DLsite entry changed")
        if archive:
            if db.query(models.ProductionResourceCredit).filter_by(audioWorkId=archive.id).first():
                raise ValueError("Resolve linked production resources before merging")
            roster = catalog_participants(db, [target.id, archive.id])
            for p in roster[archive.id]:
                peers = [c for c in roster[target.id] if c["role"] == p["role"]]
                if any(p.get("personaId") and p["personaId"] == c.get("personaId") for c in peers):
                    continue
                if any(p["creditedAs"] == c["creditedAs"] and c.get("personaId") and p.get("personaId")
                       for c in peers):
                    raise ValueError("Conflicting credit identity")
                record_catalog_participant(db, target, p)
        attach(db, "maintenance:merge-audio-listings", target.id, pair, pair["evidence"], archived=archive)
        touched.append(target.id)
        print(product, "merge" if archive else "link", target.id)
    if touched:
        finalize_catalog_import(db, work_ids=touched)
    return len(touched)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--database-name", required=True)
    opts = parser.parse_args()
    with SessionLocal() as db:
        if db.get_bind().url.database != opts.database_name:
            raise ValueError("Wrong database")
        count = merge(db, json.load(sys.stdin))
        if opts.apply:
            db.commit()
        else:
            db.rollback()
        print("Applied" if opts.apply else "Would apply", count)
