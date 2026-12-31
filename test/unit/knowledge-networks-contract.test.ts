// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Wire contract of the knowledge-network routes against the published bkn-backend and
 * ontology-query specs: required override headers, query parameters, encoded path ids.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addConceptGroupMembers,
  createActionSchedule,
  createConceptGroup,
  deleteActionSchedules,
  deleteConceptGroup,
  getActionSchedule,
  getConceptGroup,
  listActionSchedules,
  listBknResources,
  listCapabilities,
  listConceptGroups,
  relationTypePaths,
  removeConceptGroupMembers,
  runCypherQuery,
  setActionScheduleStatus,
  updateActionSchedule,
  updateConceptGroup,
  uploadBkn,
} from "../../src/api/bkn-backend.js";
import {
  cancelActionLog,
  createKnowledgeNetwork,
  createKnowledgeNetworkRaw,
  createObjectTypes,
  createSchemaItem,
  deleteKnowledgeNetwork,
  deleteSchemaItem,
  executeActionType,
  getActionLog,
  getKnowledgeNetwork,
  getSchemaItem,
  listActionLogs,
  listActionTypes,
  listObjectTypes,
  listRelationTypes,
  queryActionType,
  queryObjectTypeInstances,
  querySubgraph,
  updateKnowledgeNetwork,
  updateSchemaItem,
} from "../../src/api/knowledge-networks.js";
import type { RequestContext } from "../../src/types.js";
import { InputError } from "../../src/utils/errors.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});

type CallArgs = [string | URL, RequestInit];

