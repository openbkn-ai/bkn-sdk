// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { z } from "zod";
import {
  createKnowledgeNetworkRaw,
  getSchemaItem,
  queryObjectTypeInstances,
  updateSchemaItem,
} from "../api/knowledge-networks.js";
import { type Resource, getResource, listResources } from "../api/resources.js";
import { firstCatalog, getCatalog } from "../api/vega.js";
import type { RequestContext } from "../types.js";
import { HttpError, InputError, serverErrorCode } from "../utils/errors.js";

const identifier = z.string().trim().min(1);
const pathId = identifier.refine(
  (value) => value !== "." && value !== ".." && !value.includes(","),
);
const record = z.record(z.unknown());
const source = z.object({
  type: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
});
const item = z.object({ id: pathId, name: identifier }).passthrough();
const objectType = item.extend({
  data_source: source.nullish(),
  data_properties: z
    .array(
      z
        .object({
          name: identifier,
          type: z.string().optional(),
          mapped_field: z
            .object({ name: identifier, type: z.string().optional() })
            .passthrough()
            .nullish(),
        })
        .passthrough(),
    )
    .nullish(),
  logic_properties: z.array(record).nullish(),
  primary_keys: z.array(identifier).nullish(),
  display_key: z.string().nullish(),
  incremental_key: z.string().nullish(),
});
const definitionSchema = z
  .object({
    name: identifier,
    object_types: z.array(objectType).default([]),
    relation_types: z.array(item).default([]),
    action_types: z.array(item).default([]),
    concept_groups: z.array(item).default([]),
  })
  .passthrough();

type ObjectType = z.infer<typeof objectType>;
type Definition = z.infer<typeof definitionSchema>;

export interface MigrateKnowledgeNetworkOptions {
  catalogId: string;
  networkId: string;
  name?: string;
  /** Keys are exported object type IDs. Values are resource IDs in the target catalog. */
  resourceMap?: Record<string, string>;
  /** Defaults to false. Preview reads target metadata and does not write. */
  apply?: boolean;
}

export interface MigrationObjectReport {
  id: string;
  name: string;
  status:
    | "ready"
    | "detached"
    | "no_resource"
    | "ambiguous"
    | "incompatible"
    | "preflight_failed"
    | "bound"
    | "binding_failed"
    | "verification_failed";
  target_resource_id?: string;
  candidate_ids?: string[];
  details?: string[];
  binding_confirmed?: boolean;
  sample_query?: "row_found" | "empty";
}

export interface KnowledgeNetworkMigrationReport {
  mode: "preview" | "apply";
  network_id: string;
  catalog_id: string;
  network_created: boolean;
  objects: MigrationObjectReport[];
  unresolved_dependencies: Array<{ path: string; reason: string }>;
}

function failReason(error: unknown, fallback: string): string {
  // Reports can be shared. Avoid returning server bodies, row values or URLs.
  if (!(error instanceof HttpError)) return fallback;
  return [`HTTP ${error.status}`, serverErrorCode(error.body)].filter(Boolean).join(" ");
}

