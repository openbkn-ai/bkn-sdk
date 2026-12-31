import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };

import { vegaCommand } from "../../src/commands/vega.js";
import { writeVersionCheckCache } from "../../src/config/store.js";
import { HttpError, InputError, toExitCode } from "../../src/utils/errors.js";
import { parseBigIntJSON } from "../../src/utils/json-bigint.js";

function cli(): Command {
  const root = new Command("openbkn")
    .exitOverride()
    .option("--base-url <url>")
    .option("--token <t>");
  root.addCommand(vegaCommand());
  return root;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// These command tests isolate argument mapping. Version preflight behavior is
// covered independently, so their business-endpoint mocks use a fresh CLI cache.
beforeEach(() => {
  writeVersionCheckCache("https://demo.example.com", {
    serverVersion: pkg.version,
    checkedAt: new Date().toISOString(),
  });
});

function mockFetch(body: unknown = {}): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const cliBase = ["--base-url", "https://demo.example.com", "--token", "t", "vega"];

/** GET answers with one catalog; any write answers `{}`. */
function mockCatalogReadThenWrite(connectorType = "mysql"): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
    (init?.method ?? "GET") === "GET"
      ? new Response(
          JSON.stringify({
            entries: [
              {
                id: "c-1",
                name: "orders",
                type: "physical",
                enabled: true,
                connector_type: connectorType,
                tags: ["prod"],
                description: "orders db",
                update_time: 1720000000999,
              },
            ],
          }),
          { status: 200 },
        )
      : new Response("{}", { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function suppressOutput(): void {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
}

describe("vega catalog delete", () => {
  it("forwards --dry-run to the backend", async () => {
    const fetchMock = mockFetch({
      catalog_id: "c-1",
      can_delete: true,
      blockers: [],
      resources: 1,
      protected_resources: 0,
      build_tasks: { will_delete: 0, blocking: 0 },
      catalog_health_check_schedules: 1,
      discover_schedules: 1,
      discover_tasks: { will_delete: 0, blocking: 0 },
      semantic_understanding_tasks: { will_delete: 0, blocking: 0 },
    });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "catalog",
        "delete",
        "c-1",
        "--dry-run",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("dry_run")).toBe("true");
  });
});

describe("vega resource list", () => {
  it("rejects an invalid enabled filter before requesting resources", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "resource",
          "list",
          "--enabled",
          "invalid",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow("--enabled must be one of: true | false");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega resource document input", () => {
  it("preserves unsafe integers in document-create data", async () => {
    const fetchMock = mockFetch({ id: "doc-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "document-create",
        "r-1",
        "--data",
        '{"id_card":110101199001152345}',
      ],
      { from: "user" },
    );

    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain("110101199001152345");
  });

  it("converts document-delete-filter equality selectors to Vega conditions", async () => {
    const fetchMock = mockFetch({});
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "document-delete-filter",
        "r-1",
        "--selector",
        '{"kind":"remove"}',
      ],
      { from: "user" },
    );

    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      filter_condition: { field: "kind", operation: "eq", value: "remove", value_from: "const" },
    });
  });

  it("preserves a Vega filter condition passed through --filter", async () => {
    const fetchMock = mockFetch({});
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "document-delete-filter",
        "r-1",
        "--filter",
        '{"field":"kind","operation":"eq","value":"remove","value_from":"const"}',
      ],
      { from: "user" },
    );

    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      filter_condition: { field: "kind", operation: "eq", value: "remove", value_from: "const" },
    });
  });

  it.each([
    ["neither filter option", [], "exactly one of --filter or --selector is required"],
    [
      "both filter options",
      [
        "--filter",
        '{"field":"kind","operation":"eq","value":"remove","value_from":"const"}',
        "--selector",
        '{"kind":"remove"}',
      ],
      "exactly one of --filter or --selector is required",
    ],
  ])("rejects %s before making a request", async (_case, options, message) => {
    const fetchMock = mockFetch({});
    suppressOutput();

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "resource",
          "document-delete-filter",
          "r-1",
          ...options,
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(message);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega resource discovery commands", () => {
  it("defaults resource discovery to full_sync", async () => {
    const fetchMock = mockFetch({ id: "t-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "discover",
        "r/1",
      ],
      { from: "user" },
    );

    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).pathname).toBe(
      "/api/vega-backend/v1/resources/r%2F1/discover",
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      strategy: "full_sync",
    });
  });

  it("forwards resource enabled-state actions and task resource filters", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();
    const base = ["--base-url", "https://demo.example.com", "--token", "t", "vega"];

    await cli().parseAsync([...base, "resource", "enable", "r-1"], { from: "user" });
    await cli().parseAsync([...base, "resource", "disable", "r-1"], { from: "user" });
    await cli().parseAsync([...base, "discover-task", "list", "--resource-id", "r-1"], {
      from: "user",
    });

    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).pathname).toBe(
      "/api/vega-backend/v1/resources/r-1/enable",
    );
    expect(new URL(fetchMock.mock.calls[1]?.[0] as string).pathname).toBe(
      "/api/vega-backend/v1/resources/r-1/disable",
    );
    expect(new URL(fetchMock.mock.calls[2]?.[0] as string).searchParams.get("resource_id")).toBe(
      "r-1",
    );
  });
});

