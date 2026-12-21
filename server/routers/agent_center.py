"""Studio manages identities and executes immutable proposals. No agent-side approval route."""

import os
import secrets
import uuid
from typing import Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
)
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

import models
import schemas
from dependencies import (
    get_current_user_id,
    get_db,
    get_local_mcp_admin_user_id,
    is_admin_user,
)
from services.agent_approvals import now_ms
from services.management_access import (
    KEYS,
    ROLES,
    MCPActor,
    active_actor,
    digest,
    environment_agent,
    resolve_agent,
)
from services.management_audit import record

router = APIRouter(prefix="/api/admin", tags=["agent-center"])
Role = Literal["read", "review", "publish"]
Approval = models.AgentApproval
Agent = models.ManagedAgent


def studio(
    request: Request, response: Response, db: Session = Depends(get_db), owner: str = Depends(get_current_user_id)
):
    if "x-mcp-key" in request.headers or not is_admin_user(db, owner):
        raise HTTPException(403, "需要 Studio 管理員登入")
    response.headers["Cache-Control"] = "private, no-store"
    return owner


class Create(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=80)
    role: Role = "read"


class Update(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int
    role: Role
    enabled: bool
    rotate: bool = False


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]
    reason: str = Field(default="", max_length=500)


def agent_view(agent):
    return {
        "id": agent.id,
        "name": agent.name,
        "role": agent.role,
        "ownerId": agent.ownerId,
        "enabled": agent.enabled,
        "revision": agent.revision,
        "createdAt": agent.createdAt,
        "environment": agent.id.startswith("env-"),
        "maxRole": agent.id[4:] if agent.id.startswith("env-") else "publish",
    }


@router.get("/agents")
def agents(db: Session = Depends(get_db), owner=Depends(studio)):
    rows = {a.id: a for a in db.query(Agent).order_by(Agent.createdAt.desc())}
    for role, key in KEYS.items():
        if os.getenv(key, "").strip():
            rows.setdefault("env-" + role, environment_agent(role))
    return [agent_view(a) for a in rows.values()]


@router.post("/agents")
def create_agent(payload: Create, db: Session = Depends(get_db), owner=Depends(studio)):
    token = "wpa_" + secrets.token_urlsafe(32)
    agent = Agent(
        id=str(uuid.uuid4()),
        name=payload.name,
        ownerId=owner,
        role=payload.role,
        enabled=True,
        revision=1,
        keyDigest=digest(token),
        createdAt=now_ms(),
    )
    db.add(agent)
    record(db, owner, "create", "agent", agent.id, {}, agent_view(agent))
    db.commit()
    return {"agent": agent_view(agent), "token": token}


@router.patch("/agents/{agent_id}")
def update_agent(agent_id: str, payload: Update, db: Session = Depends(get_db), owner=Depends(studio)):
    agent = resolve_agent(db, agent_id, lock=True)
    if agent.revision != payload.revision:
        raise HTTPException(409, "權限已變更，請重新整理")
    before = agent_view(agent)
    if before["environment"] and (payload.rotate or ROLES.index(payload.role) > ROLES.index(before["maxRole"])):
        raise HTTPException(400, "環境金鑰只能調降至原始權限以下，換發請調整伺服器設定")
    token = None
    if payload.rotate:
        token = "wpa_" + secrets.token_urlsafe(32)
        agent.keyDigest = digest(token)
    agent.role, agent.enabled = payload.role, payload.enabled
    agent.revision += 1
    db.add(agent)
    db.query(Approval).filter_by(agentId=agent.id, status="pending").update(
        {"status": "invalidated", "pendingKey": None, "decidedBy": owner, "decidedAt": now_ms()},
        synchronize_session=False,
    )
    record(db, owner, "rotate" if payload.rotate else "update", "agent", agent.id, before, agent_view(agent))
    db.commit()
    return {"agent": agent_view(agent), "token": token}


def status(row):
    return "expired" if row.status == "pending" and row.expiresAt <= now_ms() else row.status


def proposal_view(row):
    return {
        "id": row.id,
        "agentId": row.agentId,
        "agentName": row.agentName,
        "role": row.role,
        "operation": row.operation,
        "arguments": row.arguments,
        "current": row.current,
        "createdAt": row.createdAt,
        "expiresAt": row.expiresAt,
        "status": status(row),
        "decidedAt": row.decidedAt,
        "decidedBy": row.decidedBy,
        "reason": row.reason,
    }


