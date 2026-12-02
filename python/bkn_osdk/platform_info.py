# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Which platform is this: its version, its edition, what it can do.

`platform_info()` reads two endpoints and reports each part on its own::

    from bkn_osdk import platform_info
    info = platform_info()
    info.platform_version, info.compatible   # from GET /api/bkn-backend/v1/health
    info.edition, info.capabilities          # from GET /api/safe/v1/capabilities

Health needs no credential, so none is sent to it. Capabilities is readable by
any authenticated user; a stored login whose token was refused is renewed and
the read retried once, as `request()` does. A part that cannot be read does not
raise: its fields are `None` and `version_error` / `edition_error` say why, so
the call also works against a platform this SDK refuses. Signed out, pass a tokenless
context (`platform_info(context=Context(base_url=..., token=""))`): the default
context resolution still requires a token. Mirrors `src/api/platform.ts`,
except for `compatible`: each SDK reports its own preflight rule, and this one's
is the platform floor (`MIN_PLATFORM_VERSION`), not the TypeScript SDK's exact
version match.

Decide on `edition` and `capabilities` only. `features` is the licence's raw
list, for display.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _dist_version
from typing import Any
from urllib.parse import urljoin

import httpx

from . import http as _http
from .auth import can_refresh, refreshed_token, token_for
from .config import Context, resolve_context

__all__ = ["PlatformInfo", "platform_info"]

_CAPABILITIES_PATH = "/api/safe/v1/capabilities"
# The same reading the platform-floor check makes of `ServerVersion`.
_VERSION = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)")


@dataclass(frozen=True)
class PlatformInfo:
    """What the platform says it is. `None` means unknown; the matching `*_error` says why."""

    base_url: str
    #: This SDK's own version.
    sdk_version: str
    #: The platform's `ServerVersion`.
    platform_version: str | None = None
    #: Whether the platform meets this SDK's floor (`MIN_PLATFORM_VERSION`), the check
    #: every request makes. `None` when the platform version is unknown.
    compatible: bool | None = None
    #: `community`, `professional`, `enterprise` or `industry`.
    edition: str | None = None
    licensed: bool | None = None
    #: Licence state, e.g. `valid`, `grace`, `fallback_community`, `unlicensed`.
    state: str | None = None
    #: What this deployment can do right now. The list to decide on.
    capabilities: tuple[str, ...] | None = None
    #: The licence's raw feature list. Display only: never decide on it.
    features: tuple[str, ...] | None = None
    limits: dict[str, int] | None = None
    #: Paid capabilities compiled into this build, whether or not the licence covers them.
    extensions: tuple[str, ...] | None = None
    #: Why `platform_version` is `None`.
    version_error: str | None = None
    #: Why the edition fields are `None`.
    edition_error: str | None = None


def platform_info(*, context: Context | None = None) -> PlatformInfo:
    """Read the platform's version and edition. An unreadable part is reported, not raised."""
    ctx = context or resolve_context()
    sdk_version = _sdk_version()
    info: dict[str, Any] = {"base_url": ctx.base_url, "sdk_version": sdk_version}

    health, reason = _read(ctx, _http.HEALTH_PATH, authenticated=False)
    if reason is not None:
        info["version_error"] = reason
    else:
        version = _server_version(health)
        if version is None:
            info["version_error"] = f"GET {_http.HEALTH_PATH} did not return a ServerVersion"
        else:
            info["platform_version"] = version
            stated = _numeric(version)
            if stated is not None:
                info["compatible"] = stated >= _http.MIN_PLATFORM_VERSION
            else:
                info["version_error"] = (
                    f"'{version}' does not start with MAJOR.MINOR.PATCH, "
                    "so compatibility is unknown"
                )

    body, reason = _read(ctx, _CAPABILITIES_PATH, authenticated=True)
    if reason is not None:
        info["edition_error"] = reason
    elif not isinstance(body, dict) or not isinstance(body.get("edition"), str):
        info["edition_error"] = f"GET {_CAPABILITIES_PATH} did not return an edition"
    else:
        info["edition"] = body["edition"]
        if isinstance(body.get("licensed"), bool):
            info["licensed"] = body["licensed"]
        if isinstance(body.get("state"), str):
            info["state"] = body["state"]
        info["capabilities"] = _strings(body.get("capabilities"))
        info["features"] = _strings(body.get("features"))
        info["extensions"] = _strings(body.get("extensions"))
        limits = body.get("limits")
        if isinstance(limits, dict):
            info["limits"] = {
                k: v for k, v in limits.items() if isinstance(v, int) and not isinstance(v, bool)
            }
    return PlatformInfo(**info)


def _read(ctx: Context, path: str, *, authenticated: bool) -> tuple[Any, str | None]:
    """GET one path on the configured base URL: (payload, None) or (None, reason)."""
    url = urljoin(f"{ctx.base_url}/", path.lstrip("/"))

    def send(bearer: str) -> httpx.Response:
        headers = {"accept": "application/json"}
        if bearer:
            headers["authorization"] = f"Bearer {bearer}"
        return _http._client(ctx).get(url, headers=headers, timeout=min(ctx.timeout, 5.0))

    token = token_for(ctx) if authenticated else ""
    try:
        response = send(token)
        if response.status_code == 401 and token and can_refresh(ctx):
            # A stored login that expired: renew once, as `request()` does.
            refreshed = refreshed_token(ctx, token)
            if refreshed is not None:
                response = send(refreshed)
    except httpx.HTTPError as error:
        return None, f"GET {path} failed: {error}"
    if response.is_error:
        hint = (
            " (not signed in, or the token was refused)"
            if response.status_code in (401, 403)
            else " (not served by this platform)"
            if response.status_code == 404
            else ""
        )
        return None, f"GET {path} returned HTTP {response.status_code}{hint}"
    try:
        return response.json(), None
    except ValueError:
        return None, f"GET {path} did not return JSON"


def _server_version(payload: Any) -> str | None:
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
        payload = payload["data"]
    if not isinstance(payload, dict):
        return None
    raw = payload.get("ServerVersion", payload.get("serverVersion"))
    return raw if isinstance(raw, str) else None


def _numeric(version: str) -> tuple[int, int, int] | None:
    """MAJOR.MINOR.PATCH as integers; any prerelease or build suffix is ignored."""
    match = _VERSION.match(version)
    if match is None:
        return None
    major, minor, patch = (int(part) for part in match.groups())
    return (major, minor, patch)


def _sdk_version() -> str:
    try:
        return _dist_version("bkn-osdk")
    except PackageNotFoundError:  # a source tree that was never installed
        return "0.0.0.dev0"


def _strings(value: Any) -> tuple[str, ...]:
    return tuple(v for v in value if isinstance(v, str)) if isinstance(value, list) else ()
