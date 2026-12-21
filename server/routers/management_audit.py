"""Read-only Studio history. The MCP credential cannot access this endpoint."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from dependencies import get_current_user_id, get_db, is_admin_user
from models import ManagementAudit

router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.get("/management-audit")
def list_management_audit(
    response: Response,
    source: Literal["studio", "mcp"] | None = None,
    targetType: str | None = None,
    targetId: str | None = None,
    actorId: str | None = None,
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    owner: str = Depends(get_current_user_id),
):
    if not is_admin_user(db, owner):
        raise HTTPException(403, "Not authorized")
    response.headers["Cache-Control"] = "private, no-store"
    query = db.query(ManagementAudit)
    for field, value in (
        (ManagementAudit.source, source),
        (ManagementAudit.targetType, targetType),
        (ManagementAudit.targetId, targetId),
        (ManagementAudit.actorId, actorId),
    ):
        if value:
            query = query.filter(field == value)
    rows = (
        query.order_by(ManagementAudit.createdAt.desc(), ManagementAudit.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return {
        "total": query.count(),
        "items": [
            {
                "id": row.id,
                "createdAt": row.createdAt,
                "source": row.source,
                "role": row.role,
                "actorId": row.actorId,
                "action": row.action,
                "targetType": row.targetType,
                "targetId": row.targetId,
                "before": row.before,
                "after": row.after,
            }
            for row in rows
        ],
    }
