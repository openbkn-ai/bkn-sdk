# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""The generated capability layer: what the emitter promises, and what it sends.

`bkn_osdk/kn.py` is generated from `contracts/kn-rest.json` and committed, so
the first test here is the one that matters most: regenerating produces the file
in the tree. The rest pin the decisions the emitter makes on the caller's
behalf — the query/body split, the turn, the arguments it refuses to invent.
"""

from __future__ import annotations

import inspect
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest

from bkn_osdk import Context, kn
from bkn_osdk import http as http_module
from bkn_osdk import lifecycle as lifecycle_module
from bkn_osdk import mcp as mcp_module
from bkn_osdk.codegen.kn_rest import generate_kn_module

ROOT = Path(__file__).parent.parent
CONTRACT = json.loads((ROOT / "contracts" / "kn-rest.json").read_text(encoding="utf-8"))
OPERATIONS: list[dict[str, Any]] = CONTRACT["operations"]
KN = "ecommerce_ops_bkn_public"
PLATFORM = "https://platform.example"
CONTEXT = Context(base_url=PLATFORM, token="t-1")


def operation(name: str) -> dict[str, Any]:
    return next(op for op in OPERATIONS if op["operation"] == name)


# ---- the generated file is the contract's own output -------------------------


def test_regenerating_reproduces_the_committed_module() -> None:
    """Editing `kn.py` by hand, or letting the contract drift from it, is the
    failure this catches — both would be invisible until a call went wrong."""
    assert generate_kn_module(CONTRACT) == (ROOT / "bkn_osdk" / "kn.py").read_text(encoding="utf-8")


@pytest.mark.parametrize("name", ["query_object_instance", "explore_subgraph"])
def test_query_contract_exposes_sorting_metadata(name: str) -> None:
    assert {"is_sorted", "warnings"} <= set(operation(name)["returns"])


def test_every_route_in_the_contract_is_exported() -> None:
    expected = {op["operation"].replace("-", "_") for op in OPERATIONS}

    assert set(kn.__all__) == expected


def test_a_route_id_that_is_not_an_identifier_still_gets_a_function() -> None:
    """`logic-property-resolver` is a path segment; the function needs a name."""
    assert callable(kn.logic_property_resolver)


def test_the_compatibility_shell_is_not_generated() -> None:
    """The spec calls `kn_search` a shell for existing callers. Generating it
    would hand new code a front door onto a route being retired."""
    assert not hasattr(kn, "kn_search")
    assert all(op["operation"] != "kn_search" for op in OPERATIONS)


# ---- what the emitter decides for the caller ---------------------------------


def test_the_lifecycle_context_is_never_a_parameter() -> None:
    """A caller building a `bkn_context` by hand is a caller who can get it
    wrong; the runtime attaches it from the turn in scope."""
    for name in kn.__all__:
        parameters = inspect.signature(getattr(kn, name)).parameters
        assert "bkn_context" not in parameters, name


def test_every_function_takes_the_network_first() -> None:
    """Even where the route does not send one: the turn belongs to a network."""
    for name in kn.__all__:
        first = next(iter(inspect.signature(getattr(kn, name)).parameters))
        assert first == "kn_id", name


def test_required_arguments_and_legacy_object_type_ids_are_positional() -> None:
    for listing in (kn.get_object_types, kn.get_relation_types):
        signature = inspect.signature(listing)
        kinds = {name: p.kind for name, p in signature.parameters.items()}

        # Index listing may omit ids, but older callers still pass them positionally.
        assert kinds["ids"] is inspect.Parameter.POSITIONAL_OR_KEYWORD, listing.__name__
        assert signature.parameters["ids"].default is None
        assert kinds["offset"] is inspect.Parameter.KEYWORD_ONLY
        assert kinds["limit"] is inspect.Parameter.KEYWORD_ONLY
        assert kinds["context"] is inspect.Parameter.KEYWORD_ONLY
    metric_kinds = {
        name: parameter.kind
        for name, parameter in inspect.signature(kn.query_metric).parameters.items()
    }
    assert metric_kinds["metric_id"] is inspect.Parameter.POSITIONAL_OR_KEYWORD
    assert metric_kinds["version"] is inspect.Parameter.POSITIONAL_OR_KEYWORD
    assert metric_kinds["branch"] is inspect.Parameter.KEYWORD_ONLY
    assert metric_kinds["query"] is inspect.Parameter.KEYWORD_ONLY


def test_an_argument_the_spec_does_not_publish_is_not_invented() -> None:
    """`query_instance_subgraph` takes `limit` as an MCP tool and does not
    declare it on this route. The wrapper follows the contract rather than
    guessing that the two surfaces match."""
    assert "limit" not in inspect.signature(kn.query_instance_subgraph).parameters


# ---- what goes on the wire ---------------------------------------------------


class Deploy:
    """Serves the capability surface, recording what each call carried."""

    def __init__(self) -> None:
        self.paths: list[str] = []
        self.queries: list[dict[str, str]] = []
        self.bodies: list[dict[str, Any]] = []
        self.responses: dict[str, dict[str, Any]] = {}

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/mcp/info"):
            return httpx.Response(
                200,
                json={
                    "tools": [{"name": "bkn_start_interaction"}, {"name": "bkn_finish_interaction"}]
                },
            )
        if path.endswith("/mcp"):
            body = json.loads(request.read())
            if body.get("method") != "tools/call":
                return httpx.Response(200, json={"result": {}}, headers={"mcp-session-id": "s"})
            payload = (
                {"conversation_id": "c1", "interaction_id": "i1"}
                if body["params"]["name"] == "bkn_start_interaction"
                else {"execution_status": "completed"}
            )
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "result": {"content": [{"type": "text", "text": json.dumps(payload)}]},
                },
            )
        self.paths.append(path)
        self.queries.append(dict(request.url.params))
        self.bodies.append(json.loads(request.read()))
        return httpx.Response(200, json=self.responses.get(path, {"datas": []}))


@pytest.fixture
def deploy(monkeypatch: pytest.MonkeyPatch) -> Iterator[Deploy]:
    mcp_module._reset_for_tests()
    lifecycle_module._reset_for_tests()
    stub = Deploy()
    client = httpx.Client(transport=httpx.MockTransport(stub.handle))
    monkeypatch.setattr(http_module, "_client", lambda _ctx: client)
    yield stub
    mcp_module._reset_for_tests()
    lifecycle_module._reset_for_tests()


def test_the_query_string_and_the_body_go_where_the_spec_says(deploy: Deploy) -> None:
    """Three of these routes split their arguments across both, and nothing at
    the call site says so — sending `kn_id` in the body answers `Public.NotFound`
    ("对象不存在"), which reads as a missing object type rather than a misplaced
    argument."""
    kn.query_object_instance(KN, "order", limit=2, response_format="json", context=CONTEXT)

    assert deploy.paths[0] == "/api/agent-retrieval/v1/kn/query_object_instance"
    assert deploy.queries[0] == {"kn_id": KN, "ot_id": "order", "response_format": "json"}
    assert deploy.bodies[0]["limit"] == 2
    assert "kn_id" not in deploy.bodies[0]


def test_object_instance_cursor_mode_is_sent_only_in_the_body(deploy: Deploy) -> None:
    kn.query_object_instance(KN, "order", context=CONTEXT)
    kn.query_object_instance(KN, "order", paging_mode="cursor", offset=20, limit=2, context=CONTEXT)
    kn.query_object_instance(
        KN,
        "order",
        paging_mode="cursor",
        cursor="opaque-next-page",
        offset=20,
        limit=2,
        context=CONTEXT,
    )

    first, start, continuation = deploy.bodies
    assert "paging_mode" not in first
    assert "cursor" not in first
    assert start["paging_mode"] == "cursor"
    assert start["offset"] == 20
    assert "cursor" not in start
    assert continuation == {**start, "cursor": "opaque-next-page"}
    for query in deploy.queries:
        assert set(query) == {"kn_id", "ot_id"}


def test_explore_subgraph_reads_independent_pages_by_start_offset(deploy: Deploy) -> None:
    kn.explore_subgraph(KN, "order", "forward", 2, limit=3, offset=12, context=CONTEXT)
    kn.explore_subgraph(KN, "order", "forward", 2, limit=3, offset=15, context=CONTEXT)

    first, second = deploy.bodies
    assert set(deploy.paths) == {"/api/agent-retrieval/v1/kn/explore_subgraph"}
    assert first["offset"] == 12
    assert first["limit"] == 3
    assert second == {**first, "offset": 15}
    assert {"cursor", "paging_mode", "search_after"}.isdisjoint(
        inspect.signature(kn.explore_subgraph).parameters
    )
    assert {"cursor", "search_after"}.isdisjoint(operation("explore_subgraph")["returns"])


def test_relation_subgraph_forwards_each_paths_start_offset(deploy: Deploy) -> None:
    source = {
        "id": "order",
        "limit": 2,
        "offset": 10,
        "sort": [{"field": "id", "direction": "asc"}],
    }
    target = {"id": "user", "limit": 3}
    relation_path = {
        "object_types": [source, target],
        "relation_types": [{"relation_type_id": "order_user"}],
    }
    next_page = {
        **relation_path,
        "object_types": [{**source, "offset": 12}, target],
    }
    second_path = {
        "object_types": [{**source, "id": "shipment", "offset": 20}, target],
        "relation_types": [{"relation_type_id": "shipment_user"}],
    }
    kn.query_instance_subgraph(KN, [relation_path, second_path], context=CONTEXT)
    kn.query_instance_subgraph(KN, [next_page, second_path], context=CONTEXT)

    assert [body["relation_type_paths"] for body in deploy.bodies] == [
        [relation_path, second_path],
        [next_page, second_path],
    ]
    assert "paging_mode" not in inspect.signature(kn.query_instance_subgraph).parameters


def test_subgraphs_keep_the_start_page_sorting_metadata(deploy: Deploy) -> None:
    sort = [{"field": "id", "direction": "asc"}]
    warnings = ["API Resource does not support sorting; sort was ignored"]
    unsorted = {"is_sorted": False, "warnings": warnings}
    deploy.responses["/api/agent-retrieval/v1/kn/explore_subgraph"] = unsorted
    deploy.responses["/api/agent-retrieval/v1/kn/query_instance_subgraph"] = {
        "entries": [{"is_sorted": True}, unsorted]
    }

    exploration = kn.explore_subgraph(KN, "shipment", "forward", 1, sort=sort, context=CONTEXT)
    result = kn.query_instance_subgraph(
        KN,
        [
            {
                "object_types": [{"id": object_type, "sort": sort}, {"id": "user"}],
                "relation_types": [{"relation_type_id": f"{object_type}_user"}],
            }
            for object_type in ("order", "shipment")
        ],
        context=CONTEXT,
    )

    assert exploration["is_sorted"] is False
    assert exploration["warnings"] == warnings
    sorted_entry, unsorted_entry = result["entries"]
    assert sorted_entry["is_sorted"] is True
    assert "warnings" not in sorted_entry
    assert unsorted_entry["is_sorted"] is False
    assert unsorted_entry["warnings"] == warnings


def test_a_call_carries_a_turn_without_being_asked(deploy: Deploy) -> None:
    kn.list_skills(KN, context=CONTEXT)

    assert deploy.bodies[0]["bkn_context"] == {"conversation_id": "c1", "interaction_id": "i1"}


def test_query_metric_forwards_branch_query_and_managed_context(deploy: Deploy) -> None:
    kn.query_metric(
        KN,
        "gmv",
        3,
        branch="release",
        query={"page_size": 10},
        context=CONTEXT,
    )

    assert deploy.paths[0] == "/api/agent-retrieval/v1/kn/query_metric"
    assert deploy.bodies[0] == {
        "kn_id": KN,
        "branch": "release",
        "metric_id": "gmv",
        "version": 3,
        "query": {"page_size": 10},
        "bkn_context": {"conversation_id": "c1", "interaction_id": "i1"},
    }


def test_metric_discovery_reads_the_requested_branch(deploy: Deploy) -> None:
    kn.get_kn_detail(KN, branch="release", context=CONTEXT)
    kn.get_object_types(KN, ["orders"], branch="release", context=CONTEXT)

    assert deploy.bodies[0]["branch"] == "release"
    assert deploy.bodies[1]["branch"] == "release"
    assert deploy.bodies[1]["ids"] == ["orders"]


def test_unset_optional_arguments_are_not_sent(deploy: Deploy) -> None:
    """`None` is absence here, not a value: sending `"limit": null` is a
    different request from sending no limit at all."""
    kn.list_skills(KN, context=CONTEXT)

    assert set(deploy.bodies[0]) == {"bkn_context"}


def test_object_type_ids_remain_positional_while_index_listing_can_omit_them(
    deploy: Deploy,
) -> None:
    kn.get_object_types(KN, ["order"], context=CONTEXT)
    kn.get_object_types(KN, ids=["shipment"], context=CONTEXT)
    kn.get_object_types(KN, offset=20, limit=10, context=CONTEXT)

    assert deploy.paths == ["/api/agent-retrieval/v1/kn/get_object_types"] * 3
    assert deploy.bodies[0]["ids"] == ["order"]
    assert "offset" not in deploy.bodies[0]
    assert "limit" not in deploy.bodies[0]
    assert deploy.bodies[1]["ids"] == ["shipment"]
    assert "ids" not in deploy.bodies[2]
    assert deploy.bodies[2]["offset"] == 20
    assert deploy.bodies[2]["limit"] == 10


def test_relation_type_ids_remain_positional_while_index_listing_can_omit_them(
    deploy: Deploy,
) -> None:
    kn.get_relation_types(KN, ["places"], context=CONTEXT)
    kn.get_relation_types(KN, ids=["ships"], context=CONTEXT)
    kn.get_relation_types(KN, object_type_ids=["order"], limit=10, context=CONTEXT)

    assert deploy.paths == ["/api/agent-retrieval/v1/kn/get_relation_types"] * 3
    assert deploy.bodies[0]["ids"] == ["places"]
    assert deploy.bodies[1]["ids"] == ["ships"]
    assert "ids" not in deploy.bodies[2]
    assert deploy.bodies[2]["object_type_ids"] == ["order"]
    assert deploy.bodies[2]["limit"] == 10


def test_arguments_that_became_optional_keep_their_position(deploy: Deploy) -> None:
    """`entry_shell` and the resolver's `query` were required in 0.3.0, so callers
    pass them by position. Turning them keyword-only would break those calls."""
    kn.execute_skill(KN, "skill-1", "python main.py", context=CONTEXT)
    kn.execute_skill(KN, "skill-1", entry_point="main.py", arguments=["--dry-run"], context=CONTEXT)
    kn.logic_property_resolver(KN, "order", "last month", [{"id": 1}], ["total"], context=CONTEXT)
    kn.logic_property_resolver(
        KN,
        "order",
        None,
        [{"id": 1}],
        ["total"],
        dynamic_params={"total": {"month": "2026-11"}},
        context=CONTEXT,
    )

    legacy, direct, asked, given = deploy.bodies
    assert legacy["entry_shell"] == "python main.py"
    assert "entry_shell" not in direct
    assert direct["entry_point"] == "main.py"
    assert direct["arguments"] == ["--dry-run"]
    assert asked["query"] == "last month"
    assert "query" not in given
    assert given["dynamic_params"] == {"total": {"month": "2026-11"}}


def test_cancel_action_execution_sends_its_reason(deploy: Deploy) -> None:
    kn.cancel_action_execution(KN, "execution-1", reason="wrong target", context=CONTEXT)

    assert deploy.paths[0] == "/api/agent-retrieval/v1/kn/cancel_action_execution"
    assert deploy.bodies[0]["execution_id"] == "execution-1"
    assert deploy.bodies[0]["reason"] == "wrong target"


def test_the_contract_carries_both_editions_of_a_shared_route() -> None:
    """Foundry documents `field_scope`, the Enterprise copy documents
    `action_types`. A capture of either directory alone loses one of them."""
    search = operation("search_schema")
    assert {"object_types", "relation_types", "action_types", "metric_types"} <= set(
        search["returns"]
    )
    assert "field_scope" in {f["name"] for f in search["body"]}
    scope = next(f for f in search["body"] if f["name"] == "search_scope")
    assert {"include_object_types", "include_action_types"} <= set(scope["fields"])


def test_action_execution_results_pagination_is_optional(deploy: Deploy) -> None:
    kn.get_action_execution(KN, "execution-1", context=CONTEXT)
    kn.get_action_execution(
        KN, "execution-1", results_limit=100, results_offset=200, context=CONTEXT
    )
    kn.get_action_execution(KN, "execution-1", results_offset=0, context=CONTEXT)

    assert deploy.paths == ["/api/agent-retrieval/v1/kn/get_action_execution"] * 3
    assert "results_limit" not in deploy.bodies[0]
    assert "results_offset" not in deploy.bodies[0]
    assert deploy.bodies[1]["results_limit"] == 100
    assert deploy.bodies[1]["results_offset"] == 200
    assert "results_limit" not in deploy.bodies[2]
    assert deploy.bodies[2]["results_offset"] == 0


def test_execute_action_names_its_target_by_operation(deploy: Deploy) -> None:
    """Since 0.2.2 an action no longer scans its condition for targets: a change
    names its instances, a create gives the new object, a relation gives one pair,
    and a tool gives none. The first two used to be unreachable from Python."""
    kn.execute_action(KN, "at_create", object_input={"name": "A"}, context=CONTEXT)
    kn.execute_action(
        KN,
        "at_link",
        relation_target={"source_identity": {"id": "po-1"}, "target_identity": {"id": "s-1"}},
        context=CONTEXT,
    )
    kn.execute_action(KN, "at_sync", dynamic_params={"full": False}, context=CONTEXT)

    create, link, tool = deploy.bodies
    assert create["object_input"] == {"name": "A"}
    assert "_instance_identities" not in create
    assert link["relation_target"]["target_identity"] == {"id": "s-1"}
    assert "_instance_identities" not in link and "object_input" not in link
    assert not {"_instance_identities", "object_input", "relation_target"} & set(tool)
    assert "按条件扫描" not in (kn.execute_action.__doc__ or "").replace("不按条件扫描", "")


def test_a_route_that_sends_the_network_still_sends_it(deploy: Deploy) -> None:
    """`kn_id` is the first argument everywhere, but only the routes that declare
    it put it on the wire."""
    kn.search_capabilities(KN, context=CONTEXT)
    kn.list_skills(KN, context=CONTEXT)

    assert deploy.bodies[0]["kn_id"] == KN
    assert "kn_id" not in deploy.bodies[1]  # list_skills does not declare it


def test_a_cypher_query_carries_its_statement_and_values_in_the_body(deploy: Deploy) -> None:
    """`run_cypher` names the network in the body, unlike `list_skills`: the statement
    is written in model names, so the network is the only thing that says which
    model it is compiled against. Parameters travel as they were given — a value
    past 2^53 keeps every digit — and an unset branch is not sent."""
    statement = "MATCH (o:order) WHERE o.id = $id RETURN o.no AS no"
    kn.run_cypher(
        KN,
        statement,
        parameters={"id": 9007199254740993},
        response_format="json",
        context=CONTEXT,
    )

    assert deploy.paths[0] == "/api/agent-retrieval/v1/kn/run_cypher"
    assert deploy.queries[0] == {"response_format": "json"}
    assert deploy.bodies[0]["kn_id"] == KN
    assert deploy.bodies[0]["query"] == statement
    assert deploy.bodies[0]["parameters"] == {"id": 9007199254740993}
    assert "branch" not in deploy.bodies[0]


def test_a_route_description_reaches_the_docstring_whole() -> None:
    """The docstring is the only documentation a caller of a named function sees.
    A fixed cut at 600 characters stopped `run_cypher`'s at "ORDER BY / SKI",
    before the constructs it refuses and the row limits."""
    description = operation("run_cypher")["description"]

    assert "OPTIONAL MATCH" in description
    assert "10000" in description
    assert "OPTIONAL MATCH" in (kn.run_cypher.__doc__ or "")
