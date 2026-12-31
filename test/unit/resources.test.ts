import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  type Resource,
  type ResourceSummary,
  createResource,
  createResourceDocument,
  createResourceRaw,
  deleteResource,
  deleteResourceDocuments,
  deleteResourceDocumentsByFilter,
  deleteResourceDocumentsBySelector,
  disableResource,
  enableResource,
  findResource,
  firstResource,
  getResource,
  getResourceDocuments,
  listResources,
  queryResource,
  updateResource,
  updateResourceRaw,
  upsertResourceDocument,
} from "../../src/api/resources.js";
import type {
  APIResourcePreview,
  CompositeLogicalViewDefinition,
  CompositeViewResourceNode,
  CreateResourceRequest,
  PreviewAPIResourceRequest,
  PreviewResourceRequest,
  ResourceIndexConfig,
  ResourceLocalStatus,
  ResourcePreview,
  ResourceProperty,
  ResourcePropertyUpdate,
  SQLQueryViewProperty,
  UpdateResourceOptions,
} from "../../src/index.js";
import { resources } from "../../src/resources/resources.js";
import type { RequestContext } from "../../src/types.js";
import { HttpError, InputError } from "../../src/utils/errors.js";
import { Decimal, stringifyBigIntJSON } from "../../src/utils/json-bigint.js";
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

function delayedResponse(
  signal: AbortSignal | null | undefined,
  delayMs: number,
  response: Response,
) {
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(response), delayMs);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function resourceFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "r-1",
    catalog_id: "c-1",
    name: "orders",
    category: "table",
    status: "active",
    enabled: true,
    local_status: "unavailable",
    source_identifier: "orders",
    creator: { id: "u-1", type: "user" },
    create_time: 1,
    updater: { id: "u-1", type: "user" },
    update_time: 2,
    ...overrides,
  };
}
function firstCall(fetchMock: typeof fetch): CallArgs {
  const args = (fetchMock as unknown as { mock: { calls: CallArgs[] } }).mock.calls[0];
  if (!args) throw new Error("fetch not called");
  return args;
}

afterEach(() => vi.unstubAllGlobals());