describe("vega resource writes", () => {
  it("omits the saved Table schema and stale index keys in a description-only CLI update", async () => {
    const current = {
      id: "r-1",
      catalog_id: "c-1",
      name: "orders",
      category: "table",
      status: "active",
      enabled: true,
      source_identifier: "orders",
      creator: { id: "u-1", type: "user" },
      create_time: 1,
      updater: { id: "u-1", type: "user" },
      update_time: 2,
      schema_definition: [
        { name: "order_id", original_name: "id", type: "integer", filterable: true },
        { name: "payload", type: "binary", filterable: true },
      ],
      index_config: { primary_key_fields: ["id"] },
    };
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => {
      if (init?.method !== "PUT")
        return new Response(JSON.stringify({ entries: [current] }), { status: 200 });
      const body = JSON.parse(init.body as string);
      return body.schema_definition || body.index_config
        ? new Response(JSON.stringify({ error_code: "unexpected_schema_or_index" }), {
            status: 400,
          })
        : new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();
    await cli().parseAsync([...cliBase, "resource", "update", "r-1", "--description", "changed"], {
      from: "user",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string);
    expect(body).not.toHaveProperty("schema_definition");
    expect(body).not.toHaveProperty("index_config");
    expect(body.description).toBe("changed");
    expect(current.schema_definition[0]?.filterable).toBe(true);
  });

  it.each(["dataset", "logical_view"])(
    "applies the %s schema requirement to a description-only CLI update",
    async (category) => {
      const field = category === "dataset" ? "_legacy" : "title";
      const current = {
        id: "r-1",
        catalog_id: "c-1",
        name: "orders",
        category,
        status: "active",
        enabled: true,
        source_identifier: "orders",
        creator: { id: "u-1", type: "user" },
        create_time: 1,
        updater: { id: "u-1", type: "user" },
        update_time: 2,
        schema_definition: [{ name: field, original_name: field, type: "string" }],
        ...(category === "logical_view"
          ? { logical_type: "derived", logical_view_definition: { source_resource_id: "source-1" } }
          : {}),
      };
      const fetchMock = mockFetch({ entries: [current] });
      suppressOutput();
      const update = cli().parseAsync(
        [...cliBase, "resource", "update", "r-1", "--description", "changed"],
        { from: "user" },
      );
      if (category === "dataset") {
        await update;
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const body = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string);
        expect(body).not.toHaveProperty("schema_definition");
        expect(body.description).toBe("changed");
        return;
      }
      const error = await update.catch((error: unknown) => error);
      expect(error).toBeInstanceOf(InputError);
      expect(error).toHaveProperty("message", expect.stringContaining("schemaDefinition"));
      expect(error).toHaveProperty(
        "message",
        expect.stringContaining("explicit boolean filterable"),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[1]?.method ?? "GET").toBe("GET");
    },
  );

  it("forwards a boolean enable request and reports the backend capability rejection", async () => {
    const body = JSON.stringify({
      error_code: "VegaBackend.InvalidParameter.RequestBody",
      error_details: 'field "payload" does not support filtering',
    });
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response(body, { status: 400, headers: { "Content-Type": "application/json" } })
        : new Response(
            JSON.stringify({
              entries: [
                {
                  id: "r-1",
                  catalog_id: "c-1",
                  name: "orders",
                  category: "table",
                  status: "active",
                  enabled: true,
                  source_identifier: "orders",
                  creator: { id: "u-1", type: "user" },
                  create_time: 1,
                  updater: { id: "u-1", type: "user" },
                  update_time: 2,
                },
              ],
            }),
            { status: 200 },
          ),
    );
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();
    const schema = [{ name: "payload", type: "binary", filterable: true }];
    const error = await cli()
      .parseAsync(
        [...cliBase, "resource", "update", "r-1", "--schema-definition", JSON.stringify(schema)],
        { from: "user" },
      )
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 400, body });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string).schema_definition).toEqual(
      schema,
    );
  });

  it.each([undefined, null, "false", 0])(
    "rejects update filterable=%s before sending requests",
    async (filterable) => {
      const fetchMock = mockFetch();
      suppressOutput();
      await expect(
        cli().parseAsync(
          [
            ...cliBase,
            "resource",
            "update",
            "r-1",
            "--schema-definition",
            JSON.stringify([{ name: "title", type: "text", filterable }]),
          ],
          { from: "user" },
        ),
      ).rejects.toThrow("filterable must be an explicit boolean");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(["table", "logical_view"])(
    "preserves false when updating a %s field through CLI JSON",
    async (category) => {
      const current = {
        id: "r-1",
        catalog_id: "c-1",
        name: "orders",
        category,
        status: "active",
        enabled: true,
        source_identifier: "orders",
        creator: { id: "u-1", type: "user" },
        create_time: 1,
        updater: { id: "u-1", type: "user" },
        update_time: 2,
        ...(category === "logical_view"
          ? {
              logical_type: "query",
              logical_view_definition: {
                query_format: "sql",
                query: "SELECT title FROM {{orders}}",
              },
            }
          : {}),
      };
      const fetchMock = vi.fn(async (_input: string, init?: RequestInit) =>
        init?.method === "PUT"
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ entries: [current] }), { status: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      suppressOutput();
      const schema = [{ name: "title", type: "text", filterable: false }];
      await cli().parseAsync(
        [...cliBase, "resource", "update", "r-1", "--schema-definition", JSON.stringify(schema)],
        { from: "user" },
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string).schema_definition).toEqual(
        schema,
      );
    },
  );

  it("rejects incomplete derived views without sending a request", async () => {
    const fetchMock = mockFetch({ id: "view-1" });
    suppressOutput();
    const args = [
      ...cliBase,
      "resource",
      "create",
      "--catalog-id",
      "c-1",
      "--name",
      "view",
      "--category",
      "logical_view",
      "--logical-type",
      "derived",
    ];
    await expect(cli().parseAsync(args, { from: "user" })).rejects.toThrow("--schema-definition");
    await expect(
      cli().parseAsync(
        [...args, "--schema-definition", '[{"name":"id","original_name":"ID","type":"integer"}]'],
        { from: "user" },
      ),
    ).rejects.toThrow("--logical-view-definition");
    await expect(
      cli().parseAsync(
        [...args, "--schema-definition", '[{"name":"id","original_name":42,"type":"integer"}]'],
        { from: "user" },
      ),
    ).rejects.toThrow("original_name");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates a custom SQL view with the previewed columns and their metadata", async () => {
    suppressOutput();
    const query = "SELECT id, status FROM {{orders}}";
    const definition = { query_format: "sql", query };
    const schema = [
      { name: "id", type: "integer", filterable: false },
      {
        name: "status",
        type: "string",
        filterable: true,
        features: [{ feature_type: "keyword", config: { ignore_above: 256 } }],
      },
    ];
    const indexConfig = { primary_key_fields: ["id"] };
    const create = mockFetch({ id: "new-view" });
    const createArgs = [
      ...cliBase,
      "resource",
      "create",
      "--catalog-id",
      "c-1",
      "--name",
      "order status",
      "--category",
      "logical_view",
      "--logical-type",
      "query",
      "--logical-view-definition",
      JSON.stringify(definition),
      "--index-config",
      JSON.stringify(indexConfig),
    ];
    await expect(cli().parseAsync(createArgs, { from: "user" })).rejects.toThrow(
      /--schema-definition/,
    );
    await cli().parseAsync([...createArgs, "--schema-definition", JSON.stringify(schema)], {
      from: "user",
    });
    const body = JSON.parse(create.mock.calls[0]?.[1]?.body as string);
    expect(body.logical_type).toBe("query");
    expect(body).not.toHaveProperty("built_in");
    expect(body.logical_view_definition).toEqual(definition);
    expect(body.schema_definition).toEqual(schema);
    expect(body.index_config).toEqual(indexConfig);

    const preview = mockFetch({
      schema_definition: schema,
      entries: [],
    });
    const draft = {
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: definition,
      tags: ["draft"],
      enabled: false,
    };
    const args = [...cliBase, "resource", "preview", "--data"];
    await cli().parseAsync([...args, JSON.stringify({ ...draft, schema_definition: null })], {
      from: "user",
    });
    expect(new URL(String(preview.mock.calls[0]?.[0])).pathname).toBe(
      "/api/vega-backend/v1/resources/preview",
    );
    expect(JSON.parse(preview.mock.calls[0]?.[1]?.body as string)).toEqual(draft);
    await expect(
      cli().parseAsync([...args, JSON.stringify({ ...draft, schema_definition: [] })], {
        from: "user",
      }),
    ).rejects.toThrow(/infers schema_definition/);
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it("previews a derived view with its current field mappings and precise fixed filter", async () => {
    suppressOutput();
    const value = "123456789.1234567890123456789";
    const schema = [
      { name: "total", display_name: "Total", original_name: "amount", type: "decimal" },
    ];
    const draft = {
      id: "view",
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "derived",
      logical_view_definition: {
        source_resource_id: "orders",
        filter_condition: { field: "amount", operation: "gt", value: "decimal-value" },
      },
      schema_definition: schema,
    };
    const json = JSON.stringify(draft).replace('"decimal-value"', value);
    const preview = mockFetch({
      schema_definition: [{ ...schema[0], filterable: true }],
      entries: [],
    });
    await cli().parseAsync([...cliBase, "resource", "preview", "--data", json], { from: "user" });

    const request = preview.mock.calls[0]?.[1];
    expect(request?.method).toBe("POST");
    expect(String(request?.body)).toContain(`"value":${value}`);
    expect(JSON.parse(String(request?.body))).toEqual(JSON.parse(json));
  });

  it("previews, creates and updates composite views without rounding fixed filter values", async () => {
    suppressOutput();
    const value = "123456789.1234567890123456789";
    const definition = {
      id: "combined",
      type: "union",
      inputs: ["orders", "archive"].map((id) => ({
        id,
        type: "resource",
        resource_id: id,
        columns: [{ source_field: "amount", output_field: "amount" }],
        filter_condition: { field: "amount", operation: "gt", value: "decimal-value" },
      })),
    };
    const schema = [{ name: "amount", type: "decimal", filterable: true }];
    const draft = {
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "composite",
      logical_view_definition: definition,
    };
    const definitionJson = JSON.stringify(definition).replaceAll('"decimal-value"', value);
    const draftJson = JSON.stringify(draft).replaceAll('"decimal-value"', value);
    const expectCompositeBody = (raw: unknown) => {
      expect(String(raw).split(`"value":${value}`)).toHaveLength(3);
      expect(JSON.parse(String(raw))).toMatchObject(JSON.parse(draftJson));
    };
    const args = [...cliBase, "resource"];
    const preview = mockFetch({ schema_definition: schema, entries: [] });
    await cli().parseAsync([...args, "preview", "--data", draftJson], { from: "user" });
    expectCompositeBody(preview.mock.calls[0]?.[1]?.body);

    const writeOptions = [
      "--logical-view-definition",
      definitionJson,
      "--schema-definition",
      JSON.stringify(schema),
    ];
    const create = mockFetch({ id: "view" });
    await cli().parseAsync(
      [
        ...args,
        "create",
        "--catalog-id",
        "c-1",
        "--name",
        "Orders",
        "--category",
        "logical_view",
        "--logical-type",
        "composite",
        ...writeOptions,
      ],
      { from: "user" },
    );
    expectCompositeBody(create.mock.calls[0]?.[1]?.body);

    const update = mockFetch({
      entries: [
        {
          ...draft,
          id: "view",
          name: "Orders",
          status: "active",
          source_identifier: "view",
          update_time: 7,
          create_time: 1,
          creator: { id: "u", type: "user" },
          updater: { id: "u", type: "user" },
        },
      ],
    });
    await cli().parseAsync([...args, "update", "view", ...writeOptions], { from: "user" });
    const request = update.mock.calls[1]?.[1];
    expect(request?.method).toBe("PUT");
    const wire = String(request?.body);
    expect(wire.split(`"value":${value}`)).toHaveLength(3);
    expect(JSON.parse(wire)).toEqual({
      id: "view",
      name: "Orders",
      tags: [],
      description: "",
      schema_definition: schema,
      logical_view_definition: JSON.parse(definitionJson),
      expected_update_time: 7,
    });
  });

  it.each([
    { entries: [], sample: "(no results)" },
    { entries: [{ region: "NE" }], sample: "NE" },
  ])(
    "prints the inferred columns and sample rows for a SQL preview",
    async ({ entries, sample }) => {
      const preview = {
        schema_definition: [{ name: "region", type: "string", filterable: true }],
        entries,
      };
      mockFetch(preview);
      const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const draft = {
        catalog_id: "c-1",
        category: "logical_view",
        logical_type: "query",
        logical_view_definition: { query_format: "sql", query: "SELECT region FROM {{orders}}" },
      };
      const args = [...cliBase, "resource", "preview", "--data", JSON.stringify(draft)];

      await cli().parseAsync(args, { from: "user" });

      const text = output.mock.calls.map(([chunk]) => String(chunk)).join("");
      expect(text).toMatch(/"region"\s+string/);
      expect(text).toContain(sample);

      output.mockClear();
      await cli()
        .option("--json")
        .parseAsync(["--json", ...args], { from: "user" });
      expect(JSON.parse(output.mock.calls.map(([chunk]) => String(chunk)).join(""))).toEqual(
        preview,
      );
    },
  );

  it("shows full SQL preview column names with a shared long prefix", async () => {
    const prefix = "customer_order_monthly_normalized_metric_scope___";
    const names = [`${prefix}gross`, `${prefix}net`];
    mockFetch({
      schema_definition: names.map((name) => ({ name, type: "integer", filterable: true })),
      entries: [],
    });
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const draft = {
      catalog_id: "c-1",
      category: "logical_view",
      logical_type: "query",
      logical_view_definition: {
        query_format: "sql",
        query: `SELECT gross AS ${names[0]}, net AS ${names[1]} FROM {{orders}}`,
      },
    };

    await cli().parseAsync([...cliBase, "resource", "preview", "--data", JSON.stringify(draft)], {
      from: "user",
    });

    const text = output.mock.calls.map(([chunk]) => String(chunk)).join("");
    for (const name of names) expect(text).toContain(name);
  });

  it.each([
    { mode: "table", flags: [], valuePrefix: "42  " },
    { mode: "JSON", flags: ["--json"], valuePrefix: '"amount": ' },
  ])(
    "prints the full decimal for a precise SQL preview in $mode mode",
    async ({ flags, valuePrefix }) => {
      const value = "123456789012345678901234567890.1234567890123456789012345";
      const body = `{"schema_definition":[{"name":"id","type":"integer","filterable":true},{"name":"amount","type":"decimal","filterable":true}],"entries":[{"id":42,"amount":${value}}]}`;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(body, { status: 200 })),
      );
      const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const draft = {
        catalog_id: "c-1",
        category: "logical_view",
        logical_type: "query",
        logical_view_definition: {
          query_format: "sql",
          query: "SELECT id, amount FROM {{orders}}",
        },
      };

      await cli()
        .option("--json")
        .parseAsync(
          [
            ...flags,
            ...cliBase,
            "resource",
            "preview",
            "--precise-numbers",
            "--data",
            JSON.stringify(draft),
          ],
          { from: "user" },
        );

      const text = output.mock.calls.map(([chunk]) => String(chunk)).join("");
      expect(text).toContain(`${valuePrefix}${value}`);
    },
  );

  it("creates a derived logical view with an object definition and explicit schema", async () => {
    const fetchMock = mockFetch({ id: "view-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "create",
        "--catalog-id",
        "c-1",
        "--name",
        "orders_view",
        "--category",
        "logical_view",
        "--logical-type",
        "derived",
        "--schema-definition",
        '[{"name":"order_id","original_name":"ID","type":"integer"}]',
        "--logical-view-definition",
        '{"source_resource_id":"source-1"}',
      ],
      { from: "user" },
    );

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string);
    expect(body.category).toBe("logical_view");
    expect(body.logical_view_definition).toEqual({ source_resource_id: "source-1" });
    expect(body).not.toHaveProperty("logic_definition");
    expect(body).not.toHaveProperty("logic_type");
    expect(body.logical_type).toBe("derived");
    expect(body.schema_definition).toEqual([
      { name: "order_id", original_name: "ID", type: "integer" },
    ]);
    expect(body.source_metadata).toBeUndefined();
  });

  it("creates a dataset with schema and index configuration", async () => {
    const fetchMock = mockFetch({ id: "r-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "create",
        "--catalog-id",
        "c-1",
        "--name",
        "documents",
        "--category",
        "dataset",
        "--schema-definition",
        '[{"name":"title","type":"text"}]',
        "--index-config",
        '{"default_keyword_ignore_above":512.0}',
      ],
      { from: "user" },
    );

    const rawBody = fetchMock.mock.calls[0]?.[1]?.body as string;
    expect(rawBody).toContain('"index_config":{"default_keyword_ignore_above":512}');
    const body = JSON.parse(rawBody);
    expect(body).toMatchObject({
      catalog_id: "c-1",
      name: "documents",
      category: "dataset",
      schema_definition: [{ name: "title", type: "text" }],
      index_config: { default_keyword_ignore_above: 512 },
    });
  });

  it("updates index configuration through resource update", async () => {
    const current = {
      id: "r-1",
      catalog_id: "c-1",
      name: "orders",
      category: "table",
      status: "active",
      enabled: true,
      source_identifier: "orders",
      creator: { id: "u-1", type: "user" },
      create_time: 1,
      updater: { id: "u-1", type: "user" },
      update_time: 2,
    };
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ entries: [current] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "update",
        "r-1",
        "--index-config",
        '{"default_keyword_ignore_above":256.0}',
      ],
      { from: "user" },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const rawBody = fetchMock.mock.calls[1]?.[1]?.body as string;
    expect(rawBody).toContain('"index_config":{"default_keyword_ignore_above":256}');
    const body = JSON.parse(rawBody);
    expect(body.index_config).toEqual({ default_keyword_ignore_above: 256 });
    expect(body.expected_update_time).toBe(2);
  });

  it("updates a logical view definition through the renamed option", async () => {
    const current = {
      id: "r-1",
      catalog_id: "c-1",
      name: "orders_view",
      category: "logical_view",
      status: "active",
      enabled: true,
      source_identifier: "orders_view",
      logical_type: "derived",
      logical_view_definition: { source_resource_id: "source-1" },
      schema_definition: [
        { name: "title", original_name: "title", type: "string", filterable: false },
      ],
      creator: { id: "u-1", type: "user" },
      create_time: 1,
      updater: { id: "u-1", type: "user" },
      update_time: 2,
    };
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ entries: [current] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();

    await cli().parseAsync(
      [
        ...cliBase,
        "resource",
        "update",
        "r-1",
        "--logical-view-definition",
        '{"source_resource_id":"source-2"}',
      ],
      { from: "user" },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string);
    expect(body.logical_view_definition).toEqual({ source_resource_id: "source-2" });
    expect(body).not.toHaveProperty("logical_type");
    expect(body.expected_update_time).toBe(2);
    expect(body).not.toHaveProperty("logic_definition");
    expect(body).not.toHaveProperty("logic_type");
  });

  it("deletes multiple resources", async () => {
    const fetchMock = mockFetch();
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "delete",
        "r-1",
        "r-2",
        "--ignore-missing",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.pathname).toBe("/api/vega-backend/v1/resources/r-1,r-2");
    expect(url.searchParams.get("ignore_missing")).toBe("true");
  });

  it("forwards --only-if-stale for resource deletion", async () => {
    const fetchMock = mockFetch();
    suppressOutput();

    await cli().parseAsync([...cliBase, "resource", "delete", "r-1", "--only-if-stale"], {
      from: "user",
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("only_if_stale")).toBe("true");
  });

  it("rejects --only-if-stale with --ignore-missing before deletion", async () => {
    const fetchMock = mockFetch();
    suppressOutput();

    await expect(
      cli().parseAsync(
        [...cliBase, "resource", "delete", "r-1", "--only-if-stale", "--ignore-missing"],
        { from: "user" },
      ),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega read-only capability commands", () => {
  it("maps catalog stats, connector filters, and index capabilities", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();
    const base = ["--base-url", "https://demo.example.com", "--token", "t", "vega"];

    await cli().parseAsync([...base, "catalog", "stats", "--name", "prod"], { from: "user" });
    await cli().parseAsync(
      [
        ...base,
        "connector-type",
        "list",
        "--mode",
        "local",
        "--category",
        "table",
        "--available",
        "true",
      ],
      { from: "user" },
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ fulltext_analyzers: [], checked_at: 1 }), { status: 200 }),
    );
    await cli().parseAsync([...base, "index-capabilities"], { from: "user" });

    const stats = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(stats.pathname).toBe("/api/vega-backend/v1/catalogs/stats/by-connector-type");
    expect(stats.searchParams.get("name")).toBe("prod");
    const connectors = new URL(fetchMock.mock.calls[1]?.[0] as string);
    expect(connectors.searchParams.get("mode")).toBe("local");
    expect(connectors.searchParams.get("category")).toBe("table");
    expect(connectors.searchParams.get("available")).toBe("true");
    expect(new URL(fetchMock.mock.calls[2]?.[0] as string).pathname).toBe(
      "/api/vega-backend/v1/index-capabilities",
    );
  });
});

