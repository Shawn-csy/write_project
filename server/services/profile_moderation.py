"""Shared Studio and MCP operations. Callers supply the authenticated owner and refresh callback."""

import time
import unicodedata
import uuid
from typing import Any, Optional

from fastapi import BackgroundTasks, HTTPException
from sqlalchemy.orm import Session

import crud_ops as crud
import models
import schemas
from dependencies import is_admin_user
from services.management_access import require_decision, require_studio
from services.management_audit import record, review_snapshot
from services.review_inbox import admin_profile_submissions
from services.work_participations import profile_review_works


def _voice_actor_claim_record(row: models.VoiceActorClaimRequest) -> schemas.VoiceActorClaimRequestRecord:
    return schemas.VoiceActorClaimRequestRecord(
        id=row.id,
        personaId=row.personaId,
        personaName=row.persona.displayName if row.persona else "（身份已刪除）",
        requesterId=row.requesterId,
        requesterName=row.requester.displayName if row.requester else "",
        verifiedEmail=row.verifiedEmail,
        proofUrl=row.proofUrl or "",
        note=row.note or "",
        status=row.status,
        reviewNote=row.reviewNote or "",
        reviewedAt=row.reviewedAt,
        createdAt=row.createdAt,
    )


def _external_author_key(value: Any) -> str:
    return unicodedata.normalize("NFKC", str(value or "").strip()).lower()


def _external_author_page_rows(db: Session, author_key: str) -> list[models.ExternalPublicScript]:
    rows = (
        db.query(models.ExternalPublicScript)
        .filter(models.ExternalPublicScript.status == "published")
        .order_by(models.ExternalPublicScript.mountedAt.desc(), models.ExternalPublicScript.updatedAt.desc())
        .all()
    )
    return [row for row in rows if _external_author_key(row.authorName) == author_key]


