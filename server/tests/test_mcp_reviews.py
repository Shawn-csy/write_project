import pytest

import models
from mcp_server import server as mcp

BASE = "/api/admin/mcp/reviews"


@pytest.fixture
def headers(monkeypatch):
    key = "local-test-key-for-review-integration"
    monkeypatch.setenv("MCP_LOCAL_API_KEY", key)
    monkeypatch.setenv("MCP_OWNER_ID", "admin-owner")
    return {"X-MCP-Key": key}


def test_scope(client, headers, monkeypatch):
    assert client.get(BASE + "/summary").status_code == 401
    assert client.get(BASE + "/summary", headers={"X-MCP-Key": "wrong"}).status_code == 401
    assert client.get("/api/admin/public-feedback", headers=headers).status_code == 401
    script = "/api/admin/external-public-scripts/example"
    assert client.delete(script, headers=headers).status_code == 401
    assert client.put(script, headers=headers, json={}).status_code == 401
    for queue in ("claim", "demo", "admin"):
        body = {"queue": queue, "itemId": "id", "changes": {"status": "approved"}}
        assert client.post(BASE + "/decision", headers=headers, json=body).status_code == 422
    monkeypatch.setenv("MCP_OWNER_ID", "not-admin")
    assert client.get(BASE + "/summary", headers=headers).status_code == 403


def test_review_tools(approve_in_studio, client, db_session, headers, monkeypatch):
    def request(method, path, payload=None):
        response = client.request(method, "/api" + path, headers=headers, json=payload)
        if method == "POST" and payload["confirm"]:
            response = approve_in_studio(response)
        assert response.status_code == 200, response.text
        return response.json()

    monkeypatch.setattr(mcp, "_request", request)
    db_session.add_all(
        [
            models.Persona(id="actor", displayName="聲演", bio="舊介紹"),
            models.VoiceActorProfileSubmission(
                id="p", personaId="actor", profile={"bio": "新介紹", "displayName": "新名字"}
            ),
            models.Organization(id="org", name="測試組織"),
            models.PublicAudioWorkSubmission(id="a", title="作品", url="https://example.com/a"),
            models.ProductionResourceSubmission(id="r", submitterName="A", contactEmail="private@example.com"),
            models.PublicFeedback(id="f", content="回報", contactEmail="private@example.com"),
        ]
    )
    db_session.commit()
    summary = mcp.get_review_summary()
    assert summary["total"] == 4
    for queue, count in summary["counts"].items():
        page = mcp.list_review_items(queue)
        assert page["total"] == count
        assert "private@example.com" not in str(page)
    assert mcp.list_review_items("feedback", offset=1)["items"] == []
    assert mcp.list_review_organizations("測試")[0]["id"] == "org"

    for queue, item_id, status, options in [
        ("feedback", "f", "reviewed", {}),
        ("resource", "r", "rejected", {"review_note": "重複"}),
        ("profile", "p", "approved", {"accepted_fields": ["bio"]}),
        ("audio_work", "a", "approved", {"organization_id": "org", "access_type": "free"}),
    ]:
        proposal = mcp.review_item(queue, item_id, status, **options)
        assert proposal["status"] == "confirmation_required"
        assert mcp.list_review_items(queue)["total"] == 1
        result = mcp.review_item(queue, item_id, status, confirm=True, preview_id=proposal["previewId"], **options)
        assert result["status"] == status
    assert mcp.get_review_summary()["total"] == 0
    actor = db_session.get(models.Persona, "actor")
    assert (actor.displayName, actor.bio) == ("聲演", "新介紹")
    assert db_session.get(models.PublicAudioWorkSubmission, "a").accessType == "free"
    assert db_session.get(models.ProductionResourceSubmission, "r").reviewNote == "重複"


def test_stale_and_invalid_decisions(client, db_session, headers):
    row = models.PublicFeedback(id="f", content="初稿")
    db_session.add(row)
    db_session.commit()

    def decide(**kwargs):
        body = {"queue": "feedback", "itemId": "f", "changes": {"status": "closed"}, **kwargs}
        return client.post(BASE + "/decision", headers=headers, json=body)

    assert decide(confirm=True).status_code == 409
    assert decide(changes={"status": "closed", "admin": True}).status_code == 422
    assert decide(changes={"status": "approved"}).status_code == 422
    preview = decide().json()["previewId"]
    assert decide(confirm=True, previewId=preview, changes={"status": "reviewed"}).status_code == 409
    row.content = "修訂"
    db_session.commit()
    assert decide(confirm=True, previewId=preview).status_code == 409
    assert db_session.get(models.PublicFeedback, "f").status == "new"
    with pytest.raises(ValueError):
        mcp.review_item("feedback", "f", "closed", confirm=True)


