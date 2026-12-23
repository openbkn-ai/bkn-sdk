import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  type Catalog,
  type CatalogDeletionImpact,
  type CatalogSummary,
  type ConnectorType,
  type ConnectorTypeSummary,
  CreateBuildTaskRequest,
  type RawQueryRequest,
  type SqlRawQueryRequest,
  catalogConnectorTypeStats,
  catalogHealthStatus,
  createBuildTask,
  createCatalog,
  deleteBuildTasks,
  deleteCatalog,
  firstCatalog,
  getBuildTask,
  getCatalog,
  getCatalogHealthCheckSchedule,
  getConnectorType,
  getIndexCapabilities,
  listBuildTasks,
  listCatalogResources,
  listCatalogs,
  listConnectorTypes,
  runSql,
  startBuildTask,
  stopBuildTask,
  testCatalogConnection,
  testCatalogConnectionConfig,
  updateCatalog,
  updateCatalogHealthCheckSchedule,
} from "../../src/api/vega.js";
import { vega } from "../../src/resources/vega.js";
import type { RequestContext } from "../../src/types.js";
import { HttpError } from "../../src/utils/errors.js";
import { parseBigIntJSON } from "../../src/utils/json-bigint.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});

type CallArgs = [string, RequestInit];
function mockFetch(body: unknown = { entries: [], total_count: 0 }): typeof fetch {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal("fetch", fn);
  return fn as unknown as typeof fetch;
}
function firstCall(f: typeof fetch): CallArgs {
  const a = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls[0];
  if (!a) throw new Error("fetch not called");
  return a;
}
afterEach(() => vi.unstubAllGlobals());

