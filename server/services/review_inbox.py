"""Shared Studio and agent inbox visibility rules."""

from sqlalchemy.orm import Session

import models


def admin_profile_submissions(db: Session):
    return (
        db.query(models.VoiceActorProfileSubmission)
        .join(
            models.Persona,
            models.Persona.id == models.VoiceActorProfileSubmission.personaId,
        )
        .filter(
            models.Persona.ownerId.is_(None)
            | (models.VoiceActorProfileSubmission.profile["profileKind"].as_string().in_(("author", "production")))
        )
    )


def pending_counts(db: Session) -> dict[str, int]:
    """Count without loading private messages, profile details or participant rosters."""
    return {
        "audio_work": db.query(models.PublicAudioWorkSubmission).filter_by(status="pending").count(),
        "external_author": db.query(models.ExternalAuthorProfileSubmission).filter_by(status="pending").count(),
        "profile": admin_profile_submissions(db)
        .filter(models.VoiceActorProfileSubmission.status == "pending")
        .count(),
        "resource": db.query(models.ProductionResourceSubmission).filter_by(status="pending").count(),
        "feedback": db.query(models.PublicFeedback).filter_by(status="new").count(),
        "claim": db.query(models.VoiceActorClaimRequest).filter_by(status="pending").count(),
        "demo": db.query(models.PublicDemoSubmission).filter_by(status="pending").count(),
    }