def _external_author_current_profile(
    db: Session, author_key: str, rows: list[models.ExternalPublicScript]
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    defaults = _external_author_page_defaults(author_key, rows)
    override = db.query(models.ExternalAuthorPageProfile).filter_by(authorKey=author_key).first()
    supplement = db.query(models.ExternalAuthorPageSupplement).filter_by(authorKey=author_key).first()
    details = supplement.profile if supplement and isinstance(supplement.profile, dict) else {}
    current = {
        "displayName": override.displayName if override and override.displayName else defaults["displayName"],
        "bio": override.bio if override and override.bio else defaults["bio"],
        "avatar": override.avatarUrl if override and override.avatarUrl else defaults["avatarUrl"],
        "profileUrl": override.profileUrl if override and override.profileUrl else defaults["profileUrl"],
        "website": str(details.get("website") or ""),
        "links": details.get("links") if isinstance(details.get("links"), list) else [],
        "organizations": details.get("organizations") if isinstance(details.get("organizations"), list) else [],
        "works": details.get("works") if isinstance(details.get("works"), list) else [],
    }
    contributors = supplement.contributors if supplement and isinstance(supplement.contributors, list) else []
    return current, contributors


def _external_author_page_defaults(author_key: str, rows: list[models.ExternalPublicScript]) -> dict[str, str]:
    def first_value(field: str) -> str:
        return next(
            (
                str(getattr(row, field, "") or "").strip()
                for row in rows
                if str(getattr(row, field, "") or "").strip()
            ),
            "",
        )

    return {
        "authorKey": author_key,
        "displayName": first_value("authorName"),
        "bio": first_value("authorBio"),
        "profileUrl": first_value("authorUrl"),
        "avatarUrl": first_value("authorAvatarUrl"),
    }


def list_external_author_profile_submissions_admin(
    q: Optional[str] = None,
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
    query = db.query(models.ExternalAuthorProfileSubmission)
    if status != "all":
        if status not in {"pending", "approved", "rejected"}:
            raise HTTPException(status_code=400, detail="無效的審核狀態")
        query = query.filter(models.ExternalAuthorProfileSubmission.status == status)
    if q and q.strip():
        needle = f"%{q.strip()}%"
        query = query.filter(
            models.ExternalAuthorProfileSubmission.authorName.ilike(needle)
            | models.ExternalAuthorProfileSubmission.submitterName.ilike(needle)
            | models.ExternalAuthorProfileSubmission.contactEmail.ilike(needle)
        )
    if item_id is not None:
        query = query.filter(models.ExternalAuthorProfileSubmission.id == item_id)
    total = query.count()
    rows = (
        query.order_by(models.ExternalAuthorProfileSubmission.createdAt.desc())
        .offset(max(0, offset))
        .limit(min(max(limit, 1), 200))
        .all()
    )
    items = []
    for row in rows:
        source_rows = _external_author_page_rows(db, row.authorKey)
        current_profile, collaborators = _external_author_current_profile(db, row.authorKey, source_rows)
        items.append(
            schemas.ExternalAuthorProfileSubmissionRecord(
                id=row.id,
                authorKey=row.authorKey,
                authorName=row.authorName or "（作者已不存在）",
                submitterName=row.submitterName,
                contactEmail=row.contactEmail,
                contributorName=str((row.profile or {}).get("contributorName") or ""),
                collaborators=collaborators,
                currentProfile=current_profile,
                profile=row.profile or {},
                acceptedFields=row.acceptedFields if isinstance(row.acceptedFields, list) else [],
                status=row.status,
                reviewNote=row.reviewNote or "",
                reviewedAt=row.reviewedAt,
                createdAt=row.createdAt,
            )
        )
    return schemas.ExternalAuthorProfileSubmissionListResponse(total=total, items=items)


def review_external_author_profile_submission_admin(
    submission_id: str,
    payload: schemas.ExternalAuthorProfileSubmissionStatusUpdate,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    row = db.query(models.ExternalAuthorProfileSubmission).filter_by(id=submission_id).with_for_update().first()
    if not row:
        raise HTTPException(status_code=404, detail="找不到外部作者資料申請")
    require_decision(ownerId, "external_author", row.status, payload.status)
    before = review_snapshot(row)
    if row.status != "pending":
        raise HTTPException(status_code=409, detail="這筆申請已完成審核")
    source_rows = _external_author_page_rows(db, row.authorKey)
    if not source_rows:
        raise HTTPException(status_code=404, detail="原外部作者已沒有公開作品")
    profile_data = row.profile if isinstance(row.profile, dict) else {}
    current_profile, collaborators = _external_author_current_profile(db, row.authorKey, source_rows)
    now_ms = int(time.time() * 1000)
    if payload.status == "approved":
        accepted_fields = set(
            payload.acceptedFields
            or [
                "displayName",
                "bio",
                "avatar",
                "profileUrl",
                "website",
                "links",
                "organizations",
                "works",
                "contributorName",
            ]
        )
        override = db.query(models.ExternalAuthorPageProfile).filter_by(authorKey=row.authorKey).first()
        if not override:
            defaults = _external_author_page_defaults(row.authorKey, source_rows)
            override = models.ExternalAuthorPageProfile(
                **{key: value for key, value in defaults.items() if key != "authorKey"},
                authorKey=row.authorKey,
                createdAt=now_ms,
                updatedAt=now_ms,
            )
            db.add(override)
        if "displayName" in accepted_fields:
            override.displayName = str(
                profile_data.get("displayName") or override.displayName or row.authorName
            ).strip()[:200]
        if "bio" in accepted_fields:
            override.bio = str(profile_data.get("bio") or "").strip()[:10000]
        if "avatar" in accepted_fields:
            override.avatarUrl = str(profile_data.get("avatar") or "").strip()[:2000]
        if "profileUrl" in accepted_fields:
            override.profileUrl = str(profile_data.get("profileUrl") or "").strip()[:2000]
        override.updatedAt = now_ms

        supplement = db.query(models.ExternalAuthorPageSupplement).filter_by(authorKey=row.authorKey).first()
        if not supplement:
            supplement = models.ExternalAuthorPageSupplement(
                authorKey=row.authorKey, profile={}, contributors=[], updatedAt=now_ms
            )
            db.add(supplement)
        details = dict(supplement.profile or {}) if isinstance(supplement.profile, dict) else {}
        for field in ("website", "links", "organizations", "works"):
            if field in accepted_fields:
                details[field] = profile_data.get(field) or (
                    [] if field in {"links", "organizations", "works"} else ""
                )
        supplement.profile = details
        contributor_name = str(profile_data.get("contributorName") or "").strip()[:120]
        if "contributorName" in accepted_fields and contributor_name:
            collaborators = [*collaborators, {"name": contributor_name, "contributedAt": now_ms}]
            supplement.contributors = collaborators[:100]
        supplement.updatedAt = now_ms
        row.acceptedFields = sorted(accepted_fields)
    else:
        row.acceptedFields = []
    row.status = payload.status
    row.reviewNote = payload.reviewNote.strip()[:1000]
    row.reviewedAt = now_ms
    row.reviewedBy = ownerId
    after = review_snapshot(row)
    if row.acceptedFields:
        db.flush()
        updated, _ = _external_author_current_profile(db, row.authorKey, source_rows)
        before["profile"] = {key: current_profile.get(key) for key in row.acceptedFields if key in current_profile}
        after["profile"] = {key: updated.get(key) for key in row.acceptedFields if key in updated}
    record(db, ownerId, "review", "external_author", row.id, before, after)
    db.commit()
    import routers.external_public_scripts as external_scripts_router

    external_scripts_router._invalidate_public_bundle_cache()
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    previous_item = models.ExternalPublicScript(id="author-profile-before", authorName=row.authorName)
    current_item = models.ExternalPublicScript(id="author-profile-after", authorName=row.authorName)
    external_scripts_router._queue_external_revalidation(background_tasks, previous_item, current_item)
    current_profile, collaborators = _external_author_current_profile(db, row.authorKey, source_rows)
    return schemas.ExternalAuthorProfileSubmissionRecord(
        id=row.id,
        authorKey=row.authorKey,
        authorName=row.authorName or "",
        submitterName=row.submitterName,
        contactEmail=row.contactEmail,
        contributorName=str(profile_data.get("contributorName") or ""),
        collaborators=collaborators,
        currentProfile=current_profile,
        profile=profile_data,
        acceptedFields=row.acceptedFields if isinstance(row.acceptedFields, list) else [],
        status=row.status,
        reviewNote=row.reviewNote or "",
        reviewedAt=row.reviewedAt,
        createdAt=row.createdAt,
    )


def list_voice_actor_claims_admin(
    q: Optional[str] = None,
    status: str = "pending",
    limit: int = 100,
    offset: int = 0,
    *,
    db: Session,
    ownerId: str,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    query = db.query(models.VoiceActorClaimRequest)
    if status != "all":
        if status not in {"pending", "approved", "rejected"}:
            raise HTTPException(status_code=400, detail="無效的審核狀態")
        query = query.filter(models.VoiceActorClaimRequest.status == status)
    if q and q.strip():
        needle = f"%{q.strip()}%"
        persona_ids = [
            item[0] for item in db.query(models.Persona.id).filter(models.Persona.displayName.ilike(needle)).all()
        ]
        query = query.filter(
            (models.VoiceActorClaimRequest.verifiedEmail.ilike(needle))
            | (models.VoiceActorClaimRequest.requesterId.ilike(needle))
            | (models.VoiceActorClaimRequest.personaId.in_(persona_ids))
        )
    total = query.count()
    rows = (
        query.order_by(models.VoiceActorClaimRequest.createdAt.desc())
        .offset(max(0, offset))
        .limit(min(max(limit, 1), 200))
        .all()
    )
    return schemas.VoiceActorClaimRequestListResponse(
        total=total, items=[_voice_actor_claim_record(row) for row in rows]
    )


def review_voice_actor_claim_admin(
    claim_id: str,
    payload: schemas.VoiceActorClaimRequestStatusUpdate,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    row = db.query(models.VoiceActorClaimRequest).filter_by(id=claim_id).with_for_update().first()
    if not row:
        raise HTTPException(status_code=404, detail="找不到聲演認領申請")
    require_studio(ownerId)
    before = review_snapshot(row)
    if row.status != "pending":
        raise HTTPException(status_code=409, detail="這筆認領申請已完成審核")
    persona = db.query(models.Persona).filter_by(id=row.personaId).first()
    if not persona:
        raise HTTPException(status_code=404, detail="聲演身份已不存在")
    now_ms = int(time.time() * 1000)
    if payload.status == "approved":
        if persona.ownerId:
            raise HTTPException(status_code=409, detail="此身份已由其他帳戶管理，不能直接覆寫；請先處理身份移轉")
        claimed = (
            db.query(models.Persona)
            .filter(
                models.Persona.id == persona.id,
                models.Persona.ownerId.is_(None),
            )
            .update({models.Persona.ownerId: row.requesterId}, synchronize_session=False)
        )
        if claimed != 1:
            db.rollback()
            raise HTTPException(status_code=409, detail="此身份已由其他帳戶管理，請重新整理審核列表")
        user = db.query(models.User).filter_by(id=row.requesterId).first()
        if not user:
            user = models.User(id=row.requesterId, email=row.verifiedEmail, createdAt=now_ms, lastLogin=now_ms)
            db.add(user)
        persona.ownerId = row.requesterId
        persona.tags = [tag for tag in crud._ensure_list(persona.tags) if str(tag).strip() != "待認領"]
        persona.updatedAt = now_ms
        role = db.query(models.PersonaRole).filter_by(personaId=persona.id, role="voice_actor").first()
        if not role:
            role = models.PersonaRole(
                id=str(uuid.uuid4()),
                personaId=persona.id,
                role="voice_actor",
                isVisible=not persona.voiceActorHidden,
                sourceTypes=["claim"],
                profile={"collaborationEnabled": True},
                createdAt=now_ms,
                updatedAt=now_ms,
            )
            db.add(role)
        else:
            role_profile = dict(role.profile) if isinstance(role.profile, dict) else {}
            role_profile.setdefault("collaborationEnabled", True)
            role.profile = role_profile
            role.updatedAt = now_ms
        db.query(models.VoiceActorClaimRequest).filter(
            models.VoiceActorClaimRequest.personaId == persona.id,
            models.VoiceActorClaimRequest.id != row.id,
            models.VoiceActorClaimRequest.status == "pending",
        ).update(
            {
                models.VoiceActorClaimRequest.status: "rejected",
                models.VoiceActorClaimRequest.reviewNote: "另一筆認領申請已核准。",
                models.VoiceActorClaimRequest.reviewedAt: now_ms,
                models.VoiceActorClaimRequest.reviewedBy: ownerId,
            },
            synchronize_session=False,
        )
    row.status = payload.status
    row.reviewNote = payload.reviewNote.strip()[:1000]
    row.reviewedAt = now_ms
    row.reviewedBy = ownerId
    record(db, ownerId, "review", "claim", row.id, before, review_snapshot(row))
    db.commit()
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    revalidate(background_tasks, f"/author/{persona.id}", "/voice-actors")
    return _voice_actor_claim_record(row)


def _profile_kind(profile: object) -> str:
    kind = str((profile if isinstance(profile, dict) else {}).get("profileKind") or "voice_actor")
    return kind if kind in {"author", "production"} else "voice_actor"


def _apply_participation_profile(
    db: Session, persona: models.Persona, profile: dict, accepted_fields: set, now_ms: int
) -> None:
    """Approved works become credits on the identity; the contributor joins its history."""
    from services.identity_convergence import _Converger

    converger = _Converger(db)
    if "works" in accepted_fields:
        from services.work_participations import apply_profile_participations

        apply_profile_participations(db, persona, profile.get("works") or [])
    if "contributorName" in accepted_fields:
        name = str(profile.get("contributorName") or "").strip()[:120] or "訪客協作者"
        converger.add_contributors(persona, [{"name": name, "contributedAt": now_ms}])


def list_voice_actor_profile_submissions_admin(
    q: Optional[str] = None,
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
    query = admin_profile_submissions(db)
    if status != "all":
        if status not in {"pending", "approved", "rejected"}:
            raise HTTPException(status_code=400, detail="無效的審核狀態")
        query = query.filter(models.VoiceActorProfileSubmission.status == status)
    if q and q.strip():
        needle = f"%{q.strip()}%"
        persona_ids = [
            row[0] for row in db.query(models.Persona.id).filter(models.Persona.displayName.ilike(needle)).all()
        ]
        query = query.filter(
            (models.VoiceActorProfileSubmission.submitterName.ilike(needle))
            | (models.VoiceActorProfileSubmission.contactEmail.ilike(needle))
            | (models.VoiceActorProfileSubmission.personaId.in_(persona_ids))
        )
    if item_id is not None:
        query = query.filter(models.VoiceActorProfileSubmission.id == item_id)
    total = query.count()
    rows = (
        query.order_by(models.VoiceActorProfileSubmission.createdAt.desc())
        .offset(max(0, offset))
        .limit(min(max(limit, 1), 200))
        .all()
    )
    items = []
    for row in rows:
        persona = db.query(models.Persona).filter(models.Persona.id == row.personaId).first()
        items.append(
            schemas.VoiceActorProfileSubmissionRecord(
                id=row.id,
                personaId=row.personaId,
                personaName=persona.displayName if persona else "（身份已刪除）",
                profileKind=_profile_kind(row.profile),
                submitterName=row.submitterName,
                contactEmail=row.contactEmail,
                contributorName=str((row.profile or {}).get("contributorName") or ""),
                collaborators=persona.voiceActorContributors
                if persona and isinstance(persona.voiceActorContributors, list)
                else [],
                currentProfile={
                    "displayName": persona.displayName or "",
                    "bio": persona.bio or "",
                    "avatar": persona.avatar or "",
                    "website": persona.website or "",
                    "links": crud._ensure_list(persona.links),
                    "organizations": persona.voiceActorOrganizations
                    if isinstance(persona.voiceActorOrganizations, list)
                    else [],
                    "works": profile_review_works(db, persona, row.profile or {}),
                }
                if persona
                else {},
                profile=row.profile or {},
                acceptedFields=row.acceptedFields if isinstance(row.acceptedFields, list) else [],
                status=row.status,
                reviewNote=row.reviewNote or "",
                reviewedAt=row.reviewedAt,
                createdAt=row.createdAt,
            )
        )
    return schemas.VoiceActorProfileSubmissionListResponse(total=total, items=items)


def review_voice_actor_profile_submission_admin(
    submission_id: str,
    payload: schemas.VoiceActorProfileSubmissionStatusUpdate,
    background_tasks: BackgroundTasks,
    *,
    db: Session,
    ownerId: str,
    revalidate,
):
    if not is_admin_user(db, ownerId):
        raise HTTPException(status_code=403, detail="Not authorized")
    row = (
        db.query(models.VoiceActorProfileSubmission)
        .filter(models.VoiceActorProfileSubmission.id == submission_id)
        .with_for_update()
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="找不到聲演資料申請")
    require_decision(ownerId, "profile", row.status, payload.status)
    before = review_snapshot(row)
    if row.status != "pending":
        raise HTTPException(status_code=409, detail="這筆申請已完成審核")
    persona = db.query(models.Persona).filter(models.Persona.id == row.personaId).with_for_update().first()
    if not persona:
        raise HTTPException(status_code=404, detail="原聲演身份已不存在")
    profile = row.profile if isinstance(row.profile, dict) else {}
    profile_kind = str(profile.get("profileKind") or "voice_actor")
    if profile_kind not in {"voice_actor", "author", "production"}:
        raise HTTPException(status_code=400, detail="無效的資料申請類型")
    if profile_kind == "voice_actor" and persona.ownerId:
        raise HTTPException(status_code=409, detail="此聲演已由本人管理，請由本人審核這筆資料補充")
    now_ms = int(time.time() * 1000)
    if payload.status == "approved":
        accepted_fields = set(payload.acceptedFields)
        profile_fields = accepted_fields & {"displayName", "bio", "avatar", "website", "links"}
        before["profile"] = {key: getattr(persona, key) for key in profile_fields}
        allowed_fields = {"displayName", "bio", "avatar", "website", "links", "works"}
        if profile_kind == "voice_actor":
            allowed_fields |= {"organizations", "works", "contributorName"}
        if profile_kind == "production":
            allowed_fields |= {"works", "contributorName"}
        if accepted_fields - allowed_fields:
            raise HTTPException(status_code=400, detail="此類型申請包含不支援的資料欄位")
        if not accepted_fields:
            raise HTTPException(status_code=400, detail="請至少選擇一個要採用的資料欄位")
        if "displayName" in accepted_fields:
            persona.displayName = str(profile.get("displayName") or persona.displayName or "").strip()[:120]
        if "bio" in accepted_fields:
            persona.bio = str(profile.get("bio") or "").strip()[:4000]
        if "avatar" in accepted_fields:
            persona.avatar = str(profile.get("avatar") or "").strip()[:2000]
        if "website" in accepted_fields:
            persona.website = str(profile.get("website") or "").strip()[:2000]
        if "links" in accepted_fields:
            persona.links = [item for item in profile.get("links", []) if isinstance(item, dict)][:30]
        if profile_kind == "voice_actor" and "organizations" in accepted_fields:
            persona.voiceActorOrganizations = [
                item for item in profile.get("organizations", []) if isinstance(item, dict)
            ][:20]
        if (
            profile_kind == "voice_actor"
            and "works" in accepted_fields
            and profile.get("workFormat") != "participation-v1"
        ):
            persona.voiceActorWorks = [item for item in profile.get("works", []) if isinstance(item, dict)][:50]
        if profile_kind == "voice_actor" and "contributorName" in accepted_fields:
            contributors = (
                persona.voiceActorContributors if isinstance(persona.voiceActorContributors, list) else []
            )
            contributor_name = str(profile.get("contributorName") or "").strip()[:120] or "訪客協作者"
            persona.voiceActorContributors = [*contributors, {"name": contributor_name, "contributedAt": now_ms}][
                :100
            ]
        if profile_kind in {"production", "author"}:
            _apply_participation_profile(db, persona, profile, accepted_fields, now_ms)
        if (
            profile_kind == "voice_actor"
            and profile.get("workFormat") == "participation-v1"
            and "works" in accepted_fields
        ):
            from services.work_participations import apply_profile_participations

            apply_profile_participations(db, persona, profile.get("works") or [])
        persona.updatedAt = now_ms
        if profile_kind == "voice_actor":
            persona.tags = [tag for tag in crud._ensure_list(persona.tags) if str(tag).strip() != "待認領"]
            role = db.query(models.PersonaRole).filter_by(personaId=persona.id, role="voice_actor").first()
            role_profile = {
                "works": persona.voiceActorWorks,
                "organizations": persona.voiceActorOrganizations,
                "contributors": persona.voiceActorContributors,
            }
            if not role:
                role = models.PersonaRole(
                    id=str(uuid.uuid4()),
                    personaId=persona.id,
                    role="voice_actor",
                    isVisible=not persona.voiceActorHidden,
                    sourceTypes=["profile_submission"],
                    profile=role_profile,
                    createdAt=now_ms,
                    updatedAt=now_ms,
                )
                db.add(role)
            else:
                sources = list(role.sourceTypes or [])
                if "profile_submission" not in sources:
                    sources.append("profile_submission")
                role.sourceTypes = sources
                existing_profile = dict(role.profile) if isinstance(role.profile, dict) else {}
                if "participationDetails" in existing_profile:
                    role_profile["participationDetails"] = existing_profile["participationDetails"]
                if "collaborationEnabled" in existing_profile:
                    role_profile["collaborationEnabled"] = existing_profile["collaborationEnabled"]
                role.profile = role_profile
                role.isVisible = not persona.voiceActorHidden
                role.updatedAt = now_ms
        row.acceptedFields = sorted(accepted_fields)
    else:
        row.acceptedFields = []
    row.status = payload.status
    row.reviewNote = payload.reviewNote.strip()[:1000]
    row.reviewedAt = now_ms
    row.reviewedBy = ownerId
    after = review_snapshot(row)
    if "profile" in before:
        after["profile"] = {key: getattr(persona, key) for key in before["profile"]}
    record(db, ownerId, "review", "profile", row.id, before, after)
    db.commit()
    from routers import public_bundle

    public_bundle.invalidate_public_bundle_cache()
    revalidate(
        background_tasks,
        f"/author/{persona.id}",
        *({"voice_actor": ["/voice-actors"], "production": ["/resources"]}.get(profile_kind, [])),
    )
    return schemas.VoiceActorProfileSubmissionRecord(
        id=row.id,
        personaId=row.personaId,
        personaName=persona.displayName or "",
        submitterName=row.submitterName,
        profileKind=_profile_kind(row.profile),
        contactEmail=row.contactEmail,
        contributorName=str((row.profile or {}).get("contributorName") or ""),
        collaborators=persona.voiceActorContributors if isinstance(persona.voiceActorContributors, list) else [],
        currentProfile={
            "displayName": persona.displayName or "",
            "bio": persona.bio or "",
            "avatar": persona.avatar or "",
            "website": persona.website or "",
            "links": crud._ensure_list(persona.links),
            "organizations": persona.voiceActorOrganizations
            if isinstance(persona.voiceActorOrganizations, list)
            else [],
            "works": profile_review_works(db, persona, row.profile or {}),
        },
        profile=row.profile or {},
        acceptedFields=row.acceptedFields if isinstance(row.acceptedFields, list) else [],
        status=row.status,
        reviewNote=row.reviewNote or "",
        reviewedAt=row.reviewedAt,
        createdAt=row.createdAt,
    )
