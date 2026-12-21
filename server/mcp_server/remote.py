"""Stateless Streamable HTTP. Only Studio-issued credentials cross this boundary."""
import re
from contextlib import asynccontextmanager

import anyio
import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from mcp.server.transport_security import TransportSecuritySettings

from mcp_server.server import mcp, remote_request
from rate_limit import limiter

PATH = "/api/mcp"
router = APIRouter()


@asynccontextmanager
async def lifespan(app):
    # A session manager can be started only once. Create one per ASGI lifespan.
    transport = mcp.streamable_http_app(
        streamable_http_path=PATH, stateless_http=True, json_response=True,
        max_request_body_size=256 * 1024,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=["api-open-scripts.shawnup.com", "api-open-scripts.shawnup.com:443",
                           "localhost:*", "127.0.0.1:*", "[::1]:*"],
            allowed_origins=["https://api-open-scripts.shawnup.com", "https://studio-open-scripts.shawnup.com"],
        ),
    )
    app.state.mcp_transport = transport
    # Synchronous SDK tools and their nested FastAPI dependencies share the worker pool.
    app.state.mcp_slots = anyio.Semaphore(8)
    async with transport.router.lifespan_context(transport):
        yield


def credential(request: Request) -> str:
    auth = request.headers.getlist("authorization")
    keys = request.headers.getlist("x-mcp-key")
    if len(auth) + len(keys) == 1:
        value = auth[0] if auth else keys[0]
        pattern = r"(?i:Bearer) (wpa_[A-Za-z0-9_-]{43})" if auth else r"(wpa_[A-Za-z0-9_-]{43})"
        match = re.fullmatch(pattern, value)
        if match:
            return match[1]
    raise HTTPException(401, "Managed Agent credential required", headers={"WWW-Authenticate": "Bearer"})


class MCPResponse(Response):
    def __init__(self, app, key: str):
        super().__init__()
        self.app = app
        self.key = key

    async def __call__(self, scope, receive, send):
        # Never forward cookies, Studio identity headers or a caller-selected upstream.
        async with self.app.state.mcp_slots, httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app, client=scope["client"]),
            base_url="http://localhost", headers={"X-MCP-Key": self.key},
        ) as api:
            async def dispatch(method, path, payload):
                response = await api.request(method, "/api" + path, json=payload)
                if not response.is_success:
                    detail = "Request failed"
                    if response.status_code < 500 and "application/json" in response.headers.get("content-type", ""):
                        message = response.json().get("detail")
                        if isinstance(message, str):
                            detail = message
                    raise RuntimeError(f"Management API {response.status_code}: {detail}")
                return response.json()

            def call(method, path, payload):
                return anyio.from_thread.run(dispatch, method, path, payload)

            token = remote_request.set(call)
            try:
                clean = [(k, v) for k, v in scope["headers"] if k not in (b"authorization", b"x-mcp-key", b"cookie")]
                await self.app.state.mcp_transport({**scope, "headers": clean}, receive, send)
            finally:
                remote_request.reset(token)


@router.post(PATH, include_in_schema=False)
@limiter.limit("120/minute")
async def remote_mcp(request: Request):
    key = credential(request)
    # Authenticate initialize, discovery and notifications too. Release the DB
    # connection before dispatch; every business call validates the key again.
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=request.app), base_url="http://localhost") as api:
        check = await api.get("/api/admin/mcp/reviews/permissions", headers={"X-MCP-Key": key})
    if check.status_code == 401:
        raise HTTPException(401, "Invalid Agent credential", headers={"WWW-Authenticate": "Bearer"})
    if not check.is_success:
        raise HTTPException(check.status_code, "Agent unavailable")
    return MCPResponse(request.app, key)