def test_claim_visibility_and_owner_only_profile(client, headers, db_session):
    db_session.add_all(
        [
            models.User(id="user", displayName="本人"),
            models.Persona(id="owned", displayName="本人", ownerId="user"),
            models.Persona(id="free", displayName="聲演"),
            models.VoiceActorClaimRequest(
                id="claim", personaId="free", requesterId="user", verifiedEmail="private@example.com"
            ),
            models.VoiceActorProfileSubmission(id="hidden", personaId="owned", profile={"bio": "私人申請"}),
            models.VoiceActorProfileSubmission(
                id="public", personaId="owned", profile={"profileKind": "author", "bio": "作者"}
            ),
        ]
    )
    db_session.commit()
    response = client.get(BASE + "/summary", headers=headers)
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["total"] == 2
    claims = client.get(BASE + "/items?queue=claim", headers=headers)
    assert claims.json()["items"][0]["id"] == "claim"
    assert "verifiedEmail" not in claims.text
    assert "proofUrl" not in claims.text and "requesterName" not in claims.text
    assert client.get(BASE + "/items?queue=profile", headers=headers).json()["total"] == 1
    body = {"queue": "profile", "itemId": "hidden", "changes": {"status": "rejected"}}
    assert client.post(BASE + "/decision", headers=headers, json=body).status_code == 404


def test_external_author_requires_explicit_fields(approve_in_studio, client, headers, db_session, monkeypatch):
    from routers import external_public_scripts

    monkeypatch.setattr(
        external_public_scripts,
        "fetch_external_public_script_metadata",
        lambda url: {
            "sourceUrl": url,
            "canonicalUrl": url,
            "sourceDomain": "example.com",
            "sourceName": "Example",
            "remoteTitle": "台本",
            "authorName": "作者",
        },
    )
    source = client.post(
        "/api/admin/external-public-scripts",
        headers=headers,
        json={
            "sourceUrl": "https://example.com/script",
            "status": "published",
            "authorName": "作者",
        },
    )
    source = approve_in_studio(source)
    assert source.status_code == 200, source.text
    author = db_session.query(models.ExternalAuthor).one()
    db_session.add(
        models.ExternalAuthorProfileSubmission(
            id="e",
            authorKey=author.canonicalKey,
            authorName="作者",
            profile={"bio": "介紹", "displayName": "改名"},
        )
    )
    db_session.commit()
    body = {"queue": "external_author", "itemId": "e", "changes": {"status": "approved"}}
    assert client.post(BASE + "/decision", headers=headers, json=body).status_code == 422
    body["changes"]["acceptedFields"] = ["bio"]
    preview = client.post(BASE + "/decision", headers=headers, json=body).json()
    body.update(confirm=True, previewId=preview["previewId"])
    assert approve_in_studio(client.post(BASE + "/decision", headers=headers, json=body)).status_code == 200
    assert client.post(BASE + "/decision", headers=headers, json=body).status_code == 409
    override = db_session.query(models.ExternalAuthorPageProfile).one()
    assert override.bio == "介紹" and override.displayName != "改名"


@pytest.fixture
def roles(headers, monkeypatch):
    result = {"publish": headers}
    for role in ("read", "review"):
        key = f"local-{role}-only-credential-for-tests"
        monkeypatch.setenv(f"MCP_{role.upper()}_API_KEY", key)
        result[role] = {"X-MCP-Key": key}
    return result


def test_read_and_review_boundaries(approve_in_studio, client, db_session, roles, monkeypatch):
    for role, auth in roles.items():
        assert client.get(BASE + "/permissions", headers=auth).json()["role"] == role
        assert client.get(BASE + "/summary", headers=auth).status_code == 200
    for auth in [roles["read"], roles["review"]]:
        assert (
            client.post(
                "/api/admin/external-public-scripts", headers=auth, json={"sourceUrl": "https://example.com/s"}
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/admin/mcp/demos/voice-actors", headers=auth, json={"displayName": "test"}
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/public-demo-submissions",
                headers=auth,
                json={"scriptType": "external", "demoUrl": "https://example.com/a"},
            ).status_code
            == 403
        )
    db_session.add(models.PublicDemoSubmission(id="d", scriptType="external", demoUrl="https://example.com/d"))
    db_session.commit()
    path = "/api/admin/mcp/demos/submissions/d/status"
    for role, status, code in [
        ("read", "rejected", 403),
        ("review", "approved", 403),
        ("review", "rejected", 200),
        ("publish", "approved", 200),
        ("review", "rejected", 403),
    ]:
        response = client.patch(path, headers=roles[role], json={"status": status})
        if code == 200:
            response = approve_in_studio(response)
        assert response.status_code == code, response.text
    assert db_session.query(models.ManagementAudit).filter_by(source="mcp").count() == 2
    monkeypatch.setenv("MCP_LOCAL_API_KEY", roles["read"]["X-MCP-Key"])
    assert client.get(BASE + "/summary", headers=roles["read"]).status_code == 401