describe("vega optimistic updates", () => {
  it("requires an optimistic-lock version for every Vega PUT command", async () => {
    suppressOutput();
    const base = ["--base-url", "https://demo.example.com", "--token", "t", "vega"];

    await expect(
      cli().parseAsync(
        [...base, "catalog", "set-health-check-schedule", "c-1", "--mode", "disabled"],
        {
          from: "user",
        },
      ),
    ).rejects.toThrow();
    await expect(
      cli().parseAsync(
        [
          ...base,
          "discover-schedule",
          "update",
          "s-1",
          "--name",
          "hourly",
          "--catalog-id",
          "c-1",
          "--cron",
          "0 * * * *",
          "--enabled",
          "false",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow();
    await expect(
      cli().parseAsync(
        [
          ...base,
          "discover-schedule",
          "update",
          "s-1",
          "--name",
          "hourly",
          "--catalog-id",
          "c-1",
          "--cron",
          "0 * * * *",
          "--enabled",
          "false",
          "--start-time",
          "0",
          "--end-time",
          "0",
          "--expected-update-time",
          "1720000000789",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow();
  });

  it("forwards the catalog update version", async () => {
    const fetchMock = mockCatalogReadThenWrite();
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "catalog",
        "update",
        "c-1",
        "--name",
        "catalog",
        "--connector-type",
        "mysql",
        "--enabled",
        "false",
        "--expected-update-time",
        "1720000000123",
      ],
      { from: "user" },
    );

    expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toMatchObject({
      expected_update_time: 1720000000123,
    });
  });

  it("updates only the fields given and keeps the rest of the catalog", async () => {
    const fetchMock = mockCatalogReadThenWrite();
    suppressOutput();
    await cli().parseAsync(
      [...cliBase, "catalog", "update", "c-1", "--description", "new description"],
      { from: "user" },
    );
    expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "PUT"]);
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual({
      id: "c-1",
      name: "orders",
      connector_type: "mysql",
      enabled: true,
      tags: ["prod"],
      description: "new description",
      expected_update_time: 1720000000999,
    });
  });

  it("refuses a catalog update with nothing to change", async () => {
    const fetchMock = mockCatalogReadThenWrite();
    suppressOutput();
    await expect(
      cli().parseAsync([...cliBase, "catalog", "update", "c-1"], { from: "user" }),
    ).rejects.toThrow(/at least one catalog field/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the saved HTTP connector type for a lossless config update", async () => {
    const fetchMock = mockCatalogReadThenWrite("http");
    suppressOutput();
    await cli().parseAsync(
      [
        ...cliBase,
        "catalog",
        "update",
        "c-1",
        "--connector-config",
        '{"base_url":"https://example.com","variables":{"rate":{"value":0.1234567890123456789}},"login_request":{"request":{"method":"POST","path":"/login","body":{"value":{"amount":1234567890123456.78}}},"response":{"content_type":"application/json","statuses":{"200":{"description":"Success","schema":true}}},"success_rule":{"http_status":[200.0]}}}',
      ],
      { from: "user" },
    );

    expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["GET", "PUT"]);
    const rawBody = fetchMock.mock.calls[1]?.[1]?.body as string;
    expect(rawBody).toContain('"value":0.1234567890123456789');
    expect(rawBody).toContain('"amount":1234567890123456.78');
    expect(rawBody).toContain('"http_status":[200]');
    expect(JSON.parse(rawBody)).toMatchObject({
      connector_type: "http",
      expected_update_time: 1720000000999,
    });
  });

  it("forwards the health-check schedule update version", async () => {
    const fetchMock = mockFetch({
      catalog_id: "c-1",
      mode: "disabled",
      last_run: 0,
      next_run: 0,
      update_time: 1720000000456,
    });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "catalog",
        "set-health-check-schedule",
        "c-1",
        "--mode",
        "disabled",
        "--expected-update-time",
        "1720000000456",
      ],
      { from: "user" },
    );

    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      mode: "disabled",
      expected_update_time: 1720000000456,
    });
  });

  it("forwards the discover schedule update version and immutable state", async () => {
    const fetchMock = mockFetch();
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "discover-schedule",
        "update",
        "s-1",
        "--name",
        "hourly",
        "--catalog-id",
        "c-1",
        "--cron",
        "0 * * * *",
        "--enabled",
        "false",
        "--start-time",
        "0",
        "--end-time",
        "0",
        "--strategy",
        "create_only",
        "--expected-update-time",
        "1720000000789",
      ],
      { from: "user" },
    );

    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      catalog_id: "c-1",
      enabled: false,
      start_time: 0,
      end_time: 0,
      strategy: "create_only",
      expected_update_time: 1720000000789,
    });
  });

  it("reports an invalid required discover schedule strategy as input error", async () => {
    suppressOutput();
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "discover-schedule",
          "update",
          "s-1",
          "--name",
          "hourly",
          "--catalog-id",
          "c-1",
          "--cron",
          "0 * * * *",
          "--enabled",
          "false",
          "--start-time",
          "0",
          "--end-time",
          "0",
          "--strategy",
          "unknown",
          "--expected-update-time",
          "1720000000789",
        ],
        { from: "user" },
      ),
    ).rejects.toMatchObject({
      name: "InputError",
      message: expect.stringMatching(/invalid discover strategy/),
    });
  });
});

