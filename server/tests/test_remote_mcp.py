import pytest

import models

URL = "/api/mcp"
ADMIN = {"X-User-ID": "admin-owner"}
HOST = "api-open-scripts.shawnup.com"


def agent(client, name="Muse", role="publish"):
    return client.post("/api/admin/agents", headers=ADMIN, json={"name": name, "role": role}).json()


def rpc(client, key, method, params, **headers):
    return client.post(URL, headers={
        "Host": HOST, "Accept": "application/json, text/event-stream",
        "Authorization": "Bearer " + key, **headers,
    }, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params})


def call(client, key, name, **args):
    response = rpc(client, key, "tools/call", {"name": name, "arguments": args})
    assert response.status_code == 200, response.text
    return response.json()["result"]


def test_remote_discovery(client):
    key = agent(client)["token"]
    init = rpc(client, key, "initialize", {"protocolVersion":"2025-11-25","capabilities":{},
        "clientInfo":{"name":"Muse","version":"1"}})
    assert init.status_code == 200, init.text
    assert "tools" in init.json()["result"]["capabilities"]
    assert "no-store" in init.headers["cache-control"]
    res = client.post(URL, headers={"Host": HOST, "X-MCP-Key": key, "Accept": "application/json, text/event-stream"},
                      json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    tools = {item["name"] for item in res.json()["result"]["tools"]}
    assert {"get_management_permissions", "get_review_summary", "review_item", "get_approval_status"} <= tools
    assert not {"decide_proposal", "create_agent"} & tools
    assert key not in res.text


def test_human_approval_and_isolation(client, db_session):
    muse = agent(client)
    key = muse["token"]
    dot = agent(client, "Dot", "read")["token"]
    permissions = call(client, key, "get_management_permissions")["structuredContent"]
    assert permissions["agentId"] == muse["agent"]["id"] and permissions["requiresApproval"]
    assert call(client, dot, "get_management_permissions")["structuredContent"]["role"] == "read"
    write = "ensure_demo_voice_actor"
    args = {"display_name": "聲演", "confirm": True}
    assert call(client, dot, write, **args)["isError"]
    receipt = call(client, key, write, **args)["structuredContent"]
    assert receipt["status"] == "pending_approval"
    ident = receipt["approvalId"]
    assert call(client, dot, "get_approval_status", approval_id=ident)["isError"]
    assert db_session.query(models.Persona).count() == 0
    path = f"/api/admin/agent-approvals/{ident}/decision"
    assert client.post(path, headers={"Authorization": "Bearer " + key}, json={"decision":"approve"}).status_code != 200
    assert client.post(path, headers=ADMIN, json={"decision":"approve"}).status_code == 200
    assert call(client, key, "get_approval_status", approval_id=ident)["structuredContent"]["status"] == "executed"
    assert db_session.query(models.Persona).count() == 1


def test_reject_ambiguous_and_revoked_credentials(client, monkeypatch):
    row = agent(client)
    key = row["token"]
    monkeypatch.setenv("MCP_LOCAL_API_KEY", "local-only")
    monkeypatch.setenv("MCP_OWNER_ID", "admin-owner")
    assert client.post(URL, headers=ADMIN).status_code == 401
    assert rpc(client, "local-only", "tools/list", {}).status_code == 401
    assert rpc(client, key, "tools/list", {}, **{"X-MCP-Key": key}).status_code == 401
    assert rpc(client, key, "tools/list", {}, Origin="https://example.org").status_code == 403
    assert rpc(client, key, "tools/list", {}, Host="example.org").status_code == 421
    path = "/api/admin/agents/" + row["agent"]["id"]
    result = client.patch(path, headers=ADMIN, json={"role":"review","enabled":True,"revision":1,"rotate":True})
    assert rpc(client, key, "tools/list", {}).status_code == 401
    new = result.json()["token"]
    assert call(client, new, "get_management_permissions")["structuredContent"]["role"] == "review"
    assert client.patch(path, headers=ADMIN, json={"role":"read","enabled":False,"revision":2}).status_code == 200
    assert rpc(client, new, "tools/list", {}).status_code == 403


def test_sdk_clients(client, db_session):
    import anyio
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    from threading import Lock
    from dependencies import get_db

    # The test fixture shares one SQLAlchemy session. Serialize only DB access.
    lock = Lock()

    def test_db():
        with lock:
            yield db_session

    client.app.dependency_overrides[get_db] = test_db
    muse = agent(client)
    dot = agent(client, "Dot", "review")

    async def connect(row, headers):
        transport = httpx2.ASGITransport(app=client.app)
        async with httpx2.AsyncClient(transport=transport, headers=headers) as http:
            async with streamable_http_client("https://" + HOST + URL, http_client=http) as streams:
                async with ClientSession(*streams) as session:
                    await session.initialize()
                    assert (await session.list_tools()).tools
                    result = await session.call_tool("get_management_permissions", {})
                    assert result.structured_content["agentId"] == row["agent"]["id"]

    async def run():
        with anyio.fail_after(10):
            async with anyio.create_task_group() as group:
                group.start_soon(connect, muse, {"Authorization": "Bearer " + muse["token"]})
                group.start_soon(connect, dot, {"X-MCP-Key": dot["token"]})

    client.portal.call(run)


@pytest.mark.parametrize("reviewer", ["studio", "dot"])
def test_discovery_remote_tools_and_x_approval(client, db_session, monkeypatch, reviewer):
    from routers import external_public_scripts as scripts

    key = agent(client)["token"]
    reader = agent(client, "Dot", "read")["token"]
    tools = rpc(client, reader, "tools/list", {}).json()["result"]["tools"]
    assert {"get_discovery_sources", "scan_x_script_posts", "propose_x_script",
            "scan_dlsite_audio", "propose_dlsite_audio"} <= {t["name"] for t in tools}
    plan = call(client, reader, "get_discovery_sources")["structuredContent"]
    assert len(plan["xQueries"]) == 4 and not plan["canPropose"]
    url = "https://example.org/scripts/1"
    post = {"url": "https://x.com/writer/status/123", "text": "公開台本", "links": [url]}
    args = dict(post_url=post["url"], source_url=url, title="台本", author_name="作者", usage_terms="非商用，署名")
    assert call(client, reader, "propose_x_script", **args)["isError"]
    monkeypatch.setattr(scripts, "_metadata_from_payload", lambda *_: {
        "canonicalUrl": url, "remoteTitle": "第一篇", "remoteSummary": "", "remoteCoverUrl": "", "sourceDomain": "example.org", "sourceName": "測試"
    })
    monkeypatch.setattr(scripts, "_resolved_avatar_url", lambda *_: "")
    preview = call(client, key, "propose_x_script", **args)["structuredContent"]
    assert preview["status"] == "confirmation_required"
    assert db_session.query(models.AgentApproval).count() == 0
    args.update(confirm=True, preview_id=preview["previewId"])
    assert call(client, key, "propose_x_script", **{**args, "title": "變更"})["isError"]
    receipt = call(client, key, "propose_x_script", **args)["structuredContent"]
    assert receipt["status"] == "pending_approval"
    assert db_session.query(models.ExternalPublicScript).count() == 0
    advanced = agent(client, "Advanced", "approver")["token"]
    assert call(client, advanced, "get_discovery_sources")["structuredContent"]["canPropose"]
    proposal, = call(client, advanced, "list_delegated_approvals")["structuredContent"]["items"]
    assert proposal["id"] == receipt["approvalId"] and proposal["operation"] == "discover_x"
    assert proposal["arguments"]["payload"]["usageTerms"] == "非商用，署名"
    assert "snapshotDigest" not in proposal["arguments"]
    result = call(client, reader, "scan_x_script_posts", posts=[post, post])["structuredContent"]
    assert result["duplicates"] == 1 and result["posts"][0]["matches"][0]["status"] == "pending"
    assert receipt["approvalId"] not in str(result)
    path = "/api/admin/agent-approvals/" + receipt["approvalId"] + "/decision"
    if reviewer == "studio":
        response = client.post(path, headers=ADMIN, json={"decision": "approve"})
        assert response.status_code == 200, response.text
    else:
        result = call(client, advanced, "decide_delegated_approval", approval_id=proposal["id"],
                      snapshot_id=proposal["snapshotId"], decision="approve", reason="已核對原帖及授權")
        assert not result["isError"]
        assert call(client, key, "get_my_approval_detail", approval_id=proposal["id"])["structuredContent"]["status"] == "executed"
    row = db_session.query(models.ExternalPublicScript).one()
    assert row.status == "published" and row.titleOverride == "台本" and row.authorUrl == "https://x.com/writer"
    assert call(client, key, "propose_x_script", **args)["isError"]


def setup_audio(db, monkeypatch):
    from scripts import check_audio_work_releases as audio

    db.add(models.Organization(id="circle", name="測試社團", website="https://www.dlsite.com/bl/circle/profile/=/maker_id/RG77777.html"))
    db.commit()
    item = {"title": "全新音聲", "sourcePrice": "1,200", "creditLine": "配音員", "url": "https://www.dlsite.com/bl/work/=/product_id/RJ12345678.html"}

    def pages(category, maker, page):
        assert (category, maker, page) == ("bl", "RG77777", 1)
        yield [item], 2

    monkeypatch.setattr(audio, "dlsite_pages", pages)
    return item


def test_dlsite_shared_inbox_and_revalidation(client, db_session, monkeypatch):
    item = setup_audio(db_session, monkeypatch)
    muse, dot = [agent(client, name)["token"] for name in ("Muse", "Dot")]
    source = "dlsite_RG77777"
    assert call(client, muse, "scan_dlsite_audio", source="https://example.org")["isError"]
    scan = call(client, muse, "scan_dlsite_audio", source=source)["structuredContent"]
    assert scan["nextPage"] == 2 and scan["candidates"][0]["title"] == item["title"]
    args = dict(source=source, page=1, product_id="RJ12345678")

    def submit(key):
        preview = call(client, key, "propose_dlsite_audio", **args)["structuredContent"]
        return call(client, key, "propose_dlsite_audio", **args, confirm=True,
                    preview_id=preview["previewId"])["structuredContent"]

    receipt = submit(muse)
    assert submit(dot) == {"status": "already_pending"}
    assert submit(muse)["approvalId"] == receipt["approvalId"]
    assert not call(client, dot, "scan_dlsite_audio", source=source)["structuredContent"]["candidates"]
    assert db_session.query(models.PublicAudioWorkSubmission).count() == 0
    path = "/api/admin/agent-approvals/" + receipt["approvalId"] + "/decision"
    assert client.post(path, headers=ADMIN, json={"decision": "approve"}).status_code == 200
    assert client.post(path, headers=ADMIN, json={"decision": "approve"}).status_code == 409
    work = db_session.query(models.PublicAudioWorkSubmission).one()
    assert work.status == "approved" and work.organizationId == "circle" and work.url == item["url"]
    assert db_session.query(models.ManagementAudit).filter_by(source="mcp", targetId=work.id).count() == 1


def test_expired_discovery_can_retry_but_rejection_is_final(client, db_session, monkeypatch):
    setup_audio(db_session, monkeypatch)
    key = agent(client)["token"]
    args = dict(source="dlsite_RG77777", page=1, product_id="RJ12345678")
    preview = call(client, key, "propose_dlsite_audio", **args)["structuredContent"]
    args.update(confirm=True, preview_id=preview["previewId"])
    first = call(client, key, "propose_dlsite_audio", **args)["structuredContent"]
    db_session.get(models.AgentApproval, first["approvalId"]).expiresAt = 0
    db_session.commit()
    second = call(client, key, "propose_dlsite_audio", **args)["structuredContent"]
    assert second["approvalId"] != first["approvalId"]
    path = "/api/admin/agent-approvals/" + second["approvalId"] + "/decision"
    assert client.post(path, headers=ADMIN, json={"decision": "reject"}).status_code == 200
    assert call(client, key, "propose_dlsite_audio", **args)["structuredContent"]["status"] == "already_rejected"
    assert db_session.query(models.PublicAudioWorkSubmission).count() == 0


def test_changed_discovery_cannot_publish(client, db_session, monkeypatch):
    item = setup_audio(db_session, monkeypatch)
    key = agent(client)["token"]
    args = dict(source="dlsite_RG77777", page=1, product_id="RJ12345678")
    preview = call(client, key, "propose_dlsite_audio", **args)["structuredContent"]
    receipt = call(client, key, "propose_dlsite_audio", **args, confirm=True,
                   preview_id=preview["previewId"])["structuredContent"]
    item["title"] = "已變更"
    path = "/api/admin/agent-approvals/" + receipt["approvalId"] + "/decision"
    assert client.post(path, headers=ADMIN, json={"decision": "approve"}).status_code == 409
    assert db_session.query(models.PublicAudioWorkSubmission).count() == 0


def test_scan_does_not_guess_prices_or_send_rejected_work(client, db_session, monkeypatch):
    item = setup_audio(db_session, monkeypatch)
    item["sourcePrice"] = ""
    key = agent(client)["token"]
    source = "dlsite_RG77777"
    first = call(client, key, "scan_dlsite_audio", source=source)["structuredContent"]
    assert first["candidates"][0]["accessType"] is None
    assert call(client, key, "propose_dlsite_audio", source=source, page=1, product_id="RJ12345678")["isError"]
    db_session.add(models.PublicAudioWorkSubmission(id="old", title="另一標題", url=item["url"], status="rejected"))
    db_session.commit()
    assert call(client, key, "scan_dlsite_audio", source=source)["structuredContent"]["candidates"] == []


def test_x_scan_matches_google_file_variants_and_excludes_private_scripts(client, db_session):
    reader = agent(client, role="read")["token"]
    db_session.add_all([
        models.Script(id="private", title="私人測試內容", isPublic=0),
        models.Script(id="public", title="公開測試內容", isPublic=1),
        models.ExternalPublicScript(id="g", sourceUrl="https://drive.google.com/file/d/doc123/view"),
    ])
    db_session.commit()
    post = {"url": "https://x.com/writer/status/123", "text": "私人測試內容 公開測試內容",
            "links": ["https://drive.google.com/open?id=doc123"]}
    row = call(client, reader, "scan_x_script_posts", posts=[post])["structuredContent"]["posts"][0]
    assert row["matches"][0]["status"] == "catalog"
    assert [i["title"] for i in row["possibleTitles"]] == ["公開測試內容"]
    assert call(client, reader, "scan_x_script_posts", posts=[post] * 26)["isError"]


def test_delegated_approval_through_bearer(client, db_session):
    proposer = agent(client)
    approver = agent(client, "Dot", "approver")
    regular = agent(client, "Regular")["token"]
    key = approver["token"]
    assert call(client, key, "get_management_permissions")["structuredContent"]["canDecideAgentApprovals"]
    assert call(client, regular, "list_delegated_approvals")["isError"]

    def submit(credential, submission_id):
        db_session.add(models.PublicDemoSubmission(
            id=submission_id, scriptType="external", demoUrl="https://example.com/" + submission_id
        ))
        db_session.commit()
        result = client.patch(f"/api/admin/mcp/demos/submissions/{submission_id}/status",
                              headers={"X-MCP-Key": credential}, json={"status": "approved"})
        assert result.status_code == 202, result.text
        return result.json()["approvalId"]

    own_id = submit(key, "own")
    other_id = submit(proposer["token"], "other")
    hidden = call(client, proposer["token"], "ensure_demo_voice_actor", display_name="聲演", confirm=True)
    hidden_id = hidden["structuredContent"]["approvalId"]
    result = call(client, key, "list_delegated_approvals")["structuredContent"]
    assert result["total"] == 1
    item, = result["items"]
    assert item["id"] == other_id
    assert "credential" not in item
    args = {"snapshot_id": item["snapshotId"], "decision": "approve", "reason": "Verified the source"}
    for agent_key, ident in ((regular, other_id), (key, own_id), (key, hidden_id)):
        assert call(client, agent_key, "decide_delegated_approval", approval_id=ident, **args)["isError"]
    assert call(client, key, "decide_delegated_approval", approval_id=other_id,
                **{**args, "snapshot_id": "0" * 64})["isError"]
    assert db_session.get(models.PublicDemoSubmission, "other").status == "pending"
    assert not call(client, key, "decide_delegated_approval", approval_id=other_id, **args).get("isError")
    assert call(client, key, "decide_delegated_approval", approval_id=other_id, **args)["isError"]
    assert db_session.get(models.PublicDemoSubmission, "other").status == "approved"
    audit = db_session.query(models.ManagementAudit).filter_by(action="approve", targetId=other_id).one()
    assert audit.role == "approver" and audit.source == "mcp"
    assert audit.after["agentId"] == proposer["agent"]["id"]
    assert audit.after["decidedByAgentId"] == approver["agent"]["id"]
    assert audit.after["snapshotId"] == item["snapshotId"]
    assert audit.after["reason"] == args["reason"]


def test_delegated_approval_stays_with_owner_and_can_be_revoked(client, db_session, monkeypatch):
    monkeypatch.setenv("ADMIN_USER_IDS", "admin-owner,other-owner")
    dot = agent(client, "Dot", "approver")
    muse = agent(client)
    foreign = client.post("/api/admin/agents", headers={"X-User-ID": "other-owner"},
                          json={"name": "Foreign", "role": "publish"})
    assert foreign.status_code == 200
    db_session.add_all([
        models.PublicDemoSubmission(id=k, scriptType="external", demoUrl="https://example.com/" + k)
        for k in ("local", "foreign")
    ])
    db_session.commit()
    approval_ids = []
    for slug, token in (("local", muse["token"]), ("foreign", foreign.json()["token"])):
        response = client.patch(f"/api/admin/mcp/demos/submissions/{slug}/status",
                                headers={"X-MCP-Key": token}, json={"status": "approved"})
        assert response.status_code == 202, response.text
        approval_ids.append(response.json()["approvalId"])
    item, = call(client, dot["token"], "list_delegated_approvals")["structuredContent"]["items"]
    assert item["id"] == approval_ids[0]
    args = {"snapshot_id": item["snapshotId"], "decision": "reject", "reason": "Incomplete source"}
    assert call(client, dot["token"], "decide_delegated_approval", approval_id=approval_ids[1], **args)["isError"]
    assert call(client, dot["token"], "decide_delegated_approval", approval_id=item["id"],
                **{**args, "reason": " "})["isError"]
    assert call(client, dot["token"], "decide_delegated_approval", approval_id=item["id"],
                **args)["structuredContent"]["status"] == "rejected"
    audit = db_session.query(models.ManagementAudit).filter_by(action="reject", targetId=item["id"]).one()
    assert audit.after["decidedByAgentId"] == dot["agent"]["id"]
    dot_path = "/api/admin/agents/" + dot["agent"]["id"]
    setting = {"revision": 1, "role": "publish", "enabled": True}
    assert client.patch(dot_path, headers={"X-MCP-Key": dot["token"]}, json=setting).status_code == 401
    assert client.patch(dot_path, headers=ADMIN, json=setting).status_code == 200
    assert call(client, dot["token"], "list_delegated_approvals")["isError"]
    assert db_session.get(models.PublicDemoSubmission, "local").status == "pending"
    assert db_session.get(models.PublicDemoSubmission, "foreign").status == "pending"


def test_delegated_approval_does_not_apply_to_changed_submission(client, db_session):
    muse = agent(client)["token"]
    dot = agent(client, "Dot", "approver")["token"]
    row = models.PublicDemoSubmission(id="draft", scriptType="external", demoUrl="https://example.com/a")
    db_session.add(row)
    db_session.commit()
    receipt = client.patch("/api/admin/mcp/demos/submissions/draft/status", headers={"X-MCP-Key": muse},
                           json={"status": "approved"})
    assert receipt.status_code == 202
    item, = call(client, dot, "list_delegated_approvals")["structuredContent"]["items"]
    assert item["current"]["demoUrl"] == "https://example.com/a"
    row.demoUrl = "https://example.com/b"
    db_session.commit()
    db_session.join_transaction_mode = "create_savepoint"
    result = call(client, dot, "decide_delegated_approval", approval_id=item["id"],
                  snapshot_id=item["snapshotId"], decision="approve", reason="Reviewed original source")
    assert result["isError"]
    assert db_session.get(models.PublicDemoSubmission, "draft").status == "pending"
    assert db_session.get(models.PublicDemoSubmission, "draft").demoUrl == "https://example.com/b"
    assert db_session.query(models.ManagementAudit).filter_by(action="approve", targetId=item["id"]).count() == 0


def test_my_history_decisions_and_agent_isolation(client, db_session):
    muse = agent(client)
    key = muse["token"]
    dot = agent(client, "Dot", "approver")["token"]
    names = {"list_my_approvals", "get_my_approval_detail", "get_my_approval_summary", "list_my_approval_updates"}
    tools = rpc(client, key, "tools/list", {}).json()["result"]["tools"]
    assert names <= {t["name"] for t in tools}

    def mine(name, **args):
        return call(client, key, name, **args)["structuredContent"]

    assert mine("get_my_approval_summary")["total"] == 0
    initial = mine("list_my_approval_updates")
    assert initial["items"] == [] and not initial["hasMore"]
    for action, expected, reason in (("reject", "rejected", "重複收錄"), ("approve", "executed", "來源已確認")):
        ident = mine("ensure_demo_voice_actor", display_name=action, confirm=True)["approvalId"]
        assert mine("get_my_approval_detail", approval_id=ident)["status"] == "pending"
        assert client.post("/api/admin/agent-approvals/" + ident + "/decision", headers=ADMIN,
                           json={"decision": action, "reason": reason}).status_code == 200
        detail = mine("get_my_approval_detail", approval_id=ident)
        assert detail["status"] == expected and detail["reason"] == reason and detail["decidedAt"]
        assert detail["arguments"]["payload"]["displayName"] == action
        assert not ({"credential", "ownerId", "decidedBy", "pendingKey"} & detail.keys())
        assert call(client, dot, "get_my_approval_detail", approval_id=ident)["isError"]
        assert call(client, dot, "get_approval_status", approval_id=ident)["isError"]
    assert mine("list_my_approvals", status="rejected")["items"][0]["reason"] == "重複收錄"
    assert mine("get_my_approval_summary")["counts"] == {
        "pending": 0, "rejected": 1, "executed": 1, "invalidated": 0, "expired": 0,
    }
    assert len(mine("list_my_approval_updates", cursor=initial["nextCursor"])["items"]) == 2
    assert call(client, dot, "list_my_approvals")["structuredContent"]["total"] == 0
    assert call(client, dot, "get_my_approval_summary")["structuredContent"]["total"] == 0
    assert call(client, dot, "list_my_approval_updates")["structuredContent"]["items"] == []
    path = "/api/admin/mcp/my-approvals"
    assert client.get(path, headers=ADMIN).status_code == 403
    assert client.get(path + "/" + ident, headers={"X-MCP-Key": dot}).status_code == 404
    assert "no-store" in client.get(path, headers={"X-MCP-Key": key}).headers["cache-control"]


def test_my_history_time_windows_and_cursor(client, db_session):
    from datetime import datetime

    row = agent(client, "Dot", "read")
    key = row["token"]
    start = int(datetime.fromisoformat("2025-10-01T00:00:00+08:00").timestamp() * 1000)
    day = 86_400_000
    for ident, at, state in (("a", start - 1, "executed"), ("b", start, "rejected"),
                             ("c", start, "invalidated"), ("d", start + day - 1, "pending"),
                             ("e", start + day, "pending")):
        db_session.add(models.AgentApproval(
            id=ident, agentId=row["agent"]["id"], agentName="Dot", role="publish", revision=1,
            ownerId="admin-owner", credential="secret", operation="discover_audio", status=state,
            arguments={"payload": {"confirm": True, "previewId": "internal"}, "snapshotDigest": "internal"},
            current={"title": "作品", "coverDigest": "internal"}, createdAt=at,
            expiresAt=4102444800000 if ident == "e" else start + day * 2,
            decidedAt=None if state == "pending" else start + day * 2,
        ))
    db_session.commit()

    def mine(name, **args):
        return call(client, key, name, **args)["structuredContent"]

    dates = {"start_date": "2025-10-01", "end_date": "2025-10-01"}
    assert mine("get_my_approval_summary", **dates)["total"] == 3
    page = mine("list_my_approvals", **dates, limit=2)
    assert [i["approvalId"] for i in page["items"]] == ["d", "c"]
    assert mine("list_my_approvals", **dates, offset=page["nextOffset"])["items"][0]["approvalId"] == "b"
    assert mine("list_my_approvals", status="expired")["total"] == 1
    detail = mine("get_my_approval_detail", approval_id="d")
    assert "secret" not in str(detail) and "internal" not in str(detail)
    assert detail["status"] == "expired" and detail["current"]["title"] == "作品"
    first = mine("list_my_approval_updates", since_ms=start + day * 2, limit=2)
    assert first["hasMore"] and [i["approvalId"] for i in first["items"]] == ["a", "b"]
    second = mine("list_my_approval_updates", cursor=first["nextCursor"], limit=2)
    assert not second["hasMore"] and [i["approvalId"] for i in second["items"]] == ["c", "d"]
    assert mine("list_my_approval_updates", cursor=second["nextCursor"])["items"] == []
    assert call(client, key, "list_my_approval_updates", cursor="not-a-cursor")["isError"]
    assert call(client, key, "list_my_approvals", start_date="2025-10-02", end_date="2025-10-01")["isError"]
    assert call(client, key, "list_my_approvals", limit=101)["isError"]


@pytest.mark.parametrize("decision", ["approve", "reject", "changed"])
def test_delegated_existing_dlsite_proposal(client, db_session, monkeypatch, decision):
    # An execution rollback must not roll back the fixture's earlier committed proposal.
    db_session.join_transaction_mode = "create_savepoint"
    item = setup_audio(db_session, monkeypatch)
    muse = agent(client, "Muse")
    key = muse["token"]
    args = dict(source="dlsite_RG77777", page=1, product_id="RJ12345678")
    preview = call(client, key, "propose_dlsite_audio", **args)["structuredContent"]
    ident = call(client, key, "propose_dlsite_audio", **args, confirm=True,
                 preview_id=preview["previewId"])["structuredContent"]["approvalId"]
    # A pending proposal predates the grant. It must be reviewable without re-submission.
    dot = agent(client, "Dot", "approver")
    token = dot["token"]
    proposal, = call(client, token, "list_delegated_approvals")["structuredContent"]["items"]
    assert proposal["id"] == ident and proposal["operation"] == "discover_audio"
    assert proposal["current"]["productId"] == args["product_id"]
    assert proposal["current"]["sourcePrice"] == "1,200"
    assert "snapshotDigest" not in proposal["arguments"]
    assert call(client, token, "get_my_approval_detail", approval_id=ident)["isError"]
    action = "reject" if decision == "reject" else "approve"
    request = dict(approval_id=ident, snapshot_id=proposal["snapshotId"], decision=action, reason="核對來源及社團")
    if action == "approve":
        request["audio_credits"] = [{"role": "voice_actor", "creditedAs": item["creditLine"]}]
    assert call(client, key, "decide_delegated_approval", **request)["isError"]
    assert call(client, token, "decide_delegated_approval", **{**request, "snapshot_id": "0" * 64})["isError"]
    if decision == "changed":
        item["sourcePrice"] = "990"
    result = call(client, token, "decide_delegated_approval", **request)
    if decision == "changed":
        assert result["isError"] and db_session.get(models.AgentApproval, ident).status == "pending"
        assert db_session.query(models.PublicAudioWorkSubmission).count() == 0
        return
    assert not result["isError"]
    assert db_session.query(models.PublicAudioWorkSubmission).count() == int(action == "approve")
    assert call(client, token, "decide_delegated_approval", **request)["isError"]
    receipt = call(client, key, "get_my_approval_detail", approval_id=ident)["structuredContent"]
    assert receipt["reason"] == request["reason"]
    assert receipt["status"] == ("executed" if action == "approve" else "rejected")
    audit = db_session.query(models.ManagementAudit).filter_by(action=action, targetId=ident).one()
    assert audit.after["agentId"] == muse["agent"]["id"]
    assert audit.after["decidedByAgentId"] == dot["agent"]["id"]


def test_delegated_audio_approval_writes_source_credits_or_keeps_pending(client, db_session, monkeypatch):
    db_session.join_transaction_mode = "create_savepoint"
    item = setup_audio(db_session, monkeypatch)
    db_session.add(models.Persona(id="performer", displayName="配音員"))
    db_session.commit()
    muse = agent(client)["token"]
    dot = agent(client, "Dot", "approver")["token"]
    args = dict(source="dlsite_RG77777", page=1, product_id="RJ12345678")
    preview = call(client, muse, "propose_dlsite_audio", **args)["structuredContent"]
    receipt = call(client, muse, "propose_dlsite_audio", **args, confirm=True,
                   preview_id=preview["previewId"])["structuredContent"]
    proposal, = call(client, dot, "list_delegated_approvals")["structuredContent"]["items"]
    assert proposal["id"] == receipt["approvalId"]
    decide = dict(approval_id=proposal["id"], snapshot_id=proposal["snapshotId"],
                  decision="approve", reason="核對過商品原頁與署名")
    credits = [
        {"role": "voice_actor", "creditedAs": "配音員", "personaId": "performer", "sourceRole": "声優"},
        {"role": "scriptwriter", "creditedAs": "台本作者", "sourceRole": "シナリオ"},
        {"role": "post_production", "creditedAs": "後製人員"},
    ]
    for kwargs in (
        {},
        {"audio_credits": [{**credits[0], "sourceUrl": "https://example.com/unrelated"}]},
        {"audio_credits": [{**credits[0], "personaId": "invalid"}]},
    ):
        assert call(client, dot, "decide_delegated_approval", **decide, **kwargs)["isError"]
        assert db_session.get(models.AgentApproval, proposal["id"]).status == "pending"
        assert db_session.query(models.PublicAudioWorkSubmission).count() == 0
        assert db_session.query(models.AudioWorkCredit).count() == 0
    approved = call(client, dot, "decide_delegated_approval", **decide, audio_credits=credits)
    assert not approved.get("isError"), approved
    work = db_session.query(models.PublicAudioWorkSubmission).one()
    assert (work.status, work.url, work.voiceActorIds) == ("approved", item["url"], ["performer"])
    assert db_session.get(models.AgentApproval, proposal["id"]).status == "executed"
    recorded = db_session.query(models.AudioWorkCredit).filter_by(audioWorkId=work.id).all()
    assert {c.creditedAs for c in recorded} == {"配音員", "台本作者", "後製人員"}
    assert all(c.sourceUrl == item["url"] for c in recorded)
    public = client.get("/api/public-bundle?sections=audioWorks")
    assert public.status_code == 200
    published, = public.json()["audioWorks"]
    assert published["url"] == item["url"]
    assert {c["creditedAs"] for c in published["credits"]} == {"配音員", "台本作者", "後製人員"}
    audit = db_session.query(models.ManagementAudit).filter_by(action="review", targetId=work.id).one()
    assert {p["creditedAs"] for p in audit.after["participants"]} == {"配音員", "台本作者", "後製人員"}
    assert call(client, dot, "decide_delegated_approval", **decide, audio_credits=credits)["isError"]


@pytest.mark.parametrize("outcome", ["approve", "reject", "stale"])
def test_reviewed_dlsite_listing(client, db_session, monkeypatch, outcome):
    from routers import public_bundle
    from scripts import check_audio_work_releases as audio
    db_session.join_transaction_mode = "create_savepoint"
    item = setup_audio(db_session, monkeypatch)
    item["title"] = "【推薦】跟踨狂學妹的獻身○【中文音聲】"
    work = models.PublicAudioWorkSubmission(id="existing", title="跟蹤狂學妹的獻身計",
        organizationId="circle", url="https://cxc.today/zh/@studio/item/7", status="approved")
    db_session.add(work)
    db_session.flush()
    for role, name in [("voice_actor", "配音員"), ("script", "編劇"), ("cover_art", "畫師")]:
        db_session.add(models.AudioWorkCredit(audioWorkId=work.id, role=role, creditedAs=name,
            sourceRole=role, sourceUrl=work.url, provenance="official_page", checkedAt=1))
    db_session.commit()
    monkeypatch.setattr(audio, "get_text", lambda url: """
        <dl><dt>劇本</dt><dd>編劇</dd><dt>插畫</dt><dd>畫師</dd><dt>聲優</dt><dd><a>配音員</a></dd></dl>""")
    key = agent(client, "Muse")["token"]
    dot = agent(client, "Dot", "approver")["token"]
    args = dict(source="dlsite_RG77777", page=1, product_id="RJ12345678")
    scan = call(client, key, "scan_dlsite_audio", source=args["source"])["structuredContent"]
    assert scan["candidates"][0]["possibleDuplicates"][0]["id"] == "existing"
    match, = call(client, key, "compare_dlsite_audio", **args)["structuredContent"]["possibleDuplicates"]
    assert match["matchingRoles"] == ["cover_art", "scriptwriter", "voice_actor"]
    assert call(client, key, "propose_dlsite_audio", **args)["structuredContent"]["status"] == "duplicate_review_required"
    assert call(client, key, "propose_dlsite_audio", **args, confirm=True)["isError"]
    assert call(client, key, "propose_dlsite_audio", **args,
                distinct_reason="核對後為不同聲演重新錄製的版本")["structuredContent"]["previewId"]
    merge = dict(**args, evidence="已核對封面、台本與聲演，同一版本")
    assert call(client, key, "propose_dlsite_merge", **merge, target_id="other")["isError"]
    merge["target_id"] = "existing"
    preview = call(client, key, "propose_dlsite_merge", **merge)["structuredContent"]
    receipt = call(client, key, "propose_dlsite_merge", **merge, confirm=True,
                   preview_id=preview["previewId"])["structuredContent"]
    assert not db_session.query(models.AudioPurchaseLink).count()
    proposal, = call(client, dot, "list_delegated_approvals")["structuredContent"]["items"]
    assert proposal["operation"] == "merge_audio" and proposal["current"]["mergeTarget"]["id"] == "existing"
    if outcome == "stale":
        work.title = "其他作品"
        db_session.commit()
    decision = dict(approval_id=receipt["approvalId"], snapshot_id=proposal["snapshotId"],
                    decision="reject" if outcome == "reject" else "approve", reason="核對雙方原始作品及封面")
    assert call(client, key, "decide_delegated_approval", **decision)["isError"]
    result = call(client, dot, "decide_delegated_approval", **decision)
    assert result["isError"] == (outcome == "stale")
    assert db_session.query(models.AudioPurchaseLink).count() == int(outcome == "approve")
    card, = public_bundle._get_approved_audio_work_submissions(db_session)
    assert card["purchaseUrls"] == [work.url] + ([item["url"]] if outcome == "approve" else [])
    if outcome == "approve":
        assert call(client, dot, "decide_delegated_approval", **decision)["isError"]
        assert call(client, key, "scan_dlsite_audio", source=args["source"])["structuredContent"]["candidates"] == []
        assert db_session.query(models.ManagementAudit).filter_by(action="merge_audio").one().targetId == work.id


def test_archived_listing_retains_unique_credit_and_replays_safely(db_session):
    from scripts.merge_audio_listings import merge
    from routers.public_bundle import _get_approved_audio_work_submissions
    db = db_session
    db.add(models.Organization(id="circle", name="社團"))
    db.flush()
    url = "https://www.dlsite.com/maniax/work/=/product_id/RJ111111.html"
    primary = "https://cxc.today/zh/@Studio/item/1"
    for wid, link in [("first", primary), ("second", url)]:
        db.add(models.PublicAudioWorkSubmission(id=wid, title="標題", url=link,
               organizationId="circle", status="approved", accessType="paid"))
    db.flush()
    db.add(models.AudioWorkCredit(audioWorkId="second", role="recording", creditedAs="錄音室",
           sourceRole="錄音", sourceUrl=url, provenance="official_page", checkedAt=1))
    db.flush()
    pairs = [dict(targetUrl=primary, targetTitle="標題", archiveId="second", organizationId="circle",
                  sourceUrl=url, productId="RJ111111", accessType="paid", evidence="出版社同一版本")]
    assert merge(db, pairs) == 1
    assert merge(db, pairs) == 0
    card, = _get_approved_audio_work_submissions(db)
    assert card["mergedFromIds"] == ["second"]
    assert card["id"] == "first" and card["purchaseUrls"] == [primary, url]
    assert card["credits"][0]["creditedAs"] == "錄音室"
    assert db.get(models.PublicAudioWorkSubmission, "second").status == "merged"
    assert db.query(models.ManagementAudit).filter_by(action="merge_audio").count() == 1
