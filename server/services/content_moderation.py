"""Shared Studio and MCP operations. Callers supply the authenticated owner and refresh callback."""

import time
from typing import Optional

from fastapi import BackgroundTasks, HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

import models
import schemas
from dependencies import is_admin_user
from services.management_access import require_decision
from services.management_audit import record, review_snapshot
from utils import safe_json_list


def list_public_feedback(
    q: Optional[str] = None,
    excludeKind: Optional[str] = None,
    status: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    item_id: str | None = None,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")

    safe_limit = max(1, min(limit, 200))
    safe_offset = max(offset, 0)
    normalized_q = (q or "").strip()
    query = db.query(models.PublicFeedback)
    if status:
        if status not in {"new", "reviewed", "closed"}:
            raise HTTPException(status_code=400, detail="Invalid feedback status")
        query = query.filter(models.PublicFeedback.status == status)
    if excludeKind:
        query = query.filter(models.PublicFeedback.kind != excludeKind)
    if normalized_q:
        like_q = f"%{normalized_q}%"
        query = query.filter(
            (models.PublicFeedback.contactName.ilike(like_q))
            | (models.PublicFeedback.contactEmail.ilike(like_q))
            | (models.PublicFeedback.scriptTitle.ilike(like_q))
            | (models.PublicFeedback.scriptSummary.ilike(like_q))
            | (models.PublicFeedback.authorName.ilike(like_q))
            | (models.PublicFeedback.authorBio.ilike(like_q))
            | (models.PublicFeedback.authorSocialUrl.ilike(like_q))
            | (models.PublicFeedback.documentUrl.ilike(like_q))
            | (models.PublicFeedback.seriesName.ilike(like_q))
            | (models.PublicFeedback.notes.ilike(like_q))
            | (models.PublicFeedback.content.ilike(like_q))
            | (models.PublicFeedback.pageUrl.ilike(like_q))
        )

    if item_id is not None:
        query = query.filter(models.PublicFeedback.id == item_id)
    total = query.count()
    rows = query.order_by(models.PublicFeedback.createdAt.desc()).offset(safe_offset).limit(safe_limit).all()
    return schemas.PublicFeedbackListResponse(total=total, items=rows)


def update_public_feedback_status(
    feedback_id: str,
    payload: schemas.PublicFeedbackStatusUpdate,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")

    row = db.query(models.PublicFeedback).filter(models.PublicFeedback.id == feedback_id).with_for_update().first()
    if not row:
        raise HTTPException(status_code=404, detail="Public feedback not found")
    require_decision(ownerId, "feedback", row.status, payload.status)
    before = review_snapshot(row)

    row.status = payload.status
    row.updatedAt = int(time.time() * 1000)
    record(db, ownerId, "review", "feedback", row.id, before, review_snapshot(row))
    db.commit()
    db.refresh(row)
    return row


def _serialize_audio_work_submission(
    row: models.PublicAudioWorkSubmission, participants=None, other_credits=None
) -> dict:
    return {
        "participants": participants or [],
        "unresolvedParticipantCount": sum(not p.get("personaId") for p in participants or []),
        "otherSourceCredits": other_credits or [],
        "id": row.id,
        "title": row.title,
        "url": row.url,
        "coverUrl": row.coverUrl or "",
        "description": row.description or "",
        "creatorName": row.creatorName or "",
        "creatorUrl": row.creatorUrl or "",
        "organizationId": row.organizationId,
        "voiceActorIds": row.voiceActorIds or [],
        "accessType": row.accessType or "paid",
        "contactEmail": row.contactEmail or "",
        "status": row.status,
        "reviewedAt": row.reviewedAt,
        "publishedAt": row.publishedAt,
        "createdAt": row.createdAt,
    }


def list_public_audio_work_submissions(
    status: Optional[str] = "pending",
    q: Optional[str] = None,
    unresolvedOnly: bool = False,
    limit: int = 100,
    offset: int = 0,
    item_id: str | None = None,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if status not in {None, "all", "pending", "approved", "rejected"}:
        raise HTTPException(status_code=400, detail="Invalid status")

    query = db.query(models.PublicAudioWorkSubmission).filter(models.PublicAudioWorkSubmission.status != "merged")
    if status and status != "all":
        query = query.filter(models.PublicAudioWorkSubmission.status == status)
    normalized_q = (q or "").strip()
    if normalized_q:
        like_q = f"%{normalized_q}%"
        query = query.filter(
            models.PublicAudioWorkSubmission.title.ilike(like_q)
            | models.PublicAudioWorkSubmission.url.ilike(like_q)
            | models.PublicAudioWorkSubmission.id.in_(db.query(models.AudioPurchaseLink.audioWorkId).filter(
                models.AudioPurchaseLink.url.ilike(like_q)))
            | models.PublicAudioWorkSubmission.creatorName.ilike(like_q)
            | models.PublicAudioWorkSubmission.contactEmail.ilike(like_q)
        )
    if unresolvedOnly:
        from services.work_participations import catalog_participants

        candidate_ids = [row[0] for row in query.with_entities(models.PublicAudioWorkSubmission.id).all()]
        roster = catalog_participants(db, candidate_ids)
        unresolved_ids = [wid for wid, people in roster.items() if any(not p.get("personaId") for p in people)]
        query = query.filter(models.PublicAudioWorkSubmission.id.in_(unresolved_ids))
    if item_id is not None:
        query = query.filter(models.PublicAudioWorkSubmission.id == item_id)
    total = query.count()
    rows = (
        query.order_by(models.PublicAudioWorkSubmission.createdAt.desc())
        .offset(max(offset, 0))
        .limit(max(1, min(limit, 200)))
        .all()
    )
    from services.work_participations import catalog_participants, other_source_credits

    other_credits = other_source_credits(db, [row.id for row in rows])
    participants = catalog_participants(db, [row.id for row in rows])
    from services.audio_listings import purchase_urls
    urls = purchase_urls(db, rows)
    return schemas.PublicAudioWorkSubmissionListResponse(
        total=total,
        items=[{**_serialize_audio_work_submission(row, participants[row.id], other_credits[row.id]),
                "purchaseUrls": urls[row.id]} for row in rows],
    )


def update_public_audio_work_submission_status(
    submission_id: str,
    payload: schemas.PublicAudioWorkSubmissionStatusUpdate,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    row = (
        db.query(models.PublicAudioWorkSubmission)
        .filter(models.PublicAudioWorkSubmission.id == submission_id)
        .with_for_update()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Audio work submission not found")
    if row.status == "merged":
        raise HTTPException(409, "此作品已合併")
    require_decision(ownerId, "audio_work", row.status, payload.status)
    before = review_snapshot(row)

    from services.work_participations import catalog_participants

    previous_participants = catalog_participants(db, [row.id])[row.id]
    before["participants"] = previous_participants
    if "organizationId" in payload.model_fields_set:
        if (
            payload.organizationId
            and not db.query(models.Organization.id)
            .filter(models.Organization.id == payload.organizationId)
            .first()
        ):
            raise HTTPException(status_code=400, detail="找不到所屬組織")
        row.organizationId = payload.organizationId
    if "voiceActorIds" in payload.model_fields_set:
        actor_ids = list(dict.fromkeys(payload.voiceActorIds or []))
        if actor_ids and db.query(models.Persona.id).filter(models.Persona.id.in_(actor_ids)).count() != len(
            actor_ids
        ):
            raise HTTPException(status_code=400, detail="找不到聲演身份")
        row.voiceActorIds = actor_ids
    if "accessType" in payload.model_fields_set and payload.accessType:
        row.accessType = payload.accessType
    if payload.status == "approved" and not row.organizationId:
        raise HTTPException(status_code=400, detail="請先指定所屬組織")
    from services.work_participations import (
        catalog_participants,
        replace_catalog_participants,
    )

    if payload.participants is None and "voiceActorIds" in payload.model_fields_set:
        roster = [p for p in catalog_participants(db, [row.id])[row.id] if p["role"] != "voice_actor"]
        roster.extend(
            {"role": "voice_actor", "personaId": actor.id, "creditedAs": actor.displayName, "sourceUrl": row.url}
            for actor in db.query(models.Persona).filter(models.Persona.id.in_(row.voiceActorIds))
        )
        replace_catalog_participants(db, row, roster, reviewed=True)
    if payload.participants is not None:
        try:
            replace_catalog_participants(db, row, [p.model_dump() for p in payload.participants], reviewed=True)
        except ValueError as error:
            db.rollback()
            raise HTTPException(status_code=400, detail=str(error))
    row.status = payload.status
    row.reviewedAt = int(time.time() * 1000) if payload.status != "pending" else None
    row.reviewedBy = ownerId if payload.status != "pending" else None
    from services.work_participations import finalize_catalog_import

    finalize_catalog_import(db, work_ids=[row.id])
    after = review_snapshot(row)
    after["participants"] = catalog_participants(db, [row.id])[row.id]
    record(db, ownerId, "review", "audio_work", row.id, before, after)
    if row.status == "approved":
        # Production credits printed on a newly listed work need an identity to show on.
        from services.identity_convergence import run_identity_convergence

        run_identity_convergence(db)
    db.commit()
    db.refresh(row)
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    participants = catalog_participants(db, [row.id])[row.id]
    affected = {p["personaId"] for p in [*previous_participants, *participants] if p.get("personaId")}
    revalidate(
        background_tasks,
        "/audio-works",
        "/authors",
        "/resources",
        "/sitemap.xml",
        *(f"/author/{pid}" for pid in sorted(affected)),
    )
    from services.work_participations import other_source_credits

    from services.audio_listings import purchase_urls
    return {**_serialize_audio_work_submission(row, participants, other_source_credits(db, [row.id])[row.id]),
            "purchaseUrls": purchase_urls(db, [row])[row.id]}


def _directory_organizations_query(db: Session, q: Optional[str]):
    query = db.query(models.Organization)
    normalized_q = (q or "").strip().lower()
    if normalized_q:
        like_q = f"%{normalized_q}%"
        query = query.filter(
            func.lower(models.Organization.name).like(like_q)
            | models.Organization.id.like(like_q)
            | func.lower(models.Organization.ownerId).like(like_q)
        )
    return query


def list_all_organizations(
    q: Optional[str] = None,
    limit: int = 200,
    offset: int = 0,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    safe_limit = max(1, min(limit, 500))
    safe_offset = max(offset, 0)
    query = _directory_organizations_query(db, q)
    rows = query.order_by(models.Organization.updatedAt.desc()).offset(safe_offset).limit(safe_limit).all()
    for org in rows:
        org.tags = safe_json_list(org.tags)
    return rows
