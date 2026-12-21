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