function detachBindings(definition: Definition) {
  const issues: KnowledgeNetworkMigrationReport["unresolved_dependencies"] = [];
  function detachRoot(value: Record<string, unknown>, path: string) {
    const objects = z.array(objectType).nullish().parse(value.object_types) ?? [];
    const objectTypes = objects.map((object) => {
      if (
        path &&
        object.data_source?.id &&
        !definition.object_types.some((entry) => entry.id === object.id)
      ) {
        issues.push({
          path: `${path}object_types.${object.id}.data_source`,
          reason: "nested resource requires rebinding",
        });
      }
      const logicProperties = object.logic_properties?.map((property) => {
        const dataSource = record.safeParse(property.data_source);
        if (property.type === "cypher" && dataSource.success && dataSource.data.type === "cypher") {
          return property;
        }
        if (property.data_source || property.type === "tool" || property.type === "metric")
          issues.push({
            path: `${path}object_types.${object.id}.logic_properties.${property.name}`,
            reason:
              property.type === "tool" || property.type === "metric"
                ? "legacy logic property may require conversion to Cypher on the target"
                : "logic property source requires rebinding",
          });
        return { ...property, data_source: undefined };
      });
      return { ...object, data_source: undefined, logic_properties: logicProperties };
    });
    const relationTypes = (z.array(item).nullish().parse(value.relation_types) ?? []).map(
      (relation) => {
        const mapping = record.safeParse(relation.mapping_rules);
        if (!mapping.success || !mapping.data.backing_data_source) return relation;
        issues.push({
          path: `${path}relation_types.${relation.id}.backing_data_source`,
          reason: "relation resource requires rebinding",
        });
        return { ...relation, mapping_rules: { ...mapping.data, backing_data_source: undefined } };
      },
    );
    const actionTypes = (z.array(item).nullish().parse(value.action_types) ?? []).map((action) => {
      const actionSource = record.safeParse(action.action_source);
      if (actionSource.success && Object.values(actionSource.data).some(Boolean))
        issues.push({
          path: `${path}action_types.${action.id}.action_source`,
          reason: "action source requires rebinding",
        });
      return { ...action, action_source: undefined };
    });
    return {
      ...value,
      object_types: objectTypes,
      relation_types: relationTypes,
      action_types: actionTypes,
    };
  }
  const body = {
    ...detachRoot(definition, ""),
    concept_groups: definition.concept_groups.map((group) =>
      detachRoot(group, `concept_groups.${group.id}.`),
    ),
  };
  for (const section of ["metrics", "risk_types", "capabilities"] as const) {
    const entries = definition[section];
    if (Array.isArray(entries) && entries.length)
      issues.push({
        path: section,
        reason: "definitions are passed through and their dependencies are not verified",
      });
  }
  return { body, issues };
}

function relationKeys(definition: Definition, objectId: string): string[] {
  const relationKey = z.object({
    source_property: z.object({ name: identifier }),
    target_property: z.object({ name: identifier }),
  });
  return definition.relation_types.flatMap((relation) => {
    const rules = relation.mapping_rules;
    const indirect = relation.type === "indirect" ? record.safeParse(rules) : undefined;
    if (indirect && !indirect.success) return [];
    const keys: string[] = [];
    if (relation.source_object_type_id === objectId) {
      const parsed = z
        .array(relationKey.pick({ source_property: true }))
        .safeParse(indirect ? indirect.data.source_mapping_rules : rules);
      if (parsed.success) keys.push(...parsed.data.map((rule) => rule.source_property.name));
    }
    if (relation.target_object_type_id === objectId) {
      const parsed = z
        .array(relationKey.pick({ target_property: true }))
        .safeParse(indirect ? indirect.data.target_mapping_rules : rules);
      if (parsed.success) keys.push(...parsed.data.map((rule) => rule.target_property.name));
    }
    return keys;
  });
}

function compatibility(object: ObjectType, resource: Resource, endpointKeys: string[]): string[] {
  const details: string[] = [];
  const properties = object.data_properties ?? [];
  const keys = new Set([
    ...(object.primary_keys ?? []),
    object.display_key,
    object.incremental_key,
    ...endpointKeys,
  ]);
  for (const key of keys) {
    if (key && !properties.some((prop) => prop.name === key && prop.mapped_field)) {
      details.push(`Key "${key}" has no mapped field.`);
    }
  }
  const columns = new Map(resource.schema_definition?.map((column) => [column.name, column.type]));
  for (const property of properties) {
    const field = property.mapped_field;
    if (!field) continue;
    if (!columns.has(field.name)) {
      details.push(`Missing field "${field.name}" for "${property.name}".`);
      continue;
    }
    const expected = (field.type || property.type)?.trim().toLowerCase();
    const actual = columns.get(field.name)?.trim().toLowerCase();
    if (!expected || expected !== actual) {
      details.push(
        `Field "${field.name}" needs ${expected || "a known type"}, found ${actual || "an unknown type"}.`,
      );
    }
  }
  if (!properties.some((prop) => prop.mapped_field)) details.push("No field mappings to validate.");
  return details;
}