function mockFetch() {
  const fn = vi.fn(
    async (_url: string | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function lastCall(fn: ReturnType<typeof mockFetch>): { url: URL; init: RequestInit } {
  const args = fn.mock.calls.at(-1) as CallArgs | undefined;
  if (!args) throw new Error("fetch was not called");
  return { url: new URL(String(args[0])), init: args[1] };
}

function header(init: RequestInit, name: string): string | undefined {
  const h = init.headers;
  if (h instanceof Headers) return h.get(name) ?? undefined;
  const record = (h ?? {}) as Record<string, string>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? record[key] : undefined;
}

afterEach(() => vi.unstubAllGlobals());

describe("bkn resources", () => {
  it("always names resource_type=knowledge_network, which the backend requires", async () => {
    const f = mockFetch();
    await listBknResources(ctx);
    const { url } = lastCall(f);
    expect(url.pathname).toBe("/api/bkn-backend/v1/resources");
    expect(url.searchParams.get("resource_type")).toBe("knowledge_network");
    expect(url.searchParams.get("limit")).toBe("30");
  });

  it("passes keyword and paging", async () => {
    const f = mockFetch();
    await listBknResources(ctx, {
      keyword: "ord",
      offset: 5,
      limit: 2,
      sort: "name",
      direction: "asc",
    });
    const q = lastCall(f).url.searchParams;
    expect(q.get("keyword")).toBe("ord");
    expect(q.get("offset")).toBe("5");
    expect(q.get("limit")).toBe("2");
    expect(q.get("sort")).toBe("name");
    expect(q.get("direction")).toBe("asc");
  });
});

describe("action-type query", () => {
  it("sends the GET override, no trailing slash, and its query flags", async () => {
    const f = mockFetch();
    await queryActionType(
      ctx,
      "kn-1",
      "at/1",
      {},
      {
        branch: "dev",
        includeTypeInfo: true,
        excludeSystemProperties: ["_display", "_instance_id"],
      },
    );
    const { url, init } = lastCall(f);
    expect(init.method).toBe("POST");
    expect(url.pathname).toBe("/api/ontology-query/v1/knowledge-networks/kn-1/action-types/at%2F1");
    expect(header(init, "X-HTTP-Method-Override")).toBe("GET");
    expect(url.searchParams.get("branch")).toBe("dev");
    expect(url.searchParams.get("include_type_info")).toBe("true");
    expect(url.searchParams.getAll("exclude_system_properties")).toEqual([
      "_display",
      "_instance_id",
    ]);
  });
});

describe("new action contract", () => {
  it("forwards precise directed targets and object input envelopes unchanged", async () => {
    const f = mockFetch();
    const body = {
      relation_target: {
        source_identity: { id: 9223372036854775807n },
        target_identity: { code: "0001" },
      },
      dynamic_params: { notify: false },
    };
    await executeActionType(ctx, "kn", "link", body);
    expect(lastCall(f).init.body).toBe(
      '{"relation_target":{"source_identity":{"id":9223372036854775807},"target_identity":{"code":"0001"}},"dynamic_params":{"notify":false}}',
    );
    await executeActionType(ctx, "kn", "create", { object_input: { id: "N1" } });
    expect(JSON.parse(lastCall(f).init.body as string)).toEqual({ object_input: { id: "N1" } });
    await queryActionType(ctx, "kn", "link", {});
    expect(lastCall(f).init.body).toBe("{}");
    expect(header(lastCall(f).init, "X-HTTP-Method-Override")).toBe("GET");
  });
  it("keeps operation metadata in schema writes and filters on the server", async () => {
    const f = mockFetch();
    const action = {
      id: "link",
      operation_config: {
        type: "relation",
        relation_type_id: "orders_supplier",
        relation_operation: "create",
        anchor_role: "source",
      },
      parameters: [{ name: "supplier", value_from: "target_identity" }],
    };
    await createSchemaItem(ctx, "kn", "action-types", [action]);
    expect(JSON.parse(lastCall(f).init.body as string).entries).toEqual([action]);
    await listActionTypes(ctx, "kn", {
      operationKind: "relation",
      relationOperation: "delete",
      offset: 5,
      limit: 2,
    });
    const query = lastCall(f).url.searchParams;
    expect(query.get("operation_kind")).toBe("relation");
    expect(query.get("relation_operation")).toBe("delete");
    expect(query.get("offset")).toBe("5");
  });
});

describe("schema creates carry the POST override", () => {
  it("object-type batch create (create-from-catalog path)", async () => {
    const f = mockFetch();
    await createObjectTypes(ctx, "kn-1", [{ id: "a" }]);
    const { init } = lastCall(f);
    expect(header(init, "X-HTTP-Method-Override")).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ entries: [{ id: "a" }] });
  });

  it.each(["object-types", "relation-types", "action-types"] as const)(
    "%s create sends POST override and keeps an {entries} body",
    async (kind) => {
      const f = mockFetch();
      await createSchemaItem(ctx, "kn-1", kind, { entries: [{ id: "x" }] }, { branch: "dev" });
      const { url, init } = lastCall(f);
      expect(url.pathname).toBe(`/api/bkn-backend/v1/knowledge-networks/kn-1/${kind}`);
      expect(url.searchParams.get("branch")).toBe("dev");
      expect(header(init, "X-HTTP-Method-Override")).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({ entries: [{ id: "x" }] });
    },
  );

  it("wraps a bare array into {entries}", async () => {
    const f = mockFetch();
    await createSchemaItem(ctx, "kn-1", "relation-types", [{ id: "r" }]);
    expect(JSON.parse(lastCall(f).init.body as string)).toEqual({ entries: [{ id: "r" }] });
  });
});

describe("concept groups and action schedules", () => {
  it("concept-group list asks for every row by default instead of the backend's 10", async () => {
    const f = mockFetch();
    await listConceptGroups(ctx, "kn-1");
    expect(lastCall(f).url.searchParams.get("limit")).toBe("-1");
  });

  it("concept-group list passes filters", async () => {
    const f = mockFetch();
    await listConceptGroups(ctx, "kn-1", {
      branch: "dev",
      namePattern: "sales",
      tag: "t",
      sort: "name",
      direction: "asc",
      offset: 10,
      limit: 5,
    });
    const q = lastCall(f).url.searchParams;
    expect(Object.fromEntries(q)).toEqual({
      branch: "dev",
      name_pattern: "sales",
      tag: "t",
      sort: "name",
      direction: "asc",
      offset: "10",
      limit: "5",
    });
  });

  it("concept-group get passes branch, statistics and mode", async () => {
    const f = mockFetch();
    await getConceptGroup(ctx, "kn-1", "cg 1", {
      branch: "dev",
      includeStatistics: true,
      mode: "m",
    });
    const { url } = lastCall(f);
    expect(url.pathname).toBe("/api/bkn-backend/v1/knowledge-networks/kn-1/concept-groups/cg%201");
    expect(url.searchParams.get("include_statistics")).toBe("true");
    expect(url.searchParams.get("mode")).toBe("m");
  });

  it("action-schedule list defaults to all rows and passes its filters", async () => {
    const f = mockFetch();
    await listActionSchedules(ctx, "kn-1");
    expect(lastCall(f).url.searchParams.get("limit")).toBe("-1");
    await listActionSchedules(ctx, "kn-1", {
      actionTypeId: "at-1",
      status: "active",
      namePattern: "nightly",
    });
    const q = lastCall(f).url.searchParams;
    expect(q.get("action_type_id")).toBe("at-1");
    expect(q.get("status")).toBe("active");
    expect(q.get("name_pattern")).toBe("nightly");
  });

  it("encodes each id of a comma-joined delete, keeping the commas", async () => {
    const f = mockFetch();
    await removeConceptGroupMembers(ctx, "kn-1", "cg-1", "ot/a, ot?b");
    expect(lastCall(f).url.pathname).toBe(
      "/api/bkn-backend/v1/knowledge-networks/kn-1/concept-groups/cg-1/object-types/ot%2Fa,ot%3Fb",
    );
    await deleteActionSchedules(ctx, "kn-1", ["s#1", "s 2"]);
    expect(lastCall(f).url.pathname).toBe(
      "/api/bkn-backend/v1/knowledge-networks/kn-1/action-schedules/s%231,s%202",
    );
    // `?` inside an id must not start a query string.
    expect(lastCall(f).url.search).toBe("");
  });

  it("refuses an empty id list before sending a DELETE", async () => {
    const f = mockFetch();
    expect(() => deleteActionSchedules(ctx, "kn-1", " , ")).toThrow(InputError);
    expect(() => removeConceptGroupMembers(ctx, "kn-1", "cg-1", [])).toThrow(InputError);
    expect(f).not.toHaveBeenCalled();
  });

  it("capability list passes sort and direction", async () => {
    const f = mockFetch();
    await listCapabilities(ctx, "kn-1", { sort: "update_time", direction: "asc" });
    const q = lastCall(f).url.searchParams;
    expect(q.get("sort")).toBe("update_time");
    expect(q.get("direction")).toBe("asc");
  });
});

describe("action logs", () => {
  it("list passes every filter and comma-joins search_after", async () => {
    const f = mockFetch();
    await listActionLogs(ctx, "kn-1", {
      keyword: "abc",
      startTimeFrom: 1,
      startTimeTo: 2,
      needTotal: true,
      triggerType: "scheduled",
      searchAfter: [1704067200000, "cqq2g8h4d2fg00fvm8dg"],
    });
    const q = lastCall(f).url.searchParams;
    expect(q.get("keyword")).toBe("abc");
    expect(q.get("start_time_from")).toBe("1");
    expect(q.get("start_time_to")).toBe("2");
    expect(q.get("need_total")).toBe("true");
    expect(q.get("trigger_type")).toBe("scheduled");
    expect(q.get("search_after")).toBe("1704067200000,cqq2g8h4d2fg00fvm8dg");
  });

  it("drops offset once a cursor is sent, and keeps it otherwise", async () => {
    // A non-zero `from` beside `search_after` fails the OpenSearch search phase,
    // which the deploy reports as a 500 (openbkn-ai/bkn-foundry#1669).
    const f = mockFetch();
    await listActionLogs(ctx, "kn-1", { offset: 3, searchAfter: "1704067200000,abc" });
    let q = lastCall(f).url.searchParams;
    expect(q.has("offset")).toBe(false);
    expect(q.get("search_after")).toBe("1704067200000,abc");

    // A blank cursor is no cursor: the offset still pages.
    await listActionLogs(ctx, "kn-1", { offset: 3, searchAfter: "  " });
    q = lastCall(f).url.searchParams;
    expect(q.get("offset")).toBe("3");
    expect(q.has("search_after")).toBe(false);
  });

  it("keeps an empty search_after component in its slot, and omits a blank cursor", async () => {
    const f = mockFetch();
    await listActionLogs(ctx, "kn-1", { searchAfter: ["", "id-1"] });
    expect(lastCall(f).url.searchParams.get("search_after")).toBe(",id-1");
    await listActionLogs(ctx, "kn-1", { searchAfter: "  " });
    expect(lastCall(f).url.searchParams.has("search_after")).toBe(false);
    await listActionLogs(ctx, "kn-1", { searchAfter: [] });
    expect(lastCall(f).url.searchParams.has("search_after")).toBe(false);
  });

  it("get pages the embedded results", async () => {
    const f = mockFetch();
    await getActionLog(ctx, "kn-1", "log-1", {
      resultsLimit: 10,
      resultsOffset: 20,
      resultsStatus: "failed",
    });
    const q = lastCall(f).url.searchParams;
    expect(q.get("results_limit")).toBe("10");
    expect(q.get("results_offset")).toBe("20");
    expect(q.get("results_status")).toBe("failed");
  });

  it("cancel sends a reason only when given", async () => {
    const f = mockFetch();
    await cancelActionLog(ctx, "kn-1", "log-1");
    expect(lastCall(f).init.body).toBeUndefined();
    await cancelActionLog(ctx, "kn-1", "log-1", { reason: "stuck" });
    expect(JSON.parse(lastCall(f).init.body as string)).toEqual({ reason: "stuck" });
  });
});

describe("ontology-query read flags", () => {
  it("subgraph passes query_type and the instance flags", async () => {
    const f = mockFetch();
    await querySubgraph(
      ctx,
      "kn-1",
      {},
      {
        queryType: "relation_path",
        branch: "dev",
        includeLogicParams: true,
        excludeSystemProperties: ["_instance_identity"],
        ignoreLocalIndex: true,
      },
    );
    const q = lastCall(f).url.searchParams;
    expect(q.get("query_type")).toBe("relation_path");
    expect(q.get("branch")).toBe("dev");
    expect(q.get("include_logic_params")).toBe("true");
    expect(q.getAll("exclude_system_properties")).toEqual(["_instance_identity"]);
    expect(q.get("ignore_local_index")).toBe("true");
  });

  it("subgraph sends no query string by default", async () => {
    const f = mockFetch();
    await querySubgraph(ctx, "kn-1", {});
    expect(lastCall(f).url.search).toBe("");
  });

  it("object-type instance query passes its flags", async () => {
    const f = mockFetch();
    await queryObjectTypeInstances(
      ctx,
      "kn-1",
      "ot-1",
      { limit: 1 },
      { includeTypeInfo: true, includeLogicParams: true, branch: "dev", ignoreLocalIndex: true },
    );
    const q = lastCall(f).url.searchParams;
    expect(q.get("include_type_info")).toBe("true");
    expect(q.get("include_logic_params")).toBe("true");
    expect(q.get("branch")).toBe("dev");
    expect(q.get("ignore_local_index")).toBe("true");
    expect(q.has("ignoring_store_cache")).toBe(false);
  });

  it("execute action passes branch", async () => {
    const f = mockFetch();
    await executeActionType(ctx, "kn-1", "at-1", {}, { branch: "dev" });
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
  });
});

describe("knowledge network and schema items", () => {
  it("get passes branch and detail_level", async () => {
    const f = mockFetch();
    await getKnowledgeNetwork(ctx, "kn-1", { branch: "dev", detailLevel: "summary" });
    const q = lastCall(f).url.searchParams;
    expect(q.get("branch")).toBe("dev");
    expect(q.get("detail_level")).toBe("summary");
  });

  it("schema lists pass the shared filters and their own", async () => {
    const f = mockFetch();
    await listObjectTypes(ctx, "kn-1", {
      namePattern: "ord",
      tag: "t",
      sort: "name",
      direction: "asc",
      // Not options any more: the server list ignores them, so they must not be sent.
      ...({ needTotal: false, searchAfter: "a,b" } as object),
    });
    let q = lastCall(f).url.searchParams;
    expect(q.get("name_pattern")).toBe("ord");
    expect(q.get("tag")).toBe("t");
    expect(q.has("need_total")).toBe(false);
    expect(q.has("search_after")).toBe(false);

    await listRelationTypes(ctx, "kn-1", {
      sourceObjectTypeId: "s",
      targetObjectTypeId: "t",
      boundObjectTypeId: ["a", "b"],
    });
    q = lastCall(f).url.searchParams;
    expect(q.get("source_object_type_id")).toBe("s");
    expect(q.get("target_object_type_id")).toBe("t");
    expect(q.getAll("bound_object_type_id")).toEqual(["a", "b"]);

    await listActionTypes(ctx, "kn-1", { actionType: "add", objectTypeId: "ot-1" });
    q = lastCall(f).url.searchParams;
    expect(q.get("action_type")).toBe("add");
    expect(q.get("object_type_id")).toBe("ot-1");
  });

  it("get/update/delete pass branch, strict_mode and force_delete", async () => {
    const f = mockFetch();
    await getSchemaItem(ctx, "kn-1", "relation-types", "rt-1", { branch: "dev" });
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");

    await updateSchemaItem(ctx, "kn-1", "object-types", "ot-1", {}, { strictMode: false });
    expect(lastCall(f).url.searchParams.get("strict_mode")).toBe("false");

    await deleteSchemaItem(ctx, "kn-1", "object-types", "ot-1", { forceDelete: true });
    expect(lastCall(f).url.searchParams.get("force_delete")).toBe("true");
    expect(lastCall(f).url.searchParams.has("delete_dataset")).toBe(false);
    await deleteSchemaItem(ctx, "kn-1", "object-types", "ot-1", { deleteDataset: true });
    expect(lastCall(f).url.searchParams.get("delete_dataset")).toBe("true");

    // Both are object-type parameters only.
    const both = { forceDelete: true, deleteDataset: true };
    await deleteSchemaItem(ctx, "kn-1", "relation-types", "rt-1", both);
    expect(lastCall(f).url.searchParams.has("force_delete")).toBe(false);
    expect(lastCall(f).url.searchParams.has("delete_dataset")).toBe(false);
  });

  it("preserves dynamic integers in action lists and all schema item reads", async () => {
    const raw =
      '{"entries":[{"parameters":[{"value":{"safe":9007199254740991,"edge":9007199254740992,"unsafe":9007199254740993,"negative":-9007199254740993,"int64_max":9223372036854775807,"int64_min":-9223372036854775808,"decimal":1.5,"zero":0,"false_value":false,"empty":[],"text":"中文","nothing":null}}]}]}';
    const f = vi.fn(async () => new Response(raw, { status: 200 }));
    vi.stubGlobal("fetch", f);
    const expected = {
      safe: 9007199254740991,
      edge: 9007199254740992n,
      unsafe: 9007199254740993n,
      negative: -9007199254740993n,
      int64_max: 9223372036854775807n,
      int64_min: -9223372036854775808n,
      decimal: 1.5,
      zero: 0,
      false_value: false,
      empty: [],
      text: "中文",
      nothing: null,
    };
    const dynamicValue = (response: unknown) =>
      (response as { entries: { parameters: { value: unknown }[] }[] }).entries[0]!.parameters[0]!
        .value;

    expect(dynamicValue(await listActionTypes(ctx, "kn"))).toEqual(expected);
    for (const kind of ["action-types", "object-types", "relation-types"] as const) {
      expect(dynamicValue(await getSchemaItem(ctx, "kn", kind, "item"))).toEqual(expected);
    }
    expect(f).toHaveBeenCalledTimes(4);
  });

  it("keeps the original number literal when an action definition is read and saved", async () => {
    const f = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        new Response(
          '{"entries":[{"parameters":[{"value":{"large_integer":9007199254740993}}]}]}',
          {
            status: 200,
          },
        ),
    );
    vi.stubGlobal("fetch", f);
    const response = (await getSchemaItem(ctx, "kn", "action-types", "at")) as {
      entries: unknown[];
    };
    await updateSchemaItem(ctx, "kn", "action-types", "at", response.entries[0]);
    const requestBody = lastCall(f).init.body as string;
    expect(requestBody).toContain('"large_integer":9007199254740993');
    expect(requestBody).not.toContain('"large_integer":9007199254740992');
  });
});