describe("vega lifecycle and document commands", () => {
  it("filters discovery schedules by strategy", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();

    await cli().parseAsync([...cliBase, "discover-schedule", "list", "--strategy", "count_only"], {
      from: "user",
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.pathname).toBe("/api/vega-backend/v1/discover-schedules");
    expect(url.searchParams.get("strategy")).toBe("count_only");
  });

  it("rejects invalid task filters before making a request", async () => {
    suppressOutput();
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "discover-task",
          "list",
          "--status",
          "unknown",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/invalid task status/);
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "discover-task",
          "list",
          "--trigger-type",
          "automatic",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/invalid discover task trigger type/);
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "semantic-task",
          "list",
          "--sort",
          "updated_at",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/invalid semantic task sort/);
  });

  it("rejects invalid numeric arguments before serializing them", async () => {
    suppressOutput();
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "semantic-task",
          "create",
          "--scope",
          "catalog",
          "--catalog-id",
          "c-1",
          "--confidence-threshold",
          "not-a-number",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/confidence-threshold/);
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "discover-schedule",
          "list",
          "--limit",
          "not-an-integer",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/expected an integer/);
  });

  it("triggers asynchronous discovery with a strategy and no legacy wait query", async () => {
    const fetchMock = mockFetch({ id: "task-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "catalog",
        "discover",
        "c-1",
        "--strategy",
        "create_only",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.has("wait")).toBe(false);
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      strategy: "create_only",
    });
  });

  it("lists discovery tasks with repeated statuses", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "discover-task",
        "list",
        "--status",
        "pending,running",
      ],
      { from: "user" },
    );

    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).searchParams.getAll("status")).toEqual([
      "pending",
      "running",
    ]);
  });

  it("creates dataset documents with the POST override", async () => {
    const fetchMock = mockFetch({ id: "d-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "document-create",
        "r-1",
        "--data",
        '{"title":"hello"}',
      ],
      { from: "user" },
    );

    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("X-HTTP-Method-Override")).toBe(
      "POST",
    );
  });

  it("passes document ignore-missing options to Vega", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "document-get",
        "r-1",
        "d-1",
        "missing",
        "--ignore-missing",
      ],
      { from: "user" },
    );

    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).searchParams.get("ignore_missing")).toBe(
      "true",
    );
  });

  it("passes document-delete ignore-missing to Vega", async () => {
    const fetchMock = mockFetch({});
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "document-delete",
        "r-1",
        "d-1",
        "missing",
        "--ignore-missing",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.pathname).toContain("/data/d-1,missing");
    expect(url.searchParams.get("ignore_missing")).toBe("true");
  });
});

