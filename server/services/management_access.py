"""Roles are selected only by a server-configured credential, never by request fields."""

import hashlib
import hmac
import os

from fastapi import HTTPException

import models

ROLES = ("read", "review", "publish", "approver")
KEYS = {"read": "MCP_READ_API_KEY", "review": "MCP_REVIEW_API_KEY", "publish": "MCP_LOCAL_API_KEY"}


class MCPActor(str):
    """Preserve existing owner-ID contracts while retaining the authenticated caller's role."""

    def __new__(cls, agent, credential, approval=None):
        actor = super().__new__(cls, agent.ownerId)
        actor.role = agent.role
        actor.agent_id = agent.id
        actor.agent_name = agent.name
        actor.revision = agent.revision
        actor.credential = credential
        actor.approval = approval
        return actor


def digest(key):
    return hashlib.sha256(key.encode()).hexdigest()


def environment_agent(role):
    return models.ManagedAgent(
        id="env-" + role,
        ownerId=os.getenv("MCP_OWNER_ID", "").strip(),
        name="環境金鑰 · " + role,
        role=role,
        enabled=True,
        revision=0,
        createdAt=0,
    )


def resolve_agent(db, agent_id, *, lock=False):
    query = db.query(models.ManagedAgent).filter_by(id=agent_id)
    if lock:
        query = query.with_for_update().populate_existing()
    agent = query.first()
    if agent_id.startswith("env-"):
        role = agent_id[4:]
        if role not in KEYS:
            raise HTTPException(404, "找不到 Agent")
        agent = agent or environment_agent(role)
    if not agent:
        raise HTTPException(404, "找不到 Agent")
    return agent


def active_actor(agent, approval=None):
    credential = agent.keyDigest
    if agent.id.startswith("env-"):
        role = agent.id[4:]
        key = os.getenv(KEYS[role], "").strip()
        if (
            not key
            or sum(os.getenv(name, "").strip() == key for name in KEYS.values()) != 1
            or agent.ownerId != os.getenv("MCP_OWNER_ID", "").strip()
            or ROLES.index(agent.role) > ROLES.index(role)
        ):
            raise HTTPException(403, "環境金鑰或管理員設定已變更")
        credential = digest(key)
    if not agent.enabled or not agent.ownerId or not credential:
        raise HTTPException(403, "Agent 已停用")
    return MCPActor(agent, credential, approval)


def authenticate_key(db, key: str) -> MCPActor:
    matches = [
        role
        for role, name in KEYS.items()
        if key and hmac.compare_digest(key.encode(), os.getenv(name, "").strip().encode())
    ]
    if key.startswith("wpa_"):
        agent = db.query(models.ManagedAgent).filter_by(keyDigest=digest(key)).first()
        if agent and not matches:
            return active_actor(agent)
        raise HTTPException(401, "Unknown or ambiguous managed credential")
    if len(matches) != 1 or not os.getenv("MCP_OWNER_ID", "").strip():
        raise HTTPException(401, "Invalid or ambiguous MCP credential")
    return active_actor(resolve_agent(db, "env-" + matches[0]))


def require_role(actor: str, minimum: str):
    # Normal Studio sessions still require is_admin_user in the service.
    if isinstance(actor, MCPActor) and ROLES.index(actor.role) < ROLES.index(minimum):
        raise HTTPException(403, f"MCP requires {minimum} permission")


def require_studio(actor: str):
    if isinstance(actor, MCPActor):
        raise HTTPException(403, "Studio administrator required")


def require_decision(actor: str, queue: str, current: str, status: str):
    # Reverting an already public Demo also changes publication.
    review_only = queue == "feedback" or (current == "pending" and status == "rejected")
    require_role(actor, "review" if review_only else "publish")
