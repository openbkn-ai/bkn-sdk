# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Which routes, tools and refusal codes need an edition above Community.

Mirrors `src/api/edition.ts`. Both read `edition_routes.json`, which ships inside
this package: the table of what needs which edition lives in one file, so the
two SDKs cannot drift. A platform below the edition a feature needs has no such
route (a bare 404, or an HTML 404/502/503 when the whole service is not
deployed), does not register the MCP tool, or refuses with a stable error code.
The platform's edition is read in `http.py` from `GET /api/safe/v1/capabilities`;
an error is only rewritten when it was read and ranks below the minimum.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from importlib import resources
from typing import Any

__all__ = [
    "EDITIONS",
    "EditionRequirement",
    "below_required",
    "edition_message",
    "edition_rank",
    "error_code_of",
    "professional_feature",
    "professional_tool_feature",
    "requirement_for_code",
    "requirement_for_route",
    "requirement_for_tool",
]

_TABLE: dict[str, Any] = json.loads(
    resources.files(__package__).joinpath("edition_routes.json").read_text(encoding="utf-8")
)

EDITIONS: tuple[str, ...] = tuple(_TABLE["editions"])

_ROUTES = [(re.compile(entry["pattern"]), entry) for entry in _TABLE["routes"]]

#: How a Context Loader answers a tool it does not register.
TOOL_MISSING = re.compile(
    r"not found|unknown tool|no such tool|unsupported tool|not registered", re.IGNORECASE
)


@dataclass(frozen=True)
class EditionRequirement:
    """What a request needs from the platform's edition."""

    feature: str
    required: str
    plural: bool = True
    or_higher: bool = False


def edition_rank(edition: str) -> int:
    """Rank of a known edition; unknown editions rank -1 so they never gate."""
    return EDITIONS.index(edition) if edition in EDITIONS else -1


def below_required(current: str | None, need: EditionRequirement) -> bool:
    """True when `current` was read and ranks below what `need` requires."""
    return current is not None and 0 <= edition_rank(current) < edition_rank(need.required)


def edition_message(need: EditionRequirement, current: str) -> str:
    """'Eval requires the Enterprise edition; this platform is Professional.'"""
    verb = "require" if need.plural else "requires"
    more = " or higher" if need.or_higher else ""
    return (
        f"{need.feature} {verb} the {need.required.capitalize()} edition{more}; "
        f"this platform is {current.capitalize()}."
    )


def _requirement(feature: str, or_higher: bool = False) -> EditionRequirement | None:
    entry = _TABLE["features"].get(feature)
    if entry is None:
        return None
    return EditionRequirement(feature, entry["min"], entry["plural"], or_higher)


def _looks_html(body: str) -> bool:
    return re.match(r"\s*(<!doctype html|<html)", body[:200], re.IGNORECASE) is not None


def error_code_of(body: str) -> str | None:
    """The stable error code of a platform error body: `error_code`, `code` or `error.code`."""
    try:
        parsed = json.loads(body)
    except (ValueError, TypeError):
        return None
    if not isinstance(parsed, dict):
        return None
    nested = parsed.get("error")
    for value in (
        parsed.get("error_code"),
        parsed.get("code"),
        nested.get("code") if isinstance(nested, dict) else None,
    ):
        if isinstance(value, str) and value:
            return value
    return None


def requirement_for_route(
    path: str, method: str | None = None, status: int = 404, body: str = ""
) -> EditionRequirement | None:
    """The edition a failed request needs, or None when the edition is not the explanation.

    `body` is read only for the error code and to tell a gateway page from a
    service answer: a proxy page counts only for services the lower editions do
    not deploy, and only as a 404, 502 or 503 (a 504 means the service is routed).
    """
    html = _looks_html(body)
    code = None if html else error_code_of(body)
    for pattern, entry in _ROUTES:
        if not pattern.search(path):
            continue
        methods = entry.get("methods")
        if methods and not (method and method.upper() in methods):
            continue
        if html:
            if not entry.get("undeployed") or status not in (404, 502, 503):
                continue
        else:
            if status not in entry.get("statuses", [404]):
                continue
            codes = entry.get("codes")
            if codes and code not in codes:
                continue
        return _requirement(entry["feature"])
    return None


def requirement_for_code(status: int, body: str) -> EditionRequirement | None:
    """The edition a platform refusal code names, when it arrived with its own status."""
    code = error_code_of(body) if not _looks_html(body) else None
    entry = _TABLE["codes"].get(code) if code else None
    if entry is None or entry["status"] != status:
        return None
    return _requirement(entry["feature"], bool(entry.get("orHigher")))


def requirement_for_tool(tool: str) -> EditionRequirement | None:
    """The edition an MCP tool needs, or None for tools every edition registers."""
    feature = _TABLE["tools"].get(tool)
    return _requirement(feature) if feature else None


def professional_feature(path: str, method: str | None = None) -> str | None:
    """The feature a request path belongs to when it is not part of Community, else None."""
    need = requirement_for_route(path, method)
    return need.feature if need else None


def professional_tool_feature(tool: str) -> str | None:
    """The feature an MCP tool belongs to when it is not part of Community, else None."""
    need = requirement_for_tool(tool)
    return need.feature if need else None