describe("vega uses the vega-backend base path", () => {
  it("getCatalog", async () => {
    const f = mockFetch();
    await getCatalog(ctx, "c-1");
    expect(new URL(firstCall(f)[0]).pathname).toBe("/api/vega-backend/v1/catalogs/c-1");
  });

  it("catalogResources lists via /resources?catalog_id (no /catalogs/:id/resources route)", async () => {
    const f = mockFetch();
    await listCatalogResources(ctx, "c-1", "table");
    const u = new URL(firstCall(f)[0]);
    expect(u.pathname).toBe("/api/vega-backend/v1/resources");
    expect(u.searchParams.get("catalog_id")).toBe("c-1");
    expect(u.searchParams.get("category")).toBe("table");
    expect(u.searchParams.get("limit")).toBe("30");
  });

  it("catalogResources forwards limit/offset (limit=-1 fetches all)", async () => {
    const f = mockFetch();
    await listCatalogResources(ctx, "c-1", undefined, -1, 40);
    const u = new URL(firstCall(f)[0]);
    expect(u.searchParams.get("limit")).toBe("-1");
    expect(u.searchParams.get("offset")).toBe("40");
  });

  it("catalogResources uses the SDK default for a NaN limit", async () => {
    const f = mockFetch();
    await listCatalogResources(ctx, "c-1", undefined, Number.NaN);
    expect(new URL(firstCall(f)[0]).searchParams.get("limit")).toBe("30");
  });

  it("catalogHealthStatus gets and parses one catalog", async () => {
    const f = mockFetch({
      id: "a b",
      health_check_status: "healthy",
      last_check_time: 123,
      health_check_result: "ok",
    });
    await expect(catalogHealthStatus(ctx, "a b")).resolves.toMatchObject({
      id: "a b",
      health_check_status: "healthy",
    });
    expect(new URL(firstCall(f)[0]).pathname).toBe(
      "/api/vega-backend/v1/catalogs/a%20b/health-status",
    );
  });

  it("listConnectorTypes sends filters and parses typed summaries", async () => {
    const body = {
      entries: [
        {
          type: "mysql",
          name: "MySQL",
          mode: "local",
          category: "table",
          enabled: true,
          available: true,
          support_discover: true,
          tags: null,
          operations: null,
        },
      ],
      total_count: 1,
    };
    const f = mockFetch(body);
    await expect(
      listConnectorTypes(ctx, {
        name: "sql",
        tag: "database",
        mode: "local",
        category: "table",
        enabled: true,
        available: true,
        limit: 10,
        offset: 20,
      }),
    ).resolves.toMatchObject({
      entries: [{ type: "mysql", support_discover: true, tags: undefined, operations: undefined }],
      total_count: 1,
    });
    const u = new URL(firstCall(f)[0]);
    expect(u.pathname).toBe("/api/vega-backend/v1/connector-types");
    expect(u.searchParams.get("name")).toBe("sql");
    expect(u.searchParams.get("tag")).toBe("database");
    expect(u.searchParams.get("mode")).toBe("local");
    expect(u.searchParams.get("category")).toBe("table");
    expect(u.searchParams.get("enabled")).toBe("true");
    expect(u.searchParams.get("available")).toBe("true");
    expect(u.searchParams.get("limit")).toBe("10");
    expect(u.searchParams.get("offset")).toBe("20");
    expect(u.searchParams.get("sort")).toBe("name");
    expect(u.searchParams.get("direction")).toBe("asc");
    expect(u.searchParams.has("order")).toBe(false);
  });

  it.each([true, false, undefined, null])(
    "lists and gets typed connectors with discovery support %s",
    async (supportDiscover) => {
      const detail = {
        type: "mysql",
        name: "MySQL",
        mode: "local",
        category: "table",
        enabled: true,
        available: true,
        support_discover: supportDiscover,
        tags: null,
        operations: null,
        field_config: { host: { name: "Host", type: "string", required: true } },
      };
      const expectedSupportDiscover = supportDiscover ?? undefined;
      mockFetch({ entries: [detail], total_count: 1 });
      const { entries } = await listConnectorTypes(ctx);
      expect(entries).toHaveLength(1);
      expect(entries[0]?.support_discover).toBe(expectedSupportDiscover);

      const f = mockFetch(detail);

      const result = await getConnectorType(ctx, "my/sql");
      expect(result).toMatchObject({
        type: "mysql",
        tags: undefined,
        operations: undefined,
      });
      expect(result.support_discover).toBe(expectedSupportDiscover);
      expect(new URL(firstCall(f)[0]).pathname).toBe(
        "/api/vega-backend/v1/connector-types/my%2Fsql",
      );
    },
  );

  it("validates discovery support on list and detail responses", async () => {
    const detail = {
      type: "http",
      name: "HTTP",
      mode: "local",
      category: "api",
      enabled: true,
      available: true,
      support_discover: "false",
    };
    expectTypeOf<ConnectorTypeSummary["support_discover"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<ConnectorType["support_discover"]>().toEqualTypeOf<boolean | undefined>();

    mockFetch({ entries: [detail], total_count: 1 });
    await expect(listConnectorTypes(ctx)).rejects.toThrow(/support_discover/);
    mockFetch(detail);
    await expect(getConnectorType(ctx, "http")).rejects.toThrow(/support_discover/);
  });

  it("gets catalog connector stats and local-index capabilities", async () => {
    const statsFetch = mockFetch({
      entries: [{ catalog_type: "physical", connector_type: "mysql", catalog_count: 3 }],
    });
    await expect(catalogConnectorTypeStats(ctx, { name: "prod" })).resolves.toMatchObject({
      entries: [{ connector_type: "mysql", catalog_count: 3 }],
    });
    expect(new URL(firstCall(statsFetch)[0]).searchParams.get("name")).toBe("prod");

    const capabilitiesFetch = mockFetch({
      fulltext_analyzers: [{ id: "standard" }],
      checked_at: 1720000000000,
    });
    await expect(getIndexCapabilities(ctx)).resolves.toMatchObject({
      fulltext_analyzers: [{ id: "standard" }],
    });
    expect(new URL(firstCall(capabilitiesFetch)[0]).pathname).toBe(
      "/api/vega-backend/v1/index-capabilities",
    );

    mockFetch({ fulltext_analyzers: null, checked_at: 1720000000001 });
    await expect(getIndexCapabilities(ctx)).resolves.toMatchObject({
      fulltext_analyzers: [],
    });
  });

  it("explains a 404 when the deployment does not expose the published index-capabilities API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error_code: "NotFound" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const error = await getIndexCapabilities(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(404);
    expect((error as HttpError).hint).toContain("published Vega API");
    expect((error as HttpError).hint).not.toContain("undocumented");
  });

  it("listCatalogs sends filters and sort params", async () => {
    const f = mockFetch();
    await listCatalogs(ctx, {
      name: "prod",
      tag: "crm",
      type: "physical",
      connectorType: "mysql",
      enabled: true,
      healthCheckStatus: "healthy",
      sort: "name",
      direction: "asc",
    });
    const u = new URL(firstCall(f)[0]);
    expect(u.searchParams.get("name")).toBe("prod");
    expect(u.searchParams.get("tag")).toBe("crm");
    expect(u.searchParams.get("type")).toBe("physical");
    expect(u.searchParams.get("connector_type")).toBe("mysql");
    expect(u.searchParams.get("enabled")).toBe("true");
    expect(u.searchParams.get("health_check_status")).toBe("healthy");
    expect(u.searchParams.get("sort")).toBe("name");
    expect(u.searchParams.get("direction")).toBe("asc");
  });

  it("parses typed catalog responses with update_time", async () => {
    expectTypeOf<Catalog["category"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<CatalogSummary["category"]>().toEqualTypeOf<string | undefined>();
    const catalog = {
      id: "c-1",
      name: "orders",
      category: "table",
      type: "physical",
      enabled: true,
      built_in: true,
      connector_type: "mysql",
      update_time: 1720000000123,
    };
    mockFetch({ entries: [catalog], total_count: 1 });
    await expect(listCatalogs(ctx)).resolves.toMatchObject({
      entries: [{ built_in: true, category: "table", id: "c-1", update_time: 1720000000123 }],
      total_count: 1,
    });

    mockFetch({ entries: [catalog] });
    await expect(getCatalog(ctx, "c-1")).resolves.toMatchObject({
      entries: [{ built_in: true, category: "table", id: "c-1", update_time: 1720000000123 }],
    });
  });

  it("parses an internal catalog whose connector_config is null", async () => {
    // Live on 14.103.77.23: `vega catalog get` of a built-in (logical) catalog failed
    // schema validation because the service answers connector_config: null.
    mockFetch({
      entries: [
        {
          id: "c-int",
          name: "logical",
          type: "logical",
          enabled: false,
          built_in: true,
          connector_type: "",
          category: "",
          connector_config: null,
          metadata: {},
          health_check_result: "",
        },
      ],
    });
    await expect(getCatalog(ctx, "c-int")).resolves.toMatchObject({
      entries: [{ id: "c-int", category: "", connector_config: null }],
    });
  });

  it("keeps summary responses forward-compatible without exposing detail-field types", async () => {
    expectTypeOf<CatalogSummary["connector_config"]>().toEqualTypeOf<unknown>();
    expectTypeOf<CatalogSummary["metadata"]>().toEqualTypeOf<unknown>();

    mockFetch({
      entries: [
        {
          connector_config: { host: "db.example.com" },
          connector_type: "mysql",
          enabled: true,
          future_field: "preserved",
          id: "c-1",
          metadata: { owner: "data" },
          name: "orders",
          type: "physical",
          update_time: 1720000000123,
        },
      ],
      total_count: 1,
    });

    await expect(listCatalogs(ctx)).resolves.toMatchObject({
      entries: [
        {
          connector_config: { host: "db.example.com" },
          future_field: "preserved",
          metadata: { owner: "data" },
        },
      ],
    });
  });

  it("rejects the obsolete unwrapped catalog detail shape", async () => {
    mockFetch({
      id: "c-1",
      name: "orders",
      type: "physical",
      enabled: true,
      connector_type: "mysql",
    });
    await expect(getCatalog(ctx, "c-1")).rejects.toThrow();
  });

  it("accepts a catalog without update_time, which the contract leaves optional", async () => {
    mockFetch({
      entries: [
        {
          id: "c-1",
          name: "orders",
          type: "physical",
          enabled: true,
          connector_type: "mysql",
        },
      ],
      total_count: 1,
    });
    await expect(listCatalogs(ctx)).resolves.toMatchObject({ entries: [{ id: "c-1" }] });
  });

  it("accepts a health-check schedule without update_time", async () => {
    mockFetch({ catalog_id: "c-1", mode: "inherit", last_run: 0, next_run: 0 });
    await expect(getCatalogHealthCheckSchedule(ctx, "c-1")).resolves.toMatchObject({
      catalog_id: "c-1",
    });
  });

  it("rejects an empty catalog detail envelope instead of returning an empty object", () => {
    expect(() => firstCatalog({ entries: [] })).toThrow(/contains no entries/);
  });
});

describe("createBuildTask", () => {
  it("POSTs to /build-tasks under vega-backend", async () => {
    const f = mockFetch({ id: "t-1" });
    const task = await createBuildTask(ctx, { resource_id: "r-1", mode: "batch" });
    const call = firstCall(f);
    expect(new URL(call[0]).pathname).toBe("/api/vega-backend/v1/build-tasks");
    expect(call[1].method).toBe("POST");
    expect(task).toEqual({ id: "t-1" });
  });

  it("sends execute_type but no resource index fields in the task body", async () => {
    const f = mockFetch({ id: "t-1", resource_id: "r-1", mode: "batch" });
    await createBuildTask(ctx, {
      resource_id: "r-1",
      mode: "batch",
      execute_type: "full",
    });
    const body = JSON.parse(firstCall(f)[1].body as string);
    expect(body).toEqual({ resource_id: "r-1", mode: "batch", execute_type: "full" });
  });

  it("sends complete key objects with exact integer literals", async () => {
    const f = mockFetch({ id: "t-1" });
    await expect(
      vega(ctx).build({
        resource_id: "r-1",
        mode: "batch",
        execute_type: "keys",
        keys: [{ tenant_id: "warehouse", order_id: 18446744073709551615n }],
      }),
    ).resolves.toEqual({ id: "t-1" });
    const requestBody = firstCall(f)[1].body as string;
    expect(parseBigIntJSON(requestBody)).toEqual({
      resource_id: "r-1",
      mode: "batch",
      execute_type: "keys",
      keys: [{ tenant_id: "warehouse", order_id: 18446744073709551615n }],
    });
    expect(requestBody).toContain('"order_id":18446744073709551615');
  });

  it.each([
    { fields: [["__proto__", 42]], wire: '{"__proto__":42}' },
    {
      fields: [
        ["tenant_id", "warehouse"],
        ["__proto__", 18446744073709551615n],
        ["constructor", 7],
      ],
      wire: '{"tenant_id":"warehouse","__proto__":18446744073709551615,"constructor":7}',
    },
  ] as const)(
    "keeps all primary-key field names in the request: $wire",
    async ({ fields, wire }) => {
      const f = mockFetch({ id: "t-1" });
      await vega(ctx).build({
        resource_id: "r-1",
        mode: "batch",
        execute_type: "keys",
        keys: [Object.fromEntries(fields)],
      });
      expect(firstCall(f)[1].body).toContain(`"keys":[${wire}]`);
    },
  );

  it.each([
    { execute_type: "keys" },
    { execute_type: "keys", keys: [] },
    { execute_type: "keys", keys: [{}] },
    { execute_type: "keys", keys: [[["id", 1]]] },
    { execute_type: "keys", keys: [{ id: 1.5 }] },
    { execute_type: "keys", keys: [{ id: Number.MAX_SAFE_INTEGER + 1 }] },
    { execute_type: "keys", keys: [{ id: true }] },
    { execute_type: "keys", keys: [{ id: null }] },
    { execute_type: "full", keys: [{ id: 1 }] },
    { keys: [{ id: 1 }] },
  ])("rejects an invalid key build before sending it: %j", async (options) => {
    const f = mockFetch({ id: "t-1" });
    await expect(
      createBuildTask(ctx, { resource_id: "r-1", mode: "batch", ...options } as never),
    ).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });

  it("rejects streaming tasks before making a request", async () => {
    const f = mockFetch({ id: "t-1" });
    await expect(
      createBuildTask(ctx, {
        resource_id: "r-1",
        mode: "streaming",
      } as never),
    ).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });

  it("lists build tasks with server-side filters", async () => {
    const f = mockFetch({ entries: [], total_count: 0 });
    await listBuildTasks(ctx, {
      resourceId: "r-1",
      catalogId: "c-1",
      status: ["pending", "running"],
      mode: "batch",
      executeType: "incremental",
      sort: "last_progress_time",
      direction: "asc",
      limit: 5,
      offset: 10,
    });
    const u = new URL(firstCall(f)[0]);
    expect(u.pathname).toBe("/api/vega-backend/v1/build-tasks");
    expect(u.searchParams.get("resource_id")).toBe("r-1");
    expect(u.searchParams.get("catalog_id")).toBe("c-1");
    expect(u.searchParams.getAll("status")).toEqual(["pending", "running"]);
    expect(u.searchParams.has("active")).toBe(false);
    expect(u.searchParams.get("mode")).toBe("batch");
    expect(u.searchParams.get("execute_type")).toBe("incremental");
    expect(u.searchParams.get("sort")).toBe("last_progress_time");
    expect(u.searchParams.get("direction")).toBe("asc");
    expect(u.searchParams.get("limit")).toBe("5");
    expect(u.searchParams.get("offset")).toBe("10");
  });

  it("rejects removed build task sorting options before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      listBuildTasks(ctx, {
        orderBy: "updated_at",
        order: "asc",
      } as never),
    ).rejects.toThrow(/orderBy\/order were replaced by sort/);
    await expect(listBuildTasks(ctx, { sort: "update_time" } as never)).rejects.toThrow(
      /invalid build task sort/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("parses list entries as typed summaries while preserving forward-compatible fields", async () => {
    mockFetch({
      entries: [
        {
          id: "t-1",
          resource_id: "r-1",
          catalog_id: "c-1",
          status: "completed",
          mode: "batch",
          index_name: "vega-build-1",
          total_count: 10,
          synced_count: 10,
          synced_mark: "mark-1",
          creator: { id: "u-1", type: "user" },
          create_time: 100,
          start_time: 120,
          finish_time: 200,
          last_progress_time: 180,
          failure_detail: "detail-only",
          index_config: { features: [{ vector: {} }] },
        },
      ],
      total_count: 1,
    });

    const tasks = await listBuildTasks(ctx);
    expect(tasks).toEqual({
      entries: [
        {
          id: "t-1",
          resource_id: "r-1",
          catalog_id: "c-1",
          status: "completed",
          mode: "batch",
          index_name: "vega-build-1",
          total_count: 10,
          synced_count: 10,
          synced_mark: "mark-1",
          creator: { id: "u-1", type: "user" },
          create_time: 100,
          start_time: 120,
          finish_time: 200,
          last_progress_time: 180,
          failure_detail: "detail-only",
          index_config: { features: [{ vector: {} }] },
        },
      ],
      total_count: 1,
    });
    expectTypeOf(tasks.entries[0]?.index_name).toEqualTypeOf<string | undefined>();
  });

  it("keeps a list whose task reports a status or mode this SDK does not know", async () => {
    const summary = {
      id: "t-1",
      resource_id: "r-1",
      catalog_id: "c-1",
      status: "paused",
      mode: "micro_batch",
      execute_type: "delta",
      total_count: 0,
      synced_count: 0,
      synced_mark: "",
      creator: { id: "u-1", type: "user" },
      create_time: 100,
    };
    mockFetch({ entries: [summary], total_count: 1 });
    await expect(listBuildTasks(ctx)).resolves.toMatchObject({ entries: [summary] });
  });

  it("parses summaries without vectorized_count and preserves it from legacy responses", async () => {
    const summary = {
      id: "t-1",
      resource_id: "r-1",
      catalog_id: "c-1",
      status: "completed",
      mode: "batch",
      total_count: 10,
      synced_count: 10,
      synced_mark: "mark-1",
      creator: { id: "u-1", type: "user" },
      create_time: 100,
    };

    mockFetch({ entries: [summary], total_count: 1 });
    await expect(listBuildTasks(ctx)).resolves.toMatchObject({ entries: [summary] });

    mockFetch({ entries: [{ ...summary, vectorized_count: 8 }], total_count: 1 });
    await expect(listBuildTasks(ctx)).resolves.toMatchObject({
      entries: [{ ...summary, vectorized_count: 8 }],
    });
  });

  it("parses pending summaries without lifecycle timestamps", async () => {
    mockFetch({
      entries: [
        {
          id: "t-1",
          resource_id: "r-1",
          catalog_id: "c-1",
          status: "pending",
          mode: "batch",
          total_count: 0,
          synced_count: 0,
          synced_mark: "",
          creator: { id: "u-1", type: "user" },
          create_time: 100,
        },
      ],
      total_count: 1,
    });

    const result = await listBuildTasks(ctx);
    expect(result.entries[0]?.start_time).toBeUndefined();
    expect(result.entries[0]?.finish_time).toBeUndefined();
    expect(result.entries[0]?.last_progress_time).toBeUndefined();
  });

  it("exposes the complete build-task detail fields", async () => {
    mockFetch({
      id: "t-1",
      resource_id: "r-1",
      resource_name: "Orders",
      catalog_id: "c-1",
      catalog_name: "Production",
      mode: "batch",
      status: "failed",
      execute_type: "incremental",
      index_name: "vega-build-1",
      total_count: 10,
      synced_count: 8,
      synced_mark: "checkpoint-8",
      error_msg: "partial failure",
      creator: { id: "u-1", name: "User", type: "user" },
      create_time: 100,
      start_time: 120,
      finish_time: 200,
      last_progress_time: 180,
      failure_detail: "two rows failed",
      index_config: { primary_key_fields: ["id"] },
    });
    const task = await getBuildTask(ctx, "t-1");
    expect(task).toMatchObject({
      id: "t-1",
      resource_name: "Orders",
      catalog_name: "Production",
      execute_type: "incremental",
      index_name: "vega-build-1",
      synced_mark: "checkpoint-8",
      error_msg: "partial failure",
      creator: { id: "u-1", name: "User", type: "user" },
      create_time: 100,
      start_time: 120,
      finish_time: 200,
      last_progress_time: 180,
      failure_detail: "two rows failed",
    });
    expectTypeOf(task.index_name).toEqualTypeOf<string | undefined>();
    expectTypeOf(task.failure_detail).toEqualTypeOf<string | undefined>();
    expect(task.keys).toBeUndefined();
  });

  it("keeps precise primary keys in status responses without changing counter and time types", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"id":"t-1","status":"completed","execute_type":"keys","keys":[{"tenant_id":"warehouse","__proto__":42},{"tenant_id":"warehouse","__proto__":18446744073709551615}],"total_count":2,"synced_count":2,"create_time":1720000000999,"last_progress_time":9007199254740993}',
          ),
      ),
    );
    const task = await vega(ctx).buildStatus("t-1");
    expect(task.keys?.map(Object.entries)).toEqual([
      [
        ["tenant_id", "warehouse"],
        ["__proto__", 42],
      ],
      [
        ["tenant_id", "warehouse"],
        ["__proto__", 18446744073709551615n],
      ],
    ]);
    expectTypeOf(task.keys).toEqualTypeOf<Record<string, string | number | bigint>[] | undefined>();
    expect(task.total_count).toBe(2);
    expect(task.synced_count).toBe(2);
    expect(task.create_time).toBe(1720000000999);
    expect(typeof task.last_progress_time).toBe("number");
  });

  it("starts, stops, and deletes build tasks", async () => {
    const f = mockFetch({});
    await startBuildTask(ctx, "t-1", { reset: true });
    await stopBuildTask(ctx, "t-1");
    await deleteBuildTasks(ctx, ["t-1", "t-2"], {
      ignoreMissing: true,
    });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    expect(new URL(calls[0]?.[0] ?? "").pathname).toBe(
      "/api/vega-backend/v1/build-tasks/t-1/start",
    );
    expect(JSON.parse(calls[0]?.[1].body as string)).toEqual({ reset: true });
    expect(new URL(calls[1]?.[0] ?? "").pathname).toBe("/api/vega-backend/v1/build-tasks/t-1/stop");
    const deleteUrl = new URL(calls[2]?.[0] ?? "");
    expect(deleteUrl.pathname).toBe("/api/vega-backend/v1/build-tasks/t-1,t-2");
    expect(deleteUrl.searchParams.get("ignore_missing")).toBe("true");
    expect(deleteUrl.searchParams.has("delete_active_index")).toBe(false);
  });
});

