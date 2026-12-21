"""Append a minimal snapshot in the same transaction as the management change."""

from copy import deepcopy

from sqlalchemy.orm import Session

from models import ManagementAudit
from services.management_access import MCPActor


def snapshot(row, *fields):
    return {field: deepcopy(getattr(row, field)) for field in fields}


def record(
    db: Session, actor: str, action: str, target_type: str, target_id: str, before: dict, after: dict
) -> None:
    machine = isinstance(actor, MCPActor)
    if machine and actor.approval:
        after = {**after, "agentId": actor.agent_id, "approvalId": actor.approval.id}
    db.add(
        ManagementAudit(
            actorId=str(actor),
            source="mcp" if machine else "studio",
            role=actor.role if machine else "admin",
            action=action,
            targetType=target_type,
            targetId=target_id,
            before=deepcopy(before),
            after=deepcopy(after),
        )
    )


def review_snapshot(row):
    fields = (
        "status",
        "acceptedFields",
        "publishedId",
        "organizationId",
        "accessType",
        "voiceActorIds",
        "voiceActorPersonaId",
        "personaId",
        "authorKey",
    )
    return snapshot(row, *(f for f in fields if hasattr(row, f)))


def script_snapshot(item):
    return snapshot(item, "status", "sourceUrl", "remoteTitle", "titleOverride", "authorName", "authorKey")


def demo_snapshot(link, kind, parent_id):
    return {
        "sourceKind": kind,
        "parentId": parent_id,
        **{
            k: link.get(k)
            for k in ("name", "url", "cast", "voiceActorIds", "voiceTypes", "coverUrl", "description")
        },
    }
