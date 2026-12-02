# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""`platform_info()`: version from health, edition from capabilities, each degrading alone."""

from __future__ import annotations

import importlib
from typing import Any

import httpx
import pytest

import bkn_osdk
from bkn_osdk import Context, PlatformInfo, platform_info
from bkn_osdk import http as http_module
from bkn_osdk.platform_info import _sdk_version

# `bkn_osdk.platform_info` names the function; patch the module it lives in.
platform_info_module = importlib.import_module("bkn_osdk.platform_info")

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
        httpx.Response(200, json={"data": {"ServerVersion": "0.2.2-rc.1+abc"}}),
        httpx.Response(200, json=CAPS),
    )
    info = platform_info(context=CTX)
    assert info.compatible is True
    assert info.platform_version == "0.2.2-rc.1+abc"


def test_reports_a_platform_below_the_floor_without_failing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": "0.1.4"}),
        httpx.Response(200, json=CAPS),
    )
    info = platform_info(context=CTX)
    assert (info.platform_version, info.compatible, info.edition) == (
        "0.1.4",
        False,
        "professional",
    )


def test_compatibility_is_the_floor_every_request_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A newer platform passes, as it does for `request()`; this SDK's own version,
    PEP 440 or not, plays no part."""
    monkeypatch.setattr(platform_info_module, "_sdk_version", lambda: "0.2.1rc2")
    serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": "9.9.9"}),
        httpx.Response(200, json=CAPS),
    )
    info = platform_info(context=CTX)
    assert (info.sdk_version, info.compatible, info.version_error) == ("0.2.1rc2", True, None)


def test_an_unreadable_platform_version_is_named(monkeypatch: pytest.MonkeyPatch) -> None:
    serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": "dev-build"}),
        httpx.Response(200, json=CAPS),
    )
    info = platform_info(context=CTX)
    assert info.platform_version == "dev-build" and info.compatible is None
    assert info.version_error is not None and "'dev-build'" in info.version_error


def test_a_stored_login_is_renewed_and_capabilities_retried_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent = serve(
        monkeypatch,
        httpx.Response(200, json={"ServerVersion": "0.2.2"}),
        httpx.Response(401, json={"error": "expired"}),
    )
    renewals: list[str] = []

    def renewed(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json=CAPS)

    def renew(_ctx: Context, used: str) -> str:
        renewals.append(used)
        # From here on the platform accepts the request: answer with the capabilities.
        client = httpx.Client(transport=httpx.MockTransport(renewed))
        monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
        return "fresh"

    monkeypatch.setattr(platform_info_module, "can_refresh", lambda _ctx: True)
    monkeypatch.setattr(platform_info_module, "refreshed_token", renew)

    info = platform_info(context=CTX)

    assert info.edition == "professional" and info.edition_error is None
    assert renewals == ["t-1"]
    reads = [r for r in sent if r.url.path.endswith("/capabilities")]
    assert [r.headers["authorization"] for r in reads] == ["Bearer t-1", "Bearer fresh"]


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
