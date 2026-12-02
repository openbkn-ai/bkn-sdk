# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""A Community platform has no metric catalogue; generation must not depend on one."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from bkn_osdk import Context, HttpError
from bkn_osdk import http as http_module
from bkn_osdk.schema import fetch_schema

CAPABILITIES = "/api/safe/v1/capabilities"
DETAIL = {
    "id": "item",
    "data_properties": [{"name": "code", "type": "string"}],
    "primary_keys": ["code"],
    "display_key": "code",
}


def serve(monkeypatch: pytest.MonkeyPatch, edition: str | None) -> list[str]:
    """A platform whose bkn-backend never mounts the object-metric routes."""
    seen: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        seen.append(path)
        if path == CAPABILITIES:
            if edition is None:
                return httpx.Response(503, json={"error": "account unavailable"})
            return httpx.Response(200, json={"edition": edition})
        if path.endswith("/object-metrics"):
            # gin's own answer for a route nothing registered.
            return httpx.Response(404, text="404 page not found")
        if path.endswith("/object-types/item"):
            return httpx.Response(200, json=DETAIL)
        if path.endswith("/object-types"):
            return httpx.Response(200, json={"entries": [{"id": "item"}]})
        if path.endswith("/relation-types"):
            return httpx.Response(200, json={"entries": []})
        body: Any = {"id": "kn"}
        return httpx.Response(200, json=body)

    client = httpx.Client(transport=httpx.MockTransport(handle))
    monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
    return seen


def ctx() -> Context:
    return Context(base_url="https://platform.example", token="t-1")


def test_a_community_network_is_read_without_metrics(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = serve(monkeypatch, "community")

    schema = fetch_schema(ctx(), "kn")

    assert [ot.bkn_id for ot in schema.object_types] == ["item"]
    assert schema.metrics == ()
    assert CAPABILITIES in seen


@pytest.mark.parametrize("edition", ["professional", None])
def test_a_missing_catalogue_elsewhere_still_fails_the_read(
    monkeypatch: pytest.MonkeyPatch, edition: str | None
) -> None:
    """Only a platform that says it is Community may drop the metrics."""
    serve(monkeypatch, edition)

    with pytest.raises(HttpError) as raised:
        fetch_schema(ctx(), "kn")
    assert raised.value.status == 404
