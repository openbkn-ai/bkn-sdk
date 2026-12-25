# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Freeze the context-loader OpenAPI as the contract this SDK generates from.

    python scripts/capture_kn_contract.py \\
        ../../bkn-foundry/docs/api/context-loader ../../openbkn-ee/docs/api/context-loader

Name both directories, foundry first. Foundry documents the core routes; the
Enterprise repository documents the routes it adds (actions, metrics, skills,
tools) and its own copy of the core ones, which adds response blocks and scope
flags but can trail foundry. A route found in both is therefore merged: prose
from the first directory, fields from all of them. One directory alone leaves
routes out, so the capture refuses to drop a route the frozen contract has.

`--check` writes nothing and exits 1 when the frozen contract is out of date.

The specs live in other repositories and are YAML; a runtime that parsed them
would need a YAML dependency and those checkouts. So they are
normalised once, here, into `contracts/kn-rest.json` — flat, resolved, and
committed — and the generator is a pure function of that file.

Only what generation needs is kept: which routes exist, what each takes in the
query string versus the body, which arguments are required, and the prose that
becomes a docstring. Schemas are resolved one level: a `$ref` to
`components/schemas` is replaced by that schema's own properties, which is as
deep as a signature goes.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import yaml

#: The lifecycle context is attached by the runtime, never by a caller, so it
#: must not become a parameter of a generated function.
MANAGED = "bkn_context"

#: `kn_search` is documented in the spec itself as a compatibility shell for
#: callers that already exist ("兼容壳" / "仅存量调用方"). Generating it would hand new code a
#: front door onto a route the platform is retiring, so it stays reachable
#: through `call` and out of the generated surface.
RETIRED = {"kn_search"}

#: Measured behaviour a caller cannot learn from the spec. Kept short and rare:
#: most surprises belong in the capture itself, not in prose beside it.
NOTES: dict[str, str] = {
    "get_kn_detail": (
        "专业版及以上还返回 `action_types`、`action_type_count`（行动类，随 `detail_level` 裁剪）"
        "和 `mounted_capabilities`（已挂载能力的计数）。"
    ),
    "get_object_types": "专业版及以上每个对象类还带 `related_metrics`（可用的指标）。",
    "search_schema": (
        "专业版及以上还召回行动类和指标类：`search_scope` 接受 `include_action_types`、"
        "`include_metric_types`，返回带 `action_types`、`metric_types`。"
    ),
}


def resolve(schema: Any, spec: dict[str, Any], section: str = "schemas") -> dict[str, Any]:
    """A node with its top-level `$ref` followed, or itself if there is none.

    Parameters are `$ref`-ed as often as schemas are — `ResponseFormat` is shared
    by half these routes — and a capture that follows only schema refs silently
    drops those arguments from the generated signature. That is invisible until
    a caller passes one and Python refuses the keyword.
    """
    if not isinstance(schema, dict):
        return {}
    reference = schema.get("$ref")
    if isinstance(reference, str) and reference.startswith(f"#/components/{section}/"):
        name = reference.rsplit("/", 1)[-1]
        return dict(((spec.get("components") or {}).get(section) or {}).get(name) or {})
    return dict(schema)


def _describe(name: str, schema: Any, spec: dict[str, Any]) -> str:
    """One field of a list's element, and — one level down — of *its* elements.

    `relation_type_paths[].relation_types[]` is where the shape that matters
    lives: a `TypeEdge`, not a string. One level is enough to say that and
    shallow enough to stay readable.
    """
    schema = resolve(schema if isinstance(schema, dict) else {}, spec)
    if schema.get("type") != "array":
        return name
    nested = resolve(schema.get("items") or {}, spec)
    inner = sorted((nested.get("properties") or {}).keys())
    return f"{name}{{{', '.join(inner)}}}" if inner else name


def field(
    name: str, schema: dict[str, Any], required: bool, spec: dict[str, Any]
) -> dict[str, Any]:
    """One argument, as the generator needs to see it.

    An array's `items` matter as much as the array itself. `relation_type_paths`
    is a list of `TypeEdge`, and a capture keeping only "array" leaves the caller
    to guess: a list of strings type-checks, reaches the platform, and comes back
    as `cannot unmarshal string into Go struct field ... TypeEdge`. Only the
    item's field names are kept — that is what a docstring can carry.
    """
    item = resolve(schema.get("items") or {}, spec) if schema.get("type") == "array" else {}
    item_fields = [_describe(n, s, spec) for n, s in sorted((item.get("properties") or {}).items())]
    # An object's keys, for the same reason: `dict[str, Any]` does not say what
    # `search_scope` accepts.
    fields = sorted((schema.get("properties") or {}).keys())
    return {
        "name": name,
        "type": schema.get("type", "any"),
        **({"item_fields": item_fields} if item_fields else {}),
        **({"fields": fields} if fields else {}),
        "required": required,
        "description": " ".join(str(schema.get("description", "")).split()),
        **({"enum": schema["enum"]} if isinstance(schema.get("enum"), list) else {}),
    }