describe("vega sql", () => {
  it("preserves an unsafe BIGINT in --data", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "sql",
        "--data",
        '{"query_format":"dsl","query":{"term":{"id_card":110101199001152345}}}',
      ],
      { from: "user" },
    );

    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain("110101199001152345");
  });
});

describe("vega resource build", () => {
  it("creates a batch task without updating the resource", async () => {
    const fetchMock = mockFetch({ id: "task-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "build",
        "r-1",
        "--execute-type",
        "full",
      ],
      { from: "user" },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).pathname).toBe(
      "/api/vega-backend/v1/build-tasks",
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      resource_id: "r-1",
      mode: "batch",
      execute_type: "full",
    });
  });

  it("reconciles keys without dropping field names or rounding large integer literals", async () => {
    const fetchMock = mockFetch({ id: "task-1" });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "build",
        "r-1",
        "--execute-type",
        "keys",
        "--keys",
        '[{"tenant_id":"warehouse","__proto__":18446744073709551615}]',
      ],
      { from: "user" },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      '{"resource_id":"r-1","mode":"batch","execute_type":"keys","keys":[{"tenant_id":"warehouse","__proto__":18446744073709551615}]}',
    );
  });

  it("preserves date and zone-less datetime key strings", async () => {
    const fetchMock = mockFetch({ id: "task-1" });
    suppressOutput();
    const keys = '[{"day":"2026-12-22","wall_time":"2026-12-22 08:30:00.123456"}]';
    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "build",
        "r-1",
        "--execute-type",
        "keys",
        "--keys",
        keys,
      ],
      { from: "user" },
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string).keys).toEqual(JSON.parse(keys));
  });

  it.each([
    [["--execute-type", "keys"], "--keys is required"],
    [["--keys", '[{"id":1}]'], "--keys requires --execute-type keys"],
    [["--execute-type", "keys", "--keys", "[]"], "--keys must be a non-empty array"],
  ])("rejects invalid key options %j before creating a task", async (flags, error) => {
    const fetchMock = mockFetch({ id: "task-1" });
    suppressOutput();

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "resource",
          "build",
          "r-1",
          ...flags,
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["1.5", "abc", "-1"])(
    "rejects invalid timeout %s before creating a task",
    async (timeout) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      suppressOutput();

      await expect(
        cli().parseAsync(
          [
            "--base-url",
            "https://demo.example.com",
            "--token",
            "t",
            "vega",
            "resource",
            "build",
            "r-1",
            "--wait",
            "--timeout",
            timeout,
          ],
          { from: "user" },
        ),
      ).rejects.toThrow("--timeout must be a whole number of seconds");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("accepts timeout 0 as an unlimited wait", async () => {
    const fetchMock = vi.fn(
      async (url: string | URL) =>
        new Response(
          JSON.stringify(
            String(url).endsWith("/build-tasks")
              ? { id: "task-1" }
              : { id: "task-1", status: "completed" },
          ),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "resource",
        "build",
        "r-1",
        "--wait",
        "--timeout",
        "0",
      ],
      { from: "user" },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("vega build-task get", () => {
  it("prints detailed primary keys as exact JSON integer literals", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          '{"id":"task-1","status":"completed","execute_type":"keys","keys":[{"tenant_id":"warehouse","order_id":18446744073709551615}]}',
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await cli()
      .option("--json")
      .parseAsync([...cliBase, "build-task", "get", "task-1", "--json"], { from: "user" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const json = output.mock.calls.map(([value]) => String(value)).join("");
    expect(parseBigIntJSON(json)).toEqual({
      id: "task-1",
      status: "completed",
      execute_type: "keys",
      keys: [{ tenant_id: "warehouse", order_id: 18446744073709551615n }],
    });
  });
});

describe("vega build-task list", () => {
  it("expands comma-separated statuses into repeated query parameters", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "build-task",
        "list",
        "--status",
        "pending,running",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.getAll("status")).toEqual(["pending", "running"]);
  });

  it("forwards a validated execute type", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "build-task",
        "list",
        "--execute-type",
        "incremental",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("execute_type")).toBe("incremental");
  });

  it("rejects an invalid execute type before issuing a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "build-task",
          "list",
          "--execute-type",
          "unknown",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/invalid build task execute type/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an empty status list before issuing a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "build-task",
          "list",
          "--status",
          ",",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/at least one build status/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an explicitly empty status value before issuing a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "build-task",
          "list",
          "--status",
          "",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/at least one build status/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the invalid status and the schema-derived allowed values", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "build-task",
          "list",
          "--status",
          "queued",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(
      'invalid build status "queued"; expected one of pending, running, stopping, stopped, completed, failed, cancelled',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects the removed --active option", async () => {
    suppressOutput();
    await expect(
      cli().parseAsync(
        [
          "--base-url",
          "https://demo.example.com",
          "--token",
          "t",
          "vega",
          "build-task",
          "list",
          "--active",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow();
  });

  it("sends the shared sort and direction parameters", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();

    await cli().parseAsync(
      [
        "--base-url",
        "https://demo.example.com",
        "--token",
        "t",
        "vega",
        "build-task",
        "list",
        "--sort",
        "finish_time",
        "--direction",
        "asc",
      ],
      { from: "user" },
    );

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("sort")).toBe("finish_time");
    expect(url.searchParams.get("direction")).toBe("asc");
    expect(url.searchParams.has("order_by")).toBe(false);
    expect(url.searchParams.has("order")).toBe(false);
  });

  it("rejects invalid sort and direction values before issuing a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();

    const invalidOptions = [
      ["--sort", "created_at", /invalid build task sort/],
      ["--sort", "update_time", /invalid build task sort/],
      ["--direction", "up", /invalid sort direction/],
    ] as const;
    for (const [flag, value, message] of invalidOptions) {
      await expect(
        cli().parseAsync(
          [
            "--base-url",
            "https://demo.example.com",
            "--token",
            "t",
            "vega",
            "build-task",
            "list",
            flag,
            value,
          ],
          { from: "user" },
        ),
      ).rejects.toThrow(message);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega flag validation against the contract enums", () => {
  it.each([
    [["catalog", "list", "--enabled", "foo"], /true or false/],
    [["catalog", "list", "--type", "virtual"], /--type must be one of/],
    [["catalog", "list", "--health-check-status", "ok"], /--health-check-status must be one of/],
    [["catalog", "list", "--sort", "id"], /--sort must be one of/],
    [["catalog", "list", "--direction", "up"], /--direction must be one of/],
    [["catalog", "resources", "c-1", "--category", "view"], /--category must be one of/],
    [["resource", "list", "--type", "view"], /--type must be one of/],
    [["resource", "list", "--category", "view"], /--category must be one of/],
    [["resource", "list", "--status", "gone"], /--status must be one of/],
    [["resource", "list", "--sort", "id"], /--sort must be one of/],
    [["resource", "list", "--direction", "up"], /--direction must be one of/],
    [["build-task", "list", "--mode", "stream"], /--mode must be one of/],
    [["sql", "--query", "SELECT 1", "--keep-alive-sec", "30"], /60 to 3600/],
    [["resource", "query", "r-1", "--keep-alive-sec", "4000"], /60 to 3600/],
    [["resource", "query", "r-1", "--binary-mode", "raw"], /--binary-mode must be one of/],
    [["discover-schedule", "list", "--strategy", "unknown"], /invalid discover strategy/],
    [
      [
        "discover-schedule",
        "create",
        "--name",
        "n",
        "--catalog-id",
        "c",
        "--cron",
        "0 * * * *",
        "--start-time",
        "-5",
      ],
      /--start-time must be an integer 0 or greater/,
    ],
  ])("rejects %j before any request", async (args, message) => {
    const fetchMock = mockFetch();
    suppressOutput();
    await expect(cli().parseAsync([...cliBase, ...args], { from: "user" })).rejects.toThrow(
      message,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps a valid catalog list filter set, including a real boolean", async () => {
    const fetchMock = mockFetch({ entries: [], total_count: 0 });
    suppressOutput();
    await cli().parseAsync(
      [
        ...cliBase,
        "catalog",
        "list",
        "--enabled",
        "false",
        "--type",
        "logical",
        "--health-check-status",
        "healthy",
      ],
      { from: "user" },
    );
    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("enabled")).toBe("false");
    expect(url.searchParams.get("type")).toBe("logical");
    expect(url.searchParams.get("health_check_status")).toBe("healthy");
  });

  it("rejects the removed dialect flag before HTTP", async () => {
    const fetchMock = mockFetch();
    suppressOutput();
    const root = cli();
    root.commands
      .find((command) => command.name() === "vega")
      ?.commands.find((command) => command.name() === "sql")
      ?.exitOverride();
    await expect(
      root.parseAsync([...cliBase, "sql", "--query", "SELECT 1", "--input-dialect", "mysql"], {
        from: "user",
      }),
    ).rejects.toThrow(/unknown option '--input-dialect'/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends DSL through advanced JSON without a dialect option", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();
    const body = { query_format: "dsl", query: { resource_id: "r-1", query: { match_all: {} } } };
    await cli().parseAsync([...cliBase, "sql", "--data", JSON.stringify(body)], { from: "user" });
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual(body);
  });

  it("sends SQL flags using the shared parser contract", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();
    await cli().parseAsync([...cliBase, "sql", "--query", "SELECT * FROM {{r-1}}"], {
      from: "user",
    });
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      query_format: "sql",
      query: "SELECT * FROM {{r-1}}",
    });
  });
});

describe("vega catalog create", () => {
  it.each([
    ["mysql", '{"port":3306.0}', ['"port":3306}']],
    [
      "http",
      '{"base_url":"https://example.com","variables":{"rate":{"value":0.1234567890123456789}},"options":{"timeout_seconds":7.0,"max_response_mib":1e1}}',
      ['"value":0.1234567890123456789}', '"options":{"timeout_seconds":7,"max_response_mib":10}'],
    ],
  ])(
    "serializes %s connector configuration with the expected number precision",
    async (type, config, expected) => {
      const fetchMock = mockFetch({ id: "c-1" });
      suppressOutput();
      await cli().parseAsync(
        [
          ...cliBase,
          "catalog",
          "create",
          "--name",
          "demo",
          "--connector-type",
          type,
          "--connector-config",
          config,
        ],
        { from: "user" },
      );
      for (const fragment of expected) {
        expect(fetchMock.mock.calls[0]?.[1]?.body).toContain(fragment);
      }
    },
  );

  it("creates a built-in catalog without connector fields and sends enabled", async () => {
    const fetchMock = mockFetch({ id: "c-1" });
    suppressOutput();
    await cli().parseAsync([...cliBase, "catalog", "create", "--name", "logical", "--built-in"], {
      from: "user",
    });
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      name: "logical",
      enabled: false,
      built_in: true,
    });
  });

  it("rejects connector flags with --built-in and requires a connector type otherwise", async () => {
    const fetchMock = mockFetch({ id: "c-1" });
    suppressOutput();
    await expect(
      cli().parseAsync(
        [...cliBase, "catalog", "create", "--name", "x", "--built-in", "--connector-type", "mysql"],
        { from: "user" },
      ),
    ).rejects.toThrow(/--built-in/);
    await expect(
      cli().parseAsync([...cliBase, "catalog", "create", "--name", "x"], { from: "user" }),
    ).rejects.toThrow(/--connector-type is required/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega resource query", () => {
  it.each([
    "like",
    "not_like",
    "regex",
    "prefix",
    "not_prefix",
    "match",
    "match_phrase",
    "multi_match",
  ])("preserves an empty %s filter and reports the backend validation error", async (operation) => {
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
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(body, { status: 400 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    suppressOutput();

    const error = await cli()
      .parseAsync(
        [...cliBase, "resource", "query", "r-1", "--filter", JSON.stringify(filterCondition)],
        { from: "user" },
      )
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 400, body });
    expect(toExitCode(error)).not.toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      filter_condition: filterCondition,
    });
  });

  it.each(["like", "not_like"])(
    "preserves SQL LIKE patterns passed through CLI %s",
    async (operation) => {
      suppressOutput();
      for (const value of ["abc", "%abc%", "a_b", "a\\%\\_b", "a\\\\b", "abc\\"]) {
        const fetchMock = mockFetch({ entries: [] });
        const filterCondition = { field: "title", operation, value };
        await cli().parseAsync(
          [...cliBase, "resource", "query", "r-1", "--filter", JSON.stringify(filterCondition)],
          { from: "user" },
        );
        expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({
          filter_condition: filterCondition,
        });
      }
    },
  );

  it("sends filter, sort, output fields, cursor paging and index options", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();
    await cli().parseAsync(
      [
        ...cliBase,
        "resource",
        "query",
        "r-1",
        "--filter",
        '{"field":"status","operation":"==","value":"open","value_from":"const"}',
        "--sort",
        "create_time:desc,id",
        "--output-fields",
        "id,status",
        "--paging-mode",
        "cursor",
        "--limit",
        "10",
        "--keep-alive-sec",
        "120",
        "--need-total",
        "--binary-mode",
        "content",
        "--ignore-local-index",
      ],
      { from: "user" },
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      filter_condition: { field: "status", operation: "==", value: "open", value_from: "const" },
      paging: { mode: "cursor", limit: 10, offset: 0, keep_alive_sec: 120 },
      sort: [
        { field: "create_time", direction: "desc" },
        { field: "id", direction: "asc" },
      ],
      output_fields: ["id", "status"],
      binary_mode: "content",
      ignore_local_index: true,
      need_total: true,
    });
  });

  it("continues from a cursor alone, and refuses initial-query flags beside it", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();
    await cli().parseAsync([...cliBase, "resource", "query", "r-1", "--cursor", "cur-1"], {
      from: "user",
    });
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      paging: { cursor: "cur-1" },
      need_total: false,
    });
    await expect(
      cli().parseAsync(
        [...cliBase, "resource", "query", "r-1", "--cursor", "cur-1", "--ignore-local-index"],
        { from: "user" },
      ),
    ).rejects.toThrow(/--cursor cannot be combined .*--ignore-local-index/);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("defaults to a single page of 50 rows", async () => {
    const fetchMock = mockFetch({ entries: [] });
    suppressOutput();
    await cli().parseAsync([...cliBase, "resource", "query", "r-1"], { from: "user" });
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      paging: { mode: "single", limit: 50, offset: 0 },
      need_total: false,
    });
  });
});

