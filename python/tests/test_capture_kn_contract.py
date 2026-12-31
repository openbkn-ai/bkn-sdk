# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Capturing the contract: what happens when two directories document one route."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
import yaml

SCRIPT = Path(__file__).parent.parent / "scripts" / "capture_kn_contract.py"


@pytest.fixture(scope="module")
def script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("capture_kn_contract", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_spec(
    directory: Path,
    routes: dict[str, dict[str, Any]],
    description: str,
    required: tuple[str, ...] = (),
    returns: tuple[str, ...] = (),
) -> Path:
    directory.mkdir()
    schema = {"type": "object", "required": list(required)}
    operations = {
        f"/kn/{name}": {
            "post": {
                "description": description,
                "requestBody": {
                    "content": {"application/json": {"schema": {**schema, "properties": body}}}
                },
                "responses": {
                    "200": {
                        "content": {
                            "application/json": {
                                "schema": {"properties": {name: {} for name in returns}}
                            }
                        }
                    }
                },
            }
        }
        for name, body in routes.items()
    }
    document = {"servers": [{"url": "/api/x/v1"}], "paths": operations}
    (directory / "spec.yaml").write_text(yaml.safe_dump(document), encoding="utf-8")
    return directory


def test_a_route_in_both_directories_keeps_the_fields_of_each(
    script: ModuleType, tmp_path: Path
) -> None:
    def scope(*flags: str) -> dict[str, Any]:
        return {"type": "object", "properties": {flag: {"type": "boolean"} for flag in flags}}

    long_prose = "word " * 200
    core = write_spec(
        tmp_path / "core",
        {
            "look": {
                "scope": scope("objects"),
                "level": {"type": "string", "enum": ["a", "new"]},
                "fresh": {"type": "string", "description": long_prose},
            }
        },
        "current",
        returns=("objects",),
    )
    extra = write_spec(
        tmp_path / "extra",
        {
            "look": {
                "scope": scope("objects", "actions"),
                "level": {"type": "string", "enum": ["a"]},
            },
            "act": {},
        },
        "older",
        returns=("actions",),
    )

    act, look = script.capture(core, extra)["operations"]

    assert act["operation"] == "act"
    assert look["description"] == "current"
    assert look["returns"] == ["actions", "objects"]
    body = {f["name"]: f for f in look["body"]}
    assert body["scope"]["fields"] == ["objects", "actions"]
    assert body["level"]["enum"] == ["a", "new"]
    assert body["fresh"]["description"] == long_prose.strip()


def test_specs_that_disagree_on_a_requirement_stop_the_capture(
    script: ModuleType, tmp_path: Path
) -> None:
    body = {"look": {"query": {"type": "string"}}}
    core = write_spec(tmp_path / "core", body, "current")
    extra = write_spec(tmp_path / "extra", body, "older", required=("query",))

    with pytest.raises(SystemExit, match=r"look\.query: the specs disagree on required"):
        script.capture(core, extra)


def test_a_directory_that_would_drop_routes_does_not_overwrite_the_contract(
    script: ModuleType, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Naming foundry's directory alone is the mistake this stops: the actions,
    metrics, skills and tools are documented elsewhere."""
    frozen = SCRIPT.parent.parent / "contracts" / "kn-rest.json"
    before = frozen.read_bytes()
    core = write_spec(tmp_path / "core", {"look": {}}, "current")

    assert script.main(["capture", str(core)]) == 1
    assert "execute_action" in capsys.readouterr().err
    assert frozen.read_bytes() == before
