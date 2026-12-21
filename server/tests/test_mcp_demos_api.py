import models


def test_local_mcp_demo_routes_are_scoped_and_reuse_admin_workflow(client, db_session, monkeypatch, tmp_path, approve_in_studio):
    monkeypatch.setenv("WP_DEMO_APPROVAL_QUEUE_DIR", str(tmp_path))
    monkeypatch.setenv("MCP_LOCAL_API_KEY", "test-local-demo-key-1234567890123456")
    monkeypatch.setenv("MCP_OWNER_ID", "admin-owner")
    headers = {"X-MCP-Key": "test-local-demo-key-1234567890123456"}

    db_session.add(models.ExternalPublicScript(
        id="external-demo-target",
        sourceUrl="https://example.com/script",
        remoteTitle="外部台本",
        status="published",
    ))
    db_session.add(models.Persona(id="existing-performer", displayName="既有聲演", tags=["聲演"]))
    db_session.add(models.PublicDemoSubmission(
        id="pending-demo",
        scriptType="external",
        externalScriptId="external-demo-target",
        scriptTitle="外部台本",
        scriptUrl="https://example.com/script",
        demoName="待審 Demo",
        demoUrl="https://example.com/pending-audio",
        voiceActorIds=["existing-performer"],
        status="pending",
        createdAt=1,
    ))
    db_session.commit()

    assert client.get("/api/admin/mcp/demos/targets").status_code == 401
    assert client.get("/api/admin/mcp/demos/targets", headers={"X-MCP-Key": "wrong"}).status_code == 401
    assert client.get("/api/admin/all-demos", headers=headers).status_code == 401
    assert client.post("/api/admin/mcp/demos/voice-actors", json={"displayName": "測試聲演"}).status_code == 401

    actor = client.post("/api/admin/mcp/demos/voice-actors", headers=headers, json={"displayName": "測試聲演"})
    actor = approve_in_studio(actor)
    assert actor.status_code == 200, actor.text
    assert client.post("/api/admin/mcp/demos/voice-actors", headers=headers, json={"displayName": "測試聲演"}).json()["id"] == actor.json()["id"]
    assert any(item["id"] == actor.json()["id"] for item in client.get("/api/admin/mcp/demos/voice-actors", headers=headers).json())

    targets = client.get("/api/admin/mcp/demos/targets", headers=headers)
    assert targets.status_code == 200
    assert any(item["id"] == "external-demo-target" for item in targets.json())

    created = client.post("/api/admin/mcp/demos", headers=headers, json={
        "sourceKind": "external",
        "parentId": "external-demo-target",
        "demoName": "公開 Demo",
        "demoUrl": "https://example.com/audio",
        "voiceActorIds": [actor.json()["id"]],
    })
    created = approve_in_studio(created)
    assert created.status_code == 200, created.text
    assert created.json()["voiceActorIds"] == [actor.json()["id"]]
    demo_id = created.json()["id"]

    listed = client.get("/api/admin/mcp/demos", headers=headers)
    assert listed.status_code == 200
    assert any(item["id"] == demo_id for item in listed.json()["items"])

    updated = client.put(
        f"/api/admin/mcp/demos/external/external-demo-target/{demo_id}",
        headers=headers,
        json={
            "sourceKind": "external", "parentId": "external-demo-target",
            "demoName": "修改後 Demo", "demoUrl": "https://example.com/audio",
        },
    )
    updated = approve_in_studio(updated)
    assert updated.status_code == 200, updated.text
    assert updated.json()["demoName"] == "修改後 Demo"

    submissions = client.get("/api/admin/mcp/demos/submissions", headers=headers)
    assert submissions.status_code == 200
    assert submissions.json()["total"] == 1

    review_url = "/api/admin/mcp/demos/submissions/pending-demo/status"
    rejected = client.patch(review_url, headers=headers, json={"status": "rejected"})
    rejected = approve_in_studio(rejected)
    assert rejected.status_code == 200, rejected.text
    assert not list(tmp_path.iterdir())

    reviewed = client.patch(review_url, headers=headers, json={"status": "approved"})
    reviewed = approve_in_studio(reviewed)
    assert reviewed.status_code == 200, reviewed.text
    assert reviewed.json()["status"] == "approved"
    assert reviewed.json()["voiceActorIds"] == ["existing-performer"]
    markers = list(tmp_path.glob("*.refresh"))
    assert len(markers) == 1
    assert approve_in_studio(client.patch(review_url, headers=headers, json={"status": "approved"})).status_code == 200
    assert list(tmp_path.glob("*.refresh")) == markers

    edit_url = "/api/admin/mcp/demos/submission/pending-demo/pending-demo"
    edit = {"sourceKind": "submission", "demoUrl": "https://example.com/pending-audio"}
    assert approve_in_studio(client.put(edit_url, headers=headers, json={**edit, "status": "pending"})).status_code == 200
    assert list(tmp_path.glob("*.refresh")) == markers
    assert approve_in_studio(client.put(edit_url, headers=headers, json={**edit, "status": "approved"})).status_code == 200
    assert len(list(tmp_path.glob("*.refresh"))) == 2


def test_local_mcp_demo_routes_require_configured_admin_owner(client, monkeypatch):
    monkeypatch.setenv("MCP_LOCAL_API_KEY", "test-local-demo-key-1234567890123456")
    monkeypatch.setenv("MCP_OWNER_ID", "non-admin")
    response = client.get("/api/admin/mcp/demos", headers={"X-MCP-Key": "test-local-demo-key-1234567890123456"})
    assert response.status_code == 403
