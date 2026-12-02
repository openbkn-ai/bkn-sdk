# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Which routes and tools belong to the Professional edition.

Mirrors `src/api/edition.ts`. From 0.2.2 Execution Factory, action types and the
Dynamic Model (event classes, object metrics, capability mounts, drafts and
versions) are part of the Professional edition: a Community platform has no such
routes (a bare 404) and Context Loader does not register their MCP tools. The
platform's edition is read in `http.py` from `GET /api/safe/v1/capabilities`.
"""

from __future__ import annotations

import re

__all__ = ["professional_feature", "professional_tool_feature"]

_KN = r"^/api/(?:bkn-backend|ontology-query)/v1/knowledge-networks/[^/]+"
_MIRROR = r"^/api/agent-retrieval/v1/kn"

_ROUTES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(pattern), name)
    for pattern, name in [
        (r"^/api/agent-operator-integration/v1/skills(/|$)", "Skills"),
        (r"^/api/agent-operator-integration/v1/mcp(/|$)", "MCP Servers"),
        (r"^/api/agent-operator-integration/v1/function(/|$)", "Functions"),
        (r"^/api/agent-operator-integration/v1/tool-box(/|$)", "Toolboxes and tools"),
        (r"^/api/agent-operator-integration/v1/impex(/|$)", "Toolbox import/export"),
        (r"^/api/agent-operator-integration/", "Execution Factory"),
        (
            _MIRROR + r"/(?:get_action_info|execute_action)(/|$)",
            "Action types",
        ),
        (
            _MIRROR + r"/(?:get_action_execution|list_action_executions)(/|$)",
            "Action types",
        ),
        (_MIRROR + r"/(?:query_metric|drill_through_metric)(/|$)", "Object metrics"),
        (
            _MIRROR + r"/(?:list_skills|get_skill_content|read_skill_file|execute_skill)(/|$)",
            "Skills",
        ),
        (
            _MIRROR + r"/(?:search_capabilities|execute_tool|run_code|run_shell)(/|$)",
            "Capability mounts",
        ),
        (r"^/api/(?:bkn-backend|ontology-query)/v1/object-metrics(/|$)", "Object metrics"),
        (_KN + r"/object-metrics(/|$)", "Object metrics"),
        (_KN + r"/action-types(/|$)", "Action types"),
        (_KN + r"/action-schedules(/|$)", "Action schedules"),
        (_KN + r"/action-(?:executions|logs)(/|$)", "Action executions"),
        (_KN + r"/capabilities(/|$)", "Capability mounts"),
        (_KN + r"/(?:event-(?:types|classes|stats)|events|rule-checks)(/|$)", "Event classes"),
        (_KN + r"/(?:drafts?|versions|versioning)(/|$)", "Drafts and versions"),
    ]
]

_TOOLS = {
    "get_action_info": "Action types",
    "execute_action": "Action types",
    "get_action_execution": "Action types",
    "list_action_executions": "Action types",
    "query_metric": "Object metrics",
    "drill_through_metric": "Object metrics",
    "list_skills": "Skills",
    "get_skill_content": "Skills",
    "read_skill_file": "Skills",
    "execute_skill": "Skills",
    "search_capabilities": "Capability mounts",
    "execute_tool": "Capability mounts",
    "run_code": "Capability mounts",
    "run_shell": "Capability mounts",
}

#: How a Context Loader answers a tool it does not register.
TOOL_MISSING = re.compile(
    r"not found|unknown tool|no such tool|unsupported tool|not registered", re.IGNORECASE
)


def professional_feature(path: str) -> str | None:
    """The Professional feature a request path belongs to, or None for Community routes."""
    for pattern, name in _ROUTES:
        if pattern.search(path):
            return name
    return None


def professional_tool_feature(tool: str) -> str | None:
    """The Professional feature an MCP tool belongs to, or None for Community tools."""
    return _TOOLS.get(tool)
