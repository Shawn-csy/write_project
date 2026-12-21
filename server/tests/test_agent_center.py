import pytest

import models
from mcp_server import server as local
from services.management_access import digest

ADMIN = {"X-User-ID": "admin-owner"}
AGENTS = "/api/admin/agents"
INBOX = "/api/admin/agent-approvals"
API = "/api/admin/mcp"
ACTOR = API + "/demos/voice-actors"


def create(client, role="publish"):
    result = client.post(AGENTS, headers=ADMIN, json={"name": "資料助理", "role": role})
    assert result.status_code == 200, result.text
    assert "no-store" in result.headers["cache-control"]
    return result.json()["agent"], {"X-MCP-Key": result.json()["token"]}


def request_actor(client, auth):
    result = client.post(ACTOR, headers=auth, json={"displayName": "曉明"})
    assert result.status_code == 202, result.text
    return result.json()["approvalId"]


def decide(client, ident, decision="approve", headers=ADMIN, **kwargs):
    return client.post(f"{INBOX}/{ident}/decision", headers=headers, json={"decision": decision, **kwargs})


def test_registration_rotation_and_isolation(client, db_session):
    assert client.post(AGENTS, headers={"X-User-ID": "member"}, json={"name": "x"}).status_code == 403
    created = client.post(AGENTS, headers=ADMIN, json={"name": "讀取"})
    assert created.json()["agent"]["role"] == "read"
    auth = {"X-MCP-Key": created.json()["token"]}
    assert client.post(ACTOR, headers=auth, json={"displayName": "測試"}).status_code == 403
    agent, auth = create(client)
    key = auth["X-MCP-Key"]
    for path in (AGENTS, INBOX, "/api/admin/management-audit"):
        assert client.get(path, headers=auth).status_code == 401
        text = client.get(path, headers=ADMIN).text
        assert key not in text and digest(key) not in text
    assert db_session.get(models.ManagedAgent, agent["id"]).keyDigest == digest(key)
    ident = request_actor(client, auth)
    path = AGENTS + "/" + agent["id"]
    update = {"revision": 1, "role": "publish", "enabled": True, "rotate": True}
    rotated = client.patch(path, headers=ADMIN, json=update)
    assert rotated.status_code == 200
    assert client.patch(path, headers=ADMIN, json=update).status_code == 409
    assert client.get(API + "/reviews/summary", headers=auth).status_code == 401
    auth = {"X-MCP-Key": rotated.json()["token"]}
    assert client.get(API + "/approvals/" + ident, headers=auth).json()["status"] == "invalidated"
    assert decide(client, ident).status_code == 409
    assert (
        client.patch(path, headers=ADMIN, json={"revision": 2, "role": "review", "enabled": True}).status_code
        == 200
    )
    assert client.post(ACTOR, headers=auth, json={"displayName": "測試"}).status_code == 403
    assert (
        client.patch(path, headers=ADMIN, json={"revision": 3, "role": "read", "enabled": False}).status_code
        == 200
    )
    assert client.get(API + "/reviews/summary", headers=auth).status_code == 403


def test_human_only_approval_once(client, db_session):
    agent, auth = create(client)
    _, other = create(client)
    ident = request_actor(client, auth)
    assert request_actor(client, auth) == ident
    assert client.get(INBOX, headers=ADMIN).json()["total"] == 1
    path = API + "/approvals/" + ident
    assert client.get(path, headers=other).status_code == 404
    assert client.get(path, headers=auth).json()["status"] == "pending"
    assert decide(client, ident, headers=auth).status_code == 401
    assert decide(client, ident, headers={**ADMIN, **auth}).status_code == 403
    assert decide(client, ident, headers={"X-User-ID": "member"}).status_code == 403
    assert decide(client, ident, arguments={}).status_code == 422
    assert db_session.query(models.Persona).count() == 0
    assert decide(client, ident).status_code == 200
    assert decide(client, ident).status_code == 409
    assert db_session.query(models.Persona).count() == 1
    assert client.get(path, headers=auth).json()["status"] == "executed"
    entry = client.get(INBOX + "?history=true", headers=ADMIN).json()["items"][0]
    assert entry["decidedBy"] == "admin-owner" and entry["agentId"] == agent["id"]
    assert db_session.query(models.ManagementAudit).filter_by(action="approve", targetId=ident).count() == 1


@pytest.mark.parametrize("case", ["expired", "rejected", "changed", "tampered"])
def test_invalid_or_stale_request_never_executes(case, client, db_session):
    _, auth = create(client)
    demo = models.PublicDemoSubmission(id="d", scriptType="external", demoUrl="https://example.com/1")
    db_session.add(demo)
    db_session.commit()
    result = client.patch(API + "/demos/submissions/d/status", headers=auth, json={"status": "approved"})
    ident = result.json()["approvalId"]
    row = db_session.get(models.AgentApproval, ident)
    if case == "expired":
        row.expiresAt = 1
    elif case == "changed":
        demo.demoUrl = "https://example.com/2"
    elif case == "tampered":
        row.arguments = {**row.arguments, "payload": {"status": "rejected"}}
    else:
        assert decide(client, ident, "reject", reason="重複").status_code == 200
        assert client.get(API + "/approvals/" + ident, headers=auth).json()["reason"] == "重複"
    db_session.commit()
    # Keep the rollback of this request inside the fixture’s outer transaction.
    db_session.join_transaction_mode = "create_savepoint"
    assert decide(client, ident).status_code == 409
    assert db_session.get(models.PublicDemoSubmission, "d").status == "pending"
    assert db_session.query(models.ManagementAudit).filter_by(source="mcp").count() == 0


def test_environment_policy(client, monkeypatch):
    monkeypatch.setenv("MCP_LOCAL_API_KEY", "test-legacy-key")
    monkeypatch.setenv("MCP_OWNER_ID", "admin-owner")
    auth = {"X-MCP-Key": "test-legacy-key"}
    ident = request_actor(client, auth)
    path = AGENTS + "/env-publish"
    assert (
        client.patch(path, headers=ADMIN, json={"revision": 0, "role": "read", "enabled": True}).status_code == 200
    )
    assert client.get(API + "/reviews/permissions", headers=auth).json()["role"] == "read"
    assert decide(client, ident).status_code == 409
    assert client.post(ACTOR, headers=auth, json={"displayName": "測試"}).status_code == 403


def test_demo_submit_and_mcp_receipt(client, db_session, monkeypatch):
    _, auth = create(client)
    db_session.add(
        models.ExternalPublicScript(
            id="s", sourceUrl="https://example.com/s", remoteTitle="作品", status="published"
        )
    )
    db_session.add(models.Persona(id="v", displayName="聲演", tags=["聲演"]))
    db_session.commit()
    payload = {
        "scriptType": "external",
        "externalScriptId": "s",
        "demoUrl": "https://example.com/audio",
        "voiceActorIds": ["v"],
        "confirmPublic": True,
    }
    result = client.post("/api/public-demo-submissions", headers=auth, json=payload)
    assert result.status_code == 202, result.text
    assert not db_session.query(models.PublicDemoSubmission).count()
    assert decide(client, result.json()["approvalId"]).status_code == 200
    assert db_session.query(models.PublicDemoSubmission).one().status == "pending"
    monkeypatch.setattr(
        local, "_request", lambda method, path, payload=None: [] if method == "GET" else result.json()
    )
    assert local.ensure_demo_voice_actor("聲演甲", confirm=True)["status"] == "pending_approval"