describe("deleteCatalog", () => {
  it("returns a validated deletion impact for a dry run", async () => {
    const impact = {
      catalog_id: "c-1",
      can_delete: false,
      blockers: ["discover_tasks_running"],
      resources: 3,
      protected_resources: 0,
      build_tasks: { will_delete: 1, blocking: 0 },
      catalog_health_check_schedules: 1,
      discover_schedules: 1,
      discover_tasks: { will_delete: 2, blocking: 1 },
      semantic_understanding_tasks: { will_delete: 0, blocking: 0 },
    };
    const f = mockFetch(impact);

    const apiResult = deleteCatalog(ctx, "c-1", { dryRun: true });
    expectTypeOf(apiResult).resolves.toEqualTypeOf<CatalogDeletionImpact>();
    await expect(apiResult).resolves.toEqual(impact);

    const resourceResult = vega(ctx).deleteCatalog("c-1", { dryRun: true });
    expectTypeOf(resourceResult).resolves.toEqualTypeOf<CatalogDeletionImpact>();
    await expect(resourceResult).resolves.toEqual(impact);
    const call = firstCall(f);
    const url = new URL(call[0]);
    expect(url.pathname).toBe("/api/vega-backend/v1/catalogs/c-1");
    expect(url.searchParams.get("dry_run")).toBe("true");
    expect(call[1].method).toBe("DELETE");
  });

  it("accepts an empty catalog with zero deletion totals", async () => {
    const impact = {
      catalog_id: "empty",
      can_delete: true,
      blockers: [],
      resources: 0,
      protected_resources: 0,
      discover_schedules: 0,
      catalog_health_check_schedules: 0,
      build_tasks: { will_delete: 0, blocking: 0 },
      discover_tasks: { will_delete: 0, blocking: 0 },
      semantic_understanding_tasks: { will_delete: 0, blocking: 0 },
    };
    const f = mockFetch(impact);
    await expect(deleteCatalog(ctx, "empty", { dryRun: true })).resolves.toEqual(impact);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("rejects cancellation-only counts instead of treating them as deletion totals", async () => {
    mockFetch({
      catalog_id: "c-1",
      can_delete: true,
      blockers: [],
      resources: 0,
      protected_resources: 0,
      discover_schedules: 0,
      catalog_health_check_schedules: 0,
      build_tasks: { will_cancel: 1, blocking: 0 },
      discover_tasks: { will_cancel: 2, blocking: 0 },
      semantic_understanding_tasks: { will_cancel: 3, blocking: 0 },
    });
    await expect(deleteCatalog(ctx, "c-1", { dryRun: true })).rejects.toThrow(
      /build_tasks.will_delete/,
    );
  });

  it("performs a real deletion without sending dry_run", async () => {
    const f = mockFetch();

    const apiResult = deleteCatalog(ctx, "c-1");
    expectTypeOf(apiResult).resolves.toBeUndefined();
    await expect(apiResult).resolves.toBeUndefined();

    const resourceResult = vega(ctx).deleteCatalog("c-1");
    expectTypeOf(resourceResult).resolves.toBeUndefined();
    await expect(resourceResult).resolves.toBeUndefined();
    const url = new URL(firstCall(f)[0]);
    expect(url.searchParams.has("dry_run")).toBe(false);
  });

  it("rejects an invalid deletion impact at the API boundary", async () => {
    mockFetch({ catalog_id: "c-1", can_delete: true });

    const result = deleteCatalog(ctx, "c-1", { dryRun: true });
    await expect(result).rejects.toThrow(/may not support deletion preflight/);
    await expect(result).rejects.toThrow(/discover_schedules/);
  });

  it("preserves unknown deletion blockers for forward compatibility", async () => {
    type ImpactBlocker = CatalogDeletionImpact["blockers"][number];
    expectTypeOf<ImpactBlocker>().not.toEqualTypeOf<string>();
    expectTypeOf<"future_blocker">().toMatchTypeOf<ImpactBlocker>();

    const impact = {
      catalog_id: "c-1",
      can_delete: false,
      blockers: ["future_blocker"],
      resources: 1,
      protected_resources: 0,
      build_tasks: { will_delete: 0, blocking: 0 },
      catalog_health_check_schedules: 0,
      discover_schedules: 0,
      discover_tasks: { will_delete: 0, blocking: 0 },
      semantic_understanding_tasks: { will_delete: 0, blocking: 0 },
    };
    mockFetch(impact);

    await expect(deleteCatalog(ctx, "c-1", { dryRun: true })).resolves.toEqual(impact);
  });
});

describe("runSql", () => {
  it.each(["sql", "dsl"] as const)("POSTs %s without a dialect option", async (format) => {
    const fetchMock = mockFetch({ entries: [] });
    const body = {
      query_format: format,
      query:
        format === "sql"
          ? "SELECT * FROM {{r-1}}"
          : { resource_id: "r-1", query: { match_all: {} } },
    } as RawQueryRequest;
    await runSql(ctx, body);
    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toEqual(body);
    expectTypeOf<"input_dialect">().not.toMatchTypeOf<keyof SqlRawQueryRequest>();
  });

  it("preserves an unsafe BIGINT response value as native bigint", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('{"columns":[],"entries":[{"id_card":110101199001152345,"safe_id":42}]}', {
            status: 200,
          }),
      ),
    );

    await expect(
      runSql(ctx, {
        query: "SELECT id_card, safe_id FROM {{r-1}}",
        query_format: "sql",
      }),
    ).resolves.toEqual({
      columns: [],
      entries: [{ id_card: 110101199001152345n, safe_id: 42 }],
    });
  });

  it("POSTs an initial SQL query using the raw-query contract", async () => {
    const f = mockFetch({ rows: [] });
    await runSql(ctx, {
      query: "SELECT * FROM {{r-1}} LIMIT 5",
      query_format: "sql",
      paging: { mode: "cursor", limit: 1000, keep_alive_sec: 300 },
      query_timeout_sec: 60,
      need_total: true,
    });
    const call = firstCall(f);
    expect(new URL(call[0]).pathname).toBe("/api/vega-backend/v1/resources/query");
    expect(call[1].method).toBe("POST");
    const body = JSON.parse(call[1].body as string);
    expect(body.query).toBe("SELECT * FROM {{r-1}} LIMIT 5");
    expect(body).toEqual({
      query: "SELECT * FROM {{r-1}} LIMIT 5",
      query_format: "sql",
      paging: { mode: "cursor", limit: 1000, keep_alive_sec: 300 },
      query_timeout_sec: 60,
      need_total: true,
    });
  });

  it("passes a join of saved SQL and composite views through to Vega", async () => {
    const result = { columns: [], entries: [{ order_key: 7 }], paging: { next_cursor: "next" } };
    const f = mockFetch(result);
    const body = {
      query_format: "sql" as const,
      query:
        "SELECT q.order_key FROM {{saved_query}} q JOIN {{saved_composite}} c ON q.order_key = c.order_key",
      paging: { mode: "cursor" as const, limit: 20 },
    };
    await expect(runSql(ctx, body)).resolves.toEqual(result);
    expect(JSON.parse(firstCall(f)[1].body as string)).toEqual(body);
  });

  it("serializes an unsafe BIGINT DSL filter without rounding", async () => {
    const f = mockFetch({ rows: [] });
    await runSql(ctx, {
      query_format: "dsl",
      query: { term: { id_card: 110101199001152345n } },
    });

    expect(firstCall(f)[1].body).toContain("110101199001152345");
  });

  it("POSTs only the opaque cursor for a continuation", async () => {
    const f = mockFetch({ rows: [] });
    await runSql(ctx, { paging: { cursor: "cursor-1" }, need_total: true });
    const body = JSON.parse(firstCall(f)[1].body as string);
    expect(body).toEqual({ paging: { cursor: "cursor-1" }, need_total: true });
  });
});

