"""Shared Studio and MCP operations. Callers supply the authenticated owner and refresh callback."""

import time

from fastapi import BackgroundTasks, HTTPException
from sqlalchemy.orm import Session

import models
import schemas
from dependencies import is_admin_user
from routers import public_bundle
from services.identity_convergence import _Converger, name_key
from services.management_access import require_decision
from services.management_audit import record, review_snapshot


def _existing_identity_with_role(db: Session, name: str, role: str) -> bool:
    key = name_key(name)
    candidates = [persona.id for persona in db.query(models.Persona).all() if name_key(persona.displayName) == key]
    if not candidates:
        return False
    if role == "voice_actor":
        return True
    return (
        db.query(models.PersonaRole.id)
        .filter(
            models.PersonaRole.personaId.in_(candidates),
            models.PersonaRole.role == role,
        )
        .first()
        is not None
    )


def _publish_new_identity(db: Session, row: models.ProductionResourceSubmission, profile: dict, now: int) -> str:
    """Create the identity (or add the role to the one person already using this name)."""
    name = str(profile.get("name") or "").strip()
    category = str(profile.get("category") or "")
    links = [item for item in profile.get("links") or [] if isinstance(item, dict)]
    works = [item for item in profile.get("works") or [] if isinstance(item, dict) and item.get("url")]
    if category != "voice_actor" and not works:
        raise HTTPException(status_code=400, detail="需至少有一部參與作品")
    converger = _Converger(db)
    persona = converger.persona_for(
        name,
        avatar=profile.get("avatarUrl") or "",
        bio=profile.get("bio") or "",
        website=profile.get("profileUrl") or "",
        links=links,
    )
    converger.add_contributors(persona, [{"name": row.submitterName, "contributedAt": now}])
    converger.ensure_role(persona.id, category, "resource_submission")
    if category == "recording_studio":
        role = converger.roles[(persona.id, category)]
        source_url = profile.get("profileUrl") or next((link.get("url") for link in links if link.get("url")), "")
        role.profile = {
            **(role.profile or {}),
            "entityType": profile["recordingEntityType"],
            "entityTypeSourceUrl": source_url,
        }
        role.updatedAt = now
    if category == "voice_actor":
        from services.work_participations import apply_profile_participations

        apply_profile_participations(
            db,
            persona,
            [dict(item, creditRole="voice_actor", characterName=item.get("role") or "") for item in works],
        )
        return persona.id
    converger.ensure_credit_name(persona.id, category, name)
    for work in works:
        audio = (
            db.query(models.PublicAudioWorkSubmission).filter_by(url=work["url"], status="approved").first()
            if work.get("workType", "audio") == "audio"
            else None
        )
        converger.add_credit(
            persona.id,
            category,
            url=audio.url if audio else work["url"],
            title=audio.title if audio else work.get("title") or "",
            cover_url=(audio.coverUrl if audio else work.get("coverUrl")) or "",
            work_type="audio" if audio else work.get("workType") or "other",
            credited_as=name,
            audio_work_id=audio.id if audio else None,
            source="resource_submission",
        )
    return persona.id


def _new_resource_record(row: models.ProductionResourceSubmission) -> schemas.ProductionResourceSubmissionRecord:
    return schemas.ProductionResourceSubmissionRecord(
        id=row.id,
        submitterName=row.submitterName,
        contactEmail=row.contactEmail,
        profile=row.profile or {},
        status=row.status,
        reviewNote=row.reviewNote or "",
        publishedId=row.publishedId,
        reviewedAt=row.reviewedAt,
        createdAt=row.createdAt,
    )


def list_new_resources(
    status: str = "pending",
    limit: int = 100,
    offset: int = 0,
    item_id: str | None = None,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if status not in {"pending", "approved", "rejected", "all"}:
        raise HTTPException(status_code=400, detail="無效的審核狀態")
    query = db.query(models.ProductionResourceSubmission)
    if status != "all":
        query = query.filter_by(status=status)
    if item_id is not None:
        query = query.filter(models.ProductionResourceSubmission.id == item_id)
    total = query.count()
    rows = (
        query.order_by(models.ProductionResourceSubmission.createdAt.desc())
        .offset(max(offset, 0))
        .limit(min(max(limit, 1), 200))
        .all()
    )
    return schemas.ProductionResourceSubmissionListResponse(
        total=total, items=[_new_resource_record(row) for row in rows]
    )


def review_new_resource(
    submission_id: str,
    payload: schemas.ProductionResourceSubmissionStatusUpdate,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    row = db.query(models.ProductionResourceSubmission).filter_by(id=submission_id).with_for_update().first()
    if not row:
        raise HTTPException(status_code=404, detail="找不到資源投稿")
    require_decision(ownerId, "resource", row.status, payload.status)
    before = review_snapshot(row)
    if row.status != "pending":
        raise HTTPException(status_code=409, detail="這筆投稿已完成審核")
    profile = row.profile or {}
    name = profile.get("name", "")
    category = profile.get("category", "")
    now = int(time.time() * 1000)
    if payload.status == "approved":
        if _existing_identity_with_role(db, name, category):
            raise HTTPException(status_code=409, detail="這位創作者已有頁面")
        if category == "recording_studio":
            entity_type = payload.recordingEntityType or profile.get("recordingEntityType")
            if entity_type not in {"person", "studio"}:
                raise HTTPException(status_code=400, detail="核准前請確認這是個人錄音師或錄音室／工作室")
            profile = {**profile, "recordingEntityType": entity_type}
            row.profile = profile
        persona_id = _publish_new_identity(db, row, profile, now)
        row.publishedId = persona_id
    row.status = payload.status
    row.reviewNote = payload.reviewNote.strip()[:1000]
    row.reviewedAt = now
    row.reviewedBy = ownerId
    record(db, ownerId, "review", "resource", row.id, before, review_snapshot(row))
    db.commit()
    public_bundle.invalidate_public_bundle_cache()
    if payload.status == "approved" and row.publishedId:
        paths = [
            "/resources",
            f"/author/{row.publishedId}",
            "/sitemap.xml",
            *(["/voice-actors"] if category == "voice_actor" else []),
        ]
        background_tasks.add_task(revalidate, paths)
    return _new_resource_record(row)
