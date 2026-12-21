"""Shared Studio and MCP operations. Callers supply the authenticated owner and refresh callback."""

import json
import time
import uuid
from typing import Any, Optional

from fastapi import BackgroundTasks, HTTPException
from sqlalchemy.orm import Session

import crud_ops as crud
import models
import schemas
from dependencies import is_admin_user
from services.demo_publication import request_demo_approval_refresh
from services.management_access import require_decision, require_role, require_studio
from services.management_audit import demo_snapshot, record, review_snapshot, snapshot
from utils import safe_json_list


def list_public_demo_submissions(
    status: Optional[str] = "pending",
    q: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if status not in {None, "all", "pending", "approved", "rejected"}:
        raise HTTPException(status_code=400, detail="Invalid status")

    query = db.query(models.PublicDemoSubmission)
    if status and status != "all":
        query = query.filter(models.PublicDemoSubmission.status == status)
    normalized_q = (q or "").strip()
    if normalized_q:
        like_q = f"%{normalized_q}%"
        query = query.filter(
            models.PublicDemoSubmission.scriptTitle.ilike(like_q)
            | models.PublicDemoSubmission.demoName.ilike(like_q)
            | models.PublicDemoSubmission.demoUrl.ilike(like_q)
            | models.PublicDemoSubmission.cast.ilike(like_q)
            | models.PublicDemoSubmission.displayName.ilike(like_q)
            | models.PublicDemoSubmission.contactEmail.ilike(like_q)
        )
    total = query.count()
    rows = (
        query.order_by(models.PublicDemoSubmission.createdAt.desc())
        .offset(max(offset, 0))
        .limit(max(1, min(limit, 200)))
        .all()
    )
    return schemas.PublicDemoSubmissionListResponse(
        total=total, items=[_serialize_demo_submission(db, row) for row in rows]
    )


def update_public_demo_submission_status(
    submission_id: str,
    payload: schemas.PublicDemoSubmissionStatusUpdate,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    row = db.query(models.PublicDemoSubmission).filter_by(id=submission_id).with_for_update().first()
    if not row:
        raise HTTPException(status_code=404, detail="Demo submission not found")
    require_decision(ownerId, "demo", row.status, payload.status)
    before = review_snapshot(row)

    approved_now = payload.status == "approved" and row.status != "approved"
    if payload.status == "approved":
        _ensure_manual_voice_actor_personas(db, row)
    row.status = payload.status
    row.reviewedAt = int(time.time() * 1000) if payload.status != "pending" else None
    row.reviewedBy = ownerId if payload.status != "pending" else None
    record(db, ownerId, "review", "demo", row.id, before, review_snapshot(row))
    db.commit()
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    if approved_now:
        request_demo_approval_refresh()
    db.refresh(row)
    return _serialize_demo_submission(db, row)


def _admin_demo_links(value: Any) -> list[dict]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (TypeError, ValueError):
            value = []
    if not isinstance(value, list):
        return []
    result = []
    for index, item in enumerate(value):
        if not isinstance(item, dict) or not str(item.get("url") or "").strip():
            continue
        normalized = dict(item)
        normalized["id"] = str(normalized.get("id") or f"demo-{index + 1}")
        result.append(normalized)
    return result


def _admin_demo_link_record(
    kind: str, parent_id: str, link: dict, script_title: str, script_url: str, status: str, created_at: int = 0
) -> dict:
    return {
        "id": str(link.get("id") or ""),
        "sourceKind": kind,
        "parentId": parent_id,
        "scriptTitle": script_title,
        "scriptUrl": script_url,
        "demoName": str(link.get("name") or ""),
        "demoUrl": str(link.get("url") or ""),
        "coverUrl": str(link.get("coverUrl") or ""),
        "cast": str(link.get("cast") or ""),
        "voiceTypes": link.get("voiceTypes") if isinstance(link.get("voiceTypes"), list) else [],
        "voiceActorIds": list(dict.fromkeys(str(item) for item in link.get("voiceActorIds", []) if item))
        if isinstance(link.get("voiceActorIds"), list)
        else [],
        "description": str(link.get("description") or ""),
        "displayName": "",
        "contactEmail": "",
        "status": status,
        "createdAt": created_at,
    }


def list_all_demos(
    q: Optional[str] = None,
    status: Optional[str] = "all",
    limit: int = 100,
    offset: int = 0,
    *,
    db: Session,
    ownerId: str,
):
    """List all managed demo links, including script metadata and moderated submissions."""
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if status not in {None, "all", "pending", "approved", "rejected"}:
        raise HTTPException(status_code=400, detail="Invalid status")

    records: list[dict] = []
    for row in db.query(models.PublicDemoSubmission).all():
        records.append({**_serialize_demo_submission(db, row), "sourceKind": "submission", "parentId": row.id})

    for script in db.query(models.Script).filter(models.Script.type == "script").all():
        for index, link in enumerate(_admin_demo_links(script.activityDemoLinks)):
            link_id = str(link.get("id") or f"demo-{index + 1}")
            link["id"] = link_id
            records.append(
                _admin_demo_link_record(
                    "internal",
                    script.id,
                    link,
                    str(script.title or ""),
                    f"/read/{script.id}",
                    "approved"
                    if bool(script.isPublic) or str(script.status or "").lower() in {"public", "published"}
                    else "pending",
                    int(script.lastModified or script.createdAt or 0),
                )
            )

    for script in db.query(models.ExternalPublicScript).all():
        for index, link in enumerate(_admin_demo_links(script.demoLinks)):
            link_id = str(link.get("id") or f"demo-{index + 1}")
            link["id"] = link_id
            records.append(
                _admin_demo_link_record(
                    "external",
                    script.id,
                    link,
                    str(script.titleOverride or script.remoteTitle or "外部台本"),
                    str(script.sourceUrl or ""),
                    "approved" if str(script.status or "").lower() == "published" else "pending",
                    int(script.updatedAt or script.createdAt or 0),
                )
            )

    normalized_q = (q or "").strip().casefold()
    if normalized_q:
        records = [
            record
            for record in records
            if normalized_q
            in " ".join(
                str(record.get(field) or "")
                for field in (
                    "scriptTitle",
                    "demoName",
                    "demoUrl",
                    "cast",
                    "description",
                    "displayName",
                    "contactEmail",
                )
            ).casefold()
        ]
    if status and status != "all":
        records = [record for record in records if record.get("status") == status]
    records.sort(
        key=lambda record: (int(record.get("createdAt") or 0), str(record.get("scriptTitle") or "").casefold()),
        reverse=True,
    )
    total = len(records)
    page = records[max(offset, 0) : max(offset, 0) + max(1, min(limit, 200))]
    return schemas.AdminDemoListResponse(total=total, items=page)


def list_all_demo_targets(*, db: Session, ownerId: str):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    targets = []
    for script in (
        db.query(models.Script).filter(models.Script.type == "script").order_by(models.Script.title).all()
    ):
        targets.append(
            {
                "id": script.id,
                "sourceKind": "internal",
                "title": str(script.title or "未命名台本"),
                "authorName": str(script.author or ""),
            }
        )
    for script in (
        db.query(models.ExternalPublicScript)
        .order_by(models.ExternalPublicScript.titleOverride, models.ExternalPublicScript.remoteTitle)
        .all()
    ):
        targets.append(
            {
                "id": script.id,
                "sourceKind": "external",
                "title": str(script.titleOverride or script.remoteTitle or "外部台本"),
                "authorName": str(script.authorName or ""),
            }
        )
    return targets


def create_all_demo(
    payload: schemas.AdminDemoMutation,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    require_role(ownerId, "publish")
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if payload.sourceKind == "submission":
        raise HTTPException(status_code=400, detail="新增 Demo 請選擇一個台本作為來源")
    parent_id = str(payload.parentId or "").strip()
    parent = (
        db.query(models.Script if payload.sourceKind == "internal" else models.ExternalPublicScript)
        .filter_by(id=parent_id)
        .with_for_update()
        .first()
    )
    if not parent:
        raise HTTPException(status_code=404, detail="台本不存在")
    links = _admin_demo_links(parent.activityDemoLinks if payload.sourceKind == "internal" else parent.demoLinks)
    if len(links) >= 40:
        raise HTTPException(status_code=400, detail="單一本台本最多可管理 40 筆 Demo")
    link = {
        "id": str(uuid.uuid4()),
        "name": payload.demoName,
        "url": payload.demoUrl,
        "coverUrl": payload.coverUrl,
        "cast": payload.cast,
        "description": payload.description,
        "voiceTypes": payload.voiceTypes,
        "voiceActorIds": payload.voiceActorIds,
    }
    links.append(link)
    record(db, ownerId, "create", "demo", link["id"], {}, demo_snapshot(link, payload.sourceKind, parent.id))
    if payload.sourceKind == "internal":
        parent.activityDemoLinks = json.dumps(links, ensure_ascii=False)
        script_url = f"/read/{parent.id}"
        script_title = str(parent.title or "")
    else:
        parent.demoLinks = json.dumps(links, ensure_ascii=False)
        parent.updatedAt = int(time.time() * 1000)
        script_url = str(parent.sourceUrl or "")
        script_title = str(parent.titleOverride or parent.remoteTitle or "")
    db.commit()
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    revalidate(
        background_tasks, "/demos", "/voice-actors", script_url if payload.sourceKind == "internal" else "/"
    )
    return _admin_demo_link_record(
        payload.sourceKind, parent.id, link, script_title, script_url, "approved", int(time.time() * 1000)
    )


def update_all_demo(
    source_kind: str,
    parent_id: str,
    demo_id: str,
    payload: schemas.AdminDemoMutation,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    require_role(ownerId, "publish")
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if source_kind != payload.sourceKind:
        raise HTTPException(status_code=400, detail="Demo 來源不一致")
    approved_now = False
    if source_kind == "submission":
        row = db.query(models.PublicDemoSubmission).filter_by(id=demo_id).with_for_update().first()
        if not row:
            raise HTTPException(status_code=404, detail="Demo 不存在")
        fields = (
            "demoName",
            "demoUrl",
            "coverUrl",
            "cast",
            "voiceTypes",
            "description",
            "scriptTitle",
            "scriptUrl",
        )
        before = {**review_snapshot(row), **snapshot(row, *fields)}
        row.scriptTitle, row.scriptUrl = payload.scriptTitle, payload.scriptUrl
        row.demoName, row.demoUrl, row.coverUrl = payload.demoName, payload.demoUrl, payload.coverUrl
        row.cast, row.voiceTypes, row.description = payload.cast, payload.voiceTypes, payload.description
        selected_actor_ids = list(dict.fromkeys(payload.voiceActorIds))
        row.voiceActorPersonaId = selected_actor_ids[0] if selected_actor_ids else None
        row.voiceActorIds = selected_actor_ids[1:] if selected_actor_ids else []
        approved_now = payload.status == "approved" and row.status != "approved"
        row.displayName, row.contactEmail, row.status = payload.displayName, payload.contactEmail, payload.status
        if payload.status == "approved":
            _ensure_manual_voice_actor_personas(db, row)
        row.reviewedAt = int(time.time() * 1000) if payload.status != "pending" else None
        row.reviewedBy = ownerId if payload.status != "pending" else None
        record(db, ownerId, "update", "demo", row.id, before, {**review_snapshot(row), **snapshot(row, *fields)})
        db.commit()
        db.refresh(row)
        result = {**_serialize_demo_submission(db, row), "sourceKind": "submission", "parentId": row.id}
    elif source_kind in {"internal", "external"}:
        model = models.Script if source_kind == "internal" else models.ExternalPublicScript
        parent = db.query(model).filter_by(id=parent_id).with_for_update().first()
        if not parent:
            raise HTTPException(status_code=404, detail="台本不存在")
        links = _admin_demo_links(parent.activityDemoLinks if source_kind == "internal" else parent.demoLinks)
        link = next((item for item in links if str(item.get("id") or "") == demo_id), None)
        if not link:
            raise HTTPException(status_code=404, detail="Demo 不存在")
        before = demo_snapshot(link, source_kind, parent_id)
        link.update(
            {
                "name": payload.demoName,
                "url": payload.demoUrl,
                "coverUrl": payload.coverUrl,
                "cast": payload.cast,
                "description": payload.description,
                "voiceTypes": payload.voiceTypes,
                "voiceActorIds": payload.voiceActorIds,
            }
        )
        updated_at = int(time.time() * 1000)
        if source_kind == "internal":
            parent.activityDemoLinks = json.dumps(links, ensure_ascii=False)
            parent.lastModified = updated_at
            script_url, script_title = f"/read/{parent.id}", str(parent.title or "")
            next_status = (
                "approved"
                if bool(parent.isPublic) or str(parent.status or "").lower() in {"public", "published"}
                else "pending"
            )
        else:
            parent.demoLinks = json.dumps(links, ensure_ascii=False)
            parent.updatedAt = updated_at
            script_url, script_title = (
                str(parent.sourceUrl or ""),
                str(parent.titleOverride or parent.remoteTitle or ""),
            )
            next_status = "approved" if str(parent.status or "").lower() == "published" else "pending"
        record(db, ownerId, "update", "demo", demo_id, before, demo_snapshot(link, source_kind, parent_id))
        db.commit()
        result = _admin_demo_link_record(
            source_kind, parent.id, link, script_title, script_url, next_status, updated_at
        )
    else:
        raise HTTPException(status_code=400, detail="無效的 Demo 來源")
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    if approved_now:
        request_demo_approval_refresh()
    revalidate_paths = ["/demos", "/voice-actors"]
    if source_kind == "internal":
        revalidate_paths.append(f"/read/{parent_id}")
    if source_kind == "external":
        from routers import external_public_scripts

        revalidate_paths.extend(external_public_scripts._external_public_paths(parent))
    revalidate(background_tasks, *revalidate_paths)
    return result


def delete_all_demo(
    source_kind: str,
    parent_id: str,
    demo_id: str,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    require_studio(ownerId)
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    if source_kind == "submission":
        row = db.query(models.PublicDemoSubmission).filter(models.PublicDemoSubmission.id == demo_id).first()
        if not row:
            raise HTTPException(status_code=404, detail="Demo 不存在")
        record(db, ownerId, "delete", "demo", row.id, review_snapshot(row), {})
        db.delete(row)
    elif source_kind in {"internal", "external"}:
        model = models.Script if source_kind == "internal" else models.ExternalPublicScript
        parent = db.query(model).filter_by(id=parent_id).with_for_update().first()
        if not parent:
            raise HTTPException(status_code=404, detail="台本不存在")
        links = _admin_demo_links(parent.activityDemoLinks if source_kind == "internal" else parent.demoLinks)
        next_links = [item for item in links if str(item.get("id") or "") != demo_id]
        if len(next_links) == len(links):
            raise HTTPException(status_code=404, detail="Demo 不存在")
        removed = next(link for link in links if str(link["id"]) == demo_id)
        record(db, ownerId, "delete", "demo", demo_id, demo_snapshot(removed, source_kind, parent_id), {})
        if source_kind == "internal":
            parent.activityDemoLinks = json.dumps(next_links, ensure_ascii=False)
        else:
            parent.demoLinks = json.dumps(next_links, ensure_ascii=False)
            parent.updatedAt = int(time.time() * 1000)
    else:
        raise HTTPException(status_code=400, detail="無效的 Demo 來源")
    db.commit()
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    revalidate_paths = ["/demos", "/voice-actors"]
    if source_kind == "internal":
        revalidate_paths.append(f"/read/{parent_id}")
    if source_kind == "external":
        from routers import external_public_scripts

        revalidate_paths.extend(external_public_scripts._external_public_paths(parent))
    revalidate(background_tasks, *revalidate_paths)
    return {"success": True, "id": demo_id}


def _ensure_manual_voice_actor_personas(db: Session, row: models.PublicDemoSubmission) -> None:
    """Create unclaimed public voice-actor identities when a Demo is approved."""
    raw_actors = row.manualVoiceActors if isinstance(row.manualVoiceActors, list) else []
    normalized_actors = []
    created_for_submission: dict[tuple[str, str], str] = {}

    for raw_actor in raw_actors:
        if not isinstance(raw_actor, dict):
            continue
        actor = dict(raw_actor)
        name = str(actor.get("name") or "").strip()[:120]
        social_url = str(actor.get("socialUrl") or "").strip()[:2000]
        if not name:
            continue

        persona_id = str(actor.get("personaId") or "").strip()
        persona = db.query(models.Persona).filter(models.Persona.id == persona_id).first() if persona_id else None
        if not persona:
            dedupe_key = (name.casefold(), social_url.casefold())
            persona_id = created_for_submission.get(dedupe_key, "")
            persona = (
                db.query(models.Persona).filter(models.Persona.id == persona_id).first() if persona_id else None
            )

        if not persona and social_url:
            # Reuse an existing public voice identity when the same social URL is provided.
            candidates = db.query(models.Persona).filter(models.Persona.displayName == name).all()
            for candidate in candidates:
                tags = safe_json_list(candidate.tags)
                if not any(
                    "聲演" in str(tag) or "配音" in str(tag) or "voice actor" in str(tag).casefold()
                    for tag in tags
                ):
                    continue
                links = safe_json_list(candidate.links)
                urls = {str(link.get("url") or "").strip().casefold() for link in links if isinstance(link, dict)}
                if (
                    social_url.casefold() in urls
                    or str(candidate.website or "").strip().casefold() == social_url.casefold()
                ):
                    persona = candidate
                    break

        if not persona:
            links = [{"label": "社群", "url": social_url}] if social_url else []
            persona = models.Persona(
                id=str(uuid.uuid4()),
                ownerId=None,
                displayName=name,
                avatar="",
                bannerUrl="",
                bio="",
                website="",
                links=links,
                organizationIds=[],
                tags=["聲演"],
                defaultLicenseCommercial="",
                defaultLicenseDerivative="",
                defaultLicenseNotify="",
                defaultLicenseSpecialTerms=[],
                createdAt=int(time.time() * 1000),
                updatedAt=int(time.time() * 1000),
            )
            db.add(persona)
            db.flush()
            created_for_submission[(name.casefold(), social_url.casefold())] = persona.id

        actor["name"] = persona.displayName or name
        actor["socialUrl"] = social_url
        actor["personaId"] = persona.id
        normalized_actors.append(actor)

    row.manualVoiceActors = normalized_actors


def _serialize_demo_submission(db: Session, row: models.PublicDemoSubmission) -> dict:
    voice_actor_ids = row.voiceActorIds if isinstance(row.voiceActorIds, list) else []
    all_voice_actor_ids = list(
        dict.fromkeys([*voice_actor_ids, *([row.voiceActorPersonaId] if row.voiceActorPersonaId else [])])
    )
    personas = (
        db.query(models.Persona).filter(models.Persona.id.in_(all_voice_actor_ids)).all()
        if all_voice_actor_ids
        else []
    )
    return {
        "id": row.id,
        "ownerId": row.ownerId,
        "voiceActorPersonaId": row.voiceActorPersonaId,
        "scriptType": row.scriptType,
        "scriptId": row.scriptId,
        "externalScriptId": row.externalScriptId,
        "activityPageId": row.activityPageId,
        "scriptTitle": row.scriptTitle,
        "scriptUrl": row.scriptUrl,
        "demoName": row.demoName,
        "demoUrl": row.demoUrl,
        "coverUrl": row.coverUrl or "",
        "cast": row.cast,
        "voiceTypes": row.voiceTypes if isinstance(row.voiceTypes, list) else [],
        "voiceActorIds": all_voice_actor_ids,
        "manualVoiceActors": row.manualVoiceActors if isinstance(row.manualVoiceActors, list) else [],
        "voiceActorNames": [persona.displayName for persona in personas],
        "description": row.description,
        "displayName": row.displayName,
        "contactEmail": row.contactEmail,
        "status": row.status,
        "reviewedAt": row.reviewedAt,
        "createdAt": row.createdAt,
    }


def list_voice_actors_admin(
    q: Optional[str] = None,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    approved = db.query(models.PublicDemoSubmission).filter(models.PublicDemoSubmission.status == "approved").all()
    demo_sources: dict[str, set[str]] = {}
    for demo in approved:
        ids = [demo.voiceActorPersonaId, *crud._ensure_list(demo.voiceActorIds)]
        ids.extend(
            actor.get("personaId")
            for actor in crud._ensure_list(demo.manualVoiceActors)
            if isinstance(actor, dict)
        )
        source = "本站 Demo" if demo.scriptType == "internal" else "外部台本 Demo"
        for persona_id in ids:
            if persona_id:
                demo_sources.setdefault(str(persona_id), set()).add(source)
    demo_counts: dict[str, dict[str, int]] = {}
    for demo in approved:
        ids = {str(value) for value in [demo.voiceActorPersonaId, *crud._ensure_list(demo.voiceActorIds)] if value}
        ids.update(
            str(actor.get("personaId"))
            for actor in crud._ensure_list(demo.manualVoiceActors)
            if isinstance(actor, dict) and actor.get("personaId")
        )
        key = "internalDemoCount" if demo.scriptType == "internal" else "externalDemoCount"
        for persona_id in ids:
            counts = demo_counts.setdefault(persona_id, {"internalDemoCount": 0, "externalDemoCount": 0})
            counts[key] += 1
    script_counts: dict[str, int] = {}
    for (persona_id,) in db.query(models.Script.personaId).filter(models.Script.personaId.isnot(None)).all():
        if persona_id:
            script_counts[str(persona_id)] = script_counts.get(str(persona_id), 0) + 1
    query = (q or "").strip().casefold()
    result = []
    for persona in db.query(models.Persona).all():
        tags = crud._ensure_list(persona.tags)
        is_tagged = any(
            any(
                mark in str(tag).casefold()
                for mark in ("聲演", "配音", "voice actor", "voice-actor", "voiceactor")
            )
            for tag in tags
        )
        sources = demo_sources.get(persona.id, set())
        if not is_tagged and not sources:
            continue
        owner = (
            db.query(models.User).filter(models.User.id == persona.ownerId).first() if persona.ownerId else None
        )
        searchable = f"{persona.displayName or ''} {persona.id} {persona.ownerId or ''} {owner.displayName if owner else ''} {' '.join(tags)}".casefold()
        if query and query not in searchable:
            continue
        types = []
        if is_tagged:
            types.append("公開身份")
        types.extend(sorted(sources))
        counts = demo_counts.get(persona.id, {"internalDemoCount": 0, "externalDemoCount": 0})
        item = schemas.AdminVoiceActorRecord.model_validate(persona).model_dump()
        item.update(
            {
                "ownerName": owner.displayName if owner else "",
                "sourceTypes": types,
                "demoCount": sum(counts.values()),
                **counts,
                "scriptCount": script_counts.get(persona.id, 0),
            }
        )
        result.append(item)
    return sorted(result, key=lambda item: (bool(item["voiceActorHidden"]), str(item["displayName"]).casefold()))


def create_voice_actor_admin(
    payload: schemas.AdminVoiceActorCreate,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    require_role(ownerId, "publish")
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    now_ms = int(time.time() * 1000)
    persona = models.Persona(
        id=str(uuid.uuid4()),
        ownerId=None,
        displayName=payload.displayName,
        avatar="",
        bannerUrl="",
        bio="",
        website="",
        links=[],
        organizationIds=[],
        tags=["聲演"],
        voiceActorHidden=False,
        defaultLicenseCommercial="",
        defaultLicenseDerivative="",
        defaultLicenseNotify="",
        defaultLicenseSpecialTerms=[],
        createdAt=now_ms,
        updatedAt=now_ms,
    )
    db.add(persona)
    db.add(
        models.PersonaRole(
            id=str(uuid.uuid4()),
            personaId=persona.id,
            role="voice_actor",
            isVisible=True,
            sourceTypes=["admin"],
            profile={},
            createdAt=now_ms,
            updatedAt=now_ms,
        )
    )
    record(db, ownerId, "create", "voice_actor", persona.id, {}, snapshot(persona, "displayName"))
    db.commit()
    db.refresh(persona)
    item = schemas.AdminVoiceActorRecord.model_validate(persona).model_dump()
    item.update(
        {
            "ownerName": "",
            "sourceTypes": ["公開身份"],
            "demoCount": 0,
            "internalDemoCount": 0,
            "externalDemoCount": 0,
            "scriptCount": 0,
        }
    )
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    revalidate(background_tasks, "/voice-actors")
    return item