@router.get("/agent-approvals")
def proposals(
    history: bool = False,
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    owner=Depends(studio),
):
    pending = (Approval.status == "pending") & (Approval.expiresAt > now_ms())
    query = db.query(Approval).filter(~pending if history else pending)
    rows = query.order_by(Approval.createdAt.desc(), Approval.id.desc()).offset(offset).limit(limit).all()
    return {"total": query.count(), "items": [proposal_view(row) for row in rows]}


@router.get("/mcp/approvals/{approval_id}")
def agent_status(
    approval_id: str, response: Response, db: Session = Depends(get_db), actor=Depends(get_local_mcp_admin_user_id)
):
    response.headers["Cache-Control"] = "no-store"
    if not isinstance(actor, MCPActor):
        raise HTTPException(403, "需要 Agent 金鑰")
    row = db.query(Approval).filter_by(id=approval_id, agentId=actor.agent_id).first()
    if not row:
        raise HTTPException(404, "找不到申請")
    return {"id": row.id, "status": status(row), "reason": row.reason, "expiresAt": row.expiresAt}


def execute(row, actor, tasks, db):
    # Explicitly typed dispatch only. No client-selected URL, method or executable.
    from routers import external_public_scripts, mcp_demos, mcp_reviews, public

    args = dict(row.arguments)
    data = args.pop("payload")
    if row.operation in ("discover_x", "discover_audio"):
        from routers import mcp_discovery as discovery

        if row.operation == "discover_x":
            return discovery.propose_x(discovery.XScript.model_validate(data), tasks, db, actor)
        return discovery.propose_audio(discovery.AudioWork.model_validate(data), tasks, db, actor)
    if row.operation == "review":
        return mcp_reviews.decide(mcp_reviews.Decision.model_validate(data), tasks, db, actor)
    if row.operation == "create_script":
        return external_public_scripts.create_external_public_script(
            schemas.ExternalPublicScriptPayload.model_validate(data), tasks, db, actor
        )
    if row.operation == "submit_demo":
        return public.submit_public_demo(schemas.PublicDemoSubmissionCreate.model_validate(data), tasks, db, actor)
    if row.operation == "review_demo":
        return mcp_demos.review_submission(
            payload=schemas.PublicDemoSubmissionStatusUpdate.model_validate(data), db=db, owner_id=actor, **args
        )
    if row.operation == "create_actor":
        return mcp_demos.ensure_voice_actor(schemas.AdminVoiceActorCreate.model_validate(data), tasks, db, actor)
    if row.operation in ("create_demo", "update_demo"):
        handler = mcp_demos.create_demo if row.operation == "create_demo" else mcp_demos.update_demo
        return handler(
            payload=schemas.AdminDemoMutation.model_validate(data),
            background_tasks=tasks,
            db=db,
            owner_id=actor,
            **args,
        )
    raise HTTPException(409, "不支援的申請類型")


@router.post("/agent-approvals/{approval_id}/decision")
def decide(
    approval_id: str,
    payload: Decision,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    owner=Depends(studio),
):
    ref = db.query(Approval.agentId).filter_by(id=approval_id).first()
    if not ref:
        raise HTTPException(404, "找不到申請")
    agent = resolve_agent(db, ref.agentId, lock=True)
    row = db.query(Approval).filter_by(id=approval_id).with_for_update().populate_existing().one()
    if status(row) != "pending":
        raise HTTPException(409, "申請已失效或已處理")
    # Row locks protect PostgreSQL. A conditional claim also protects SQLite,
    # where SELECT FOR UPDATE is ignored. No intermediate commit is allowed.
    claimed = (
        db.query(Approval)
        .filter(Approval.id == row.id, Approval.status == "pending", Approval.expiresAt > now_ms())
        .update({"status": "processing"}, synchronize_session=False)
    )
    if claimed != 1:
        raise HTTPException(409, "申請已失效或已處理")
    row.decidedBy = owner
    row.reason = payload.reason.strip()
    if payload.decision == "reject":
        row.status, row.pendingKey, row.decidedAt = "rejected", None, now_ms()
        record(db, owner, "reject", "approval", row.id, {}, {"agentId": agent.id, "operation": row.operation})
        db.commit()
        return {"status": "rejected"}
    try:
        actor = active_actor(agent, row)
        if (
            actor.revision != row.revision
            or actor.role != row.role
            or actor.credential != row.credential
            or str(actor) != row.ownerId
            or not is_admin_user(db, actor)
        ):
            raise HTTPException(409, "Agent 權限已變更，請重新送審")
        result = execute(row, actor, background_tasks, db)
        if row.status != "executed":
            raise HTTPException(409, "操作未執行，請重新送審")
        return result
    except Exception:
        db.rollback()
        raise
