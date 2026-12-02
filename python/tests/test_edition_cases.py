# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""The edition cases the TypeScript SDK runs too (`test/unit/edition-routes.test.ts`).

Both SDKs read one table, `bkn_osdk/edition_routes.json`, and are checked against
one set of cases, `edition_cases.json`, down to the message wording.
"""

from __future__ import annotations

import json
from importlib import resources
from pathlib import Path
from typing import Any

import httpx
import pytest

import bkn_osdk
from bkn_osdk import Context, HttpError
from bkn_osdk import http as http_module
from bkn_osdk.edition import (
    EditionRequirement,
    edition_message,
    professional_feature,
    requirement_for_route,
)

CASES: list[dict[str, Any]] = json.loads(
    (Path(__file__).parent / "edition_cases.json").read_text(encoding="utf-8")
)
CAPABILITIES = "/api/safe/v1/capabilities"


def serve(monkeypatch: pytest.MonkeyPatch, case: dict[str, Any]) -> list[httpx.Request]:
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        if request.url.path == CAPABILITIES:
            if case["edition"] is None:
                return httpx.Response(404, text="no")
            return httpx.Response(200, json={"edition": case["edition"]})
        if request.url.path != case["path"]:
            return httpx.Response(404, json={})
        return httpx.Response(case["status"], text=case["body"])

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
    return sent


@pytest.fixture(autouse=True)
def fresh() -> None:
    http_module._editions.clear()


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_shared_edition_case(monkeypatch: pytest.MonkeyPatch, case: dict[str, Any]) -> None:
    serve(monkeypatch, case)
    ctx = Context(base_url="https://platform.example", token="t-1")
    with pytest.raises(HttpError) as caught:
        http_module.request(ctx, case["path"], method=case["method"], body={})
    error = caught.value
    # The status the platform answered with always survives.
    assert error.status == case["status"]
    expect = case["expect"]
    if expect is None:
        assert not isinstance(error, bkn_osdk.EditionRequired)
        return
    assert isinstance(error, bkn_osdk.EditionRequired)
    assert error.feature == expect["feature"]
    assert error.required == expect["required"]
    assert error.current == expect["current"]
    assert str(error) == expect["message"]
    assert error.body == case["body"]


def test_old_names_are_the_same_classes() -> None:
    assert bkn_osdk.ProfessionalEditionRequired is bkn_osdk.EditionRequired
    assert bkn_osdk.ProfessionalToolRequired is bkn_osdk.EditionToolRequired


def test_the_table_ships_inside_the_package() -> None:
    table = resources.files("bkn_osdk").joinpath("edition_routes.json")
    assert json.loads(table.read_text(encoding="utf-8"))["routes"]


def test_singular_features_stay_grammatical() -> None:
    need = EditionRequirement("Eval", "professional", plural=False)
    assert edition_message(need, "community") == (
        "Eval requires the Professional edition; this platform is Community."
    )


def test_method_specific_routes_need_the_method() -> None:
    assert professional_feature("/api/safe/v1/admin/roles") is None
    assert professional_feature("/api/safe/v1/admin/roles", "POST") == "Custom role management"
    assert requirement_for_route("/api/safe/v1/admin/roles", "GET") is None


def test_html_gateway_504_is_never_an_edition() -> None:
    html = "<html><body>gateway timeout</body></html>"
    assert requirement_for_route("/api/kb/v1/knowledge_base/datasets", "GET", 504, html) is None
    assert requirement_for_route("/api/kb/v1/knowledge_base/datasets", "GET", 503, html) is not None