describe("vega resource exact count", () => {
  it("rejects an invalid strategy as an input error without sending a request", async () => {
    const fetchMock = mockFetch();
    let caught: unknown;
    try {
      await cli().parseAsync([...cliBase, "resource", "discover", "r-1", "--strategy", "invalid"], {
        from: "user",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(InputError);
    expect(toExitCode(caught)).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends count_only without a new endpoint", async () => {
    const fetchMock = mockFetch({ id: "task-1" });
    suppressOutput();
    await cli().parseAsync(
      [...cliBase, "resource", "discover", "r-1", "--strategy", "count_only"],
      { from: "user" },
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      strategy: "count_only",
    });
  });
});

describe("vega semantic-task output language", () => {
  it.each(["en-US", "zh-CN"])("sends --language %s", async (language) => {
    const fetchMock = mockFetch({
      id: "task-1",
      scope: "resource",
      catalog_id: "c-1",
      resource_id: "r-1",
      agent_id: "resource-semantic-understanding",
      input: "{}",
      input_hash: "hash",
      status: "pending",
      apply_mode: "dry_run",
      confidence_threshold: 0.75,
      confidence: 0,
      applied: false,
      creator: { id: "u-1", type: "user" },
      create_time: 1,
    });
    suppressOutput();
    await cli().parseAsync(
      [
        ...cliBase,
        "semantic-task",
        "create",
        "--scope",
        "resource",
        "--resource-id",
        "r-1",
        "--language",
        language,
      ],
      { from: "user" },
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string)).toMatchObject({ language, resource_id: "r-1" });
  });

  it("rejects unsupported output languages without a request", async () => {
    const fetchMock = mockFetch();
    suppressOutput();
    await expect(
      cli().parseAsync(
        [
          ...cliBase,
          "semantic-task",
          "create",
          "--scope",
          "resource",
          "--resource-id",
          "r-1",
          "--language",
          "fr-FR",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow("--language must be zh-CN or en-US");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega semantic-task apply", () => {
  function applicationCli(): Command {
    const root = cli();
    const vega = root.commands.find((command) => command.name() === "vega");
    const tasks = vega?.commands.find((command) => command.name() === "semantic-task");
    tasks?.commands.find((command) => command.name() === "apply")?.exitOverride();
    return root;
  }

  it.each(["fill_empty", "force"])("applies the existing task with %s", async (applyMode) => {
    const task = {
      id: "st-1",
      scope: "resource",
      catalog_id: "c-1",
      resource_id: "r-1",
      agent_id: "resource-semantic-understanding",
      input: "{}",
      input_hash: "hash",
      status: "completed",
      apply_mode: "dry_run",
      confidence_threshold: 0.75,
      confidence: 0.9,
      applied: true,
      creator: { id: "u-1", type: "user" },
      create_time: 1,
    };
    const fetchMock = mockFetch(task);
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await applicationCli().parseAsync(
      [...cliBase, "semantic-task", "apply", "st-1", "--apply-mode", applyMode],
      { from: "user" },
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe(
      "/api/vega-backend/v1/semantic-understanding-tasks/st-1/apply",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ apply_mode: applyMode });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(output.mock.calls.map(([value]) => String(value)).join("")).toContain('"dry_run"');
  });

  it.each([
    { flags: [] },
    { flags: ["--apply-mode", "dry_run"] },
    { flags: ["--apply-mode", "invalid"] },
  ])("rejects missing or invalid write strategies: $flags", async ({ flags }) => {
    const fetchMock = mockFetch();
    suppressOutput();
    await expect(
      applicationCli().parseAsync([...cliBase, "semantic-task", "apply", "st-1", ...flags], {
        from: "user",
      }),
    ).rejects.toThrow(/apply-mode/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not expose an override for the original confidence threshold", async () => {
    const fetchMock = mockFetch();
    suppressOutput();
    await expect(
      applicationCli().parseAsync(
        [
          ...cliBase,
          "semantic-task",
          "apply",
          "st-1",
          "--apply-mode",
          "force",
          "--confidence-threshold",
          "0",
        ],
        { from: "user" },
      ),
    ).rejects.toThrow(/unknown option/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("vega connector-type list required_edition", () => {
  const connectors = {
    entries: [
      {
        type: "mysql",
        name: "MySQL",
        mode: "local",
        category: "table",
        enabled: true,
        available: true,
        required_edition: "community",
      },
      {
        type: "oracle",
        name: "Oracle",
        mode: "local",
        category: "table",
        enabled: true,
        available: true,
        required_edition: "professional",
      },
    ],
    total_count: 2,
  };

  it("shows the edition column in the human view", async () => {
    mockFetch(connectors);
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await cli().parseAsync([...cliBase, "connector-type", "list"], { from: "user" });

    const text = output.mock.calls.map(([value]) => String(value)).join("");
    expect(text).toMatch(/required_edition/);
    expect(text).toMatch(/oracle\s+Oracle\s+table\s+local\s+true\s+true\s+professional/);
  });

  it("keeps required_edition in --json, and accepts a platform that omits it", async () => {
    mockFetch({
      entries: [{ ...connectors.entries[1], required_edition: null }, connectors.entries[0]],
      total_count: 2,
    });
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await cli()
      .option("--json")
      .parseAsync([...cliBase, "connector-type", "list", "--json"], { from: "user" });

    const parsed = JSON.parse(output.mock.calls.map(([value]) => String(value)).join(""));
    expect(parsed.entries[1].required_edition).toBe("community");
    expect(parsed.entries[0].required_edition).toBeUndefined();
  });
});
