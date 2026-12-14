# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

from __future__ import annotations

import httpx
import pytest

from bkn_osdk import Context, InputError, projects
from bkn_osdk import http as http_module

BASE = "/api/bkn-project/v1/construction"
CONTEXT = Context(base_url="https://project.example", token="test-token")


def test_project_reads_use_the_construction_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[httpx.Request] = []

    def handle(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        if req.url.path.endswith("/file-concepts"):
            return httpx.Response(200, json=[{"file_id": 9007199254740993}])
        return httpx.Response(200, json={"draft_revision": 9007199254740993})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
        catalog = projects(context=CONTEXT)
        catalog.list(keyword="sales", limit=15, offset=0)
        catalog.target("network-1")
        selected = catalog.for_project("project-1")
        assert selected.get()["draft_revision"] == 9007199254740993
        selected.draft()
        selected.file_concepts(3, 9007199254740993, "41")
        assert selected.list_file_concepts() == [{"file_id": 9007199254740993}]
        selected.knowledge_files("base-1", mime_type=["application/pdf", "text/plain"])
        selected.delivery()
        selected.rounds(offset=20)
        selected.conversation("run?draft")
        assert all(req.method == "GET" for req in seen)
        assert all(req.headers["authorization"] == "Bearer test-token" for req in seen)
        assert [req.url.path for req in seen] == [
            f"{BASE}/projects",
            f"{BASE}/targets/network-1",
            f"{BASE}/projects/project-1",
            f"{BASE}/projects/project-1/draft",
            f"{BASE}/projects/project-1/file-concepts/3/9007199254740993/41",
            f"{BASE}/projects/project-1/file-concepts",
            f"{BASE}/projects/project-1/kb/files",
            f"{BASE}/projects/project-1/delivery",
            f"{BASE}/projects/project-1/rounds",
            f"{BASE}/projects/project-1/assistant/conversations/run?draft",
        ]
        assert dict(seen[0].url.params) == {"keyword": "sales", "limit": "15", "offset": "0"}
        assert seen[6].url.params["knowledge_base_id"] == "base-1"
        assert seen[6].url.params.get_list("mime_type") == ["application/pdf", "text/plain"]
        assert seen[-1].url.raw_path.endswith(b"run%3Fdraft")
        with pytest.raises(InputError):
            catalog.for_project("..").get()
        assert len(seen) == 10
