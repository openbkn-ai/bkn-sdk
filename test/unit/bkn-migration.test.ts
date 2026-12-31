import { afterEach, expect, it, vi } from "vitest";
import { migrateKnowledgeNetwork } from "../../src/resources/bkn-migration.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});
const options = { catalogId: "target", networkId: "imported" };
const definition = {
  id: "old-network",
  name: "Purchasing",
  object_types: [
    {
      id: "purchase",
      name: "Purchases",
      data_source: { type: "resource", id: "old-id", name: "orders" },
      data_properties: [
        {
          name: "reference",
          type: "string",
          mapped_field: {
            name: "key",
            type: "string",
            display_name: "订单号",
            comment: "采购资源中的订单编号",
          },
        },
      ],
      primary_keys: ["reference"],
      display_key: "reference",
      logic_properties: [
        { name: "compute", type: "tool", data_source: { tool_id: "old-tool" } },
        { name: "native", type: "cypher", data_source: { type: "cypher", statement: "RETURN 1" } },
      ],
    },
  ],
};

function resource(id: string, name: string, type = "string") {
  const account = { id: "user", type: "user" };
  return {
    id,
    name,
    catalog_id: "target",
    category: "dataset",
    status: "active",
    source_identifier: name,
    creator: account,
    updater: account,
    create_time: 1,
    update_time: 1,
    schema_definition: [{ name: "key", type }],
  };
}

type VegaResource = ReturnType<typeof resource>;

function mockPlatform(
  resources: VegaResource[],
  ontology?: (path: string, method: string, body: unknown, url: URL) => unknown,
) {
  const fetch = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const path = url.pathname.split("/v1/")[1]!;
    const method = init.method ?? "GET";
    let result: unknown;
    if (path === "catalogs/target") {
      result = {
        entries: [
          {
            id: "target",
            name: "Target",
            type: "physical",
            connector_type: "mysql",
            enabled: true,
            update_time: 1,
          },
        ],
      };
    } else if (path === "resources") {
      expect(url.searchParams.get("catalog_id")).toBe("target");
      const offset = Number(url.searchParams.get("offset"));
      result = { entries: resources.slice(offset, offset + 1), total_count: resources.length };
    } else if (path.startsWith("resources/")) {
      result = { entries: resources.filter((entry) => path === `resources/${entry.id}`) };
    } else {
      if (!ontology) throw new Error(`Unexpected request ${method} ${path}`);
      result = ontology(path, method, init.body && JSON.parse(String(init.body)), url);
    }
    return result instanceof Response ? result : Response.json(result);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it("pages the whole catalog, previews without writes, and refuses ambiguous or mismatched bindings", async () => {
  const fetch = mockPlatform([
    resource("a", "orders"),
    resource("b", "orders"),
    resource("wrong", "adjustments", "integer"),
  ]);
  const purchase = definition.object_types[0]!;
  const report = await migrateKnowledgeNetwork(
    ctx,
    {
      ...definition,
      object_types: [
        purchase,
        { ...purchase, id: "incompatible", name: "Wrong schema" },
        { ...purchase, id: "missing", name: "Missing" },
      ],
      relation_types: [
        {
          id: "incomplete",
          name: "Incomplete indirect relation",
          type: "indirect",
          source_object_type_id: "incompatible",
          target_object_type_id: "incompatible",
          mapping_rules: null,
        },
      ],
    },
    { ...options, resourceMap: { incompatible: "wrong", missing: "outside" } },
  );
  expect(report).toMatchObject({
    mode: "preview",
    network_created: false,
    objects: [
      { status: "ambiguous", candidate_ids: ["a", "b"] },
      { status: "incompatible", details: ['Field "key" needs string, found integer.'] },
      { status: "no_resource" },
    ],
  });
  expect(fetch.mock.calls.every(([, init]) => (init.method ?? "GET") === "GET")).toBe(true);
});

it("imports detached, preserves the full object definition on an explicit rebind, and waits for proxy sync", async () => {
  const purchase = definition.object_types[0]!;
  const group = { id: "group", name: "Group" };
  let current = {
    ...purchase,
    data_source: undefined as typeof purchase.data_source | undefined,
    logic_properties: purchase.logic_properties.map((prop) => ({
      ...prop,
      data_source: prop.type === "cypher" ? prop.data_source : undefined,
    })),
    concept_groups: [group],
  };
  let sampleAttempts = 0;
  mockPlatform(
    [resource("name-match", "orders"), resource("intended", "new_orders")],
    (path, method, body, url) => {
      if (path === "knowledge-networks") {
        expect(method).toBe("POST");
        expect(url.searchParams.get("binding_policy")).toBe("detach");
        expect(url.searchParams.get("import_mode")).toBe("normal");
        expect(body).toMatchObject({
          id: "imported",
          branch: "main",
          object_types: [
            {
              id: "purchase",
              data_properties: purchase.data_properties,
              logic_properties: [
                { name: "compute", type: "tool" },
                { name: "native", type: "cypher", data_source: { statement: "RETURN 1" } },
              ],
            },
          ],
        });
        expect(JSON.stringify(body)).not.toContain("old-id");
        expect(JSON.stringify(body)).not.toContain("old-tool");
        return { id: "imported" };
      }
      if (path === "knowledge-networks/imported/object-types/purchase" && method === "GET") {
        return { entries: [{ ...current, writable: false, read_only_reason: "no_data" }] };
      }
      if (path === "knowledge-networks/imported/object-types/purchase" && method === "PUT") {
        expect(url.searchParams.get("strict_mode")).toBe("false");
        expect(body).not.toHaveProperty("writable");
        expect(body).not.toHaveProperty("read_only_reason");
        expect(body).toMatchObject({
          id: "purchase",
          data_source: { id: "intended", type: "resource" },
          data_properties: purchase.data_properties,
          primary_keys: ["reference"],
          display_key: "reference",
          concept_groups: [group],
          logic_properties: [
            { name: "compute", type: "tool" },
            { name: "native", type: "cypher", data_source: { statement: "RETURN 1" } },
          ],
        });
        current = {
          ...current,
          data_source: { id: "intended", type: "resource", name: "new_orders" },
        };
        return {};
      }
      expect(path).toBe("knowledge-networks/imported/object-types/purchase");
      expect(method).toBe("POST");
      expect(body).toEqual({ limit: 1, paging_mode: "single" });
      sampleAttempts += 1;
      if (sampleAttempts === 1)
        return Response.json({ error_code: "OntologyQuery.Proxy.SyncPending" }, { status: 503 });
      return { datas: [{ key: "test" }] };
    },
  );
  const report = await migrateKnowledgeNetwork(ctx, definition, {
    ...options,
    resourceMap: { purchase: "intended" },
    apply: true,
  });
  expect(report).toMatchObject({
    network_created: true,
    objects: [
      {
        status: "bound",
        binding_confirmed: true,
        sample_query: "row_found",
        target_resource_id: "intended",
      },
    ],
    unresolved_dependencies: [{ path: "object_types.purchase.logic_properties.compute" }],
  });
  expect(sampleAttempts).toBe(2);
});