describe("bkn push", () => {
  it("passes import_mode, strict_mode and binding_policy", async () => {
    const f = mockFetch();
    await uploadBkn(ctx, Buffer.from("tar"), {
      importMode: "overwrite",
      strictMode: false,
      bindingPolicy: "detach",
    });
    const { url } = lastCall(f);
    expect(url.pathname).toBe("/api/bkn-backend/v1/bkns");
    expect(url.searchParams.get("branch")).toBe("main");
    expect(url.searchParams.get("import_mode")).toBe("overwrite");
    expect(url.searchParams.get("strict_mode")).toBe("false");
    expect(url.searchParams.get("binding_policy")).toBe("detach");
  });

  it("asks for Datasets, in the catalog given if any", async () => {
    const f = mockFetch();
    await uploadBkn(ctx, Buffer.from("tar"), { newDatasets: true });
    expect(Object.fromEntries(lastCall(f).url.searchParams)).toEqual({
      branch: "main",
      new_datasets: "true",
    });
    await uploadBkn(ctx, Buffer.from("tar"), { newDatasets: true, catalogId: "cat1" });
    expect(lastCall(f).url.searchParams.get("catalog_id")).toBe("cat1");
  });

  it("sends only branch by default", async () => {
    const f = mockFetch();
    await uploadBkn(ctx, Buffer.from("tar"));
    expect([...lastCall(f).url.searchParams.keys()]).toEqual(["branch"]);
  });
});

