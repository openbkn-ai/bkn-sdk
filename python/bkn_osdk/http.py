# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""The single choke point for every backend call: JSON in, JSON out, typed errors.

Mirrors `src/api/http.ts` — explicit timeout, auth headers, and the same
next-step hints on failure. A 401 is retried once after a refresh when the token
can be renewed: a session from the `~/.bkn` store, or an app's own `tokens=` (see
`auth.py`). An explicit `token=`, `BKN_TOKEN` or an AppKey is reported as is.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from .auth import can_refresh, refreshed_token, token_for
from .config import Context, resolve_context
from .edition import (
    EditionRequirement,
    below_required,
    requirement_for_code,
    requirement_for_route,
)
from .errors import EditionRequired, HttpError, PlatformVersionError, hint_for

__all__ = ["MIN_PLATFORM_VERSION", "call", "request"]

#: The first platform release whose Context Loader recalls skills and tools from a
#: network's capability bindings. Earlier releases recall skills from a `skills` object
#: type, a path this runtime does not describe; talking to one would look like it works.
MIN_PLATFORM_VERSION = (0, 1, 5)
HEALTH_PATH = "/api/bkn-backend/v1/health"
_HEALTH_TIMEOUT = 5.0

QueryValue = str | int | float | bool | list[str | int | float | bool] | None


def request(
    ctx: Context,
    path: str,
    *,
    method: str | None = None,
    body: Any = None,
    query: dict[str, QueryValue] | None = None,
    headers: dict[str, str] | None = None,
    method_override: str | None = None,
    timeout: float | None = None,
) -> Any:
    """Send one request and return its parsed JSON body (None for an empty body).

    A body served as `application/toon` — what a capability route answers when
    called with `response_format="toon"` — is returned as its text, since it is
    not JSON.

    `method_override` sets `X-HTTP-Method-Override`, which the read path needs:
    `ontology-query` takes a GET semantically but a body in practice.
    """
    url = path if path.startswith("http") else urljoin(f"{ctx.base_url}/", path.lstrip("/"))
    _ensure_platform_floor(ctx)
    has_body = body is not None
    token = token_for(ctx)

    def send(bearer: str) -> httpx.Response:
        return _client(ctx).request(
            method or ("POST" if has_body else "GET"),
            url,
            json=body if has_body else None,
            params=_params(query),
            headers=_headers(
                ctx,
                bearer,
                has_body=has_body,
                extra=headers,
                method_override=method_override,
            ),
            timeout=timeout if timeout is not None else ctx.timeout,
        )

    response = send(token)
    if response.status_code == 401 and can_refresh(ctx):
        # A stored session or app token set that expired mid-process. Swap it for a fresh access
        # token and retry once; on failure the original 401 stands, hint included.
        refreshed = refreshed_token(ctx, token)
        if refreshed is not None:
            response = send(refreshed)

    text = response.text
    if response.is_error:
        error = HttpError(
            response.status_code,
            response.reason_phrase,
            text,
            _hint(ctx, response.status_code, text),
        )
        raise _explain_edition(ctx, url, error, method or ("POST" if has_body else "GET"))
    if not text:
        return None
    if "toon" in response.headers.get("content-type", "").lower():
        return text
    return response.json()


def _explain_edition(ctx: Context, url: str, error: HttpError, method: str) -> HttpError:
    """A failure the platform's edition explains says so.

    Three signals, one rule: the platform's own refusal code, a route the edition
    does not serve (404, or a proxy page when the service is not deployed) and the
    501 a missing extension answers with. The error is rewritten only when the
    edition was read and ranks below the minimum; a higher edition or one that
    cannot be read returns the error unchanged.
    """
    need: EditionRequirement | None = requirement_for_code(error.status, error.body)
    if need is None:
        need = requirement_for_route(urlparse(url).path, method, error.status, error.body)
    if need is None:
        return error
    current = platform_edition(ctx)
    if current is None or not below_required(current, need):
        return error
    return EditionRequired(
        need.feature,
        error,
        required=need.required,
        current=current,
        plural=need.plural,
        or_higher=need.or_higher,
    )


def platform_edition(ctx: Context) -> str | None:
    """The platform edition (`community`, `professional`, ...), read once per base URL.

    From `GET /api/safe/v1/capabilities`, the same endpoint the TypeScript SDK
    reads. None when it cannot be read: callers then keep the original error
    rather than guess.
    """
    if ctx.base_url not in _editions:
        _editions[ctx.base_url] = _read_edition(ctx)
    return _editions[ctx.base_url]


def _read_edition(ctx: Context) -> str | None:
    try:
        response = _client(ctx).get(
            urljoin(f"{ctx.base_url}/", EDITION_PATH.lstrip("/")),
            headers=_headers(ctx, token_for(ctx), has_body=False, extra=None, method_override=None),
            timeout=min(ctx.timeout, _HEALTH_TIMEOUT * 2),
        )
        if response.is_error:
            return None
        payload = response.json()
    except Exception:  # an unreadable edition must never mask the original error
        return None
    edition = payload.get("edition") if isinstance(payload, dict) else None
    return edition if edition in _EDITIONS else None


