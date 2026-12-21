"""Read-only proposal receipts, scoped to the authenticated submitter even for approvers."""

from datetime import date, datetime, time, timedelta, timezone
from typing import Literal, get_args

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

from dependencies import get_db, get_local_mcp_admin_user_id
from models import AgentApproval as Approval
from services.agent_approvals import now_ms
from services.management_access import MCPActor

router = APIRouter(prefix="/api/admin/mcp/my-approvals", tags=["mcp-approval-history"])
Status = Literal["pending", "executed", "rejected", "expired", "invalidated"]
TAIPEI = timezone(timedelta(hours=8))
DAY_MS = 86_400_000


def own_history(response: Response, db: Session = Depends(get_db), actor=Depends(get_local_mcp_admin_user_id)):
    if not isinstance(actor, MCPActor):
        raise HTTPException(403, "需要 Agent 金鑰")
    response.headers["Cache-Control"] = "private, no-store"
    return db.query(Approval).filter_by(agentId=actor.agent_id, ownerId=str(actor))


def midnight(day):
    return int(datetime.combine(day, time.min, tzinfo=TAIPEI).timestamp() * 1000)


def by_date(start_date: date | None = None, end_date: date | None = None, history=Depends(own_history)):
    if start_date and end_date and start_date > end_date:
        raise HTTPException(422, "開始日期不可晚於結束日期")
    if start_date:
        history = history.filter(Approval.createdAt >= midnight(start_date))
    if end_date:
        history = history.filter(Approval.createdAt < midnight(end_date) + DAY_MS)
    return history


def effective_status(now):
    # Expiration is normally computed on read, without updating pending rows.
    return case(
        ((Approval.status == "pending") & (Approval.expiresAt <= now), "expired"),
        else_=Approval.status,
    )


def receipt(row, state):
    payload = row.arguments.get("payload", {})
    subject = next((data.get(key) for data in (payload, row.current)
                    for key in ("title", "titleOverride", "remoteTitle", "demoName", "displayName",
                                "scriptTitle", "personaName", "authorName") if data.get(key)), None)
    return {
        "approvalId": row.id, "operation": row.operation,
        "subject": subject or payload.get("sourceUrl") or payload.get("itemId") or row.id,
        "status": state, "reason": row.reason or "",
        "createdAt": row.createdAt, "expiresAt": row.expiresAt, "decidedAt": row.decidedAt,
    }


@router.get("")
def list_mine(status: Status | None = None, limit: int = Query(20, ge=1, le=100),
              offset: int = Query(0, ge=0), history=Depends(by_date)):
    state = effective_status(now_ms())
    if status:
        history = history.filter(state == status)
    total = history.count()
    rows = (history.add_columns(state).order_by(Approval.createdAt.desc(), Approval.id.desc())
            .offset(offset).limit(limit).all())
    return {"total": total, "items": [receipt(row, s) for row, s in rows],
            "nextOffset": offset + len(rows) if offset + len(rows) < total else None}


@router.get("/summary")
def summary(history=Depends(by_date)):
    state = effective_status(now_ms()).label("effective_status")
    counts = dict.fromkeys(get_args(Status), 0)
    counts.update(history.with_entities(state, func.count(Approval.id)).group_by(state).all())
    return {"total": sum(counts.values()), "counts": counts}


@router.get("/updates")
def updates(since_ms: int = Query(0, ge=0, le=2**63 - 1),
            cursor: str = Query("", max_length=64), limit: int = Query(20, ge=1, le=100),
            history=Depends(own_history)):
    # Order by outcome, not submission. A pending request can be decided days after
    # creation. A second key keeps equal millisecond timestamps across page boundaries.
    last_id = ""
    if cursor:
        stamp, sep, last_id = cursor.partition(":")
        if (since_ms or not sep or not stamp.isascii() or not stamp.isdecimal() or int(stamp) >= 2**63
                or len(last_id) > 36 or (last_id and not last_id.replace("-", "").isalnum())):
            raise HTTPException(422, "請單獨使用上次回傳的 nextCursor")
        since_ms = int(stamp)
    state = effective_status(now_ms())
    changed = case((state == "expired", Approval.expiresAt), else_=Approval.decidedAt)
    rows = (history.add_columns(state, changed).filter(
        state.in_(("executed", "rejected", "invalidated", "expired")),
        or_(changed > since_ms, (changed == since_ms) & (Approval.id > last_id)),
    ).order_by(changed, Approval.id).limit(limit + 1).all())
    items = [{**receipt(row, s), "updatedAt": timestamp} for row, s, timestamp in rows[:limit]]
    if items:
        since_ms, last_id = items[-1]["updatedAt"], items[-1]["approvalId"]
    return {"items": items, "hasMore": len(rows) > limit, "nextCursor": f"{since_ms}:{last_id}"}


@router.get("/{approval_id}")
def detail(approval_id: str, history=Depends(own_history)):
    found = history.add_columns(effective_status(now_ms())).filter(Approval.id == approval_id).first()
    if not found:
        raise HTTPException(404, "找不到申請")
    row, state = found
    # Expose the submitted changes and original snapshot, not Studio identities,
    # credential fingerprints, the internal deduplication key or confirmation tokens.
    arguments = {k: v for k, v in row.arguments.items() if k not in ("snapshotDigest", "discoveryId")}
    arguments["payload"] = {k: v for k, v in arguments["payload"].items() if k not in ("previewId", "confirm")}
    current = {k: v for k, v in row.current.items() if k not in ("coverDigest", "linksDigest")}
    return {**receipt(row, state), "arguments": arguments, "current": current}
