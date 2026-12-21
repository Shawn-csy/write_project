"""Scoped moderation for the local content MCP. Claims stay human-only."""

import hashlib
import json
import logging
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.orm import Session

import models
import schemas
from dependencies import get_db, get_local_mcp_admin_user_id, is_admin_user
from services import (
    content_moderation,
    demo_management,
    profile_moderation,
    resource_moderation,
)
from services.agent_approvals import approval_gate
from services.management_access import MCPActor, require_decision, require_role
from services.management_refresh import (
    _queue_demo_revalidation,
    _send_public_paths_revalidation,
)
from services.review_inbox import pending_counts


def _no_store(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/api/admin/mcp/reviews", tags=["local-mcp-reviews"], dependencies=[Depends(_no_store)])
logger = logging.getLogger(__name__)

Queue = Literal["audio_work", "external_author", "profile", "resource", "feedback", "claim", "demo"]
Writable = Literal["audio_work", "external_author", "profile", "resource", "feedback"]
LISTERS = {
    "audio_work": content_moderation.list_public_audio_work_submissions,
    "external_author": profile_moderation.list_external_author_profile_submissions_admin,
    "profile": profile_moderation.list_voice_actor_profile_submissions_admin,
    "resource": resource_moderation.list_new_resources,
    "feedback": content_moderation.list_public_feedback,
    "claim": profile_moderation.list_voice_actor_claims_admin,
    "demo": demo_management.list_public_demo_submissions,
}
REVIEWS = {
    "audio_work": (
        models.PublicAudioWorkSubmission,
        schemas.PublicAudioWorkSubmissionStatusUpdate,
        content_moderation.update_public_audio_work_submission_status,
    ),
    "external_author": (
        models.ExternalAuthorProfileSubmission,
        schemas.ExternalAuthorProfileSubmissionStatusUpdate,
        profile_moderation.review_external_author_profile_submission_admin,
    ),
    "profile": (
        models.VoiceActorProfileSubmission,
        schemas.VoiceActorProfileSubmissionStatusUpdate,
        profile_moderation.review_voice_actor_profile_submission_admin,
    ),
    "resource": (
        models.ProductionResourceSubmission,
        schemas.ProductionResourceSubmissionStatusUpdate,
        resource_moderation.review_new_resource,
    ),
    "feedback": (
        models.PublicFeedback,
        schemas.PublicFeedbackStatusUpdate,
        content_moderation.update_public_feedback_status,
    ),
}


def _list(queue, db, owner_id, status=None, limit=1, offset=0, item_id=None):
    status = status or ("new" if queue == "feedback" else "pending")
    if queue == "feedback" and status == "all":
        status = None
    filters = {"item_id": item_id} if item_id is not None else {}
    return LISTERS[queue](db=db, ownerId=owner_id, status=status, limit=limit, offset=offset, **filters)


def _public_fields(record):
    if isinstance(record, schemas.VoiceActorClaimRequestRecord):
        return record.model_dump(
            mode="json", include={"id", "personaId", "personaName", "status", "createdAt", "reviewedAt"}
        )
    return record.model_dump(
        mode="json", exclude={"contactEmail", "verifiedEmail", "requesterId", "contactName", "ownerId"}
    )


@router.get("/permissions")
def permissions(db: Session = Depends(get_db), owner_id: str = Depends(get_local_mcp_admin_user_id)):
    if not is_admin_user(db, owner_id):
        raise HTTPException(403, "Not authorized")
    role = owner_id.role if isinstance(owner_id, MCPActor) else "admin"
    return {
        "agentId": getattr(owner_id, "agent_id", None),
        "requiresApproval": isinstance(owner_id, MCPActor),
        "role": role,
        "canReview": role != "read",
        "canPublish": role in ("publish", "approver", "admin"),
        "canDecideAgentApprovals": role in ("approver", "admin"),
    }


@router.get("/summary")
def summary(db: Session = Depends(get_db), owner_id: str = Depends(get_local_mcp_admin_user_id)):
    if not is_admin_user(db, owner_id):
        raise HTTPException(403, "Not authorized")
    counts = pending_counts(db)
    return {"counts": counts, "total": sum(counts.values())}


@router.get("/organizations")
def organizations(
    q: str = "",
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    owner_id: str = Depends(get_local_mcp_admin_user_id),
):
    rows = content_moderation.list_all_organizations(q=q, limit=limit, offset=offset, db=db, ownerId=owner_id)
    return [{"id": row.id, "name": row.name, "website": row.website} for row in rows]


@router.get("/items")
def items(
    queue: Queue,
    status: str | None = None,
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    owner_id: str = Depends(get_local_mcp_admin_user_id),
):
    page = _list(queue, db, owner_id, status, limit, offset)
    return {"queue": queue, "total": page.total, "items": [_public_fields(item) for item in page.items]}


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    queue: Writable
    itemId: str = Field(min_length=1, max_length=200)
    changes: dict
    confirm: bool = Field(False, strict=True)
    previewId: str = ""


@router.post("/decision")
def decide(
    request: Decision,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    owner_id: str = Depends(get_local_mcp_admin_user_id),
):
    queue, item_id = request.queue, request.itemId
    model, schema, handler = REVIEWS[queue]
    if request.changes.keys() - schema.model_fields.keys():
        raise HTTPException(422, "此審核類型不支援指定的欄位")
    try:
        payload = schema.model_validate(request.changes, strict=True)
    except ValidationError as exc:
        raise HTTPException(422, exc.errors(include_input=False, include_context=False)) from exc
    if queue != "feedback" and payload.status not in ("approved", "rejected"):
        raise HTTPException(422, "請選擇核准或退回")
    if queue == "audio_work" and payload.status == "rejected" and payload.model_fields_set != {"status"}:
        raise HTTPException(422, "退回時不可修改作品")
    if not is_admin_user(db, owner_id):
        raise HTTPException(403, "Not authorized")
    if request.confirm:
        require_role(owner_id, "review")
        db.query(model).filter_by(id=item_id).with_for_update().populate_existing().first()
    page = _list(queue, db, owner_id, status="all", item_id=item_id)
    if not page.items:
        raise HTTPException(404, "找不到可審核的資料")
    current = _public_fields(page.items[0])
    if current["status"] == payload.status or (queue != "feedback" and current["status"] != "pending"):
        raise HTTPException(409, "狀態已變更或已完成審核")
    if queue in ("profile", "external_author") and payload.status == "approved":
        if not payload.acceptedFields or set(payload.acceptedFields) - current["profile"].keys():
            raise HTTPException(422, "請明確選取投稿中要採用的欄位")
    preview = {"queue": queue, "current": current, "changes": payload.model_dump(exclude_unset=True)}
    # Bind the confirmation to this exact proposal, including the current profile.
    version = hashlib.sha256(json.dumps(preview, sort_keys=True).encode()).hexdigest()
    if not request.confirm:
        return {"status": "confirmation_required", "previewId": version, **preview}
    if request.previewId != version:
        raise HTTPException(409, "資料或操作已變更，請重新預覽")
    require_decision(owner_id, queue, current["status"], payload.status)
    if pending := approval_gate(db, owner_id, "review", request, current):
        return pending
    kwargs = {"payload": payload, "db": db, "ownerId": owner_id}
    if queue == "resource":
        kwargs["revalidate"] = _send_public_paths_revalidation
    elif queue in ("profile", "audio_work"):
        kwargs["revalidate"] = _queue_demo_revalidation
    if queue == "feedback":
        handler(feedback_id=item_id, **kwargs)
    else:
        handler(submission_id=item_id, background_tasks=background_tasks, **kwargs)
    logger.info("MCP review owner=%r queue=%s item=%r status=%s", owner_id, queue, item_id, payload.status)
    return {"queue": queue, "id": item_id, "status": payload.status}
