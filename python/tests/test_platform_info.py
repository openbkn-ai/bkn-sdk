# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""`platform_info()`: version from health, edition from capabilities, each degrading alone."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

import bkn_osdk
from bkn_osdk import Context, PlatformInfo, platform_info
from bkn_osdk import http as http_module
from bkn_osdk.platform_info import _sdk_version

PLATFORM = "https://platform.example"
CAPS: dict[str, Any] = {
    "licensed": True,
    "edition": "professional",
    "state": "valid",
    "features": ["audit"],
    "capabilities": ["execution_factory", "object_metrics"],
    "limits": {"users": 50},
    "extensions": ["execution_factory", "object_metrics", "sso"],
}
CTX = Context(base_url=PLATFORM, token="t-1")


def serve(
    monkeypatch: pytest.MonkeyPatch,
    health: httpx.Response | Exception,
    caps: httpx.Response | Exception,
) -> list[httpx.Request]:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        answer = health if request.url.path.endswith("/health") else caps
        if isinstance(answer, Exception):
            raise answer
        return answer

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
    return sent


def test_combines_health_and_capabilities(monkeypatch: pytest.MonkeyPatch) -> None:
    sdk = _sdk_version()
    sent = serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": sdk}),
        httpx.Response(200, json=CAPS),
    )

    info = platform_info(context=CTX)

    assert info == PlatformInfo(
        base_url=PLATFORM,
        sdk_version=sdk,
        platform_version=sdk,
        compatible=True,
        edition="professional",
        licensed=True,
        state="valid",
        capabilities=("execution_factory", "object_metrics"),
        features=("audit",),
        limits={"users": 50},
        extensions=("execution_factory", "object_metrics", "sso"),
    )
    # Health carries no credential; capabilities carries the token, on the same origin.
    assert [r.url.path for r in sent] == ["/api/bkn-backend/v1/health", "/api/safe/v1/capabilities"]
    assert "authorization" not in sent[0].headers
    assert sent[1].headers["authorization"] == "Bearer t-1"
    assert {r.url.host for r in sent} == {"platform.example"}


def test_reads_a_wrapped_server_version_and_ignores_prerelease(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    serve(
        monkeypatch,
        httpx.Response(200, json={"data": {"ServerVersion": f"{_sdk_version()}-rc.1+abc"}}),
        httpx.Response(200, json=CAPS),
    )
    info = platform_info(context=CTX)
    assert info.compatible is True
    assert info.platform_version is not None and info.platform_version.endswith("-rc.1+abc")


def test_reports_a_version_mismatch_without_failing(monkeypatch: pytest.MonkeyPatch) -> None:
    serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": "9.9.9"}),
        httpx.Response(200, json=CAPS),
    )
    info = platform_info(context=CTX)
    assert (info.platform_version, info.compatible, info.edition) == (
        "9.9.9",
        False,
        "professional",
    )


def test_capabilities_401_leaves_the_version_and_explains_the_edition(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": _sdk_version()}),
        httpx.Response(401, json={"error": "no"}),
    )
    info = platform_info(context=CTX)
    assert info.compatible is True
    assert info.edition is None and info.licensed is None and info.capabilities is None
    assert info.edition_error is not None and "HTTP 401" in info.edition_error


def test_health_down_leaves_the_edition(monkeypatch: pytest.MonkeyPatch) -> None:
    serve(monkeypatch, httpx.ConnectError("refused"), httpx.Response(200, json=CAPS))
    info = platform_info(context=CTX)
    assert info.platform_version is None and info.compatible is None
    assert info.version_error is not None and "refused" in info.version_error
    assert info.edition == "professional"


def test_health_that_is_not_json_or_has_no_version(monkeypatch: pytest.MonkeyPatch) -> None:
    serve(monkeypatch, httpx.Response(200, text="<html>"), httpx.Response(200, json=CAPS))
    assert "did not return JSON" in (platform_info(context=CTX).version_error or "")
    serve(monkeypatch, httpx.Response(200, json={"status": "ok"}), httpx.Response(200, json=CAPS))
    assert "ServerVersion" in (platform_info(context=CTX).version_error or "")


def test_old_platform_without_capabilities(monkeypatch: pytest.MonkeyPatch) -> None:
    serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": _sdk_version()}),
        httpx.Response(404, text="nf"),
    )
    assert "HTTP 404" in (platform_info(context=CTX).edition_error or "")


def test_is_exported() -> None:
    assert "platform_info" in bkn_osdk.__all__ and "PlatformInfo" in bkn_osdk.__all__