describe("createCatalog", () => {
  it("preserves Catalog variable wrappers and the independent login request", async () => {
    const config = {
      base_url: "https://api.example.com",
      options: { timeout_seconds: 30, max_response_mib: 10 },
      variables: {
        token: { value: "example-token", sensitive: true },
        api_key: { value: "example-key", sensitive: true },
        app_id: { value: "app" },
        arbitrary: { value: "protected-input", sensitive: true },
        lcid: { value: "2052", sensitive: false },
        enabled: { value: false },
        literal_null: { value: "null" },
        empty: { value: "" },
        zero: { value: 0 },
        nested: { value: { region: "example", values: [0, false, null] } },
      },
      login_request: {
        request: {
          method: "POST",
          path: "/login",
          headers: { Authorization: "Bearer {{ token }}" },
          body: {
            type: "object",
            properties: { credential: { type: "string", value: "{{ arbitrary }}" } },
          },
        },
        response: {
          content_type: "application/json",
          statuses: {
            "200": {
              description: "Login response",
              schema: { type: "object" },
            },
            "400": { description: "Login rejected", schema: false, headers: {} },
          },
        },
        success_rule: { http_status: [200] },
      },
    };
    const f = mockFetch({ id: "api" });
    await createCatalog(ctx, { name: "API", connectorType: "http", connectorConfig: config });
    expect(JSON.parse(firstCall(f)[1].body as string).connector_config).toEqual(config);
    const response = JSON.parse(firstCall(f)[1].body as string).connector_config.login_request
      .response;
    expect(response.content_type).toBe("application/json");
    expect(response).not.toHaveProperty("headers");
    for (const status of Object.values(response.statuses)) {
      expect(status).not.toHaveProperty("content_type");
      expect(status).not.toHaveProperty("content");
    }
  });

  it("POSTs connector fields to /catalogs", async () => {
    const f = mockFetch({ id: "c-9" });
    await createCatalog(ctx, {
      name: "my-cat",
      connectorType: "mysql",
      connectorConfig: { host: "h" },
    });
    const call = firstCall(f);
    expect(new URL(call[0]).pathname).toBe("/api/vega-backend/v1/catalogs");
    const body = JSON.parse(call[1].body as string);
    expect(body.connector_type).toBe("mysql");
    expect(body.connector_config).toEqual({ host: "h" });
  });

  it("sends enabled explicitly, false when not asked for", async () => {
    const f = mockFetch({ id: "c-9" });
    await createCatalog(ctx, { name: "my-cat", connectorType: "mysql", connectorConfig: {} });
    expect(JSON.parse(firstCall(f)[1].body as string).enabled).toBe(false);
  });

  it("omits connector fields for a built-in catalog and marks it built_in", async () => {
    const f = mockFetch({ id: "c-9" });
    await createCatalog(ctx, { name: "logical", builtIn: true });
    expect(JSON.parse(firstCall(f)[1].body as string)).toEqual({
      name: "logical",
      enabled: false,
      built_in: true,
    });
  });

  it("rejects a connector type on a built-in catalog before any request", async () => {
    const f = mockFetch({ id: "c-9" });
    await expect(
      createCatalog(ctx, { name: "logical", builtIn: true, connectorType: "mysql" }),
    ).rejects.toThrow(/built-in/);
    await expect(createCatalog(ctx, { name: "physical" })).rejects.toThrow(/connectorType/);
    expect((f as unknown as { mock: { calls: CallArgs[] } }).mock.calls).toHaveLength(0);
  });

  it("sends allow_unhealthy and an initial health-check schedule", async () => {
    const f = mockFetch({ id: "c-9" });
    await createCatalog(
      ctx,
      {
        name: "my-cat",
        connectorType: "mysql",
        connectorConfig: { host: "h" },
        healthCheckSchedule: { mode: "enabled", cronExpr: "0 */2 * * *" },
      },
      { allowUnhealthy: true },
    );
    const call = firstCall(f);
    const url = new URL(call[0]);
    expect(url.searchParams.get("allow_unhealthy")).toBe("true");
    expect(JSON.parse(call[1].body as string).health_check_schedule).toEqual({
      mode: "enabled",
      cron_expr: "0 */2 * * *",
    });
  });
});