def operation(path: str, method: str, op: dict[str, Any], spec: dict[str, Any]) -> dict[str, Any]:
    parameters = [resolve(p, spec, "parameters") for p in (op.get("parameters") or [])]
    query = [
        field(
            parameter["name"],
            resolve(parameter.get("schema") or {}, spec),
            bool(parameter.get("required")),
            spec,
        )
        for parameter in parameters
        if parameter.get("in") == "query" and parameter.get("name")
    ]

    content = ((op.get("requestBody") or {}).get("content") or {}).get("application/json") or {}
    body_schema = resolve(content.get("schema") or {}, spec)
    required = set(body_schema.get("required") or [])
    body = [
        field(name, resolve(schema, spec), name in required, spec)
        for name, schema in (body_schema.get("properties") or {}).items()
        if name != MANAGED
    ]

    answers = ((op.get("responses") or {}).get("200") or {}).get("content") or {}
    response = resolve((answers.get("application/json") or {}).get("schema") or {}, spec)

    operation_id = path.rsplit("/", 1)[-1]
    return {
        "path": path,
        "method": method.upper(),
        "operation": operation_id,
        **({"note": NOTES[operation_id]} if operation_id in NOTES else {}),
        "summary": " ".join(str(op.get("summary", "")).split()),
        # Whole, not clipped: the generated docstring is the only documentation a
        # caller of the named function sees, and a fixed cut ended mid-word —
        # `run_cypher`'s stopped at "ORDER BY / SKI", before the constructs it
        # refuses. The longest description is about 1300 characters.
        "description": " ".join(str(op.get("description", "")).split()),
        "query": query,
        "body": body,
        # Every route on this surface refuses a context-free call — measured on
        # both deploys, including three whose request schema does not declare
        # `bkn_context` at all. So the turn is always attached, and the spec is
        # only asked *where* it goes, not whether it is needed.
        "declares_context": MANAGED in (body_schema.get("properties") or {}),
        "returns": sorted((response.get("properties") or {}).keys()),
    }


def _union(first: list[Any], second: list[Any]) -> list[Any]:
    return first + [value for value in second if value not in first]


def merge(first: dict[str, Any], second: dict[str, Any]) -> dict[str, Any]:
    """One route documented twice: the first spec's prose, both specs' fields.

    A type or a requirement the two disagree on has no right answer here, so it
    stops the capture instead of letting the directory order decide.
    """
    merged = {**first, "returns": sorted({*first["returns"], *second["returns"]})}
    merged["declares_context"] = first["declares_context"] or second["declares_context"]
    for part in ("query", "body"):
        known = {f["name"]: dict(f) for f in first[part]}
        for other in second[part]:
            mine = known.setdefault(other["name"], dict(other))
            for key in ("type", "required"):
                if mine[key] != other[key]:
                    raise SystemExit(
                        f"{first['operation']}.{other['name']}: the specs disagree on {key}: "
                        f"{mine[key]!r} and {other[key]!r}"
                    )
            for key in ("item_fields", "fields", "enum"):
                if key in mine or key in other:
                    mine[key] = _union(mine.get(key, []), other.get(key, []))
        merged[part] = list(known.values())
    return merged


def capture(*directories: Path) -> dict[str, Any]:
    operations: dict[str, dict[str, Any]] = {}
    for directory in directories:
        found = _capture_directory(directory)
        if not found:
            raise SystemExit(f"no /kn/ routes under {directory}")
        for entry in found:
            known = operations.get(entry["path"])
            operations[entry["path"]] = merge(known, entry) if known else entry
    return {"operations": sorted(operations.values(), key=lambda entry: entry["operation"])}


def _capture_directory(directory: Path) -> list[dict[str, Any]]:
    operations: list[dict[str, Any]] = []
    for source in sorted(directory.glob("*.yaml")):
        spec = yaml.safe_load(source.read_text(encoding="utf-8"))
        base = ((spec.get("servers") or [{}])[0]).get("url", "")
        for path, methods in (spec.get("paths") or {}).items():
            if not path.startswith("/kn/"):
                continue  # `/mcp` is the JSON-RPC transport, not a capability route
            if path.rsplit("/", 1)[-1] in RETIRED:
                continue
            for method, op in methods.items():
                if method not in ("get", "post", "put", "delete"):
                    continue
                entry = operation(f"{base}{path}", method, op, spec)
                entry["source"] = source.name
                operations.append(entry)
    return operations


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Freeze the context-loader OpenAPI.")
    parser.add_argument("directories", nargs="+", type=Path, help="spec directories, foundry first")
    parser.add_argument("--check", action="store_true", help="compare only; exit 1 when stale")
    options = parser.parse_args(argv[1:])

    contract = capture(*options.directories)
    text = json.dumps(contract, ensure_ascii=False, indent=2) + "\n"
    out = Path(__file__).parent.parent / "contracts" / "kn-rest.json"
    frozen = out.read_text(encoding="utf-8") if out.exists() else ""

    dropped = {op["path"] for op in json.loads(frozen)["operations"]} if frozen else set()
    dropped -= {op["path"] for op in contract["operations"]}
    if dropped:
        # A route the platform retired is removed from the contract by hand.
        print(f"these directories no longer document: {sorted(dropped)}", file=sys.stderr)
        return 1
    if options.check:
        if text != frozen:
            print(f"{out} is out of date; run this again without --check", file=sys.stderr)
            return 1
        print(f"{len(contract['operations'])} routes, up to date")
        return 0

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(f"{len(contract['operations'])} routes -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
