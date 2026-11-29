# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""A Professional feature missing on a Community platform says so; nothing else changes."""

from __future__ import annotations

import json
from collections.abc import Callable

import httpx
import pytest

import bkn_osdk
from bkn_osdk import Context, HttpError, ToolError
from bkn_osdk import http as http_module
from bkn_osdk import mcp as mcp_module
from bkn_osdk.edition import professional_feature, professional_tool_feature

PLATFORM = "https://platform.example"
CAPABILITIES = "/api/safe/v1/capabilities"
MISSING = {"jsonrpc": "2.0", "id": 1, "error": {"code": -32602, "message": "tool 'x' not found"}}


def serve(
    monkeypatch: pytest.MonkeyPatch,
    edition: str | None,
    tool_error: dict[str, object] | None = None,
) -> list[httpx.Request]:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        if request.url.path == CAPABILITIES:
            if edition is None:
                return httpx.Response(404, text="nope")
            return httpx.Response(200, json={"edition": edition})
        if request.url.path == mcp_module.MCP_PATH:
            body = json.loads(request.content)
            if body.get("method") == "initialize":
                return httpx.Response(
                    200,
                    headers={"mcp-session-id": "s1"},
                    json={"jsonrpc": "2.0", "id": body["id"], "result": {}},
                )
            if body.get("method") == "tools/call":
                return httpx.Response(200, json={**(tool_error or MISSING), "id": body["id"]})
            return httpx.Response(202)
        return httpx.Response(404, json={"error": "not found"})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
    return sent


def ctx() -> Context:
    return Context(base_url=PLATFORM, token="t-1")


def capability_reads(sent: list[httpx.Request]) -> int:
    return sum(1 for r in sent if r.url.path == CAPABILITIES)


@pytest.fixture(autouse=True)
def fresh() -> None:
    http_module._editions.clear()
    mcp_module._reset_for_tests()


def test_routes_and_tools_are_recognised() -> None:
    assert professional_feature("/api/agent-operator-integration/v1/tool-box") == (
        "Toolboxes and tools"
    )
    assert professional_feature("/api/agent-retrieval/v1/kn/execute_action") == "Action types"
    assert professional_feature("/api/agent-retrieval/v1/kn/query_metric") == "Object metrics"
    assert professional_feature("/api/ontology-query/v1/object-metrics/m/data") == "Object metrics"
    assert professional_feature("/api/agent-retrieval/v1/kn/search_schema") is None
    assert professional_feature("/api/bkn-backend/v1/knowledge-networks/k/object-types") is None
    assert professional_tool_feature("read_skill_file") == "Skills"
    assert professional_tool_feature("run_cypher") is None


def test_rest_404_on_community_names_the_feature(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = serve(monkeypatch, "community")
    with pytest.raises(bkn_osdk.ProfessionalEditionRequired) as caught:
        http_module.request(ctx(), "/api/agent-retrieval/v1/kn/execute_action", body={})
    error = caught.value
    assert isinstance(error, HttpError)
    assert error.status == 404
    assert error.feature == "Action types"
    assert "require the Professional edition" in str(error)
    with pytest.raises(bkn_osdk.ProfessionalEditionRequired):
        http_module.request(ctx(), "/api/ontology-query/v1/object-metrics/m/data")
    assert capability_reads(sent) == 1


@pytest.mark.parametrize("edition", ["professional", None])
def test_rest_404_otherwise_keeps_the_plain_error(
    monkeypatch: pytest.MonkeyPatch, edition: str | None
) -> None:
    serve(monkeypatch, edition)
    with pytest.raises(HttpError) as caught:
        http_module.request(ctx(), "/api/agent-retrieval/v1/kn/execute_action", body={})
    assert not isinstance(caught.value, bkn_osdk.ProfessionalEditionRequired)
    assert caught.value.status == 404


def test_community_route_never_reads_the_edition(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = serve(monkeypatch, "community")
    with pytest.raises(HttpError) as caught:
        http_module.request(ctx(), "/api/bkn-backend/v1/knowledge-networks/k/object-types")
    assert not isinstance(caught.value, bkn_osdk.ProfessionalEditionRequired)
    assert capability_reads(sent) == 0


def call(tool: str) -> Callable[[], object]:
    return lambda: mcp_module.call_tool(ctx(), "kn-1", tool, {"kn_id": "kn-1"})


def test_mcp_unknown_professional_tool_on_community(monkeypatch: pytest.MonkeyPatch) -> None:
    serve(monkeypatch, "community")
    with pytest.raises(bkn_osdk.ProfessionalToolRequired) as caught:
        call("list_skills")()
    assert isinstance(caught.value, ToolError)
    assert caught.value.feature == "Skills"
    assert "require the Professional edition" in str(caught.value)


@pytest.mark.parametrize("edition", ["professional", None])
def test_mcp_unknown_tool_otherwise_unchanged(
    monkeypatch: pytest.MonkeyPatch, edition: str | None
) -> None:
    serve(monkeypatch, edition)
    with pytest.raises(ToolError) as caught:
        call("query_metric")()
    assert not isinstance(caught.value, bkn_osdk.ProfessionalToolRequired)


def test_mcp_community_tool_and_other_failures_unchanged(monkeypatch: pytest.MonkeyPatch) -> None:
    sent = serve(monkeypatch, "community")
    with pytest.raises(ToolError) as caught:
        call("run_cypher")()
    assert not isinstance(caught.value, bkn_osdk.ProfessionalToolRequired)
    assert capability_reads(sent) == 0
    other = {"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": "boom"}}
    serve(monkeypatch, "community", other)
    with pytest.raises(ToolError) as again:
        call("execute_action")()
    assert not isinstance(again.value, bkn_osdk.ProfessionalToolRequired)