_editions: dict[str, str | None] = {}
_EDITIONS = frozenset({"community", "professional", "enterprise", "industry"})
EDITION_PATH = "/api/safe/v1/capabilities"


def _hint(ctx: Context, status: int, text: str) -> str | None:
    """The next step for a failed request.

    A 401 under app-supplied tokens means the refresh did not rescue them (or
    there was none), and `openbkn auth login` would sign in someone else; the
    app has to send its user through sign-in again.
    """
    if status == 401 and ctx.app_tokens is not None:
        return (
            "The access token was rejected and could not be refreshed (expired, "
            "revoked, or the user disconnected the app). Sign the user in again."
        )
    return hint_for(ctx.token, status, text)


def call(
    path: str,
    *,
    method: str | None = None,
    body: Any = None,
    query: dict[str, QueryValue] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float | None = None,
) -> Any:
    """Authenticated escape hatch onto any backend endpoint.

    The Python side ports none of the TypeScript SDK's eleven resource
    namespaces — they are HTTP wrapping with no Python-specific value. This
    covers them, reusing the same credential resolution and error mapping as a
    query::

        bkn_osdk.call("/api/dataflow-manager/v1/flows")
    """
    return request(
        resolve_context(),
        path,
        method=method,
        body=body,
        query=query,
        headers=headers,
        timeout=timeout,
    )


def _ensure_platform_floor(ctx: Context) -> None:
    """Refuse a platform that states a version below MIN_PLATFORM_VERSION.

    Only a stated version is acted on; one health read per base URL per process. A health
    route that is missing, unreachable or answers something unexpected lets the call
    through: inside a sandbox the base URL is Context Loader itself, which does not serve
    bkn-backend's health, and refusing there would break every Function on a current
    platform.
    """
    if ctx.base_url not in _platform_versions:
        _platform_versions[ctx.base_url] = _stated_version(ctx)
    stated = _platform_versions[ctx.base_url]
    if stated is not None and stated < MIN_PLATFORM_VERSION:
        floor = ".".join(str(part) for part in MIN_PLATFORM_VERSION)
        found = ".".join(str(part) for part in stated)
        raise PlatformVersionError(
            f"{ctx.base_url} runs platform {found}; bkn-osdk needs {floor} or later. "
            "Upgrade the platform, or use a bkn-osdk released with it."
        )


def _stated_version(ctx: Context) -> tuple[int, int, int] | None:
    try:
        response = _client(ctx).get(
            urljoin(f"{ctx.base_url}/", HEALTH_PATH.lstrip("/")),
            headers={"accept": "application/json"},
            timeout=min(ctx.timeout, _HEALTH_TIMEOUT),
        )
        if response.is_error:
            return None
        payload = response.json()
    except (httpx.HTTPError, ValueError):
        return None
    if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
        payload = payload["data"]
    raw = payload.get("ServerVersion") if isinstance(payload, dict) else None
    match = re.match(r"^v?(\d+)\.(\d+)\.(\d+)", raw) if isinstance(raw, str) else None
    if match is None:
        return None
    major, minor, patch = (int(group) for group in match.groups())
    return (major, minor, patch)


_platform_versions: dict[str, tuple[int, int, int] | None] = {}


def _headers(
    ctx: Context,
    bearer: str,
    *,
    has_body: bool,
    extra: dict[str, str] | None,
    method_override: str | None,
) -> dict[str, str]:
    # Only `authorization` carries the token: a custom header would survive a
    # cross-origin redirect that strips `authorization`, handing the bearer to
    # the redirect target.
    headers = {
        "authorization": f"Bearer {bearer}",
        "accept": "application/json",
    }
    if has_body:
        headers["content-type"] = "application/json"
    if method_override:
        headers["x-http-method-override"] = method_override
    headers.update(extra or {})
    return headers


def _params(
    query: dict[str, QueryValue] | None,
) -> list[tuple[str, str | int | float | bool | None]]:
    """Flatten query params the way the TypeScript client does: repeat lists, drop None."""
    out: list[tuple[str, str | int | float | bool | None]] = []
    for key, value in (query or {}).items():
        if value is None:
            continue
        for item in value if isinstance(value, list) else [value]:
            out.append((key, _param_str(item)))
    return out


def _param_str(value: str | int | float | bool) -> str:
    return "true" if value is True else "false" if value is False else str(value)


def _client(ctx: Context) -> httpx.Client:
    """One pooled client per (host, TLS policy).

    `verify=False` is scoped to the platform the caller opted out for — it is
    never a process-wide TLS setting, so an unrelated request in the same
    process keeps verifying.
    """
    key = (ctx.base_url, ctx.insecure)
    client = _clients.get(key)
    if client is None or client.is_closed:
        client = httpx.Client(verify=not ctx.insecure, follow_redirects=True)
        _clients[key] = client
    return client


_clients: dict[tuple[str, bool], httpx.Client] = {}