def test_studio_history_and_role_isolation(approve_in_studio, client, db_session, roles):
    db_session.add(models.PublicFeedback(id="f", contactEmail="contact@example.com", content="private feedback"))
    db_session.commit()
    body = {"queue": "feedback", "itemId": "f", "changes": {"status": "reviewed"}}
    preview = client.post(BASE + "/decision", headers=roles["read"], json=body).json()
    body.update(confirm=True, previewId=preview["previewId"])
    assert client.post(BASE + "/decision", headers=roles["read"], json=body).status_code == 403
    assert db_session.query(models.ManagementAudit).count() == 0
    assert (
        approve_in_studio(client.post(BASE + "/decision", headers=roles["review"], json=body)).status_code == 200
    )
    studio = {"X-User-ID": "admin-owner"}
    assert (
        client.patch("/api/admin/public-feedback/f/status", headers=studio, json={"status": "closed"}).status_code
        == 200
    )
    audit = "/api/admin/management-audit"
    assert client.get(audit, headers=roles["publish"]).status_code == 401
    assert client.get(audit, headers={"X-User-ID": "member"}).status_code == 403
    page = client.get(audit + "?targetType=feedback&targetId=f&limit=1&offset=1", headers=studio)
    assert page.json()["total"] == 2 and len(page.json()["items"]) == 1
    assert "no-store" in page.headers["cache-control"]
    machine = client.get(audit + "?source=mcp&actorId=admin-owner", headers=studio)
    assert "contact@example.com" not in machine.text and "private feedback" not in machine.text
    (event,) = machine.json()["items"]
    assert event["role"] == "review" and event["before"] == {"status": "new"}
    assert event["after"]["status"] == "reviewed"
    assert event["after"]["agentId"] == "env-review" and event["after"]["approvalId"]
    (human,) = client.get(audit + "?source=studio&targetType=feedback", headers=studio).json()["items"]
    assert human["role"] == "admin" and human["after"]["status"] == "closed"


def test_failed_convergence_rolls_back_decision_and_event(client, db_session, monkeypatch):
    from services import identity_convergence

    db_session.add(models.Organization(id="o", name="組織"))
    db_session.add(models.PublicAudioWorkSubmission(id="a", organizationId="o", url="https://example.com/work"))
    db_session.commit()

    def fail(db):
        db.flush()
        assert db.query(models.ManagementAudit).count() == 1
        raise RuntimeError("integration failed")

    monkeypatch.setattr(identity_convergence, "run_identity_convergence", fail)
    savepoint = db_session.begin_nested()
    with pytest.raises(RuntimeError, match="integration failed"):
        client.patch(
            "/api/admin/public-audio-work-submissions/a/status",
            headers={"X-User-ID": "admin-owner"},
            json={"status": "approved"},
        )
    savepoint.rollback()
    assert db_session.query(models.ManagementAudit).count() == 0
    assert db_session.get(models.PublicAudioWorkSubmission, "a").status == "pending"


def test_review_cannot_publish_via_decision(approve_in_studio, client, db_session, roles):
    db_session.add(models.Persona(id="actor", displayName="聲演", bio="old"))
    db_session.add(models.VoiceActorProfileSubmission(id="p", personaId="actor", profile={"bio": "new"}))
    db_session.commit()
    body = {"queue": "profile", "itemId": "p", "changes": {"status": "approved", "acceptedFields": ["bio"]}}
    preview = client.post(BASE + "/decision", headers=roles["review"], json=body).json()
    body.update(confirm=True, previewId=preview["previewId"])
    assert client.post(BASE + "/decision", headers=roles["review"], json=body).status_code == 403
    assert db_session.get(models.Persona, "actor").bio == "old"
    assert db_session.query(models.ManagementAudit).count() == 0
    assert (
        approve_in_studio(client.post(BASE + "/decision", headers=roles["publish"], json=body)).status_code == 200
    )
    event = db_session.query(models.ManagementAudit).filter_by(source="mcp").one()
    assert event.before["profile"] == {"bio": "old"}
    assert event.after["profile"] == {"bio": "new"}
