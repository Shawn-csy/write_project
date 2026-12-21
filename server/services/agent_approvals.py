"""The typed write handlers use the same gate at proposal time and Studio execution."""

import hashlib
import json
import time
import uuid

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError

import models
from services.management_access import MCPActor
from services.management_audit import record


def now_ms():
    return int(time.time() * 1000)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def approval_gate(db, actor, operation, payload, current=None, *, discovery_id=None, **params):
    if not isinstance(actor, MCPActor):
        return None
    arguments = {"payload": payload.model_dump(mode="json"), **params}
    current = jsonable_encoder(current or {})
    key = fingerprint(
        [actor.agent_id, str(actor), actor.role, actor.revision, actor.credential, operation, arguments, current]
    )
    # Discovery shares a database-unique slot across agents. Keep the full
    # actor/content fingerprint separately for revalidation at execution.
    if discovery_id:
        arguments.update(discoveryId=discovery_id, snapshotDigest=key)
        key = fingerprint(["discover_audio" if operation == "merge_audio" else operation, discovery_id])
    now = now_ms()
    if actor.approval is not None:
        row = actor.approval
        if row.pendingKey != key or row.expiresAt <= now or (
            discovery_id and (row.arguments != arguments or row.current != current)
        ):
            raise HTTPException(409, "申請已過期或內容已變更，請重新送審")
        # Only the authorized decision dispatcher can set actor.approval.
        # The business commit also commits consumption, the decision and the change.
        row.pendingKey = None
        row.status = "executed"
        row.decidedAt = now
        details = {"agentId": actor.agent_id, "operation": operation}
        decider = getattr(actor, "delegated_decider", None)
        if decider is not None:
            details.update(decidedByAgentId=decider.agent_id, snapshotId=actor.delegated_snapshot_id, reason=row.reason)
        record(db, decider or row.decidedBy, "approve", "approval", row.id, {}, details)
        db.flush()
        return None

    def receipt(row):
        if discovery_id and (row.agentId != actor.agent_id or row.arguments != arguments):
            return JSONResponse({"status": "already_pending"}, headers={"Cache-Control": "no-store"})
        return JSONResponse(
            {
                "status": "pending_approval",
                "approvalId": row.id,
                "expiresAt": row.expiresAt,
                "message": "已送交 Studio 的 Agent 管理中心，尚未執行。",
            },
            status_code=202,
            headers={"Cache-Control": "no-store"},
        )

    query = db.query(models.AgentApproval).filter_by(pendingKey=key)
    existing = query.with_for_update().first()
    if existing and existing.expiresAt > now:
        return receipt(existing)
    if existing:
        existing.status, existing.pendingKey = "expired", None
        db.flush()
    row = models.AgentApproval(
        id=str(uuid.uuid4()),
        agentId=actor.agent_id,
        agentName=actor.agent_name,
        ownerId=str(actor),
        role=actor.role,
        revision=actor.revision,
        credential=actor.credential,
        operation=operation,
        arguments=arguments,
        current=current,
        pendingKey=key,
        status="pending",
        createdAt=now,
        expiresAt=now + 86400000,
    )
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = query.first()
        if not existing:
            raise
        return receipt(existing)
    return receipt(row)


def demo_context(db, kind, parent_id, demo_id=None):
    if kind == "submission":
        row = db.query(models.PublicDemoSubmission).filter_by(id=demo_id).with_for_update().first()
        if not row:
            raise HTTPException(404, "找不到 Demo 投稿")
        fields = (
            "scriptTitle",
            "scriptUrl",
            "status",
            "demoName",
            "demoUrl",
            "description",
            "cast",
            "voiceTypes",
            "voiceActorIds",
            "voiceActorPersonaId",
            "manualVoiceActors",
            "coverUrl",
            "reviewedAt",
            "displayName",
        )
        return {k: getattr(row, k) for k in fields}
    if kind not in ("internal", "external"):
        raise HTTPException(422, "無效的台本來源")
    model = models.Script if kind == "internal" else models.ExternalPublicScript
    parent = db.query(model).filter_by(id=parent_id).with_for_update().first()
    if not parent:
        raise HTTPException(404, "找不到台本")
    from services.demo_management import _admin_demo_links

    internal = kind == "internal"
    links = _admin_demo_links(parent.activityDemoLinks if internal else parent.demoLinks)
    context = {
        "title": parent.title if internal else parent.titleOverride or parent.remoteTitle,
        "status": parent.status,
        "isPublic": parent.isPublic if internal else parent.status == "published",
        "version": parent.lastModified if internal else parent.updatedAt,
        "linksDigest": fingerprint(links),
    }
    if demo_id is not None:
        context["demo"] = next((link for link in links if link["id"] == demo_id), None)
        if not context["demo"]:
            raise HTTPException(404, "找不到 Demo")
    return context