async function catalogResources(ctx: RequestContext, catalogId: string) {
  const catalog = firstCatalog(await getCatalog(ctx, catalogId));
  if (catalog.id !== catalogId || !catalog.enabled) {
    throw new InputError("Select an enabled target catalog.");
  }
  const all = new Map<string, Awaited<ReturnType<typeof listResources>>["entries"][number]>();
  for (let offset = 0; ; ) {
    const page = await listResources(ctx, {
      catalogId,
      offset,
      limit: 100,
      sort: "name",
      direction: "asc",
    });
    if (!page.entries.length && offset < page.total_count) {
      throw new InputError(
        "Target catalog resource listing changed during preflight. Retry migration.",
      );
    }
    for (const entry of page.entries) {
      if (entry.catalog_id !== catalogId || all.has(entry.id)) {
        throw new InputError(
          "Target catalog did not return a consistent resource listing. Retry migration.",
        );
      }
      all.set(entry.id, entry);
    }
    offset += page.entries.length;
    if (offset >= page.total_count) return all;
  }
}

const READ_ONLY_FIELDS = new Set([
  "kn_id",
  "branch",
  "revision",
  "creator",
  "create_time",
  "updater",
  "update_time",
  "module_type",
  "operations",
  "status",
  "index_status",
  "row_count",
  "row_count_time",
  "data_source_metadata_unavailable",
  "writable",
  "read_only_reason",
  "_vector",
  "_score",
]);

async function readObject(ctx: RequestContext, networkId: string, objectId: string) {
  const response = await getSchemaItem(ctx, networkId, "object-types", objectId, {
    branch: "main",
  });
  const { entries } = z.object({ entries: z.array(objectType).length(1) }).parse(response);
  const object = entries[0]!;
  if (object.id !== objectId) throw new InputError("Unexpected object type in migration readback.");
  return object;
}