describe("API resource draft preview", () => {
  const draft = {
    catalog_id: "catalog",
    category: "api",
    api_effect_type: "read",
    api_definition: { request: { method: "GET", path: "/orders" } },
    api_validation: { paging: { mode: "single", offset: 0, limit: 2 } },
  } satisfies PreviewAPIResourceRequest;

  it("sends the draft without either schema and preserves response contract numbers", async () => {
    const preciseAmount = "1234567890.123456789012345678";
    const response = `{
      "api_preview":{"status_code":200,"content_type":"application/json","state":"ready"},
      "api_definition":{"response":{"content_type":"application/json","statuses":{"200":{
        "description":"Observed response","schema":{"type":"array","minimum":${preciseAmount}},"result_rows":""
      }}}},
      "schema_definition":[{"name":"amount","original_name":"amount","type":"float","filterable":false}],
      "entries":[{"amount":${preciseAmount},"id":9007199254740993}]
    }`;
    const fetchMock = vi.fn(async () => new Response(response));
    vi.stubGlobal("fetch", fetchMock);
    const client = resources(ctx);

    const preview = await client.preview(draft);
    expectTypeOf(preview).toEqualTypeOf<APIResourcePreview>();
    const [url, init] = firstCall(fetchMock);
    expect(new URL(url).pathname).toBe("/api/vega-backend/v1/resources/preview");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual(draft);
    expect(preview.api_preview.state).toBe("ready");
    expect(preview.schema_definition[0]).toMatchObject({
      original_name: "amount",
      filterable: false,
    });
    const candidate = preview.api_definition?.response.statuses["200"];
    expect(candidate?.result_rows).toBe("");
    expect((candidate?.schema as { minimum: unknown }).minimum).toEqual(new Decimal(preciseAmount));
    expect(typeof preview.entries[0]?.amount).toBe("number");
    expect(preview.entries[0]?.id).toBe(9007199254740993n);
    expect((await client.preview(draft, { preciseNumbers: true })).entries[0]?.amount).toEqual(
      new Decimal(preciseAmount),
    );
  });

  it.each([{}, { api_definition: null }])(
    "reuses a saved definition with %j",
    async (definition) => {
      const edit = {
        id: "orders",
        catalog_id: draft.catalog_id,
        category: "api",
        api_effect_type: "read",
        ...definition,
      } satisfies PreviewAPIResourceRequest;
      const empty = {
        schema_definition: [],
        entries: [],
        api_preview: { status_code: 204, content_type: "", state: "provide_schema" },
      };
      const fetchMock = mockFetch(empty);

      await expect(resources(ctx).preview(edit)).resolves.toEqual(empty);
      expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toEqual(edit);
    },
  );

  it("passes explicit null api_validation through as a draft without sample inputs", async () => {
    const withoutSample = { ...draft, api_validation: null } satisfies PreviewAPIResourceRequest;
    const empty = {
      schema_definition: [],
      entries: [],
      api_preview: { status_code: 204, content_type: "", state: "provide_schema" },
    };
    const fetchMock = mockFetch(empty);

    await expect(resources(ctx).preview(withoutSample)).resolves.toEqual(empty);
    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toEqual(withoutSample);
  });

  it.each([
    { validation: { paging: { limit: 3 } }, api_validation: undefined },
    { validation: null, api_validation: draft.api_validation },
  ])("rejects a legacy validation key before sending %j", async (validationFields) => {
    const fetchMock = mockFetch({
      schema_definition: [],
      entries: [],
      api_preview: { status_code: 204, content_type: "", state: "provide_schema" },
    });
    const preview = resources(ctx).preview({ ...draft, ...validationFields });

    await expect(preview).rejects.toBeInstanceOf(InputError);
    await expect(preview).rejects.toThrow(/Rename validation to api_validation/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns alternative paths and forwards the selected root path unchanged", async () => {
    const ambiguous = {
      schema_definition: [],
      entries: [],
      api_definition: {
        response: {
          content_type: "application/json",
          statuses: {
            200: { description: "Observed response", schema: { type: "object" } },
          },
        },
      },
      api_preview: {
        status_code: 200,
        content_type: "application/json",
        state: "choose_result_rows",
        result_rows_candidates: ["", "$.items", "$.orders"],
      },
    };
    const fetchMock = mockFetch(ambiguous);
    const client = resources(ctx);
    await expect(client.preview(draft)).resolves.toEqual(ambiguous);

    const selected = {
      ...draft,
      api_definition: {
        ...draft.api_definition,
        response: { content_type: "application/json", statuses: { 200: { result_rows: "" } } },
      },
    } satisfies PreviewAPIResourceRequest;
    await client.preview(selected);
    expect(JSON.parse(vi.mocked(fetchMock).mock.calls[1]?.[1]?.body as string)).toEqual(selected);
  });

  it("rejects writes, new drafts without an operation, and cursor paging before sending", async () => {
    const fetchMock = mockFetch();
    const client = resources(ctx);
    // @ts-expect-error runtime callers must also request a read-only preview
    await expect(client.preview({ ...draft, api_effect_type: "write" })).rejects.toThrow(/read/);
    // @ts-expect-error a new draft needs its request definition
    await expect(client.preview({ ...draft, api_definition: undefined })).rejects.toThrow(
      /request/,
    );
    // @ts-expect-error only an edit can reuse a saved definition
    await expect(client.preview({ ...draft, api_definition: null })).rejects.toThrow(/request/);
    // @ts-expect-error replacement definitions need their own request even on edit
    await expect(client.preview({ ...draft, id: "orders", api_definition: {} })).rejects.toThrow(
      /request/,
    );
    await expect(
      client.preview({ ...draft, api_definition: { request: { method: "GET", path: "" } } }),
    ).rejects.toThrow(/request/);
    await expect(
      client.preview({ ...draft, api_validation: { paging: { mode: "single", cursor: "x" } } }),
    ).rejects.toThrow(/single-page/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("API resource save validation timeout", () => {
  const apiDefinition = {
    request: { method: "GET", path: "/orders" },
    response: {
      content_type: "application/json" as const,
      statuses: { "200": { description: "OK", schema: true, result_rows: "" } },
    },
    success_rule: { http_status: [200] },
  };
  const schema = [
    {
      name: "id",
      original_name: "ID",
      type: "integer",
      filterable: true,
      attributes: { maximum: 9007199254740993n, minimum: 0 },
    },
  ];
  const body = {
    category: "api",
    catalog_id: "c-1",
    name: "orders",
    api_effect_type: "read",
  };
  const updateBody = { id: "r-1", name: body.name, expected_update_time: 42 };
  function mockSave(delay: number, currentSchema: ResourceProperty[] = schema) {
    const current = resourceFixture({ ...body, schema_definition: currentSchema });
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      if (init.method === "GET") {
        return Promise.resolve(new Response(stringifyBigIntJSON({ entries: [current] })));
      }
      return delayedResponse(
        init.signal,
        delay,
        init.method === "POST" ? Response.json({ id: "r-1" }) : new Response(null, { status: 204 }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it.each([
    [
      "typed create",
      () =>
        createResource(ctx, {
          catalogId: "c-1",
          name: "orders",
          category: "api",
          apiEffectType: "read",
          apiDefinition,
          schemaDefinition: schema,
        }),
    ],
    [
      "raw create",
      () =>
        createResourceRaw(ctx, {
          ...body,
          api_definition: apiDefinition,
          schema_definition: schema,
        }),
    ],
    ["typed definition replacement", () => updateResource(ctx, "r-1", { apiDefinition })],
    [
      "typed mapping update",
      () =>
        updateResource(ctx, "r-1", {
          schemaDefinition: [
            { ...schema[0]!, attributes: { maximum: 9007199254740992n, minimum: 0 } },
          ],
        }),
    ],
    [
      "raw definition replacement",
      () => updateResourceRaw(ctx, "r-1", { ...updateBody, api_definition: apiDefinition }),
    ],
    [
      "raw mapping update",
      () => updateResourceRaw(ctx, "r-1", { ...updateBody, schema_definition: schema }),
    ],
  ] as const)("lets a slow %s complete within the preview budget", async (_name, submit) => {
    vi.useFakeTimers();
    try {
      const fetchMock = mockSave(149_000);
      const result = submit().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(149_000);
      expect(await result).not.toBeInstanceOf(Error);
      expect(
        fetchMock.mock.calls.filter(([, init]) => init.method === "POST" || init.method === "PUT"),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["typed resource metadata", () => updateResource(ctx, "r-1", { description: "edited" })],
    [
      "typed field metadata",
      () =>
        updateResource(ctx, "r-1", {
          schemaDefinition: [
            {
              ...schema[0]!,
              display_name: "Order ID",
              description: "Edited label",
              attributes: { minimum: 0, maximum: 9007199254740993n },
            },
          ],
        }),
    ],
    [
      "raw resource metadata",
      () =>
        updateResourceRaw(ctx, "r-1", {
          ...updateBody,
          description: "edited",
          api_definition: null,
          logical_view_definition: null,
          schema_definition: null,
        }),
    ],
  ] as const)("uses the default deadline for %s", async (_name, submit) => {
    vi.useFakeTimers();
    try {
      mockSave(31_200);
      const result = submit().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(31_200);
      expect(await result).toMatchObject({ name: "AbortError" });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { name: "_id", originalName: "_id", needsProbe: true },
    { name: "_score", originalName: "_score", needsProbe: true },
    { name: "field_score_2", originalName: "_score", needsProbe: false },
  ])(
    "uses the deadline for a display-name edit of $name",
    async ({ name, originalName, needsProbe }) => {
      vi.useFakeTimers();
      try {
        const field = { name, original_name: originalName, type: "integer", filterable: true };
        const delay = needsProbe ? 149_000 : 31_200;
        mockSave(delay, [field]);
        const result = updateResource(ctx, "r-1", {
          schemaDefinition: [{ ...field, display_name: "Display label" }],
        }).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(delay);
        if (needsProbe) expect(await result).not.toBeInstanceOf(Error);
        else expect(await result).toMatchObject({ name: "AbortError" });
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe("ResourceLocalStatus", () => {
  it("is exported from the SDK entry point", () => {
    expectTypeOf<ResourceLocalStatus>().toEqualTypeOf<
      "unavailable" | "available" | "readonly" | "stale"
    >();
    expectTypeOf<ResourceIndexConfig["default_keyword_ignore_above"]>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<Resource["row_count_time"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ResourceSummary["row_count_time"]>().toEqualTypeOf<unknown>();
    expectTypeOf<Resource["row_count"]>().toEqualTypeOf<number | bigint | undefined>();
    expectTypeOf<Resource["estimated_row_count"]>().toEqualTypeOf<number | bigint | undefined>();
    expectTypeOf<ResourceProperty["filterable"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<ResourcePropertyUpdate["filterable"]>().toEqualTypeOf<boolean>();
    expectTypeOf<
      NonNullable<UpdateResourceOptions["schemaDefinition"]>[number]
    >().toEqualTypeOf<ResourcePropertyUpdate>();
  });
});

describe("Custom SQL logical views", () => {
  const definition = {
    query_format: "sql" as const,
    query: "SELECT id, SUBSTR(order_no, 1, 2) AS region FROM {{orders}}",
  };
  const schemaDefinition = [
    { name: "id", type: "integer", filterable: true },
    {
      name: "region",
      type: "string",
      display_name: "Region code",
      description: "Prefix of the order number",
      filterable: false,
    },
  ];
  const create: CreateResourceRequest = {
    category: "logical_view",
    logicalType: "query",
    name: "regions",
    catalogId: "c-1",
    logicalViewDefinition: definition,
    schemaDefinition,
  };

  it("creates views with the previewed schema in order and drops read-only property details", async () => {
    expectTypeOf<ResourcePreview["schema_definition"][number]>().toExtend<SQLQueryViewProperty>();
    expectTypeOf<SQLQueryViewProperty["features"]>().toEqualTypeOf<ResourceProperty["features"]>();
    const vector = { feature_type: "vector", config: { embedding_model: "m-1" } };
    const schemaWithFeatures = [
      schemaDefinition[0]!,
      { ...schemaDefinition[1]!, features: [vector] },
    ];
    mockFetch({
      schema_definition: [
        { ...schemaDefinition[0]!, features: null, original_name: "read-only name" },
        {
          ...schemaDefinition[1]!,
          features: [{ ...vector, config: { ...vector.config, dimension: 768 } }],
          original_name: "read-only name",
        },
      ],
      entries: [],
    });
    const preview = await resources(ctx).preview({
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: definition,
    });
    const fetchMock = mockFetch({ id: "r-1" });
    const logicalViewDefinition = { ...definition, source_resource_ids: ["stale-source"] };
    await resources(ctx).create({
      ...create,
      logicalViewDefinition,
      schemaDefinition: preview.schema_definition,
    });
    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toEqual({
      category: "logical_view",
      logical_type: "query",
      name: "regions",
      catalog_id: "c-1",
      logical_view_definition: definition,
      schema_definition: schemaWithFeatures,
    });
  });

  it("omits built-in status from the external SQL view create request", async () => {
    const fetchMock = mockFetch({ id: "r-1" });
    const draft = { ...create, builtIn: true };

    await resources(ctx).create(draft);

    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).not.toHaveProperty("built_in");
  });

  it.each(["POST", "PUT"] as const)("waits for query view validation on %s", async (method) => {
    vi.useFakeTimers();
    try {
      const current = resourceFixture({
        category: "logical_view",
        logical_type: "query",
        logical_view_definition: definition,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
          if (init.method === "GET") return Response.json({ entries: [current] });
          expect(init.method).toBe(method);
          const response =
            method === "POST"
              ? Response.json({ id: current.id }, { status: 201 })
              : new Response(null, { status: 204 });
          return delayedResponse(init.signal, 60_000, response);
        }),
      );

      const write =
        method === "POST"
          ? resources(ctx).create(create)
          : resources(ctx).update(current.id, { name: "renamed", schemaDefinition });
      const result = write.catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(60_000);
      await expect(result).resolves.toEqual(method === "POST" ? { id: current.id } : undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { kind: "query", viewDefinition: definition, needsProbe: true },
    {
      kind: "query with an ignored derived source ID",
      viewDefinition: { ...definition, source_resource_id: "orders" },
      needsProbe: true,
    },
    {
      kind: "derived",
      viewDefinition: { source_resource_id: "orders" },
      needsProbe: false,
    },
  ])("uses the deadline for a raw $kind view update", async ({ viewDefinition, needsProbe }) => {
    vi.useFakeTimers();
    try {
      const body = {
        id: "r-1",
        name: "regions",
        expected_update_time: 42,
        logical_view_definition: viewDefinition,
        schema_definition: schemaDefinition,
      };
      const fetchMock = vi.fn<typeof fetch>((_url, init) =>
        delayedResponse(init?.signal, 60_000, new Response(null, { status: 204 })),
      );
      vi.stubGlobal("fetch", fetchMock);
      const result = updateResourceRaw(ctx, body.id, body).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(60_000);
      if (needsProbe) await expect(result).resolves.toBeUndefined();
      else await expect(result).resolves.toMatchObject({ name: "AbortError" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = firstCall(fetchMock);
      expect(init.method).toBe("PUT");
      expect(JSON.parse(init.body as string)).toEqual(body);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { ...definition, query: " " },
    { query_format: "dsl", query: { resource_id: "orders" } },
    { ...definition, source_resource_id: "orders" },
    { ...definition, filter_condition: { operation: "true" } },
  ])("rejects malformed SQL definitions before writing", async (invalid) => {
    const fetchMock = mockFetch();
    await expect(
      resources(ctx).create({ ...create, logicalViewDefinition: invalid } as CreateResourceRequest),
    ).rejects.toThrow(InputError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    [],
    [{ name: "id", type: "integer" }],
    [{ name: "id", filterable: false }],
    [{ name: "id", type: "integer", filterable: false, description: false }],
  ])("rejects an absent or malformed SQL view schema before create", async (invalid) => {
    const fetchMock = mockFetch();
    await expect(
      resources(ctx).create({
        ...create,
        schemaDefinition: invalid,
      } as unknown as CreateResourceRequest),
    ).rejects.toThrow(/schemaDefinition/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { name: "renamed", schemaDefinition },
    {
      logicalViewDefinition: {
        ...definition,
        query: "SELECT id FROM {{archive}}",
        source_resource_ids: ["orders"],
      },
      schemaDefinition: [schemaDefinition[0]!],
    },
  ])("sends the explicitly confirmed schema and uses the read version", async (patch) => {
    const current = resourceFixture({
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: { ...definition, source_resource_ids: ["stale-source"] },
      schema_definition: [{ name: "region", type: "string" }],
      source_resources: [{ id: "orders", name: "Orders" }],
    });
    const f = vi.fn(
      async (_url: string, init: RequestInit) =>
        new Response(
          JSON.stringify(init.method === "PUT" ? {} : { entries: [current], total_count: 1 }),
        ),
    );
    vi.stubGlobal("fetch", f);
    await resources(ctx).update("r-1", patch);
    const body = JSON.parse(f.mock.calls[1]![1].body as string);
    expect(body.logical_view_definition).toEqual({
      ...definition,
      query: patch.logicalViewDefinition?.query ?? definition.query,
    });
    expect(body.expected_update_time).toBe(2);
    expect(body.schema_definition).toEqual(patch.schemaDefinition);
    expect(body).not.toHaveProperty("source_resources");
  });

  it("keeps saved features only for matching previewed fields that omit them", async () => {
    const region = schemaDefinition[1]!;
    const vector = { feature_type: "vector", config: { embedding_model: "m-1" } };
    const previousDefinition = { ...definition, query: "SELECT status, region FROM {{orders}}" };
    const current = resourceFixture({
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: previousDefinition,
      schema_definition: [
        { ...region, features: [{ ...vector, config: { ...vector.config, dimension: 768 } }] },
        {
          name: "status",
          type: "string",
          filterable: true,
          features: [{ feature_type: "keyword", config: { ignore_above: 512 } }],
        },
      ],
    });
    const nextDefinition = {
      ...definition,
      query: "SELECT status_code AS status, region FROM {{orders}}",
    };
    const previewed = [{ name: "status", type: "integer", filterable: true }, region];
    mockFetch({
      schema_definition: previewed.map((field) => ({ ...field, features: null })),
      entries: [],
    });
    const sdk = resources(ctx);
    const preview = await sdk.preview({
      id: "r-1",
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: nextDefinition,
    });
    const fetchMock = mockFetch({ entries: [current] });
    await sdk.update("r-1", {
      logicalViewDefinition: nextDefinition,
      schemaDefinition: preview.schema_definition,
    });
    const [, put] = vi.mocked(fetchMock).mock.calls;
    expect(JSON.parse(put?.[1]?.body as string).schema_definition).toEqual([
      previewed[0],
      { ...region, features: [vector] },
    ]);
  });

  it("requires explicit schema confirmation on update rather than reusing the read schema", async () => {
    const fetchMock = mockFetch({
      entries: [
        resourceFixture({
          category: "logical_view",
          logical_type: "query",
          logical_view_definition: definition,
          schema_definition: schemaDefinition,
        }),
      ],
    });
    await expect(resources(ctx).update("r-1", { name: "renamed" })).rejects.toThrow(
      /schemaDefinition/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(firstCall(fetchMock)[1].method).toBe("GET");
  });

  it("returns a save-time schema mismatch without replaying or replacing the confirmed schema", async () => {
    const body = JSON.stringify({ error_code: "VegaBackend.LogicalView.SchemaMismatch" });
    const fetchMock = vi.fn(async () => new Response(body, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(resources(ctx).create(create)).rejects.toMatchObject({
      name: "HttpError",
      status: 409,
      body,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(firstCall(fetchMock as unknown as typeof fetch)[1].body as string),
    ).toMatchObject({
      schema_definition: schemaDefinition,
    });
  });

  it("previews edits with a typed output schema even when nothing matches", async () => {
    const preview = {
      entries: [],
      schema_definition: [{ name: "region", type: "string", filterable: true }],
    };
    const fetchMock = mockFetch(preview);
    const draft = {
      id: "r-1",
      catalog_id: "c-1",
      category: "logical_view" as const,
      logical_type: "query" as const,
      logical_view_definition: { ...definition, source_resource_ids: ["stale-source"] },
      name: "Edited view",
      tags: ["draft"],
      enabled: false,
      description: "Draft description",
      index_config: { primary_key_fields: ["region"] },
    };
    await expect(
      resources(ctx).preview({ ...draft, expected_update_time: 1, schema_definition: null }),
    ).resolves.toEqual(preview);
    const [url, init] = firstCall(fetchMock);
    expect(new URL(url).pathname).toBe("/api/vega-backend/v1/resources/preview");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      ...draft,
      logical_view_definition: definition,
      expected_update_time: 1,
    });
  });

  it("preserves binary metadata and JSON null in preview rows", async () => {
    const preview = {
      schema_definition: [
        { name: "payload", type: "binary", filterable: false },
        { name: "properties", type: "json", filterable: false },
      ],
      entries: [{ payload: { mode: "metadata", byte_length: 2 }, properties: null }],
    };
    mockFetch(preview);
    await expect(
      resources(ctx).preview({
        catalog_id: "c-1",
        category: "logical_view",
        logical_type: "query",
        logical_view_definition: {
          query_format: "sql",
          query: "SELECT payload, properties FROM {{orders}}",
        },
      }),
    ).resolves.toEqual(preview);
  });

  it("rejects a preview where an output field omits filterable", async () => {
    const fetchMock = mockFetch({
      schema_definition: [
        { name: "payload", type: "binary", filterable: false },
        { name: "region", type: "string" },
      ],
      entries: [],
    });

    await expect(
      resources(ctx).preview({
        catalog_id: "c-1",
        category: "logical_view",
        logical_type: "query",
        logical_view_definition: {
          query_format: "sql",
          query: "SELECT payload, region FROM {{orders}}",
        },
      }),
    ).rejects.toMatchObject({
      name: "ZodError",
      issues: [
        expect.objectContaining({
          code: "invalid_type",
          expected: "boolean",
          path: ["schema_definition", 1, "filterable"],
        }),
      ],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("preserves exact fractional preview values when requested", async () => {
    const value = "1234567890123456.78";
    const body = `{"schema_definition":[{"name":"amount","type":"decimal","filterable":true}],"entries":[{"amount":${value}}]}`;
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) => new Response(body, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const draft = {
      catalog_id: "c-1",
      category: "logical_view" as const,
      logical_type: "query" as const,
      logical_view_definition: {
        query_format: "sql" as const,
        query: "SELECT amount FROM {{orders}}",
      },
    };

    const ordinary = await resources(ctx).preview(draft);
    expect(ordinary.entries[0]?.amount).toBe(Number(value));

    const exact = await resources(ctx).preview(draft, { preciseNumbers: true });
    const amount = exact.entries[0]?.amount;
    expect(amount).toBeInstanceOf(Decimal);
    expect(String(amount)).toBe(value);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(JSON.parse(init.body as string)).toEqual(draft);
    }
  });

  it("preserves a column named __proto__ in preview rows", async () => {
    const preview = {
      schema_definition: [{ name: "__proto__", type: "string", filterable: true }],
      entries: [{ ["__proto__"]: "sample" }],
    };
    mockFetch(preview);

    const result = await resources(ctx).preview({
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: {
        query_format: "sql",
        query: "SELECT order_no AS __proto__ FROM {{orders}}",
      },
    });

    expect(result).toEqual(preview);
    expect(Object.hasOwn(result.entries[0]!, "__proto__")).toBe(true);
  });

  it("waits for both server-side preview queries", async () => {
    vi.useFakeTimers();
    try {
      const preview = { schema_definition: schemaDefinition, entries: [] };
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: string, init: RequestInit) =>
          delayedResponse(init.signal, 120_000, Response.json(preview)),
        ),
      );

      const result = resources(ctx)
        .preview({
          catalog_id: "c-1",
          category: "logical_view",
          logical_type: "query",
          logical_view_definition: definition,
        })
        .catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(120_000);
      await expect(result).resolves.toEqual(preview);
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates the preview concurrency error without replaying the POST", async () => {
    const body = JSON.stringify({ error_code: "VegaBackend.Query.ConcurrencyLimitExceeded" });
    const fetchMock = vi.fn(async () => new Response(body, { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      resources(ctx).preview({
        catalog_id: "c-1",
        category: "logical_view",
        logical_type: "query",
        logical_view_definition: definition,
      }),
    ).rejects.toMatchObject({ name: "HttpError", status: 429, body });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported resource drafts and explicit SQL schemas before sending", async () => {
    const fetchMock = mockFetch({});
    const draft = {
      catalog_id: "c-1",
      category: "logical_view" as const,
      logical_type: "query" as const,
      logical_view_definition: definition,
    };
    await expect(resources(ctx).preview({ ...draft, catalog_id: "" })).rejects.toThrow(
      /catalog_id/,
    );
    // @ts-expect-error runtime callers can submit resource categories other than logical views
    await expect(resources(ctx).preview({ ...draft, category: "file" })).rejects.toThrow(
      /query logical views/,
    );
    // @ts-expect-error SQL previews infer their output schema
    await expect(resources(ctx).preview({ ...draft, schema_definition: [] })).rejects.toThrow(
      /infers/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the current source names and keeps unresolved sources by ID", async () => {
    const sources = [{ id: "orders", name: "Current orders" }, { id: "archive" }];
    mockFetch({
      entries: [
        resourceFixture({
          category: "logical_view",
          logical_type: "query",
          logical_view_definition: definition,
          source_resources: sources,
        }),
      ],
    });
    const result = await resources(ctx).get("r-1");
    expect(result.entries[0]?.source_resources).toEqual(sources);
    expectTypeOf<Resource["source_resources"]>().toEqualTypeOf<
      { id: string; name?: string }[] | undefined
    >();
  });
});

describe("composite logical views", () => {
  const orders = {
    id: "recent",
    type: "resource",
    resource_id: "orders",
    columns: [{ source_field: "order_no", output_field: "order_id" }],
    filter_condition: { field: "active", operation: "eq", value: true },
  } satisfies CompositeViewResourceNode;
  const join = {
    id: "joined",
    type: "left_join",
    left: orders,
    right: { id: "customer", type: "resource", resource_id: "customers", columns: [] },
    on: [{ left_field: "customer_id", right_field: "customer_id" }],
  } satisfies CompositeLogicalViewDefinition;
  const union = {
    id: "combined",
    type: "union_all",
    inputs: [
      orders,
      { ...orders, id: "archive", resource_id: "orders-archive" },
      { ...orders, id: "future", resource_id: "orders-future" },
    ],
    filter_condition: { field: "order_id", operation: "gt", value: 0 },
  } satisfies CompositeLogicalViewDefinition;
  const schema = [{ name: "order_id", type: "integer", filterable: false }];
  const draft = {
    catalog_id: "c-1",
    category: "logical_view",
    logical_type: "composite",
    logical_view_definition: join,
  } satisfies PreviewResourceRequest;

  it.each([join, union])("round-trips a $type draft from preview to create", async (definition) => {
    const previewBody = { ...draft, logical_view_definition: definition };
    const previewFetch = mockFetch({ schema_definition: schema, entries: [{ order_id: 7 }] });
    const sdk = resources(ctx);
    const preview = await sdk.preview({ ...previewBody, schema_definition: null });
    const [url, init] = firstCall(previewFetch);
    expect(new URL(url).pathname).toBe("/api/vega-backend/v1/resources/preview");
    expect(JSON.parse(init.body as string)).toEqual(previewBody);
    expect(preview.entries).toEqual([{ order_id: 7 }]);

    const createFetch = mockFetch({ id: "view" });
    await expect(
      sdk.create({
        name: "Orders view",
        catalogId: "c-1",
        category: "logical_view",
        logicalType: "composite",
        logicalViewDefinition: definition,
        schemaDefinition: preview.schema_definition.map((field) => ({
          ...field,
          display_name: "Order ID",
          original_name: "read-only",
        })),
      }),
    ).resolves.toEqual({ id: "view" });
    expect(JSON.parse(firstCall(createFetch)[1].body as string)).toEqual({
      ...previewBody,
      name: "Orders view",
      schema_definition: [{ ...schema[0], display_name: "Order ID" }],
    });
  });

  it.each([
    { change: "replaces", features: [{ feature_type: "keyword", config: { ignore_above: 256 } }] },
    { change: "clears", features: [] },
  ])("$change composite view features", async ({ features }) => {
    const sources = [{ id: "orders", name: "Orders" }, { id: "customers" }];
    const field = { name: "order_id", type: "string", filterable: false };
    const updatedFields = [{ ...field, features }];
    const indexConfig = { primary_key_fields: ["order_id"] };
    const current = resourceFixture({
      ...draft,
      source_resources: sources,
      schema_definition: [
        { ...field, features: [{ feature_type: "keyword", config: { ignore_above: 512 } }] },
      ],
      update_time: 1720000000123,
    });
    const fetchMock = mockFetch({ entries: [current] });
    const sdk = resources(ctx);
    const { entries } = await sdk.get("r-1");
    expect(entries[0]).toMatchObject({
      logical_view_definition: join,
      source_resources: sources,
    });

    await expect(sdk.update("r-1", { description: "Edited" })).rejects.toThrow(/schemaDefinition/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await sdk.update("r-1", {
      description: "Edited",
      schemaDefinition: updatedFields,
      indexConfig,
    });
    const put = (vi.mocked(fetchMock).mock.calls as unknown as CallArgs[])[3];
    if (!put) throw new Error("composite view PUT was not sent");
    const [url, init] = put;
    expect(new URL(url).pathname).toBe("/api/vega-backend/v1/resources/r-1");
    expect(init.method).toBe("PUT");
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      id: "r-1",
      name: current.name,
      tags: [],
      description: "Edited",
      expected_update_time: current.update_time,
      logical_view_definition: join,
      schema_definition: updatedFields,
      index_config: indexConfig,
    });
  });

  it.each([
    { ...join, left: union },
    { ...join, on: [] },
    { ...union, inputs: [orders] },
  ])("rejects an invalid composite definition before sending", async (definition) => {
    const fetchMock = mockFetch();
    await expect(
      resources(ctx).preview({
        ...draft,
        logical_view_definition: definition as CompositeLogicalViewDefinition,
      }),
    ).rejects.toThrow(/composite view definition/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("derived logical view preview", () => {
  const draft = {
    catalog_id: "c-1",
    category: "logical_view",
    logical_type: "derived",
    logical_view_definition: {
      source_resource_id: "orders",
      filter_condition: { field: "state", operation: "eq", value: "active" },
    },
    schema_definition: [
      { name: "order_id", display_name: "Order ID", original_name: "ID", type: "integer" },
      {
        name: "total",
        display_name: "Total",
        original_name: "AMOUNT",
        type: "decimal",
        original_type: "decimal(20,4)",
        filterable: false,
      },
    ],
  } satisfies PreviewResourceRequest;

  it.each([
    { id: undefined, entries: [{ order_id: 7, total: 12.5 }] },
    { id: "view-1", entries: [] },
  ])(
    "sends the current mappings and returns schema with rows $entries",
    async ({ id, entries }) => {
      const preview = {
        schema_definition: [
          { ...draft.schema_definition[0], filterable: true },
          draft.schema_definition[1],
        ],
        entries,
      };
      const fetchMock = mockFetch(preview);
      const request = id ? { ...draft, id } : draft;
      await expect(resources(ctx).preview(request)).resolves.toEqual(preview);

      const [url, init] = firstCall(fetchMock);
      expect(new URL(url).pathname).toBe("/api/vega-backend/v1/resources/preview");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual(request);
    },
  );

  it("preserves source schema numbers when saving the default preview response", async () => {
    const schema = {
      name: "total",
      display_name: "Total",
      original_name: "AMOUNT",
      type: "float",
      filterable: false,
    };
    const preview = JSON.stringify({
      schema_definition: [{ ...schema, attributes: { scaling_factor: "exact-scaling-factor" } }],
      entries: [{ total: 12.5 }],
    }).replace('"exact-scaling-factor"', "100.0");
    const fetchMock = vi.fn(async (url: string | URL, _init: RequestInit) =>
      new URL(url).pathname.endsWith("/preview")
        ? new Response(preview, { status: 200 })
        : Response.json({ id: "new-view" }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sdk = resources(ctx);
    const result = await sdk.preview({ ...draft, schema_definition: [schema] });
    expect(result.entries[0]?.total).toBe(12.5);
    expectTypeOf<
      (typeof result.schema_definition)[number]["original_name"]
    >().toEqualTypeOf<string>();
    await sdk.create({
      catalogId: draft.catalog_id,
      name: "Totals",
      category: draft.category,
      logicalType: draft.logical_type,
      logicalViewDefinition: draft.logical_view_definition,
      schemaDefinition: result.schema_definition,
    });
    expect(fetchMock.mock.calls[1]?.[1].body).toContain('"scaling_factor":100.0');
  });

  it("preserves derived schema numbers when previewing edits from a precise detail read", async () => {
    const schema = {
      name: "total",
      original_name: "AMOUNT",
      type: "float",
      display_name: "Total",
      filterable: false,
    };
    const schema_definition = [
      { ...schema, attributes: { scaling_factor: "exact-scaling-factor" } },
    ];
    const detail = JSON.stringify({
      entries: [
        resourceFixture({ id: "view", ...draft, schema_definition }),
        resourceFixture({ id: "table", schema_definition }),
      ],
    }).replaceAll('"exact-scaling-factor"', "100.0");
    const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit) =>
      init.method === "GET"
        ? new Response(detail, { status: 200 })
        : Response.json({ schema_definition: [schema], entries: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sdk = resources(ctx);
    const {
      entries: [view, table],
    } = await sdk.get(["view", "table"], { preciseNumbers: true });
    const attributes = view?.schema_definition?.[0]?.attributes;
    expect(table?.schema_definition?.[0]?.attributes?.scaling_factor).toBeInstanceOf(Decimal);
    await sdk.preview({
      ...draft,
      id: view?.id,
      schema_definition: [{ ...schema, attributes }],
    });
    expect(fetchMock.mock.calls[1]?.[1].body).toContain('"scaling_factor":100.0');
  });

  it("rejects a derived preview response without source field bindings", async () => {
    mockFetch({
      schema_definition: [
        { name: "total", type: "float", display_name: "Total", filterable: false },
      ],
      entries: [],
    });
    await expect(resources(ctx).preview(draft)).rejects.toMatchObject({
      issues: [expect.objectContaining({ path: ["schema_definition", 0, "original_name"] })],
    });
  });

  it.each([
    [{ ...draft, logical_view_definition: { source_resource_id: " " } }, /source_resource_id/],
    [{ ...draft, schema_definition: undefined }, /schema_definition/],
    [{ ...draft, schema_definition: [] }, /schema_definition/],
    [
      { ...draft, schema_definition: [{ ...draft.schema_definition[0], display_name: " " }] },
      /schema_definition/,
    ],
  ] as const)("rejects an invalid derived draft before sending", async (invalidDraft, error) => {
    const fetchMock = mockFetch();
    await expect(resources(ctx).preview(invalidDraft as PreviewResourceRequest)).rejects.toThrow(
      error,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("editing logical view definitions", () => {
  const schema = [
    {
      name: "total",
      original_name: "amount",
      type: "decimal",
      display_name: "Total",
      filterable: true,
    },
  ];
  const filter = { field: "amount", operation: "gt", value: "exact-threshold" };
  const drafts = [
    {
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "derived",
      logical_view_definition: { source_resource_id: "orders", filter_condition: filter },
      schema_definition: schema,
    },
    {
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "composite",
      logical_view_definition: {
        id: "combined",
        type: "union_all",
        inputs: ["orders", "archive"].map((id) => ({
          id,
          type: "resource",
          resource_id: id,
          columns: [{ source_field: "amount", output_field: "total" }],
        })),
        filter_condition: { ...filter, field: "total" },
      },
    },
  ] satisfies PreviewResourceRequest[];

  it.each(drafts)(
    "reads $logical_type details with native fractional numbers by default",
    async (draft) => {
      const threshold = 1.25;
      mockFetch({
        entries: [
          resourceFixture({
            ...draft,
            logical_view_definition: {
              ...draft.logical_view_definition,
              filter_condition: {
                ...draft.logical_view_definition.filter_condition,
                value: threshold,
              },
            },
            schema_definition: [{ ...schema[0], attributes: { threshold } }],
          }),
        ],
      });
      const sdk = resources(ctx);

      for (const options of [undefined, { preciseNumbers: false }]) {
        const view = firstResource(await sdk.get("r-1", options));
        expect(view.logical_view_definition).toMatchObject({
          filter_condition: { value: threshold },
        });
        expect(view.schema_definition?.[0]?.attributes?.threshold).toBe(threshold);
      }
    },
  );

  it.each(drafts)(
    "preserves $logical_type fixed filter decimals from detail through save",
    async (draft) => {
      const threshold = "1.00000000000000001";
      const detail = JSON.stringify({
        entries: [resourceFixture({ ...draft, schema_definition: schema })],
      }).replace('"exact-threshold"', threshold);
      const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit) => {
        if (init.method === "GET") return new Response(detail, { status: 200 });
        if (init.method === "PUT") return new Response(null, { status: 204 });
        return Response.json({ schema_definition: schema, entries: [] });
      });
      vi.stubGlobal("fetch", fetchMock);
      const sdk = resources(ctx);
      const view = firstResource(await sdk.get("r-1", { preciseNumbers: true }));
      const preview = await sdk.preview({
        ...draft,
        id: view.id,
        logical_view_definition: view.logical_view_definition,
      } as PreviewResourceRequest);
      await sdk.update(view.id, {
        description: "Edited",
        logicalViewDefinition: view.logical_view_definition,
        schemaDefinition: preview.schema_definition,
      });

      expect(fetchMock.mock.calls[1]?.[1].body).toContain(`"value":${threshold}`);
      expect(fetchMock.mock.calls[3]?.[1].body).toContain(`"value":${threshold}`);
    },
  );
});

describe("listResources", () => {
  it("keeps summary responses forward-compatible without exposing detail-field types", async () => {
    expectTypeOf<ResourceSummary["source_metadata"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ResourceSummary["schema_definition"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ResourceSummary["index_config"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ResourceSummary["row_count"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ResourceSummary["estimated_row_count"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ResourceSummary["logical_view_definition"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ResourceSummary["source_resources"]>().toEqualTypeOf<unknown>();

    mockFetch({
      entries: [
        resourceFixture({
          future_field: "preserved",
          last_discover_time: 1000,
          index_config: { primary_key_fields: ["id"], incremental_fields: ["updated_at"] },
          source_metadata: { properties: { row_count: 1 } },
        }),
      ],
      total_count: 1,
    });

    await expect(listResources(ctx)).resolves.toMatchObject({
      entries: [
        {
          future_field: "preserved",
          last_discover_time: 1000,
          index_config: { primary_key_fields: ["id"], incremental_fields: ["updated_at"] },
          source_metadata: { properties: { row_count: 1 } },
        },
      ],
    });
  });

  it("maps list filters to vega-backend query params", async () => {
    const f = mockFetch();
    await listResources(ctx, {
      catalogId: "ds-1",
      name: "orders",
      category: "table",
      status: "active",
      enabled: true,
      lastDiscoverStatus: "updated",
      schema: "app",
      limit: 10,
      offset: 20,
      sort: "name",
      direction: "asc",
    });
    const url = new URL(firstCall(f)[0]);
    expect(url.pathname).toBe("/api/vega-backend/v1/resources");
    expect(url.searchParams.get("catalog_id")).toBe("ds-1");
    expect(url.searchParams.get("name")).toBe("orders");
    expect(url.searchParams.get("category")).toBe("table");
    expect(url.searchParams.get("status")).toBe("active");
    expect(url.searchParams.get("enabled")).toBe("true");
    expect(url.searchParams.get("last_discover_status")).toBe("updated");
    expect(url.searchParams.get("schema")).toBe("app");
    expect(url.searchParams.has("database")).toBe(false);
    expect(url.searchParams.get("limit")).toBe("10");
    expect(url.searchParams.get("offset")).toBe("20");
    expect(url.searchParams.get("sort")).toBe("name");
    expect(url.searchParams.get("direction")).toBe("asc");
  });

  it("forwards limit=-1 (NO_LIMIT) to fetch every row", async () => {
    const f = mockFetch();
    await listResources(ctx, { catalogId: "ds-1", limit: -1 });
    expect(new URL(firstCall(f)[0]).searchParams.get("limit")).toBe("-1");
  });

  it("uses the SDK default for non-finite / zero limits", async () => {
    const f = mockFetch();
    await listResources(ctx, { limit: Number.NaN });
    expect(new URL(firstCall(f)[0]).searchParams.get("limit")).toBe("30");
  });

  it("requires resource identity fields while accepting future enum values", async () => {
    mockFetch({ entries: [{ id: "r-1", name: "orders" }], total_count: 1 });
    await expect(listResources(ctx)).rejects.toThrow();

    mockFetch({ entries: [resourceFixture({ name: "" })], total_count: 1 });
    await expect(listResources(ctx)).rejects.toThrow();

    mockFetch({
      entries: [
        resourceFixture({
          category: "warehouse",
          status: "archived",
          logical_type: "materialized",
        }),
      ],
      total_count: 1,
    });
    await expect(listResources(ctx)).resolves.toMatchObject({
      entries: [{ category: "warehouse", status: "archived", logical_type: "materialized" }],
    });

    mockFetch({ entries: [resourceFixture({ local_status: "unknown" })], total_count: 1 });
    await expect(listResources(ctx)).rejects.toThrow();
  });

  it("preserves a read-only local index in resource list and detail responses", async () => {
    const resource = resourceFixture({ local_status: "readonly", index_name: "published" });
    mockFetch({ entries: [resource], total_count: 1 });
    await expect(listResources(ctx)).resolves.toMatchObject({
      entries: [{ local_status: "readonly", index_name: "published" }],
    });

    mockFetch({ entries: [resource] });
    await expect(getResource(ctx, "r-1")).resolves.toMatchObject({
      entries: [{ local_status: "readonly", index_name: "published" }],
    });
  });

  it("reads a resource from a deploy that reports no local status", async () => {
    // Neither reference deploy sends the key. Requiring it rejected every
    // resource read against both, while the fixtures here carried it and so
    // said nothing about that.
    const { local_status: _omitted, ...withoutLocalStatus } = resourceFixture();
    mockFetch({ entries: [withoutLocalStatus], total_count: 1 });
    await expect(listResources(ctx)).resolves.toMatchObject({ entries: [{ id: "r-1" }] });
  });

  it("parses estimated row counts from resource detail responses", async () => {
    mockFetch({
      entries: [
        resourceFixture({
          row_count: 0,
          estimated_row_count: 120,
          last_discover_time: 1000,
          row_count_time: 2000,
        }),
      ],
    });

    await expect(getResource(ctx, "r-1")).resolves.toMatchObject({
      entries: [
        { row_count: 0, estimated_row_count: 120, last_discover_time: 1000, row_count_time: 2000 },
      ],
    });
  });

  it("uses independent detail statistics without falling back to legacy metadata", async () => {
    const source_metadata = { properties: { row_count: 999, row_count_time: 888 } };
    mockFetch({
      entries: [resourceFixture({ row_count: 0, row_count_time: 2000, source_metadata })],
    });
    const current = firstResource(await getResource(ctx, "r-1"));
    expect(current.row_count).toBe(0);
    expect(current.row_count_time).toBe(2000);

    mockFetch({ entries: [resourceFixture({ source_metadata })] });
    const unknown = firstResource(await getResource(ctx, "r-1"));
    expect(unknown.row_count).toBeUndefined();
    expect(unknown.row_count_time).toBeUndefined();

    mockFetch({ entries: [resourceFixture({ row_count: 42 })] });
    const legacy = firstResource(await getResource(ctx, "r-1"));
    expect(legacy.row_count).toBe(42);
    expect(legacy.row_count_time).toBeUndefined();
  });

  it.each([
    ["9007199254740991", 9007199254740991],
    ["9007199254740992", 9007199254740992n],
    ["9007199254740993", 9007199254740993n],
    ["9223372036854775807", 9223372036854775807n],
  ])("preserves count JSON integer %s", async (literal, expected) => {
    const wire = JSON.stringify({ entries: [resourceFixture()] }).replace(
      '"entries":[{',
      `"entries":[{"row_count":${literal},"estimated_row_count":${literal},"row_count_time":2000,"source_metadata":{"properties":{"row_count":${literal}}},`,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(wire, { status: 200 })),
    );

    const result = await getResource(ctx, "r-1");
    expect(result.entries[0]).toMatchObject({
      row_count: expected,
      estimated_row_count: expected,
      row_count_time: 2000,
      source_metadata: { properties: { row_count: expected } },
    });
  });

  it("normalizes a null estimated row count and rejects non-numeric values", async () => {
    mockFetch({ entries: [resourceFixture({ estimated_row_count: null })] });
    const withoutEstimate = firstResource(await getResource(ctx, "r-1"));
    expect(withoutEstimate.estimated_row_count).toBeUndefined();

    mockFetch({ entries: [resourceFixture({ estimated_row_count: "120" })] });
    await expect(getResource(ctx, "r-1")).rejects.toThrow();
  });

  it("rejects an empty resource detail envelope", () => {
    expect(() => firstResource({ entries: [] })).toThrow(
      "resource detail response contains no entries",
    );
  });

  it("preserves backend filterability without computing a separate type default", async () => {
    const schema = [
      { name: "allowed", type: "integer", filterable: true },
      { name: "disabled", type: "string", filterable: false },
      { name: "explicit", type: "json", filterable: true },
      { name: "legacy", type: "string" },
    ];
    mockFetch({ entries: [resourceFixture({ schema_definition: schema })] });
    expect(firstResource(await getResource(ctx, "r-1")).schema_definition).toEqual(schema);
  });

  it.each([null, "false", 0])(
    "rejects a malformed backend filterable value %s",
    async (filterable) => {
      mockFetch({
        entries: [resourceFixture({ schema_definition: [{ name: "field", filterable }] })],
      });
      await expect(getResource(ctx, "r-1")).rejects.toThrow();
    },
  );
});

describe("updateResource", () => {
  it.each(["active", "deprecated", "stale", "__unsupported__"])(
    "omits the server-managed lifecycle status %s from metadata updates",
    async (status) => {
      const f = mockFetch({ entries: [resourceFixture({ status })] });

      await updateResource(ctx, "r-1", { name: "renamed" });

      const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
      expect(calls).toHaveLength(2);
      const [url, init] = calls[1]!;
      expect(init.method).toBe("PUT");
      expect(new URL(url).pathname).toBe("/api/vega-backend/v1/resources/r-1");
      const body = JSON.parse(init.body as string);
      expect(body).toEqual({
        id: "r-1",
        name: "renamed",
        tags: [],
        description: "",
        expected_update_time: 2,
      });
    },
  );

  it.each(["create", "update"] as const)(
    "delegates %s filterability support to the backend and preserves its rejection",
    async (operation) => {
      const body = JSON.stringify({
        error_code: "VegaBackend.InvalidParameter.RequestBody",
        error_details: 'field "payload" does not support filtering',
      });
      const fetchMock = vi.fn(async (_input: string, init?: RequestInit) =>
        init?.method === "POST" || init?.method === "PUT"
          ? new Response(body, { status: 400, headers: { "Content-Type": "application/json" } })
          : new Response(JSON.stringify({ entries: [resourceFixture()] }), { status: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const schema = [{ name: "payload", type: "binary", filterable: true }];
      const pending =
        operation === "create"
          ? createResource(ctx, {
              catalogId: "c-1",
              category: "dataset",
              name: "documents",
              schemaDefinition: schema,
            })
          : updateResource(ctx, "r-1", { schemaDefinition: schema });
      const error = await pending.catch((error: unknown) => error);

      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({ status: 400, body });
      const writes = fetchMock.mock.calls.filter(([, init]) =>
        ["POST", "PUT"].includes(init?.method ?? "GET"),
      );
      expect(writes).toHaveLength(1);
      expect(JSON.parse(writes[0]?.[1]?.body as string).schema_definition).toEqual(schema);
      expect(schema[0]?.filterable).toBe(true);
    },
  );

  it("omits unchanged table schemas and preserves explicit schema flags", async () => {
    const schema = [
      { name: "id", type: "integer", filterable: true },
      { name: "secret", type: "string", filterable: false },
    ];
    const f = mockFetch({ entries: [resourceFixture({ schema_definition: schema })] });
    await updateResource(ctx, "r-1", { description: "updated description" });
    await updateResource(ctx, "r-1", {
      schemaDefinition: schema.map((property) => ({ ...property, display_name: property.name })),
    });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    expect(JSON.parse(calls[1]?.[1].body as string)).not.toHaveProperty("schema_definition");
    expect(JSON.parse(calls[3]?.[1].body as string).schema_definition).toEqual(
      schema.map((property) => ({ ...property, display_name: property.name })),
    );
    expect(schema[1]?.filterable).toBe(false);
  });

  it("omits stale table index keys from metadata-only updates after a field rename", async () => {
    const current = resourceFixture({
      schema_definition: [
        { name: "order_id", original_name: "id", type: "integer", filterable: true },
      ],
      index_config: { primary_key_fields: ["id"] },
    });
    const f = mockFetch({ entries: [current] });

    await updateResource(ctx, "r-1", { description: "updated description" });

    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const body = JSON.parse(calls[1]?.[1].body as string);
    expect(body).not.toHaveProperty("index_config");
    expect(body.description).toBe("updated description");
  });

  it.each(["table", "index", "fileset", "file", "api", "topic", "metric"])(
    "omits an unchanged %s schema without revalidating its existing field flags",
    async (category) => {
      const schema = [
        { name: "supported", type: "string", filterable: true },
        { name: "unsupported", type: "binary", filterable: true },
        { name: "disabled", type: "string", filterable: false },
      ];
      const current = resourceFixture({ category, schema_definition: schema });
      const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
        if (init?.method !== "PUT") {
          return new Response(JSON.stringify({ entries: [current] }), { status: 200 });
        }
        const body = JSON.parse(init.body as string);
        return body.schema_definition
          ? new Response(JSON.stringify({ error_code: "unsupported_schema" }), { status: 400 })
          : new Response(null, { status: 204 });
      });
      vi.stubGlobal("fetch", fetchMock);
      await expect(
        updateResource(ctx, "r-1", { description: "updated description" }),
      ).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const body = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string);
      expect(body).not.toHaveProperty("schema_definition");
      expect(body.description).toBe("updated description");
      expect(schema.map((field) => field.filterable)).toEqual([true, true, false]);
    },
  );

  it("preserves the required complete derived view schema on unrelated updates", async () => {
    const schema = [
      { name: "title", original_name: "title", type: "string", filterable: false },
      { name: "id", original_name: "id", type: "integer", filterable: true },
    ];
    const f = mockFetch({
      entries: [
        resourceFixture({
          category: "logical_view",
          schema_definition: schema,
          logical_type: "derived",
          logical_view_definition: { source_resource_id: "source-1" },
        }),
      ],
    });
    await updateResource(ctx, "r-1", { description: "updated description" });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const body = JSON.parse(calls[1]?.[1].body as string);
    expect(body.schema_definition).toEqual(schema);
    expect(body.description).toBe("updated description");
    expect(body).not.toHaveProperty("logical_type");
    expect(body.logical_view_definition).toEqual({ source_resource_id: "source-1" });
    expect(schema[0]?.filterable).toBe(false);
  });

  it("rejects an incomplete derived view schema before PUT without inventing flags", async () => {
    for (const schema of [
      undefined,
      [],
      [
        { name: "id", filterable: false },
        { name: "legacy", type: "string" },
      ],
    ]) {
      const f = mockFetch({
        entries: [
          resourceFixture({
            category: "logical_view",
            schema_definition: schema,
            logical_type: "derived",
            logical_view_definition: { source_resource_id: "source-1" },
          }),
        ],
      });
      const error = await updateResource(ctx, "r-1", { name: "renamed" }).catch(
        (error: unknown) => error,
      );
      expect(error).toBeInstanceOf(InputError);
      expect(error).toHaveProperty("message", expect.stringContaining("schemaDefinition"));
      expect(error).toHaveProperty(
        "message",
        expect.stringContaining("explicit boolean filterable"),
      );
      expect(error).toHaveProperty("message", expect.stringContaining("compatible backend"));
      const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
      expect(calls).toHaveLength(1);
      expect(calls[0]?.[1].method ?? "GET").toBe("GET");
      if (schema?.length) expect(schema[1]).not.toHaveProperty("filterable");
    }
  });

  it.each([true, undefined])(
    "omits a legacy Dataset schema with filterable=%s from metadata-only updates",
    async (filterable) => {
      const f = mockFetch({
        entries: [
          resourceFixture({
            category: "dataset",
            schema_definition: [
              { name: "_legacy", original_name: "_legacy", type: "string", filterable },
            ],
          }),
        ],
      });

      await updateResource(ctx, "r-1", { description: "updated description" });

      const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
      const body = JSON.parse(calls[1]?.[1].body as string);
      expect(body).toEqual({
        id: "r-1",
        name: "orders",
        tags: [],
        description: "updated description",
        expected_update_time: 2,
      });
    },
  );

  it.each(["dataset", "logical_view"])(
    "accepts an explicit complete %s schema over an older read response",
    async (category) => {
      const schema = [{ name: "title", original_name: "title", type: "string", filterable: false }];
      const f = mockFetch({
        entries: [
          resourceFixture({
            category,
            schema_definition: [{ name: "title", original_name: "title", type: "string" }],
            ...(category === "logical_view"
              ? {
                  logical_type: "derived",
                  logical_view_definition: { source_resource_id: "source-1" },
                }
              : {}),
          }),
        ],
      });
      await updateResource(ctx, "r-1", { name: "renamed", schemaDefinition: schema });
      const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
      expect(calls).toHaveLength(2);
      const body = JSON.parse(calls[1]?.[1].body as string);
      expect(body.schema_definition).toEqual(schema);
      expect(body.name).toBe("renamed");
      expect(schema[0]?.filterable).toBe(false);
    },
  );

  it.each([undefined, null, "false", 0])(
    "rejects schema filterable=%s before reading or writing the resource",
    async (filterable) => {
      const f = mockFetch();
      await expect(
        updateResource(ctx, "r-1", {
          schemaDefinition: [{ name: "secret", type: "string", filterable }],
        } as unknown as UpdateResourceOptions),
      ).rejects.toThrow("filterable must be an explicit boolean");
      expect(f).not.toHaveBeenCalled();
    },
  );

  it("omits an older read schema with missing filterability on unrelated updates", async () => {
    const f = mockFetch({
      entries: [
        resourceFixture({
          schema_definition: [
            { name: "id", type: "integer", filterable: false },
            { name: "legacy", type: "string" },
          ],
        }),
      ],
    });
    await updateResource(ctx, "r-1", { name: "renamed" });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const body = JSON.parse(calls[1]?.[1].body as string);
    expect(body).not.toHaveProperty("schema_definition");
    expect(body.name).toBe("renamed");
  });

  it("sends the saved logical view definition without its type on PUT", async () => {
    const f = mockFetch({
      entries: [
        resourceFixture({
          category: "logical_view",
          logical_type: "derived",
          logical_view_definition: { source_resource_id: "source-1" },
          schema_definition: [
            { name: "alias", original_name: "ID", type: "string", filterable: false },
          ],
        }),
      ],
    });
    await updateResource(ctx, "r-1", { name: "renamed" });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const body = JSON.parse(calls[1]?.[1].body as string);
    expect(body).not.toHaveProperty("logical_type");
    expect(body.logical_view_definition).toEqual({ source_resource_id: "source-1" });
    expect(body).not.toHaveProperty("logic_definition");
    expect(body).not.toHaveProperty("logic_type");
  });

  it("replaces the logical view definition using the new public option", async () => {
    const f = mockFetch({
      entries: [
        resourceFixture({
          category: "logical_view",
          logical_type: "derived",
          logical_view_definition: { source_resource_id: "source-1" },
          schema_definition: [
            { name: "alias", original_name: "ID", type: "string", filterable: false },
          ],
        }),
      ],
    });
    const definition = {
      source_resource_id: "source-2",
      filter_condition: { field: "active", operation: "eq", value: false },
    };
    await updateResource(ctx, "r-1", { logicalViewDefinition: definition });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const body = JSON.parse(calls[1]?.[1].body as string);
    expect(body.logical_view_definition).toEqual(definition);
    expect(body).not.toHaveProperty("logical_type");
    expect(body).not.toHaveProperty("logic_definition");
    expect(body).not.toHaveProperty("logic_type");
  });

  it("merges required resource fields before PUT update", async () => {
    const f = mockFetch({
      entries: [
        resourceFixture({
          update_time: 1720000000123,
          schema: "sales",
          schema_definition: [{ name: "title", type: "text" }],
        }),
      ],
    });
    await updateResource(ctx, "r-1", {
      indexConfig: {
        primary_key_fields: ["id"],
        incremental_fields: ["updated_at"],
        default_keyword_ignore_above: 512,
      },
    });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    expect(new URL(calls[1]?.[0] ?? "").pathname).toBe("/api/vega-backend/v1/resources/r-1");
    const body = JSON.parse(calls[1]?.[1].body as string);
    expect(body).toEqual({
      id: "r-1",
      name: "orders",
      tags: [],
      description: "",
      index_config: {
        primary_key_fields: ["id"],
        incremental_fields: ["updated_at"],
        default_keyword_ignore_above: 512,
      },
      expected_update_time: 1720000000123,
    });
  });

  it("strips the server-written vector dimension from an explicit Dataset schema update", async () => {
    const vector = (dimension: number) => ({
      feature_type: "vector",
      name: "emb",
      config: { embedding_model: "m-1", dimension },
    });
    const keyword = { feature_type: "keyword", name: "kw", config: { ignore_above: 256 } };
    const f = mockFetch({
      entries: [
        resourceFixture({
          category: "dataset",
          schema_definition: [
            { name: "body", type: "text", filterable: false, features: [vector(768), keyword] },
          ],
        }),
      ],
    });
    await updateResource(ctx, "r-1", { name: "renamed" });
    await updateResource(ctx, "r-1", {
      schemaDefinition: [
        { name: "body", type: "text", filterable: false, features: [vector(1024), keyword] },
      ],
    });
    const calls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    const echoed = JSON.parse(calls[1]?.[1].body as string);
    expect(echoed).not.toHaveProperty("schema_definition");
    const patched = JSON.parse(calls[3]?.[1].body as string);
    expect(patched.schema_definition[0].features).toEqual([
      { feature_type: "vector", name: "emb", config: { embedding_model: "m-1" } },
      keyword,
    ]);
    expect(patched.schema_definition[0].filterable).toBe(false);
  });

  it("uses action endpoints for independent enabled state", async () => {
    const f = mockFetch();
    await enableResource(ctx, "r/1");
    await disableResource(ctx, "r 2");
    const requestCalls = (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
    expect(new URL(requestCalls[0]?.[0] ?? "").pathname).toBe(
      "/api/vega-backend/v1/resources/r%2F1/enable",
    );
    expect(new URL(requestCalls[1]?.[0] ?? "").pathname).toBe(
      "/api/vega-backend/v1/resources/r%202/disable",
    );
  });
});

describe("queryResource", () => {
  it("consumes Dataset-derived view JSON values and published aliases as returned by Vega", async () => {
    const result = {
      entries: [{ alias_a: { score: 1 }, alias_b: { score: 1 } }],
      query_source: "local_index",
      is_sorted: true,
      total_count: 1,
    };
    const f = mockFetch(result);
    await expect(
      resources(ctx).query("dataset-derived", {
        outputFields: ["alias_a", "alias_b"],
        needTotal: true,
      }),
    ).resolves.toEqual(result);
    expect(JSON.parse(firstCall(f)[1].body as string)).toMatchObject({
      output_fields: ["alias_a", "alias_b"],
      need_total: true,
    });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it.each([
    "like",
    "not_like",
    "regex",
    "prefix",
    "not_prefix",
    "match",
    "match_phrase",
    "multi_match",
  ])("forwards an empty %s query and propagates Vega's rejection", async (operation) => {
    const filterCondition = {
      field: "title",
      operation,
      value: "",
      value_from: "const",
      ...(operation === "multi_match" ? { fields: ["title"] } : {}),
    };
    const body = JSON.stringify({
      error_code: "VegaBackend.Resource.InvalidParameter",
      error_details: `condition [${operation}] query value must not be empty`,
    });
    const fetchMock = vi.fn(async () => new Response(body, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    const error = await resources(ctx)
      .query("r-1", { filterCondition })
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 400, body });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(firstCall(fetchMock as typeof fetch)[1].body as string)).toMatchObject({
      filter_condition: filterCondition,
    });
  });

  it.each([
    { operation: "like", value: "   " },
    { operation: "like", value: "%" },
    { operation: "regex", value: ".*" },
    { operation: "==", value: "" },
    { operation: "!=", value: "" },
    { operation: "in", value: [""] },
    { operation: "not_in", value: [""] },
    { operation: "contain", value: [""] },
    { operation: "not_contain", value: [""] },
  ])("preserves an explicit $operation value without trimming or rewriting", async (condition) => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    const filterCondition = { field: "title", ...condition };
    await expect(resources(ctx).query("r-1", { filterCondition })).resolves.toMatchObject({
      entries: [],
      total_count: 0,
    });
    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toMatchObject({
      filter_condition: filterCondition,
    });
  });

  it.each(["like", "not_like"])("preserves SQL LIKE patterns for %s", async (operation) => {
    for (const value of ["abc", "%abc%", "a_b", "a\\%\\_b", "a\\\\b", "abc\\"]) {
      const f = mockFetch({ entries: [] });
      const filterCondition = { field: "title", operation, value };
      await queryResource(ctx, "r-1", { filterCondition });
      expect(JSON.parse(firstCall(f)[1].body as string)).toMatchObject({
        filter_condition: filterCondition,
      });
    }
  });

  it("preserves LARGEINT range bounds and response strings", async () => {
    const value = "170141183460469231731687303715884105727";
    const f = mockFetch({ entries: [{ wide: value }], total_count: 1 });
    const filter = { field: "wide", operation: "range", value: ["-09", value] };
    await expect(
      queryResource(ctx, "r-1", { ignoreLocalIndex: true, filterCondition: filter }),
    ).resolves.toMatchObject({ entries: [{ wide: value }] });
    expect(JSON.parse(firstCall(f)[1].body as string)).toMatchObject({
      ignore_local_index: true,
      filter_condition: filter,
    });
  });
  it("preserves a false sorting status alongside native bigint values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            '{"entries":[{"id_card":110101199001152345,"safe_id":42}],"is_sorted":false}',
            { status: 200 },
          ),
      ),
    );

    await expect(queryResource(ctx, "r-1")).resolves.toEqual({
      entries: [{ id_card: 110101199001152345n, safe_id: 42 }],
      is_sorted: false,
    });
  });

  it.each([{}, { is_sorted: true }])("handles sorting metadata %j", async (metadata) => {
    mockFetch({ entries: [], ...metadata });
    await expect(queryResource(ctx, "r-1")).resolves.toMatchObject({
      is_sorted: metadata.is_sorted ?? false,
    });
  });

  it("POSTs to /data with the paging contract and GET override", async () => {
    const f = mockFetch();
    await queryResource(ctx, "r-1", { limit: 5, offset: 2, needTotal: true });
    const call = firstCall(f);
    expect(new URL(call[0]).pathname).toBe("/api/vega-backend/v1/resources/r-1/data");
    expect(call[1].method).toBe("POST");
    expect(new Headers(call[1].headers).get("X-HTTP-Method-Override")).toBe("GET");
    expect(JSON.parse(call[1].body as string)).toEqual({
      paging: { mode: "single", limit: 5, offset: 2 },
      need_total: true,
    });
  });
  it.each([undefined, true, false])(
    "maps allowApproximate=%s to the wire field and preserves actual accuracy",
    async (allowApproximate) => {
      const f = mockFetch({ entries: [{ value: 15020 }], is_approximate: false });
      const result = await queryResource(ctx, "r-1", {
        aggregation: {
          property: "id",
          aggr: "count_distinct",
          alias: "distinct_ids",
          ...(allowApproximate !== undefined ? { allowApproximate } : {}),
        },
      });
      expect(JSON.parse(firstCall(f)[1].body as string).aggregation).toEqual({
        property: "id",
        aggr: "count_distinct",
        alias: "distinct_ids",
        ...(allowApproximate !== undefined ? { allow_approximate: allowApproximate } : {}),
      });
      expect(result.is_approximate).toBe(false);
    },
  );

  it("sends binary_mode and ignore_local_index on the initial request", async () => {
    const f = mockFetch();
    await queryResource(ctx, "r-1", { binaryMode: "content", ignoreLocalIndex: true });
    expect(JSON.parse(firstCall(f)[1].body as string)).toMatchObject({
      binary_mode: "content",
      ignore_local_index: true,
    });
  });

  it("sends only the opaque cursor for a resource-data continuation", async () => {
    const f = mockFetch();
    await queryResource(ctx, "r-1", {
      cursor: "cursor-1",
      binaryMode: "content",
      ignoreLocalIndex: true,
      aggregation: { property: "id", aggr: "count_distinct", allowApproximate: false },
    });
    expect(JSON.parse(firstCall(f)[1].body as string)).toEqual({
      paging: { cursor: "cursor-1" },
      need_total: false,
    });
  });
});

describe("typed Resource and document APIs", () => {
  it.each(["active", "deprecated", "stale", "__unsupported__", "", null, undefined, false, 1])(
    "ignores the extra lifecycle status %s when creating a Resource",
    async (status) => {
      const fetchMock = mockFetch({ id: "r-1" });

      await expect(
        createResource(ctx, {
          catalogId: "c-1",
          name: "orders",
          category: "dataset",
          status,
        } as unknown as CreateResourceRequest),
      ).resolves.toEqual({ id: "r-1" });
      expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toEqual({
        catalog_id: "c-1",
        name: "orders",
        category: "dataset",
      });
    },
  );

  it("creates a Resource without exposing or sending lifecycle status", async () => {
    expectTypeOf<
      "status" extends keyof CreateResourceRequest ? true : false
    >().toEqualTypeOf<false>();
    const fetchMock = mockFetch({ id: "r-1" });

    await expect(
      createResource(ctx, { catalogId: "c-1", name: "orders", category: "dataset" }),
    ).resolves.toEqual({ id: "r-1" });

    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).not.toHaveProperty("status");
  });

  it("leaves raw Resource creation bodies authoritative on the backend", async () => {
    const fetchMock = mockFetch({ id: "r-1" });
    const body = { catalog_id: "c-1", name: "orders", category: "dataset", status: "stale" };

    await createResourceRaw(ctx, body);

    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toEqual(body);
  });

  it("rejects incomplete or server-owned logical view input before sending a request", async () => {
    const fetchMock = mockFetch({ id: "view-1" });
    const valid: CreateResourceRequest = {
      catalogId: "c-1",
      name: "view",
      category: "logical_view",
      logicalType: "derived",
      logicalViewDefinition: { source_resource_id: "source-1" },
      schemaDefinition: [{ name: "id", original_name: "ID", type: "integer" }],
    };
    await expect(
      createResource(ctx, {
        catalogId: "c-1",
        name: "view",
        category: "logical_view",
        logicalViewDefinition: { source_resource_id: "source-1" },
      } as unknown as CreateResourceRequest),
    ).rejects.toThrow("logicalType must be derived");
    await expect(createResource(ctx, { ...valid, schemaDefinition: [] })).rejects.toThrow(
      "non-empty schemaDefinition",
    );
    for (const definition of [undefined, null]) {
      await expect(
        createResource(ctx, {
          ...valid,
          logicalViewDefinition: definition,
        } as unknown as CreateResourceRequest),
      ).rejects.toThrow("logicalViewDefinition.source_resource_id is required");
    }
    await expect(
      createResource(ctx, { ...valid, logicalViewDefinition: { source_resource_id: " " } }),
    ).rejects.toThrow("source_resource_id");
    await expect(
      createResource(ctx, {
        ...valid,
        schemaDefinition: [{ name: "id", original_name: "", type: "integer" }],
      }),
    ).rejects.toThrow("original_name");
    await expect(
      createResource(ctx, { ...valid, sourceMetadata: {} } as unknown as CreateResourceRequest),
    ).rejects.toThrow("server-owned");
    expect((fetchMock as unknown as { mock: { calls: CallArgs[] } }).mock.calls).toHaveLength(0);

    await expect(createResource(ctx, valid)).resolves.toEqual({ id: "view-1" });
    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).toMatchObject({
      logical_type: "derived",
      logical_view_definition: { source_resource_id: "source-1" },
      schema_definition: [{ name: "id", original_name: "ID", type: "integer" }],
    });
    expect(JSON.parse(firstCall(fetchMock)[1].body as string)).not.toHaveProperty(
      "logic_definition",
    );
  });

  it("creates a typed dataset resource", async () => {
    const f = mockFetch({ id: "r-1" });
    await expect(
      createResource(ctx, {
        catalogId: "c-1",
        name: "orders",
        category: "dataset",
        schemaDefinition: [{ name: "id", type: "string" }],
      }),
    ).resolves.toEqual({ id: "r-1" });
    expect(JSON.parse(firstCall(f)[1].body as string)).toEqual({
      catalog_id: "c-1",
      name: "orders",
      category: "dataset",
      schema_definition: [{ name: "id", type: "string" }],
    });
  });

  it("preserves explicit filterability on resource creation", async () => {
    const f = mockFetch({ id: "r-1" });
    const schema = [
      { name: "id", type: "integer", filterable: true },
      { name: "secret", type: "string", filterable: false },
    ];
    await createResource(ctx, {
      catalogId: "c-1",
      name: "documents",
      category: "dataset",
      schemaDefinition: schema,
    });
    expect(JSON.parse(firstCall(f)[1].body as string).schema_definition).toEqual(schema);
  });

  it("rejects logical view fields on a dataset before sending a request", async () => {
    const fetchMock = mockFetch({ id: "r-1" });
    const dataset = { catalogId: "c-1", name: "documents", category: "dataset" };
    await expect(
      createResource(ctx, {
        ...dataset,
        logicalViewDefinition: { source_resource_id: "source-1" },
      } as unknown as CreateResourceRequest),
    ).rejects.toThrow("logicalViewDefinition is only valid for logical_view");
    await expect(
      createResource(ctx, {
        ...dataset,
        logicalType: "derived",
      } as unknown as CreateResourceRequest),
    ).rejects.toThrow("logicalType is only valid for logical_view");
    expect((fetchMock as unknown as { mock: { calls: CallArgs[] } }).mock.calls).toHaveLength(0);
  });

  it("creates and upserts a single document", async () => {
    const createFetch = mockFetch({ id: "d-1" });
    await expect(createResourceDocument(ctx, "r/1", { title: "created" })).resolves.toEqual({
      id: "d-1",
    });
    expect(new Headers(firstCall(createFetch)[1].headers).get("X-HTTP-Method-Override")).toBe(
      "POST",
    );
    expect(new URL(firstCall(createFetch)[0]).pathname).toContain("/resources/r%2F1/data");

    const upsertFetch = mockFetch({ id: "d-1" });
    await upsertResourceDocument(ctx, "r-1", "d-1", { title: "updated" });
    expect(firstCall(upsertFetch)[1].method).toBe("PUT");
    expect(new URL(firstCall(upsertFetch)[0]).pathname).toContain("/data/d-1");
    expect(JSON.parse(firstCall(upsertFetch)[1].body as string)).toEqual({ title: "updated" });

    await expect(upsertResourceDocument(ctx, "r-1", "d-1,d-2", {})).rejects.toThrow(InputError);

    const guarded = mockFetch({ id: "d-2" });
    await expect(createResourceDocument(ctx, "r-1", { _id: "chosen", title: "x" })).rejects.toThrow(
      /_id/,
    );
    expect((guarded as unknown as { mock: { calls: CallArgs[] } }).mock.calls).toHaveLength(0);
  });

  it("gets documents without rounding bigint values", async () => {
    const getFetch = vi.fn(
      async (_input: string) =>
        new Response('{"entries":[{"id":"d-1","account_id":110101199001152345}]}', { status: 200 }),
    );
    vi.stubGlobal("fetch", getFetch);
    await expect(
      getResourceDocuments(ctx, "r-1", ["d-1", "d-2"], { ignoreMissing: true }),
    ).resolves.toEqual([{ id: "d-1", account_id: 110101199001152345n }]);
    const url = new URL(String(getFetch.mock.calls[0]?.[0]));
    expect(url.pathname).toContain("/data/d-1,d-2");
    expect(url.searchParams.get("ignore_missing")).toBe("true");
  });

  it("deletes documents by encoded ids or a filter", async () => {
    const idsFetch = mockFetch();
    await deleteResourceDocuments(ctx, "r-1", ["d/1", "d 2"], { ignoreMissing: true });
    expect(new URL(firstCall(idsFetch)[0]).pathname).toContain("/data/d%2F1,d%202");
    expect(new URL(firstCall(idsFetch)[0]).searchParams.get("ignore_missing")).toBe("true");

    const filterFetch = mockFetch();
    await deleteResourceDocumentsBySelector(ctx, "r-1", { kind: "remove", state: "stale" });
    expect(new Headers(firstCall(filterFetch)[1].headers).get("X-HTTP-Method-Override")).toBe(
      "DELETE",
    );
    expect(JSON.parse(firstCall(filterFetch)[1].body as string)).toEqual({
      filter_condition: {
        operation: "and",
        sub_conditions: [
          { field: "kind", operation: "eq", value: "remove", value_from: "const" },
          { field: "state", operation: "eq", value: "stale", value_from: "const" },
        ],
      },
    });
  });

  it("normalizes document ids and rejects an empty result before requesting", async () => {
    const getFetch = mockFetch({ entries: [] });
    await getResourceDocuments(ctx, "r-1", [" d-1 ", "", "d-1", "d-2,d-1"]);
    expect(new URL(firstCall(getFetch)[0]).pathname).toContain("/data/d-1,d-2");

    const deleteFetch = mockFetch();
    await expect(deleteResourceDocuments(ctx, "r-1", [" ", ""])).rejects.toThrow(InputError);
    expect(deleteFetch).not.toHaveBeenCalled();
  });

  it("rejects an empty document deletion filter before making a request", async () => {
    const filterFetch = mockFetch();
    await expect(deleteResourceDocumentsByFilter(ctx, "r-1", {})).rejects.toThrow(InputError);
    expect(filterFetch).not.toHaveBeenCalled();
  });

  it("preserves a valid Vega filter condition", async () => {
    const filterFetch = mockFetch();
    const condition = { field: "kind", operation: "eq", value: "remove", value_from: "const" };
    await deleteResourceDocumentsByFilter(ctx, "r-1", condition);
    expect(JSON.parse(firstCall(filterFetch)[1].body as string)).toEqual({
      filter_condition: condition,
    });
  });

  it("converts selector fields that overlap Vega filter keys", async () => {
    const filterFetch = mockFetch();
    await deleteResourceDocumentsBySelector(ctx, "r-1", { value: "remove", operation: "remove" });

    expect(JSON.parse(firstCall(filterFetch)[1].body as string)).toEqual({
      filter_condition: {
        operation: "and",
        sub_conditions: [
          { field: "value", operation: "eq", value: "remove", value_from: "const" },
          { field: "operation", operation: "eq", value: "remove", value_from: "const" },
        ],
      },
    });
  });
});

describe("deleteResource", () => {
  it("DELETEs by ids with ignore_missing", async () => {
    const f = mockFetch({});
    await deleteResource(ctx, ["r 9", "r-10"], { ignoreMissing: true });
    const call = firstCall(f);
    expect(call[1].method).toBe("DELETE");
    const url = new URL(call[0]);
    expect(url.pathname).toBe("/api/vega-backend/v1/resources/r%209,r-10");
    expect(url.searchParams.get("ignore_missing")).toBe("true");
    expect(url.searchParams.has("only_if_stale")).toBe(false);
  });

  it("guards a batch delete with only_if_stale", async () => {
    const f = mockFetch({});
    await deleteResource(ctx, ["r-1", "r-2"], { onlyIfStale: true });

    const url = new URL(firstCall(f)[0]);
    expect(url.pathname).toBe("/api/vega-backend/v1/resources/r-1,r-2");
    expect(url.searchParams.get("only_if_stale")).toBe("true");
    expect(url.searchParams.has("ignore_missing")).toBe(false);
  });

  it("rejects incompatible delete options before sending a request", async () => {
    const f = mockFetch({});

    await expect(
      deleteResource(ctx, "r-1", { ignoreMissing: true, onlyIfStale: true }),
    ).rejects.toThrow(InputError);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("findResource", () => {
  it("returns resource summaries", () => {
    expectTypeOf<Awaited<ReturnType<typeof findResource>>>().toEqualTypeOf<ResourceSummary[]>();
  });

  it("filters to exact name when --exact", async () => {
    mockFetch({
      entries: [
        resourceFixture({ name: "orders" }),
        resourceFixture({ id: "r-2", name: "orders_archive" }),
      ],
      total_count: 2,
    });
    const exact = (await findResource(ctx, "orders", { exact: true })) as Array<{ name: string }>;
    expect(exact).toHaveLength(1);
    expect(exact[0]).toMatchObject({ name: "orders" });
  });
  it("returns all fuzzy matches by default", async () => {
    mockFetch({
      entries: [
        resourceFixture({ name: "orders" }),
        resourceFixture({ id: "r-2", name: "orders_archive" }),
      ],
      total_count: 2,
    });
    const fuzzy = (await findResource(ctx, "orders")) as Array<{ name: string }>;
    expect(fuzzy).toHaveLength(2);
  });
});

describe("absent collections arriving as null", () => {
  // Captured from a live deploy: the backend omits nothing, so a property with
  // no features, no attributes and a feature with no config sends each as
  // `null`. Every one of the 368 resources there carries at least one.
  const wireProperty = {
    name: "slice_content",
    type: "text",
    attributes: null,
    features: [{ name: "slice_content_fulltext", feature_type: "fulltext", config: null }],
  };

  it("reads a resource whose property collections are null", async () => {
    mockFetch({
      entries: [
        resourceFixture({
          schema_definition: [wireProperty, { ...wireProperty, name: "body", features: null }],
        }),
      ],
    });
    const parsed = firstResource(await getResource(ctx, "r-1"));
    const [first, second] = parsed.schema_definition ?? [];
    // `undefined`, not `null`: callers reach for these through `?? []` and `?.`,
    // and null would survive both.
    expect(second?.features).toBeUndefined();
    expect(first?.attributes).toBeUndefined();
    expect(first?.features?.[0]?.config).toBeUndefined();
    expect(first?.features).toHaveLength(1);
  });

  it("still rejects a property whose features are the wrong shape", async () => {
    // Reading null as absent must not turn the schema into a rubber stamp.
    mockFetch({
      entries: [resourceFixture({ schema_definition: [{ name: "title", features: 42 }] })],
    });
    await expect(getResource(ctx, "r-1")).rejects.toThrow();
  });
});
