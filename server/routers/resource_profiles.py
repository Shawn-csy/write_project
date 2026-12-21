"""Proposed new directory entries (voice actors and production people), reviewed before publication.

Edits to an existing identity go through the unified profile submissions in routers/public.py."""

import time
import uuid
from urllib.parse import urlparse

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy.orm import Session

import models
import schemas
from dependencies import get_db, get_current_user_id, is_admin_user
from rate_limit import limiter
from services.admin_notifications import notify_approval_request
from routers import public_bundle
from services import resource_moderation
from services.management_audit import record
from services.management_refresh import _send_public_paths_revalidation

router = APIRouter(prefix="/api", tags=["public"])
admin_router = APIRouter(prefix="/api/admin", tags=["admin"])
RESOURCE_ROLES = set(models.PRODUCTION_ROLES)
WORK_TYPES = {"audio", "game", "video", "other"}


def _public_url(value: object, *, image: bool = False) -> str:
    raw = str(value or "").strip()[:2000]
    if not raw:
        return ""
    if image and raw.startswith("/media/"):
        return raw
    parsed = urlparse(raw)
    if parsed.scheme in {"http", "https"} and parsed.hostname:
        return raw
    raise HTTPException(status_code=400, detail="請使用有效的公開 http(s) 網址")


@router.post("/production-resource-submissions", response_model=schemas.ProductionResourceProfileSubmissionResponse)
@limiter.limit("5/hour")
def submit_new_resource(request: Request, payload: schemas.ProductionResourceSubmissionCreate, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    now = int(time.time() * 1000)
    if payload.websiteTrap:
        return schemas.ProductionResourceProfileSubmissionResponse(success=True, submissionId="", createdAt=now)
    name = payload.name.strip()[:120]
    submitter = payload.submitterName.strip()[:120]
    email = payload.contactEmail.strip()[:320]
    if not name or not submitter or not email or "@" not in email or " " in email:
        raise HTTPException(status_code=400, detail="請填寫資源名稱、投稿人與有效的聯絡 Email")
    pending = db.query(models.ProductionResourceSubmission).filter_by(status="pending").all()
    if any((row.profile or {}).get("name", "").casefold() == name.casefold() and
           (row.profile or {}).get("category") == payload.category for row in pending):
        raise HTTPException(status_code=409, detail="這筆資源已經在審核中")
    if resource_moderation._existing_identity_with_role(db, name, payload.category):
        raise HTTPException(status_code=409, detail="這位創作者已有頁面，請使用頁面上的「更新資料」補充")
    if len(payload.links) > 12 or len(payload.works) > 20:
        raise HTTPException(status_code=400, detail="連結最多 12 筆，參與作品最多 20 筆")
    links = []
    for link in payload.links:
        url = _public_url(link.get("url"))
        if url:
            links.append({"label": str(link.get("label") or "社群連結").strip()[:120], "url": url})
    profile_url = _public_url(payload.profileUrl)
    if payload.category != "voice_actor" and not (profile_url or links):
        raise HTTPException(status_code=400, detail="請提供官方、委託或社群連結，方便核對資源")
    works = []
    for work in payload.works:
        url = _public_url(work.get("url"))
        if not url and any(str(work.get(field) or "").strip() for field in ("title", "role", "coverUrl")):
            raise HTTPException(status_code=400, detail="每部已填寫的參與作品都需提供網址")
        if url:
            work_type = str(work.get("workType") or "audio").strip()
            if work_type not in WORK_TYPES:
                raise HTTPException(status_code=400, detail="參與作品的類型無效")
            title = str(work.get("title") or "").strip()[:200]
            if not title:
                raise HTTPException(status_code=400, detail="請填寫參與作品名稱")
            works.append({"url": url, "title": title,
                          "coverUrl": _public_url(work.get("coverUrl"), image=True),
                          "workType": work_type, "role": str(work.get("role") or "").strip()[:120]})
    if payload.category != "voice_actor" and not works:
        raise HTTPException(status_code=400, detail="請至少提供一部參與作品，才能建立製作資源頁")
    if payload.category == "recording_studio" and payload.recordingEntityType not in {"person", "studio"}:
        raise HTTPException(status_code=400, detail="請選擇個人錄音師或錄音室／工作室")
    profile = {"name": name, "category": payload.category, "bio": payload.bio.strip()[:4000],
               "recordingEntityType": payload.recordingEntityType if payload.category == "recording_studio" else None,
               "avatarUrl": _public_url(payload.avatarUrl, image=True), "profileUrl": profile_url,
               "links": links, "works": works}
    row = models.ProductionResourceSubmission(id=str(uuid.uuid4()), submitterName=submitter,
                                               contactEmail=email, profile=profile, status="pending", createdAt=now)
    db.add(row)
    db.commit()
    background_tasks.add_task(notify_approval_request, "new_resource", {
        "id": row.id, "name": profile.get("name"), "category": profile.get("category"),
        "submitterName": row.submitterName, "contactEmail": row.contactEmail,
    })
    return schemas.ProductionResourceProfileSubmissionResponse(success=True, submissionId=row.id, createdAt=now)


@admin_router.get("/production-resource-submissions", response_model=schemas.ProductionResourceSubmissionListResponse)
def list_new_resources(status: str = "pending", limit: int = 100, offset: int = 0,
                       item_id: str | None = None,
                       db: Session = Depends(get_db), ownerId: str = Depends(get_current_user_id)):
    return resource_moderation.list_new_resources(
        status=status,
        limit=limit,
        offset=offset,
        item_id=item_id,
        db=db,
        ownerId=ownerId,
    )


@admin_router.patch("/production-resource-submissions/{submission_id}/status", response_model=schemas.ProductionResourceSubmissionRecord)
def review_new_resource(submission_id: str, payload: schemas.ProductionResourceSubmissionStatusUpdate,
                        background_tasks: BackgroundTasks,
                        db: Session = Depends(get_db), ownerId: str = Depends(get_current_user_id)):
    return resource_moderation.review_new_resource(
        submission_id=submission_id,
        payload=payload,
        background_tasks=background_tasks,
        db=db,
        ownerId=ownerId,
        revalidate=_send_public_paths_revalidation,
    )


@admin_router.get("/recording-identities")
def list_recording_identities(db: Session = Depends(get_db), ownerId: str = Depends(get_current_user_id)):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    rows = db.query(models.PersonaRole, models.Persona).join(
        models.Persona, models.Persona.id == models.PersonaRole.personaId,
    ).filter(models.PersonaRole.role == "recording_studio").order_by(models.Persona.displayName).all()
    return [{"personaId": persona.id, "name": persona.displayName,
             "entityType": (role.profile or {}).get("entityType"),
             "sourceUrl": (role.profile or {}).get("entityTypeSourceUrl") or ""}
            for role, persona in rows]


@admin_router.patch("/recording-identities/{persona_id}/entity-type")
def update_recording_identity_type(persona_id: str, payload: schemas.RecordingIdentityTypeUpdate,
                                   background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                                   ownerId: str = Depends(get_current_user_id)):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    source_url = _public_url(payload.sourceUrl)
    if not source_url:
        raise HTTPException(status_code=400, detail="請提供可核實的錄音身份來源網址")
    role = db.query(models.PersonaRole).filter_by(personaId=persona_id, role="recording_studio").first()
    if not role:
        raise HTTPException(status_code=404, detail="找不到錄音身份")
    profile = dict(role.profile or {})
    role.profile = {**profile, "entityType": payload.entityType, "entityTypeSourceUrl": source_url}
    role.updatedAt = int(time.time() * 1000)
    record(db, ownerId, "update", "recording", persona_id, {"entityType": profile.get("entityType")},
           {"entityType": payload.entityType})
    db.commit()
    public_bundle.invalidate_public_bundle_cache()
    background_tasks.add_task(_send_public_paths_revalidation, ["/resources", f"/author/{persona_id}"])
    return {"personaId": persona_id, "entityType": payload.entityType, "sourceUrl": source_url}
