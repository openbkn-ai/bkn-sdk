# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Read Enterprise construction projects with the authenticated OSDK context."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

from .config import Context, resolve_context
from .errors import BknError, InputError
from .http import QueryValue, request

_BASE = "/api/bkn-project/v1/construction"


def _segment(value: str | int) -> str:
    text = str(value)
    if not text.strip() or text in (".", ".."):
        raise InputError("A valid identifier is required.")
    return quote(text, safe="")


def _read(
    context: Context, path: str, query: dict[str, QueryValue] | None = None
) -> dict[str, Any]:
    body = request(context, _BASE + path, query=query)
    if not isinstance(body, dict):
        raise BknError("Expected a project response object.")
    return body


@dataclass(frozen=True)
class ConstructionProject:
    """Read an existing project and inspect its candidate and published state."""

    context: Context
    id: str

    def _path(self, suffix: str) -> str:
        return f"/projects/{_segment(self.id)}{suffix}"

    def _read(self, suffix: str, **query: QueryValue) -> dict[str, Any]:
        return _read(self.context, self._path(suffix), query)

    def get(self) -> dict[str, Any]:
        return self._read("")

    def export_package(self) -> dict[str, Any]:
        """Read the portable project configuration package."""
        return self._read("/export")

    def workflow(self) -> dict[str, Any]:
        """Return the workflow envelope, with a null workflow before the first run."""
        return self._read("/workflow")

    def workflows(self, *, offset: int | None = None) -> dict[str, Any]:
        return self._read("/workflows", offset=offset)

    def tasks(
        self,
        *,
        cursor: str | None = None,
        limit: int | None = None,
        operation: str | None = None,
        status: str | None = None,
        round: int | None = None,
        keyword: str | None = None,
        has_problems: bool | None = None,
    ) -> dict[str, Any]:
        return self._read(
            "/tasks",
            cursor=cursor,
            limit=limit,
            operation=operation,
            status=status,
            round=round,
            keyword=keyword,
            has_problems=has_problems,
        )

    def task_progress(self) -> dict[str, Any]:
        return self._read("/tasks/progress")

    def task(self, task_id: str) -> dict[str, Any]:
        return self._read(f"/tasks/{_segment(task_id)}")

    def task_items(
        self, task_id: str, *, offset: int | None = None, limit: int | None = None
    ) -> dict[str, Any]:
        return self._read(f"/tasks/{_segment(task_id)}/items", offset=offset, limit=limit)

    def task_issues(self, task_id: str) -> dict[str, Any]:
        return self._read(f"/tasks/{_segment(task_id)}/issues")

    def issue(self, issue_id: str) -> dict[str, Any]:
        return self._read(f"/issues/{_segment(issue_id)}")

    def issue_actions(
        self, issue_id: str, *, offset: int | None = None, limit: int | None = None
    ) -> dict[str, Any]:
        return self._read(f"/issues/{_segment(issue_id)}/actions", offset=offset, limit=limit)

    def semantic_understanding(self) -> dict[str, Any]:
        return self._read("/semantic-understanding")

    def concepts(self, *, base_id: int | None = None, file_id: int | None = None) -> dict[str, Any]:
        if (base_id is None) != (file_id is None):
            raise InputError("Supply base_id and file_id together, or omit both.")
        return self._read("/concepts", base_id=base_id, file_id=file_id)

    def source_changes(self) -> dict[str, Any]:
        return self._read("/source-changes")

    def file_version_changes(self) -> dict[str, Any]:
        return self._read("/file-version-changes")

    def list_file_concepts(self) -> list[dict[str, Any]] | None:
        body = request(self.context, _BASE + self._path("/file-concepts"))
        if body is None:
            return None
        if not isinstance(body, list) or any(not isinstance(row, dict) for row in body):
            raise BknError("Expected a list of file concept summaries.")
        return body

    def file_concepts(self, base_id: int, file_id: int, version_id: str) -> dict[str, Any]:
        """Read extraction evidence for one pinned file version."""
        return self._read(
            f"/file-concepts/{_segment(base_id)}/{_segment(file_id)}/{_segment(version_id)}"
        )

    def preview_concept_reread(
        self,
        concepts: list[str] | None = None,
        *,
        instruction: str | None = None,
        full_text: bool | None = None,
    ) -> dict[str, Any]:
        """Show what reading rows of the concept table again reads. It starts nothing.

        Without concepts it describes the files that wait to be read again after
        the user's corrections.
        """
        given = {"concepts": concepts, "instruction": instruction, "full_text": full_text}
        body = request(
            self.context,
            _BASE + self._path("/concept-rereads/preview"),
            method="POST",
            body={name: value for name, value in given.items() if value is not None},
        )
        if not isinstance(body, dict):
            raise BknError("Expected a project response object.")
        return body

    def record_changes(self, type_id: str) -> dict[str, Any]:
        """Read what the last reading of an object type or a relation changed."""
        return self._read(f"/concept-rereads/{_segment(type_id)}")

    def records(
        self,
        object_id: str,
        *,
        q: str | None = None,
        edited: bool | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ) -> dict[str, Any]:
        """Read the records of an object type that files build, with the users' edits."""
        return self._read(
            f"/records/{_segment(object_id)}", q=q, edited=edited, offset=offset, limit=limit
        )

    def links(
        self,
        relation_id: str,
        *,
        q: str | None = None,
        edited: bool | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ) -> dict[str, Any]:
        """Read the links of a relation, with those that users added and deleted."""
        return self._read(
            f"/links/{_segment(relation_id)}", q=q, edited=edited, offset=offset, limit=limit
        )

    def draft(self) -> dict[str, Any]:
        return self._read("/draft")

    def running_model(self) -> dict[str, Any]:
        return self._read("/running-model")

    def published_model(self, version: int) -> dict[str, Any]:
        return self._read(f"/versions/{_segment(version)}/model")

    def sample(self, resource_id: str) -> dict[str, Any]:
        return self._read("/sample", resource_id=resource_id)

    def scenarios(self) -> dict[str, Any]:
        return self._read("/validation-scenarios")

    def delivery(self) -> dict[str, Any]:
        return self._read("/delivery")

    def rounds(self, *, offset: int | None = None) -> dict[str, Any]:
        return self._read("/rounds", offset=offset)

    def conversations(self, *, offset: int | None = None) -> dict[str, Any]:
        return self._read("/assistant/conversations", offset=offset)

    def conversation(self, conversation_id: str) -> dict[str, Any]:
        return self._read(f"/assistant/conversations/{_segment(conversation_id)}")

    def assistant_plan(self, plan_id: str) -> dict[str, Any]:
        return self._read(f"/assistant/plans/{_segment(plan_id)}")

    def assistant_vega_sources(
        self,
        kind: str,
        *,
        keyword: str | None = None,
        catalog_id: str | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        return self._read(
            "/assistant/vega-sources",
            kind=kind,
            keyword=keyword,
            catalog_id=catalog_id,
            limit=limit,
            cursor=cursor,
        )

    def knowledge_bases(
        self,
        *,
        knowledge_base_id: str | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        return self._read(
            "/kb/knowledge-bases", knowledge_base_id=knowledge_base_id, limit=limit, cursor=cursor
        )

    def knowledge_catalogs(
        self, knowledge_base_id: str, *, limit: int | None = None, cursor: str | None = None
    ) -> dict[str, Any]:
        return self._read(
            "/kb/catalogs", knowledge_base_id=knowledge_base_id, limit=limit, cursor=cursor
        )

    def knowledge_files(self, knowledge_base_id: str, **filters: QueryValue) -> dict[str, Any]:
        return self._read("/kb/files", knowledge_base_id=knowledge_base_id, **filters)

    def knowledge_summary(self, knowledge_base_id: str, **filters: QueryValue) -> dict[str, Any]:
        return self._read("/kb/summary", knowledge_base_id=knowledge_base_id, **filters)


@dataclass(frozen=True)
class ConstructionProjects:
    """The construction projects visible to the authenticated account."""

    context: Context

    def list(
        self,
        *,
        keyword: str | None = None,
        status: str | None = None,
        limit: int | None = None,
        offset: int | None = None,
    ) -> dict[str, Any]:
        return _read(
            self.context,
            "/projects",
            {
                "keyword": keyword,
                "status": status,
                "limit": limit,
                "offset": offset,
            },
        )

    def for_project(self, project_id: str) -> ConstructionProject:
        return ConstructionProject(self.context, project_id)

    def target(self, network_id: str) -> dict[str, Any]:
        """Read the current baseline and project binding of an existing network."""
        return _read(self.context, f"/targets/{_segment(network_id)}")


def projects(*, context: Context | None = None) -> ConstructionProjects:
    """Create a reader for the Professional-and-above project construction API."""
    return ConstructionProjects(context if context is not None else resolve_context())