/** Serve a catalog detail read first, then `{}` for the write. */
function mockCatalogReadThenWrite(catalog: Record<string, unknown>): typeof fetch {
  const fn = vi.fn(async (_url: string, init: RequestInit = {}) =>
    (init.method ?? "GET") === "GET"
      ? new Response(JSON.stringify({ entries: [catalog] }), { status: 200 })
      : new Response("{}", { status: 200 }),
  );
  vi.stubGlobal("fetch", fn);
  return fn as unknown as typeof fetch;
}

const currentCatalog = {
  id: "c-9",
  name: "orders",
  type: "physical",
  enabled: true,
  connector_type: "mysql",
  category: "table",
  tags: ["prod", "sales"],
  description: "orders db",
  update_time: 1720000000999,
};

describe("updateCatalog", () => {
  it.each([true, false])(
    "passes through a login response wrapper with boolean status schema %s",
    async (schema) => {
      const config = {
        base_url: "https://api.example.com",
        login_request: {
          request: { method: "POST", path: "/login" },
          response: {
            content_type: "application/json",
            statuses: {
              "200": {
                description: "Login response",
                schema,
                headers: {},
              },
            },
          },
          success_rule: { http_status: [200] },
        },
      };
      const f = mockCatalogReadThenWrite({
        ...currentCatalog,
        connector_type: "http",
        category: "api",
        connector_config: config,
      });
      const client = vega(ctx);
      expect(firstCatalog(await client.getCatalog("c-9")).connector_config).toEqual(config);
      await client.updateCatalog("c-9", { connectorConfig: config });
      const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
      expect(calls.map(([, init]) => init.method ?? "GET")).toEqual(["GET", "GET", "PUT"]);
      const sent = JSON.parse(calls[2]?.[1].body as string).connector_config;
      expect(sent).toEqual(config);
      expect(sent.login_request.response.content_type).toBe("application/json");
      expect(sent.login_request.response.statuses["200"]).not.toHaveProperty("content_type");
      expect(sent.login_request.response.statuses["200"]).not.toHaveProperty("content");
    },
  );

  it("keeps precise integers and Draft 2020-12 status schemas in response wrapper writes", async () => {
    const config = {
      base_url: "https://api.example.com",
      login_request: {
        request: { method: "POST", path: "/login" },
        response: {
          content_type: "application/json",
          statuses: {
            "200": {
              description: "Login response",
              schema: {
                type: "object",
                $defs: { identity: { type: "integer", const: 9007199254740993n } },
                properties: { id: { $ref: "#/$defs/identity" } },
                additionalProperties: false,
              },
            },
          },
        },
        success_rule: { http_status: [200] },
      },
    };
    const created = mockFetch({ id: "api" });
    await vega(ctx).createCatalog({ name: "API", connectorType: "http", connectorConfig: config });
    const createBody = firstCall(created)[1].body as string;
    expect(createBody).toContain('"const":9007199254740993');
    expect(parseBigIntJSON(createBody)).toMatchObject({ connector_config: config });

    const updated = mockCatalogReadThenWrite({
      ...currentCatalog,
      connector_type: "http",
      category: "api",
    });
    await vega(ctx).updateCatalog("c-9", { connectorConfig: config });
    const calls = (updated as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const updateBody = calls[1]?.[1].body as string;
    expect(updateBody).toContain('"const":9007199254740993');
    const sent = parseBigIntJSON(updateBody) as { connector_config: typeof config };
    expect(sent.connector_config).toEqual(config);
  });

  it("keeps tags and description it was not given, and locks on the read update_time", async () => {
    const f = mockCatalogReadThenWrite(currentCatalog);
    await updateCatalog(ctx, "c-9", { name: "renamed" });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    expect(calls.map(([, init]) => init.method ?? "GET")).toEqual(["GET", "PUT"]);
    expect(JSON.parse(calls[1]?.[1].body as string)).toEqual({
      id: "c-9",
      name: "renamed",
      connector_type: "mysql",
      enabled: true,
      tags: ["prod", "sales"],
      description: "orders db",
      expected_update_time: 1720000000999,
    });
  });

  it("refuses to PUT without a lock version when the catalog carries no update_time", async () => {
    const { update_time: _omit, ...withoutTime } = currentCatalog;
    const f = mockCatalogReadThenWrite(withoutTime);
    await expect(updateCatalog(ctx, "c-9", { name: "renamed" })).rejects.toThrow(
      /expectedUpdateTime/,
    );
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    expect(calls).toHaveLength(1);
  });

  it("sends a full PUT body with the path id and allow_unhealthy", async () => {
    const f = mockCatalogReadThenWrite(currentCatalog);
    await updateCatalog(
      ctx,
      "c-9",
      {
        name: "renamed",
        connectorType: "mysql",
        connectorConfig: { host: "new-host" },
        enabled: false,
        tags: [],
        description: "",
        expectedUpdateTime: 1720000000123,
      },
      { allowUnhealthy: true },
    );
    const call = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls[1] as CallArgs;
    const url = new URL(call[0]);
    expect(url.pathname).toBe("/api/vega-backend/v1/catalogs/c-9");
    expect(url.searchParams.get("allow_unhealthy")).toBe("true");
    expect(call[1].method).toBe("PUT");
    expect(JSON.parse(call[1].body as string)).toEqual({
      id: "c-9",
      name: "renamed",
      connector_type: "mysql",
      connector_config: { host: "new-host" },
      enabled: false,
      tags: [],
      description: "",
      expected_update_time: 1720000000123,
    });
  });
});

describe("catalog connection tests", () => {
  it("preflights an unpersisted connector configuration", async () => {
    const f = mockFetch({ success: true, message: "connected" });
    await expect(
      testCatalogConnectionConfig(ctx, {
        connectorType: "postgresql",
        connectorConfig: { host: "db.example.com" },
      }),
    ).resolves.toEqual({ success: true, message: "connected" });
    const call = firstCall(f);
    expect(new URL(call[0]).pathname).toBe("/api/vega-backend/v1/catalogs/test-connection");
    expect(JSON.parse(call[1].body as string)).toEqual({
      connector_type: "postgresql",
      connector_config: { host: "db.example.com" },
    });
  });

  it("returns a persisted catalog's business failure result", async () => {
    const f = mockFetch({ success: false, message: "connection refused" });
    await expect(testCatalogConnection(ctx, "c 9")).resolves.toEqual({
      success: false,
      message: "connection refused",
    });
    expect(new URL(firstCall(f)[0]).pathname).toBe(
      "/api/vega-backend/v1/catalogs/c%209/test-connection",
    );
  });

  it("rejects a malformed connection-test response", async () => {
    mockFetch({ message: "missing success" });
    await expect(testCatalogConnection(ctx, "c-9")).rejects.toThrow();
  });
});

describe("catalog health-check schedule", () => {
  const response = {
    catalog_id: "c-9",
    mode: "enabled",
    cron_expr: "0 */2 * * *",
    last_run: 100,
    next_run: 200,
    update_time: 150,
  };

  it("gets and parses the dedicated schedule", async () => {
    const f = mockFetch(response);
    await expect(getCatalogHealthCheckSchedule(ctx, "c-9")).resolves.toEqual(response);
    expect(new URL(firstCall(f)[0]).pathname).toBe(
      "/api/vega-backend/v1/catalogs/c-9/health-check-schedule",
    );
  });

  it("updates the schedule without sending cron outside enabled mode", async () => {
    const f = mockFetch({ ...response, mode: "disabled", next_run: 0 });
    await updateCatalogHealthCheckSchedule(ctx, "c-9", {
      mode: "disabled",
      expectedUpdateTime: 150,
    });
    const call = firstCall(f);
    expect(call[1].method).toBe("PUT");
    expect(JSON.parse(call[1].body as string)).toEqual({
      mode: "disabled",
      expected_update_time: 150,
    });
  });
});