describe("write modes and branch on bkn-backend writes", () => {
  it("knowledge-network create sends the same branch in query and body", async () => {
    const f = mockFetch();
    await createKnowledgeNetwork(ctx, { name: "demo", branch: "dev" });
    let { url, init } = lastCall(f);
    expect(url.searchParams.get("branch")).toBe("dev");
    expect(JSON.parse(init.body as string)).toEqual({ name: "demo", branch: "dev" });

    await createKnowledgeNetwork(ctx, {
      name: "demo",
      id: "kn_demo",
      tags: ["t"],
      comment: "c",
      importMode: "overwrite",
      strictMode: false,
      bindingPolicy: "detach",
    });
    ({ url, init } = lastCall(f));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      branch: "main",
      strict_mode: "false",
      import_mode: "overwrite",
      binding_policy: "detach",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      id: "kn_demo",
      name: "demo",
      tags: ["t"],
      comment: "c",
      branch: "main",
    });

    await createKnowledgeNetworkRaw(ctx, { name: "demo", branch: "feature" });
    expect(lastCall(f).url.searchParams.get("branch")).toBe("feature");

    for (const value of [true, false]) {
      await createKnowledgeNetwork(ctx, { name: "demo", mcpIgnoreLocalIndex: value });
      expect(JSON.parse(lastCall(f).init.body as string).mcp_ignore_local_index).toBe(value);
    }
  });

  it("knowledge-network update and delete pass their query flags", async () => {
    const f = mockFetch();
    await updateKnowledgeNetwork(
      ctx,
      "kn-1",
      { name: "n", branch: "dev" },
      { branch: "dev", strictMode: false, importMode: "ignore" },
    );
    expect(Object.fromEntries(lastCall(f).url.searchParams)).toEqual({
      branch: "dev",
      strict_mode: "false",
      import_mode: "ignore",
    });
    await updateKnowledgeNetwork(ctx, "kn-1", {});
    expect(lastCall(f).url.search).toBe("");
    // A body naming its branch without --branch must not update main.
    await updateKnowledgeNetwork(ctx, "kn-1", { name: "n", branch: "dev" });
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await deleteKnowledgeNetwork(ctx, "kn-1", { branch: "dev" });
    expect(lastCall(f).init.method).toBe("DELETE");
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
  });

  it("schema and metric creates pass import_mode and strict_mode", async () => {
    const f = mockFetch();
    await createSchemaItem(ctx, "kn-1", "relation-types", [], {
      importMode: "ignore",
      strictMode: false,
    });
    expect(lastCall(f).url.searchParams.get("import_mode")).toBe("ignore");
    expect(lastCall(f).url.searchParams.get("strict_mode")).toBe("false");
    await createObjectTypes(ctx, "kn-1", [], "dev", { importMode: "overwrite" });
    expect(Object.fromEntries(lastCall(f).url.searchParams)).toEqual({
      branch: "dev",
      import_mode: "overwrite",
    });
  });

  it("comma-joined schema ids keep literal commas, each id encoded", async () => {
    const f = mockFetch();
    const base = "/api/bkn-backend/v1/knowledge-networks/kn-1";
    await getSchemaItem(ctx, "kn-1", "object-types", "ot-1, ot/2");
    expect(lastCall(f).url.pathname).toBe(`${base}/object-types/ot-1,ot%2F2`);
    await deleteSchemaItem(ctx, "kn-1", "relation-types", ["rt-1", "rt-2"]);
    expect(lastCall(f).url.pathname).toBe(`${base}/relation-types/rt-1,rt-2`);
  });

  it("relation-type-paths passes branch and keeps the GET override", async () => {
    const f = mockFetch();
    await relationTypePaths(ctx, "kn-1", { direction: "backward" }, { branch: "dev" });
    const { url, init } = lastCall(f);
    expect(url.searchParams.get("branch")).toBe("dev");
    expect(header(init, "X-HTTP-Method-Override")).toBe("GET");
    expect(JSON.parse(init.body as string)).toEqual({ direction: "backward" });
  });

  it("concept-group writes pass branch, import_mode and strict_mode", async () => {
    const f = mockFetch();
    await createConceptGroup(
      ctx,
      "kn-1",
      {},
      { branch: "dev", importMode: "ignore", strictMode: false },
    );
    expect(Object.fromEntries(lastCall(f).url.searchParams)).toEqual({
      branch: "dev",
      import_mode: "ignore",
      strict_mode: "false",
    });
    await updateConceptGroup(ctx, "kn-1", "cg-1", {}, { branch: "dev", strictMode: false });
    expect(Object.fromEntries(lastCall(f).url.searchParams)).toEqual({
      branch: "dev",
      strict_mode: "false",
    });
    await deleteConceptGroup(ctx, "kn-1", "cg-1", { branch: "dev" });
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await addConceptGroupMembers(ctx, "kn-1", "cg-1", {}, { strictMode: false });
    expect(Object.fromEntries(lastCall(f).url.searchParams)).toEqual({ strict_mode: "false" });
    await removeConceptGroupMembers(ctx, "kn-1", "cg-1", "ot-1", { branch: "dev" });
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await createConceptGroup(ctx, "kn-1", {});
    expect(lastCall(f).url.search).toBe("");
  });

  it("action-schedule get/create/update/status/delete pass branch", async () => {
    const f = mockFetch();
    const opts = { branch: "dev" };
    await getActionSchedule(ctx, "kn-1", "s-1", opts);
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await createActionSchedule(ctx, "kn-1", {}, opts);
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await updateActionSchedule(ctx, "kn-1", "s-1", {}, opts);
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await setActionScheduleStatus(ctx, "kn-1", "s-1", {}, opts);
    expect(lastCall(f).url.pathname).toMatch(/action-schedules\/s-1\/status$/);
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await deleteActionSchedules(ctx, "kn-1", "s-1", opts);
    expect(lastCall(f).url.searchParams.get("branch")).toBe("dev");
    await getActionSchedule(ctx, "kn-1", "s-1");
    expect(lastCall(f).url.search).toBe("");
  });
});

describe("big integers in dynamic bkn-backend reads", () => {
  function bigResponse(body: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 200 })),
    );
  }

  it("cypher-queries keeps a BIGINT row value past 2^53", async () => {
    bigResponse('{"columns":["id"],"entries":[{"id":9223372036854775807}]}');
    await expect(
      runCypherQuery(ctx, "kn-1", { query: "MATCH (o:order) RETURN o.id AS id" }),
    ).resolves.toEqual({
      columns: ["id"],
      entries: [{ id: 9223372036854775807n }],
    });
  });

  it("action-schedule reads keep instance identities past 2^53", async () => {
    const body = '{"_instance_identities":[{"id":9007199254740993}]}';
    bigResponse(body);
    await expect(getActionSchedule(ctx, "kn-1", "s-1")).resolves.toEqual({
      _instance_identities: [{ id: 9007199254740993n }],
    });
    bigResponse(`{"entries":[${body}]}`);
    await expect(listActionSchedules(ctx, "kn-1")).resolves.toEqual({
      entries: [{ _instance_identities: [{ id: 9007199254740993n }] }],
    });
  });
});