async function verifyInstanceRead(ctx: RequestContext, networkId: string, objectId: string) {
  // A newly bound resource can be visible in the schema before its proxy grant is synchronized.
  const waits = [250, 750, 1500, 3000, 5000];
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await queryObjectTypeInstances(
        ctx,
        networkId,
        objectId,
        { limit: 1, paging_mode: "single" },
        { branch: "main" },
      );
      const { datas } = z.object({ datas: z.array(z.unknown()).nullable() }).parse(response);
      return datas?.length ? "row_found" : "empty";
    } catch (error) {
      const wait = waits[attempt];
      if (
        wait === undefined ||
        !(error instanceof HttpError) ||
        error.status !== 503 ||
        serverErrorCode(error.body) !== "OntologyQuery.Proxy.SyncPending"
      )
        throw error;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

async function bindObject(ctx: RequestContext, networkId: string, object: MigrationObjectReport) {
  const resourceId = object.target_resource_id;
  if (object.status !== "ready" || !resourceId) return;
  let stage: MigrationObjectReport["status"] = "binding_failed";
  try {
    const current = await readObject(ctx, networkId, object.id);
    if (current.data_source?.id) {
      object.status = stage;
      object.details = ["Object type already has a resource. Its binding was left unchanged."];
      return;
    }
    const body = Object.fromEntries(
      Object.entries(current).filter(([key]) => !READ_ONLY_FIELDS.has(key)),
    );
    await updateSchemaItem(
      ctx,
      networkId,
      "object-types",
      object.id,
      {
        ...body,
        data_source: { type: "resource", id: resourceId },
      },
      // Strict mode resolves Cypher against the pre-update graph, where this object
      // still has no resource. Preserve logic properties and verify the new binding separately.
      { branch: "main", strictMode: !current.logic_properties?.length },
    );
    stage = "verification_failed";
    const updated = await readObject(ctx, networkId, object.id);
    if (updated.data_source?.type !== "resource" || updated.data_source.id !== resourceId) {
      object.status = stage;
      object.details = ["Readback did not confirm the selected resource ID."];
      return;
    }
    object.binding_confirmed = true;
    object.sample_query = await verifyInstanceRead(ctx, networkId, object.id);
    object.status = "bound";
  } catch (error) {
    object.status = stage;
    object.details = [failReason(error, "Binding or query could not be confirmed.")];
  }
}

/** Import a JSON export detached, then bind compatible object types in the selected Vega catalog. */
export async function migrateKnowledgeNetwork(
  ctx: RequestContext,
  input: unknown,
  options: MigrateKnowledgeNetworkOptions,
): Promise<KnowledgeNetworkMigrationReport> {
  const definition = definitionSchema.parse(input);
  const {
    catalogId,
    networkId,
    name,
    resourceMap = {},
    apply = false,
  } = z
    .object({
      catalogId: pathId,
      networkId: pathId,
      name: identifier.optional(),
      resourceMap: z.record(pathId, pathId).optional(),
      apply: z.boolean().optional(),
    })
    .parse(options);
  if (
    Object.keys(resourceMap).some(
      (id) => !definition.object_types.some((object) => object.id === id),
    )
  ) {
    throw new InputError(
      "Resource map contains an ID absent from the exported top-level object types.",
    );
  }
  if (
    new Set(definition.object_types.map((object) => object.id)).size !==
    definition.object_types.length
  ) {
    throw new InputError("Export contains duplicate object type IDs.");
  }
  const { body, issues } = detachBindings(definition);
  const report: KnowledgeNetworkMigrationReport = {
    mode: apply ? "apply" : "preview",
    network_id: networkId,
    catalog_id: catalogId,
    network_created: false,
    objects: [],
    unresolved_dependencies: issues,
  };
  const resources = await catalogResources(ctx, catalogId);
  const detailsById = new Map<string, Resource>();
  for (const object of definition.object_types) {
    const entry: MigrationObjectReport = { id: object.id, name: object.name, status: "detached" };
    report.objects.push(entry);
    const explicit = Object.hasOwn(resourceMap, object.id) ? resourceMap[object.id] : undefined;
    if (!explicit && !object.data_source?.id) continue;
    if (!explicit && object.data_source?.type !== "resource") {
      entry.status = "incompatible";
      entry.details = ["Source binding is not a Vega resource. Provide an explicit mapping."];
      continue;
    }
    const named = [...resources.values()].filter(
      (resource) => resource.name === object.data_source?.name,
    );
    const ids = explicit
      ? [explicit].filter((id) => resources.has(id))
      : (named.length
          ? named
          : [...resources.values()].filter((resource) => resource.name === object.name)
        ).map((resource) => resource.id);
    if (ids.length !== 1) {
      entry.status = ids.length ? "ambiguous" : "no_resource";
      if (ids.length) entry.candidate_ids = ids.sort();
      if (explicit) entry.details = ["Mapped resource is outside the selected catalog or missing."];
      continue;
    }
    const resourceId = ids[0]!;
    entry.target_resource_id = resourceId;
    try {
      const resource =
        detailsById.get(resourceId) ??
        (await getResource(ctx, resourceId)).entries.find(
          (candidate) => candidate.id === resourceId,
        );
      if (
        !resource ||
        resource.catalog_id !== catalogId ||
        resource.status !== "active" ||
        !resource.enabled
      ) {
        entry.status = "incompatible";
        entry.details = ["Target resource must be active and enabled in the selected catalog."];
        continue;
      }
      detailsById.set(resourceId, resource);
      const mismatch = compatibility(object, resource, relationKeys(definition, object.id));
      entry.status = mismatch.length ? "incompatible" : "ready";
      if (mismatch.length) entry.details = mismatch;
    } catch (error) {
      entry.status = "preflight_failed";
      entry.details = [failReason(error, "Could not validate the target resource schema.")];
    }
  }
  if (!apply) return report;
  const created = await createKnowledgeNetworkRaw(
    ctx,
    {
      ...body,
      id: networkId,
      name: name ?? definition.name,
      branch: "main",
    },
    { branch: "main", importMode: "normal", bindingPolicy: "detach", strictMode: false },
  );
  if (z.object({ id: identifier }).parse(created).id !== networkId) {
    throw new InputError(
      "Import did not confirm the requested network ID. Check the target before retrying.",
    );
  }
  report.network_created = true;
  for (const object of report.objects) await bindObject(ctx, networkId, object);
  return report;
}
