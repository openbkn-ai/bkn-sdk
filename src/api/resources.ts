// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { z } from "zod";
/**
 * Vega-backend resource client (list/find/get/query/delete).
 * Responses passed through as parsed JSON.
 */
import { DEFAULT_LIST_LIMIT, type RequestContext } from "../types.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON, parsePreciseJSON, stringifyBigIntJSON } from "../utils/json-bigint.js";
import {
  type APIDefinition,
  APIInvocationPaging,
  APIValidation,
  type APIValidationInput,
  type HTTPResponseDefinition,
} from "./api-definition.js";
import { request } from "./http.js";

const BASE = "/api/vega-backend/v1/resources";
// Vega allows 60 seconds each for schema probing and sampling. Leave time for source checks.
const RESOURCE_PREVIEW_TIMEOUT_MS = 150_000;
// Saving a query or composite view probes its output schema before persisting the resource.
const PREVIEWED_VIEW_SAVE_TIMEOUT_MS = 90_000;

function normalizeDocumentIDs(documentIds: string | string[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const rawID of Array.isArray(documentIds) ? documentIds : [documentIds]) {
    for (const id of rawID.split(",").map((value) => value.trim())) {
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  if (ids.length === 0) throw new InputError("at least one document id is required");
  return ids;
}

function normalizeSingleDocumentID(documentId: string): string {
  const ids = normalizeDocumentIDs(documentId);
  const [id] = ids;
  if (ids.length !== 1 || !id) throw new InputError("exactly one document id is required");
  return id;
}

function normalizeDocumentDeletionSelector(
  selector: Record<string, unknown>,
): Record<string, unknown> {
  const entries = Object.entries(selector);
  if (entries.length === 0) {
    throw new InputError("delete-by-selector requires a non-empty selector");
  }

  // The vega contract leaves filter_condition opaque. Live on 14.103.77.23 a
  // delete-by-filter honours both "eq" and "==" on a dataset; keep "eq".
  const conditions = entries.map(([field, value]) => ({
    field,
    operation: "eq",
    value,
    value_from: "const",
  }));
  return conditions.length === 1
    ? conditions[0]!
    : { operation: "and", sub_conditions: conditions };
}

export interface PropertyFeature {
  name?: string;
  display_name?: string;
  feature_type: "keyword" | "fulltext" | "vector" | string;
  description?: string;
  ref_property?: string;
  is_default?: boolean;
  is_native?: boolean;
  config?: Record<string, unknown>;
}

export interface ResourceProperty {
  name: string;
  /** Server-generated, write-once API name; ignored on writes. */
  api_name?: string;
  display_name?: string;
  type?: string;
  /** Whether this field may participate in filters. Does not control returned fields. */
  filterable?: boolean;
  description?: string;
  original_name?: string;
  original_type?: string;
  original_description?: string;
  features?: PropertyFeature[];
  attributes?: Record<string, unknown>;
}

export interface ResourceIndexConfig {
  primary_key_fields?: string[];
  incremental_fields?: string[];
  default_keyword_ignore_above?: number;
  default_fulltext_analyzer?: string;
  default_embedding_model?: string;
}

/** A field submitted in a Resource schema update must explicitly declare its filterability. */
export type ResourcePropertyUpdate = ResourceProperty & { filterable: boolean };

export const ResourceCategory = z.enum([
  "table",
  "file",
  "fileset",
  "api",
  "metric",
  "topic",
  "index",
  "logical_view",
  "dataset",
]);
export type ResourceCategory = z.infer<typeof ResourceCategory>;

export const ResourceStatus = z.enum(["active", "deprecated", "stale"]);
export type ResourceStatus = z.infer<typeof ResourceStatus>;

export const ResourceLocalStatus = z.enum(["unavailable", "available", "readonly", "stale"]);
export type ResourceLocalStatus = z.infer<typeof ResourceLocalStatus>;

export interface ResourceLike {
  id?: string;
  catalog_id?: string;
  name?: string;
  tags?: string[];
  description?: string;
  category?: string;
  status?: string;
  enabled?: boolean;
  schema?: string;
  source_identifier?: string;
  source_metadata?: Record<string, unknown>;
  schema_definition?: ResourceProperty[];
  index_config?: ResourceIndexConfig;
  logical_view_definition?: unknown;
  logical_type?: string;
  api_effect_type?: string;
  api_definition?: APIDefinition;
  update_time?: number;
}

const ResourceAccountInfo = z
  .object({ id: z.string(), type: z.string(), name: z.string().optional() })
  .passthrough();

/**
 * Read JSON `null` as "the key is absent".
 *
 * A property with no features marshals as `features: null` rather than as a
 * missing key or an empty array, and zod's `.optional()` accepts only
 * `undefined` — so a plain optional rejects the response outright. That is why
 * `resource get` failed on nearly every id on both reference deploys, and why
 * update flows, whose first act is that same read, could never run.
 *
 * Applied where a null was observed or where an optional source-derived value
 * may encode unavailability as null. The observed cases were all inside
 * `schema_definition` — `attributes` 3578 times, `features` 4304, and a
 * feature's `config` 501. The backend is selective rather than uniform, so do
 * not widen every optional field preemptively.
 *
 * Normalizing here rather than widening the types keeps "absent" a single shape
 * for callers, so `?? []` and `?.` keep meaning what they already meant.
 */
const nullAsAbsent = <T extends z.ZodTypeAny>(schema: T) =>
  schema.nullish().transform((v) => v ?? undefined);

const ResourcePropertyFeatures: z.ZodType<PropertyFeature[] | undefined, z.ZodTypeDef, unknown> =
  nullAsAbsent(
    z.array(
      z
        .object({
          name: z.string().optional(),
          display_name: z.string().optional(),
          feature_type: z.string(),
          description: z.string().optional(),
          ref_property: z.string().optional(),
          is_default: z.boolean().optional(),
          is_native: z.boolean().optional(),
          config: nullAsAbsent(z.record(z.unknown())),
        })
        .passthrough(),
    ),
  );

// The third parameter is the *input* type: what arrives on the wire, which is
// not what parsing yields. Leaving it pinned to `ResourceProperty` asserts the
// two are the same — the assumption this whole block exists to correct.
const ResourcePropertySchema: z.ZodType<ResourceProperty, z.ZodTypeDef, unknown> = z
  .object({
    name: z.string(),
    display_name: z.string().optional(),
    // Server-generated, write-once; ignored on writes.
    api_name: z.string().optional(),
    type: z.string().optional(),
    filterable: z.boolean().optional(),
    description: z.string().optional(),
    original_name: z.string().optional(),
    original_type: z.string().optional(),
    original_description: z.string().optional(),
    features: ResourcePropertyFeatures,
    attributes: nullAsAbsent(z.record(z.unknown())),
  })
  .passthrough();

export const Resource = z
  .object({
    id: z.string(),
    catalog_id: z.string(),
    name: z.string().min(1),
    // Server-generated, write-once; ignored on writes.
    api_name: z.string().optional(),
    tags: z.array(z.string()).optional(),
    description: z.string().optional(),
    // Responses remain forward-compatible when the backend adds a category or
    // status; request options below remain constrained to known values.
    category: z.string(),
    status: z.string(),
    // Older deployments omit this newly split field; the migration default is enabled.
    enabled: z.boolean().default(true),
    status_message: z.string().optional(),
    last_discover_status: z.string().optional(),
    last_discover_time: z.number().optional(),
    row_count_time: z.number().optional(),
    schema: z.string().optional(),
    source_identifier: z.string(),
    source_metadata: z.record(z.unknown()).optional(),
    schema_definition: z.array(ResourcePropertySchema).optional(),
    index_config: z
      .object({
        primary_key_fields: z.array(z.string()).optional(),
        incremental_fields: z.array(z.string()).optional(),
        default_keyword_ignore_above: z.number().optional(),
        default_fulltext_analyzer: z.string().optional(),
        default_embedding_model: z.string().optional(),
      })
      .passthrough()
      .optional(),
    // Optional: neither reference deploy sends the key at all, so requiring it
    // rejects every resource read against them — although the contract lists it
    // as required. Still an enum when present — a deploy that reports the state
    // must report one this SDK knows.
    local_status: ResourceLocalStatus.optional(),
    index_name: z.string().optional(),
    column_count: z.number().optional(),
    row_count: z.union([z.number(), z.bigint()]).optional(),
    estimated_row_count: nullAsAbsent(z.union([z.number(), z.bigint()])),
    api_effect_type: z.string().optional(),
    api_definition: z
      .custom<APIDefinition>(
        (value) => typeof value === "object" && value !== null && !Array.isArray(value),
      )
      .optional(),
    logical_type: z.string().optional(),
    logical_view_definition: z.unknown().optional(),
    source_resources: z.array(z.object({ id: z.string(), name: z.string().optional() })).optional(),
    creator: ResourceAccountInfo,
    create_time: z.number(),
    updater: ResourceAccountInfo,
    update_time: z.number(),
    operations: z.array(z.string()).optional(),
  })
  .passthrough();
export type Resource = z.infer<typeof Resource>;

/** Resource fields returned by list endpoints; extended JSON fields require a detail read. */
export const ResourceSummary = Resource.omit({
  row_count: true,
  row_count_time: true,
  source_metadata: true,
  schema_definition: true,
  index_config: true,
  estimated_row_count: true,
  logical_view_definition: true,
  source_resources: true,
  api_definition: true,
});
export type ResourceSummary = z.infer<typeof ResourceSummary>;

export const ListResourcesResponse = z
  .object({ entries: z.array(ResourceSummary), total_count: z.number() })
  .passthrough();
export type ListResourcesResponse = z.infer<typeof ListResourcesResponse>;

export const BatchResourcesResponse = z.object({ entries: z.array(Resource) }).passthrough();
export type BatchResourcesResponse = z.infer<typeof BatchResourcesResponse>;

export const ResourceRef = z.object({ id: z.string() }).passthrough();
export type ResourceRef = z.infer<typeof ResourceRef>;

export interface ListResourcesOptions {
  catalogId?: string;
  name?: string;
  /** Resource category, e.g. table | logical_view. */
  category?: ResourceCategory;
  status?: ResourceStatus;
  /** Whether the resource is enabled. */
  enabled?: boolean;
  /** Latest discovery result, for example updated or error. */
  lastDiscoverStatus?: string;
  schema?: string;
  limit?: number;
  offset?: number;
  sort?: "name" | "create_time" | "update_time";
  direction?: "asc" | "desc";
}

export async function listResources(
  ctx: RequestContext,
  opts: ListResourcesOptions = {},
): Promise<ListResourcesResponse> {
  const result = await request<unknown>(ctx, BASE, {
    query: {
      catalog_id: opts.catalogId || undefined,
      name: opts.name || undefined,
      category: opts.category || undefined,
      status: opts.status || undefined,
      enabled: opts.enabled === undefined ? undefined : String(opts.enabled),
      last_discover_status: opts.lastDiscoverStatus || undefined,
      schema: opts.schema || undefined,
      // The `/resources` contract documents neither a maximum page size nor
      // `-1`. -1 is still forwarded for deployments that honour it; any other
      // non-positive/invalid value uses the SDK list default. To read every
      // resource portably, page with `offset` until `total_count`.
      limit:
        opts.limit === undefined
          ? DEFAULT_LIST_LIMIT
          : Number.isFinite(opts.limit) && (opts.limit > 0 || opts.limit === -1)
            ? opts.limit
            : DEFAULT_LIST_LIMIT,
      offset: opts.offset,
      sort: opts.sort,
      direction: opts.direction,
    },
  });
  return ListResourcesResponse.parse(result);
}

function parseResourceDetailsWithPreciseDefinitions(text: string): unknown {
  type ResourceDetails = { entries?: Record<string, unknown>[] };
  // Fixed fields must retain their wire number types for Resource validation.
  const details = parseBigIntJSON(text) as ResourceDetails | null;
  if (!Array.isArray(details?.entries)) return details;

  const precise = parsePreciseJSON(text) as Required<ResourceDetails>;
  const fields = [
    "schema_definition",
    "api_definition",
    "logical_view_definition",
    "source_metadata",
  ];
  for (const [index, entry] of details.entries.entries()) {
    if (entry === null || typeof entry !== "object") continue;
    const exactEntry = precise.entries[index]!;
    for (const field of fields) {
      if (Object.hasOwn(exactEntry, field)) entry[field] = exactEntry[field];
    }
  }
  return details;
}

export async function getResource(
  ctx: RequestContext,
  id: string | string[],
  opts: { ignoreMissing?: boolean; preciseNumbers?: boolean } = {},
): Promise<BatchResourcesResponse> {
  const ids = Array.isArray(id) ? id : [id];
  const result = await request<unknown>(ctx, `${BASE}/${ids.map(encodeURIComponent).join(",")}`, {
    responseParser: opts.preciseNumbers
      ? parseResourceDetailsWithPreciseDefinitions
      : parseBigIntJSON,
    query: {
      ignore_missing: opts.ignoreMissing === undefined ? undefined : String(opts.ignoreMissing),
    },
  });
  return BatchResourcesResponse.parse(result);
}

function sortAPIAttributeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortAPIAttributeKeys);
  if (value === null || typeof value !== "object") return value;
  const prototype = Object.getPrototypeOf(value);
  // Preserve exact numbers and other values with a custom JSON representation.
  if (prototype !== null && prototype !== Object.prototype) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortAPIAttributeKeys(record[key])]),
  );
}

function apiResourceMapping(schema: ResourceProperty[] | undefined): string | undefined {
  // Detail reads include effective filterability. Display names and descriptions do not affect validation.
  return stringifyBigIntJSON(
    schema?.map(({ name, original_name, type, filterable, attributes }) => ({
      name,
      original_name,
      type,
      filterable,
      attributes: sortAPIAttributeKeys(attributes ?? null),
    })),
  );
}

function resourceWriteTimeout(
  method: "POST" | "PUT",
  body: unknown,
  current?: ResourceLike,
): number | undefined {
  if (!body || typeof body !== "object") return undefined;
  const submitted = body as ResourceLike;
  const { category, logical_type } = current ?? submitted;
  const { api_definition, schema_definition, logical_view_definition } = submitted;
  if (method === "PUT" && !current) {
    if (api_definition != null) return RESOURCE_PREVIEW_TIMEOUT_MS;
    if (logical_view_definition != null) {
      if (
        typeof logical_view_definition === "object" &&
        "query_format" in logical_view_definition
      ) {
        return PREVIEWED_VIEW_SAVE_TIMEOUT_MS;
      }
      return DerivedLogicalViewDefinition.safeParse(logical_view_definition).success
        ? undefined
        : PREVIEWED_VIEW_SAVE_TIMEOUT_MS;
    }
    // A raw schema-only update can require an API probe when the saved category is unknown.
    if (category == null && schema_definition != null) return RESOURCE_PREVIEW_TIMEOUT_MS;
  }
  if (category === "api") {
    // A replacement can trigger validation even when the saved response redacts its credentials.
    if (method === "POST" || api_definition != null) return RESOURCE_PREVIEW_TIMEOUT_MS;
    // Saving a schema with legacy reserved names triggers server-side renaming and validation.
    if (
      schema_definition != null &&
      (!current ||
        schema_definition.some(
          ({ name, original_name }) =>
            name === original_name && (name === "_id" || name === "_score"),
        ) ||
        apiResourceMapping(current.schema_definition) !== apiResourceMapping(schema_definition))
    ) {
      return RESOURCE_PREVIEW_TIMEOUT_MS;
    }
    return undefined;
  }
  return category === "logical_view" && (logical_type === "query" || logical_type === "composite")
    ? PREVIEWED_VIEW_SAVE_TIMEOUT_MS
    : undefined;
}

/** Create a vega-backend resource from a fully-formed body (e.g. a rendered template). */
export function createResourceRaw(ctx: RequestContext, body: unknown): Promise<unknown> {
  return request(ctx, BASE, {
    method: "POST",
    body,
    timeoutMs: resourceWriteTimeout("POST", body),
  });
}

interface CreateResourceBase {
  catalogId: string;
  name: string;
  id?: string;
  tags?: string[];
  description?: string;
  indexConfig?: ResourceIndexConfig;
}

const SQLQueryViewDefinition = z
  .object({
    query_format: z.literal("sql"),
    query: z.string().refine((value) => value.trim().length > 0),
    source_resource_ids: z.unknown().optional(),
  })
  .strict()
  .transform(({ query_format, query }) => ({ query_format, query }));
export type SQLQueryViewDefinition = z.infer<typeof SQLQueryViewDefinition>;

const nonBlankIdentifier = z.string().refine((value) => value.trim().length > 0);
const DerivedLogicalViewDefinition = z.object({
  source_resource_id: nonBlankIdentifier,
  filter_condition: z.unknown().optional(),
});
export type DerivedLogicalViewDefinition = z.infer<typeof DerivedLogicalViewDefinition>;

const DerivedViewProperty = ResourcePropertySchema.and(
  z.object({
    name: nonBlankIdentifier,
    display_name: nonBlankIdentifier,
    original_name: nonBlankIdentifier,
    type: nonBlankIdentifier,
  }),
);
const DerivedViewPreviewFields = z.array(DerivedViewProperty).min(1);

const CompositeViewColumn = z
  .object({ source_field: nonBlankIdentifier, output_field: nonBlankIdentifier })
  .strict();
const compositeNode = {
  id: nonBlankIdentifier,
  filter_condition: z
    .custom<Record<string, unknown>>((value) => {
      if (typeof value !== "object" || value === null) return false;
      const prototype = Object.getPrototypeOf(value);
      return prototype === Object.prototype || prototype === null;
    }, "Expected a filter condition object")
    .nullish(),
};
const CompositeViewResourceNode = z
  .object({
    ...compositeNode,
    type: z.literal("resource"),
    resource_id: nonBlankIdentifier,
    columns: z.array(CompositeViewColumn),
  })
  .strict();
export type CompositeViewResourceNode = z.infer<typeof CompositeViewResourceNode>;

const CompositeLogicalViewDefinition = z.discriminatedUnion("type", [
  z
    .object({
      ...compositeNode,
      type: z.enum(["inner_join", "left_join"]),
      left: CompositeViewResourceNode,
      right: CompositeViewResourceNode,
      on: z
        .array(
          z.object({ left_field: nonBlankIdentifier, right_field: nonBlankIdentifier }).strict(),
        )
        .min(1),
    })
    .strict(),
  z
    .object({
      ...compositeNode,
      type: z.enum(["union", "union_all"]),
      inputs: z
        .array(CompositeViewResourceNode.extend({ columns: z.array(CompositeViewColumn).min(1) }))
        .min(2),
    })
    .strict(),
]);
export type CompositeLogicalViewDefinition = z.infer<typeof CompositeLogicalViewDefinition>;

function parseCompositeViewDefinition(definition: unknown): CompositeLogicalViewDefinition {
  const parsed = CompositeLogicalViewDefinition.safeParse(definition);
  if (!parsed.success) {
    throw new InputError(
      "A composite view definition requires a single JOIN or UNION operation over resource nodes",
    );
  }
  return parsed.data;
}

type ResourcePreviewDraft = {
  catalog_id: string;
  /** Supply the existing resource ID when previewing edits. */
  id?: string;
  name?: string;
  tags?: string[];
  description?: string;
  enabled?: boolean;
  built_in?: boolean;
  index_config?: ResourceIndexConfig;
  /** Accepted for reuse of an edit draft; only writes enforce this version. */
  expected_update_time?: number;
};

type PreviewLogicalViewRequest = ResourcePreviewDraft & { category: "logical_view" } & (
    | {
        logical_type: "derived";
        logical_view_definition: DerivedLogicalViewDefinition;
        /** The current ordered field mappings and their metadata. */
        schema_definition: z.infer<typeof DerivedViewPreviewFields>;
      }
    | {
        logical_type: "query";
        logical_view_definition: SQLQueryViewDefinition;
        schema_definition?: null;
      }
    | {
        logical_type: "composite";
        logical_view_definition: CompositeLogicalViewDefinition;
        schema_definition?: null;
      }
  );

/** An API operation whose response contract can still be inferred from a sample. */
export type APIPreviewDefinition = Omit<APIDefinition, "response" | "success_rule"> & {
  success_rule?: APIDefinition["success_rule"];
  response?: {
    content_type: APIDefinition["response"]["content_type"];
    statuses: Record<
      string,
      Omit<HTTPResponseDefinition, "description" | "schema"> & {
        description?: string;
        schema?: HTTPResponseDefinition["schema"] | null;
      }
    >;
  };
};

const APIPreviewRequestFields = z.object({ method: nonBlankIdentifier, path: nonBlankIdentifier });

export type PreviewAPIResourceRequest = ResourcePreviewDraft & {
  category: "api";
  api_effect_type: "read";
  schema_definition?: ResourceProperty[] | null;
  api_validation?: APIValidationInput | null;
} & (
    | { api_definition: APIPreviewDefinition }
    /** Omit the definition or pass null on edit to use the saved operation. */
    | { id: string; api_definition?: null }
  );

/** The resource draft in its wire format. */
export type PreviewResourceRequest = PreviewLogicalViewRequest | PreviewAPIResourceRequest;

export interface PreviewResourceOptions {
  /** Decode fractional and exponent-form numbers in sample rows as Decimal values. */
  preciseNumbers?: boolean;
}

const LogicalViewOutputProperty = z.object({
  name: z.string().min(1),
  type: z.string().min(1),
  filterable: z.boolean(),
  display_name: z.string().optional(),
  description: z.string().optional(),
  features: ResourcePropertyFeatures,
});
export type LogicalViewOutputProperty = z.infer<typeof LogicalViewOutputProperty>;
export type SQLQueryViewProperty = LogicalViewOutputProperty;

const PreviewedViewSchema = z.array(LogicalViewOutputProperty).min(1);

/** Keep the output identity and editable field metadata in their preview order. */
export function parsePreviewedViewSchema(schema: unknown): LogicalViewOutputProperty[] {
  const parsed = PreviewedViewSchema.safeParse(schema);
  if (!parsed.success) {
    throw new InputError(
      "Query and composite views require a non-empty schemaDefinition from preview with name, type, boolean filterable, and valid optional features for each field",
    );
  }
  return parsed.data;
}

const ResourcePreview = z.object({
  schema_definition: z.array(ResourcePropertySchema.and(LogicalViewOutputProperty)).min(1),
  // Validate the row shape without rebuilding its keys. SQL aliases can be any supported name.
  entries: z.array(
    z.custom<Record<string, unknown>>(
      (value) => value !== null && typeof value === "object" && !Array.isArray(value),
      "Expected a preview row object",
    ),
  ),
});
export type ResourcePreview = z.infer<typeof ResourcePreview>;

const DerivedResourcePreview = ResourcePreview.extend({
  schema_definition: z.array(DerivedViewProperty.and(LogicalViewOutputProperty)).min(1),
});
export type DerivedResourcePreview = z.infer<typeof DerivedResourcePreview>;

const APIResourcePreview = ResourcePreview.extend({
  schema_definition: z.array(
    ResourcePropertySchema.and(
      z.object({
        name: nonBlankIdentifier,
        type: nonBlankIdentifier,
        filterable: z.boolean(),
        original_name: nonBlankIdentifier,
      }),
    ),
  ),
  api_definition: z
    .object({
      response: z.object({
        content_type: z.literal("application/json"),
        statuses: z.record(
          z.object({
            description: z.string(),
            schema: z.union([z.boolean(), z.record(z.unknown())]).nullish(),
            result_rows: z.string().optional(),
            result_total: z.string().optional(),
          }),
        ),
      }),
    })
    .optional(),
  api_preview: z.object({
    status_code: z.number().int().min(100).max(599),
    content_type: z.string(),
    state: z.enum(["ready", "choose_result_rows", "provide_schema"]),
    result_rows_candidates: z.array(z.string()).optional(),
  }),
});
export type APIResourcePreview = z.infer<typeof APIResourcePreview>;

type PreviewResult<Draft extends PreviewResourceRequest> = Draft extends { category: "api" }
  ? APIResourcePreview
  : Draft extends { logical_type: "derived" }
    ? DerivedResourcePreview
    : ResourcePreview;

function parseResourcePreviewWithPreciseDefinitions(text: string): unknown {
  type PreviewDefinitions = { schema_definition?: unknown; api_definition?: unknown };
  const preview = parseBigIntJSON(text) as PreviewDefinitions | null;
  if (!Array.isArray(preview?.schema_definition)) return preview;

  // Output schemas and API response candidates can be reused on save.
  const precise = parsePreciseJSON(text) as PreviewDefinitions;
  preview.schema_definition = precise.schema_definition;
  if (Object.hasOwn(precise, "api_definition")) preview.api_definition = precise.api_definition;
  return preview;
}

/** Keep the original SQL and let Vega resolve the sources from it. */
function parseSQLQueryViewDefinition(definition: unknown): SQLQueryViewDefinition {
  const parsed = SQLQueryViewDefinition.safeParse(definition);
  if (!parsed.success) {
    throw new InputError(
      'A query view definition requires query_format "sql" and non-empty query text',
    );
  }
  return parsed.data;
}

export function previewResource<Draft extends PreviewResourceRequest>(
  ctx: RequestContext,
  draft: Draft,
  opts?: PreviewResourceOptions,
): Promise<PreviewResult<Draft>>;
export async function previewResource(
  ctx: RequestContext,
  draft: PreviewResourceRequest,
  opts: PreviewResourceOptions = {},
): Promise<APIResourcePreview | DerivedResourcePreview | ResourcePreview> {
  if (!draft || typeof draft.catalog_id !== "string" || !draft.catalog_id.trim()) {
    throw new InputError("catalog_id is required for a resource preview");
  }
  let body = draft;
  if (draft.category === "api") {
    if (draft.api_effect_type !== "read") {
      throw new InputError("API resource preview requires api_effect_type read");
    }
    if (draft.id !== undefined && (typeof draft.id !== "string" || !draft.id.trim())) {
      throw new InputError("API resource preview id must be a non-empty string");
    }
    const definition = draft.api_definition;
    if (
      definition == null
        ? !draft.id
        : !APIPreviewRequestFields.safeParse(definition.request).success
    ) {
      throw new InputError(
        "A new or replacement API operation requires api_definition.request with method and path",
      );
    }
    if (Object.hasOwn(draft, "validation")) {
      throw new InputError("Rename validation to api_validation in the API resource preview draft");
    }
    if (draft.api_validation != null && !APIValidation.safeParse(draft.api_validation).success) {
      throw new InputError("api_validation accepts only filter_condition and single-page paging");
    }
  } else if (
    draft.category !== "logical_view" ||
    (draft.logical_type !== "query" &&
      draft.logical_type !== "composite" &&
      draft.logical_type !== "derived")
  ) {
    throw new InputError(
      "resource preview supports read-only API resources and derived, composite, and SQL query logical views",
    );
  } else if (draft.logical_type === "derived") {
    if (!DerivedLogicalViewDefinition.safeParse(draft.logical_view_definition).success) {
      throw new InputError(
        "logical_view_definition.source_resource_id is required for derived views",
      );
    }
    if (!DerivedViewPreviewFields.safeParse(draft.schema_definition).success) {
      throw new InputError(
        "derived view preview requires a non-empty schema_definition with name, display_name, original_name, and type for each field",
      );
    }
  } else {
    const { schema_definition, ...draftWithoutSchema } = draft;
    if (schema_definition != null) {
      throw new InputError("Vega infers schema_definition during query and composite view preview");
    }
    body =
      draftWithoutSchema.logical_type === "composite"
        ? {
            ...draftWithoutSchema,
            logical_view_definition: parseCompositeViewDefinition(
              draftWithoutSchema.logical_view_definition,
            ),
          }
        : {
            ...draftWithoutSchema,
            logical_view_definition: parseSQLQueryViewDefinition(
              draftWithoutSchema.logical_view_definition,
            ),
          };
  }
  const result = await request(ctx, `${BASE}/preview`, {
    method: "POST",
    body,
    responseParser: opts.preciseNumbers
      ? parsePreciseJSON
      : parseResourcePreviewWithPreciseDefinitions,
    timeoutMs: RESOURCE_PREVIEW_TIMEOUT_MS,
  });
  if (draft.category === "api") return APIResourcePreview.parse(result);
  return draft.logical_type === "derived"
    ? DerivedResourcePreview.parse(result)
    : ResourcePreview.parse(result);
}

export type CreateResourceRequest =
  | (CreateResourceBase & {
      category: "api";
      apiEffectType: "read";
      apiDefinition: APIDefinition;
      schemaDefinition: ResourceProperty[];
      validation?: APIValidationInput;
      schema?: never;
      sourceIdentifier?: never;
      sourceMetadata?: never;
      logicalViewDefinition?: never;
      logicalType?: never;
    })
  | (CreateResourceBase & {
      category: "dataset";
      schema?: string;
      sourceIdentifier?: string;
      sourceMetadata?: Record<string, unknown>;
      schemaDefinition?: ResourceProperty[];
      logicalViewDefinition?: never;
      logicalType?: never;
    })
  | (CreateResourceBase & {
      category: "logical_view";
      logicalType: "derived";
      schema?: never;
      sourceIdentifier?: never;
      sourceMetadata?: never;
      logicalViewDefinition: DerivedLogicalViewDefinition;
      schemaDefinition: (ResourceProperty & { original_name: string; type: string })[];
    })
  | (CreateResourceBase & {
      category: "logical_view";
      schema?: never;
      sourceIdentifier?: never;
      sourceMetadata?: never;
      /** The ordered columns returned by preview, with any desired field metadata edits. */
      schemaDefinition: LogicalViewOutputProperty[];
    } & (
        | { logicalType: "query"; logicalViewDefinition: SQLQueryViewDefinition }
        | { logicalType: "composite"; logicalViewDefinition: CompositeLogicalViewDefinition }
      ));

export async function createResource(
  ctx: RequestContext,
  req: CreateResourceRequest,
): Promise<ResourceRef> {
  if (
    "validation" in req &&
    req.validation !== undefined &&
    !APIValidation.safeParse(req.validation).success
  )
    throw new InputError("validation accepts only filter_condition and single-page paging");
  if (req.category === "api") {
    if (
      req.apiEffectType !== "read" ||
      !req.apiDefinition ||
      typeof req.apiDefinition !== "object" ||
      Array.isArray(req.apiDefinition)
    ) {
      throw new InputError("API resources require apiEffectType read and apiDefinition");
    }
    if (!Array.isArray(req.schemaDefinition) || req.schemaDefinition.length === 0) {
      throw new InputError("API resources require a non-empty schemaDefinition");
    }
    if (
      req.sourceIdentifier !== undefined ||
      req.sourceMetadata !== undefined ||
      req.schema !== undefined
    ) {
      throw new InputError("API source identity is server-owned");
    }
  }
  let logicalViewDefinition = req.logicalViewDefinition;
  let schemaDefinition = req.schemaDefinition;
  if (req.category === "logical_view") {
    if (
      req.logicalType !== "derived" &&
      req.logicalType !== "query" &&
      req.logicalType !== "composite"
    ) {
      throw new InputError(
        "logicalType must be derived, query, or composite for logical_view resources",
      );
    }
    if (
      req.schema !== undefined ||
      req.sourceIdentifier !== undefined ||
      req.sourceMetadata !== undefined
    ) {
      throw new InputError(
        "schema, sourceIdentifier, and sourceMetadata are server-owned for logical_view resources",
      );
    }
    if (req.logicalType !== "derived") {
      logicalViewDefinition =
        req.logicalType === "composite"
          ? parseCompositeViewDefinition(req.logicalViewDefinition)
          : parseSQLQueryViewDefinition(req.logicalViewDefinition);
      schemaDefinition = withoutReadOnlyFeatureConfig(
        parsePreviewedViewSchema(req.schemaDefinition),
      );
    } else {
      if (
        !req.logicalViewDefinition ||
        typeof req.logicalViewDefinition !== "object" ||
        Array.isArray(req.logicalViewDefinition) ||
        typeof req.logicalViewDefinition.source_resource_id !== "string" ||
        !req.logicalViewDefinition.source_resource_id.trim()
      ) {
        throw new InputError(
          "logicalViewDefinition.source_resource_id is required for logical_view resources",
        );
      }
      if (!Array.isArray(req.schemaDefinition) || req.schemaDefinition.length === 0) {
        throw new InputError("non-empty schemaDefinition is required for logical_view resources");
      }
      for (const field of req.schemaDefinition) {
        if (
          !field ||
          [field.name, field.original_name, field.type].some(
            (value) => typeof value !== "string" || !value.trim(),
          )
        ) {
          throw new InputError(
            "logical_view schemaDefinition fields require name, original_name, and type",
          );
        }
      }
    }
  } else {
    if (req.logicalViewDefinition !== undefined) {
      throw new InputError("logicalViewDefinition is only valid for logical_view resources");
    }
    if (req.logicalType !== undefined) {
      throw new InputError("logicalType is only valid for logical_view resources");
    }
  }
  const result = await createResourceRaw(ctx, {
    ...(req.id !== undefined ? { id: req.id } : {}),
    catalog_id: req.catalogId,
    name: req.name,
    category: req.category,
    ...(req.tags !== undefined ? { tags: req.tags } : {}),
    ...(req.description !== undefined ? { description: req.description } : {}),
    ...(req.schema !== undefined ? { schema: req.schema } : {}),
    ...(req.sourceIdentifier !== undefined ? { source_identifier: req.sourceIdentifier } : {}),
    ...(req.sourceMetadata !== undefined ? { source_metadata: req.sourceMetadata } : {}),
    ...(schemaDefinition !== undefined ? { schema_definition: schemaDefinition } : {}),
    ...(req.indexConfig !== undefined ? { index_config: req.indexConfig } : {}),
    ...(logicalViewDefinition !== undefined
      ? { logical_view_definition: logicalViewDefinition }
      : {}),
    ...(req.logicalType !== undefined ? { logical_type: req.logicalType } : {}),
    ...(req.category === "api"
      ? {
          api_effect_type: req.apiEffectType,
          api_definition: req.apiDefinition,
          ...(req.validation !== undefined ? { api_validation: req.validation } : {}),
        }
      : {}),
  });
  return ResourceRef.parse(result);
}

export interface UpdateResourceOptions {
  name?: string;
  tags?: string[];
  description?: string;
  /** Query and composite view updates require the ordered columns returned by preview. */
  schemaDefinition?: ResourcePropertyUpdate[];
  indexConfig?: ResourceIndexConfig;
  logicalViewDefinition?: unknown;
  apiDefinition?: APIDefinition;
  /** Temporary save-time test input; never persisted. */
  validation?: APIValidationInput;
  /** Optimistic-lock version from an earlier Resource `update_time`. */
  expectedUpdateTime?: number;
}

export function updateResourceRaw(
  ctx: RequestContext,
  id: string,
  body: unknown,
): Promise<unknown> {
  return putResource(ctx, id, body);
}

function putResource(
  ctx: RequestContext,
  id: string,
  body: unknown,
  current?: ResourceLike,
): Promise<unknown> {
  return request(ctx, `${BASE}/${encodeURIComponent(id)}`, {
    method: "PUT",
    body,
    timeoutMs: resourceWriteTimeout("PUT", body, current),
  });
}

/** Enable a Resource without changing its discovery status or metadata. */
export function enableResource(ctx: RequestContext, id: string): Promise<unknown> {
  return request(ctx, `${BASE}/${encodeURIComponent(id)}/enable`, { method: "POST" });
}

/** Disable a Resource without changing its discovery status or metadata. */
export function disableResource(ctx: RequestContext, id: string): Promise<unknown> {
  return request(ctx, `${BASE}/${encodeURIComponent(id)}/disable`, { method: "POST" });
}

export async function updateResource(
  ctx: RequestContext,
  id: string,
  patch: UpdateResourceOptions,
): Promise<unknown> {
  if (patch.validation !== undefined && !APIValidation.safeParse(patch.validation).success)
    throw new InputError("validation accepts only filter_condition and single-page paging");
  if (patch.schemaDefinition !== undefined) {
    if (
      !Array.isArray(patch.schemaDefinition) ||
      patch.schemaDefinition.some((property) => typeof property?.filterable !== "boolean")
    ) {
      throw new InputError("schemaDefinition field filterable must be an explicit boolean");
    }
  }
  const current = firstResource(await getResource(ctx, id, { preciseNumbers: true }));
  if (
    current.category !== "api" &&
    (patch.apiDefinition !== undefined || patch.validation !== undefined)
  ) {
    throw new InputError("apiDefinition and validation are only valid for API resources");
  }
  return putResource(ctx, id, resourceUpdateBody(id, current, patch), current);
}

function resourceUpdateBody(
  id: string,
  current: ResourceLike,
  patch: UpdateResourceOptions,
): Record<string, unknown> {
  let definition = patch.logicalViewDefinition ?? current.logical_view_definition;
  let schemaDefinition: ResourceProperty[] | undefined = patch.schemaDefinition;
  const previewedView =
    current.category === "logical_view" &&
    (current.logical_type === "query" || current.logical_type === "composite");
  if (previewedView) {
    definition =
      current.logical_type === "composite"
        ? parseCompositeViewDefinition(definition)
        : parseSQLQueryViewDefinition(definition);
    const savedFields = new Map(current.schema_definition?.map((field) => [field.name, field]));
    schemaDefinition = parsePreviewedViewSchema(schemaDefinition).map((field) => {
      const saved = savedFields.get(field.name);
      if (field.features === undefined && saved?.type === field.type) {
        return { ...field, features: saved.features };
      }
      return field;
    });
  }
  if (schemaDefinition === undefined && current.category === "logical_view" && !previewedView) {
    // Derived views require a complete schema even for metadata-only PUTs.
    // Never invent flags when an older backend has not returned them.
    if (
      !current.schema_definition?.length ||
      current.schema_definition.some((property) => typeof property.filterable !== "boolean")
    ) {
      throw new InputError(
        `Updating ${current.category} requires a complete schemaDefinition with explicit boolean filterable for every field; pass schemaDefinition or use a compatible backend that returns those flags`,
      );
    }
    schemaDefinition = current.schema_definition;
  }
  const body: Record<string, unknown> = {
    id,
    name: patch.name ?? current.name,
    tags: patch.tags ?? current.tags ?? [],
    description: patch.description ?? current.description ?? "",
    schema_definition: withoutReadOnlyFeatureConfig(schemaDefinition),
    index_config: patch.indexConfig,
    ...(current.category === "logical_view" ? { logical_view_definition: definition } : {}),
    ...(current.category === "api"
      ? {
          ...(patch.apiDefinition !== undefined ? { api_definition: patch.apiDefinition } : {}),
          ...(patch.validation !== undefined ? { api_validation: patch.validation } : {}),
        }
      : {}),
  };
  const expectedUpdateTime = patch.expectedUpdateTime ?? current.update_time;
  if (expectedUpdateTime !== undefined) {
    body.expected_update_time = expectedUpdateTime;
  }
  return body;
}

/**
 * Drop `config.dimension` from vector features. The server writes it from the
 * embedding model's registration and the contract says callers must not send
 * it, yet a read-modify-write would echo it straight back.
 */
function withoutReadOnlyFeatureConfig(
  properties: ResourceProperty[] | undefined,
): ResourceProperty[] | undefined {
  if (!properties) return properties;
  return properties.map((property) => {
    if (!property.features?.some((f) => f.feature_type === "vector" && f.config)) return property;
    return {
      ...property,
      features: property.features.map((feature) => {
        if (feature.feature_type !== "vector" || !feature.config) return feature;
        if (!("dimension" in feature.config)) return feature;
        const { dimension: _dimension, ...config } = feature.config;
        return { ...feature, config };
      }),
    };
  });
}

/**
 * Unwrap a single-resource response. `GET /resources/{id}` answers with the same
 * `{entries:[…]}` envelope as the list endpoint, so reading the response as the
 * resource itself silently yields a nameless, column-less object — callers must
 * go through here.
 */
export function firstResource<T extends object = Resource>(result: BatchResourcesResponse): T {
  const resource = result.entries[0];
  if (!resource) throw new InputError("resource detail response contains no entries");
  return resource as T;
}

export interface DeleteResourceOptions {
  ignoreMissing?: boolean;
  /** Delete only when every resource is stale and missing in the latest discovery. */
  onlyIfStale?: boolean;
}

export async function deleteResource(
  ctx: RequestContext,
  id: string | string[],
  opts: DeleteResourceOptions = {},
): Promise<unknown> {
  if (opts.ignoreMissing && opts.onlyIfStale) {
    throw new InputError("onlyIfStale cannot be combined with ignoreMissing");
  }
  const ids = Array.isArray(id) ? id : [id];
  return request(ctx, `${BASE}/${ids.map(encodeURIComponent).join(",")}`, {
    method: "DELETE",
    query: {
      ignore_missing: opts.ignoreMissing === undefined ? undefined : String(opts.ignoreMissing),
      only_if_stale: opts.onlyIfStale === undefined ? undefined : String(opts.onlyIfStale),
    },
  });
}

export interface FindResourceOptions {
  catalogId?: string;
  /** Exact name match instead of fuzzy. */
  exact?: boolean;
  /** Rows to fetch before filtering; `-1` = all. Defaults to the list default. */
  limit?: number;
}

/** Search resources by name (fuzzy by default; exact filters client-side). */
export async function findResource(
  ctx: RequestContext,
  name: string,
  opts: FindResourceOptions = {},
): Promise<ResourceSummary[]> {
  const result = await listResources(ctx, {
    name,
    catalogId: opts.catalogId,
    limit: opts.limit,
  });
  return opts.exact ? result.entries.filter((resource) => resource.name === name) : result.entries;
}

export interface QueryResourceOptions {
  /** Explicit single-page input; null omits paging entirely. Overrides legacy paging defaults. */
  paging?: APIValidationInput["paging"] | null;
  /** Decode fractional/exponent tokens as Decimal without changing legacy number results by default. */
  preciseNumbers?: boolean;
  /** Pass 0 to use the server's cursor page size on servers that support this default. */
  limit?: number;
  offset?: number;
  /** Ask Vega to retrieve the total count when available. */
  needTotal?: boolean;
  pagingMode?: "single" | "cursor";
  keepAliveSec?: number;
  /** Opaque cursor returned by the preceding resource data page. */
  cursor?: string;
  /**
   * How Binary fields come back: `metadata` (byte length; the server default)
   * or `content` (Base64). Initial request only — never sent with `cursor`.
   */
  binaryMode?: "metadata" | "content";
  /**
   * Read from the source where supported. Dataset-backed derived views use
   * the Dataset's primary storage regardless of this setting.
   * Initial request only — never sent with `cursor`.
   */
  ignoreLocalIndex?: boolean;
  filterCondition?: Record<string, unknown>;
  sort?: Array<{ field: string; direction: "asc" | "desc" }>;
  outputFields?: string[];
  aggregation?: {
    property: string;
    aggr: "count" | "count_distinct" | "sum" | "max" | "min" | "avg";
    alias?: string;
    /** Defaults to true for count_distinct; false requires exact execution. */
    allowApproximate?: boolean;
  };
  groupBy?: Array<{
    property: string;
    description?: string;
    calendarInterval?: "minute" | "hour" | "day" | "week" | "month" | "quarter" | "year";
  }>;
  having?: {
    field: "__value" | "count(*)";
    operation: "==" | "!=" | ">" | ">=" | "<" | "<=" | "in" | "not_in" | "range" | "out_range";
    value: unknown;
  };
}

/**
 * A dataset document. The contract names the id key `_id`; `id` stays in the
 * type for callers that already use it as an ordinary content field.
 */
export type ResourceDocument = Record<string, unknown> & { _id?: string; id?: string };

export interface ResourceDataPaging {
  next_cursor: string | null;
  expires_at_sec: number | null;
}

export interface QueryResourceResponse {
  /** Actual execution accuracy, independently of the requested allowance. */
  is_approximate?: boolean;
  /**
   * For non-API resources, true when Vega received a non-empty `sort` list.
   * Cursor continuations inherit this flag from the initial request.
   * API resources always report false. Missing values from older Vega servers default to false.
   */
  is_sorted: boolean;
  /** Which data path answered: the table's local index, or its source. */
  query_source?: "local_index" | "source" | (string & {});
  entries: ResourceDocument[];
  /** Total count when available. A confirmed empty result returns 0. */
  total_count?: number;
  paging?: ResourceDataPaging;
  warnings?: string[];
  [key: string]: unknown;
}

export function queryResource(
  ctx: RequestContext,
  id: string,
  opts: QueryResourceOptions = {},
): Promise<QueryResourceResponse> {
  if (
    opts.paging !== undefined &&
    [opts.limit, opts.offset, opts.pagingMode, opts.keepAliveSec, opts.cursor].some(
      (value) => value !== undefined,
    )
  ) {
    throw new InputError(
      "paging cannot be combined with limit, offset, pagingMode, keepAliveSec, or cursor",
    );
  }
  if (
    opts.paging !== undefined &&
    opts.paging !== null &&
    (typeof opts.paging !== "object" || Array.isArray(opts.paging))
  ) {
    throw new InputError("paging must be an object or null");
  }
  if (
    opts.paging !== undefined &&
    opts.paging !== null &&
    !APIInvocationPaging.safeParse(opts.paging).success
  ) {
    throw new InputError(
      "explicit paging requires single mode and nonnegative safe-integer offset and limit",
    );
  }
  const body = opts.cursor
    ? {
        paging: { cursor: opts.cursor },
        need_total: opts.needTotal ?? false,
      }
    : {
        ...(opts.filterCondition !== undefined ? { filter_condition: opts.filterCondition } : {}),
        ...(opts.paging === null
          ? {}
          : {
              paging: opts.paging ?? {
                mode: opts.pagingMode ?? "single",
                limit: opts.limit ?? 50,
                offset: opts.offset ?? 0,
                ...(opts.keepAliveSec !== undefined ? { keep_alive_sec: opts.keepAliveSec } : {}),
              },
            }),
        ...(opts.sort !== undefined ? { sort: opts.sort } : {}),
        ...(opts.outputFields !== undefined ? { output_fields: opts.outputFields } : {}),
        ...(opts.binaryMode !== undefined ? { binary_mode: opts.binaryMode } : {}),
        ...(opts.ignoreLocalIndex !== undefined
          ? { ignore_local_index: opts.ignoreLocalIndex }
          : {}),
        need_total: opts.needTotal ?? false,
        ...(opts.aggregation !== undefined
          ? {
              aggregation: {
                property: opts.aggregation.property,
                aggr: opts.aggregation.aggr,
                ...(opts.aggregation.alias !== undefined ? { alias: opts.aggregation.alias } : {}),
                ...(opts.aggregation.allowApproximate !== undefined
                  ? { allow_approximate: opts.aggregation.allowApproximate }
                  : {}),
              },
            }
          : {}),
        ...(opts.groupBy !== undefined
          ? {
              group_by: opts.groupBy.map((item) => ({
                property: item.property,
                ...(item.description !== undefined ? { description: item.description } : {}),
                ...(item.calendarInterval !== undefined
                  ? { calendar_interval: item.calendarInterval }
                  : {}),
              })),
            }
          : {}),
        ...(opts.having !== undefined ? { having: opts.having } : {}),
      };
  return request<QueryResourceResponse>(ctx, `${BASE}/${encodeURIComponent(id)}/data`, {
    method: "POST",
    headers: { "X-HTTP-Method-Override": "GET" },
    body,
    responseParser: opts.preciseNumbers ? parsePreciseJSON : parseBigIntJSON,
  }).then((result) => {
    if (result && typeof result === "object") result.is_sorted ??= false;
    return result;
  });
}

export async function createResourceDocument(
  ctx: RequestContext,
  resourceId: string,
  document: ResourceDocument,
): Promise<{ id: string }> {
  if (Object.hasOwn(document, "_id")) {
    throw new InputError(
      "a created document must not carry _id (the server assigns it); use upsertResourceDocument to write a known id",
    );
  }
  const result = await request<unknown>(ctx, `${BASE}/${encodeURIComponent(resourceId)}/data`, {
    method: "POST",
    headers: { "X-HTTP-Method-Override": "POST" },
    body: document,
  });
  return z.object({ id: z.string() }).passthrough().parse(result);
}

export async function getResourceDocuments(
  ctx: RequestContext,
  resourceId: string,
  documentIds: string | string[],
  opts?: { ignoreMissing?: boolean },
): Promise<ResourceDocument[]> {
  const ids = normalizeDocumentIDs(documentIds);
  const query = new URLSearchParams();
  if (opts?.ignoreMissing !== undefined) query.set("ignore_missing", String(opts.ignoreMissing));
  const result = await request<unknown>(
    ctx,
    `${BASE}/${encodeURIComponent(resourceId)}/data/${ids.map(encodeURIComponent).join(",")}${query.size ? `?${query}` : ""}`,
    { responseParser: parseBigIntJSON },
  );
  return z
    .object({ entries: z.array(z.record(z.unknown())) })
    .passthrough()
    .parse(result).entries;
}

export async function upsertResourceDocument(
  ctx: RequestContext,
  resourceId: string,
  documentId: string,
  document: ResourceDocument,
): Promise<{ id: string }> {
  const id = normalizeSingleDocumentID(documentId);
  const result = await request<unknown>(
    ctx,
    `${BASE}/${encodeURIComponent(resourceId)}/data/${encodeURIComponent(id)}`,
    { method: "PUT", body: document },
  );
  return z.object({ id: z.string() }).passthrough().parse(result);
}

export async function deleteResourceDocuments(
  ctx: RequestContext,
  resourceId: string,
  documentIds: string | string[],
  opts?: { ignoreMissing?: boolean },
): Promise<unknown> {
  const ids = normalizeDocumentIDs(documentIds);
  const query = new URLSearchParams();
  if (opts?.ignoreMissing !== undefined) query.set("ignore_missing", String(opts.ignoreMissing));
  return request(
    ctx,
    `${BASE}/${encodeURIComponent(resourceId)}/data/${ids.map(encodeURIComponent).join(",")}${query.size ? `?${query}` : ""}`,
    { method: "DELETE" },
  );
}

export async function deleteResourceDocumentsByFilter(
  ctx: RequestContext,
  resourceId: string,
  filterCondition: Record<string, unknown>,
): Promise<unknown> {
  if (Object.keys(filterCondition).length === 0) {
    throw new InputError("delete-by-filter requires a non-empty filter condition");
  }
  return request(ctx, `${BASE}/${encodeURIComponent(resourceId)}/data`, {
    method: "POST",
    headers: { "X-HTTP-Method-Override": "DELETE" },
    body: { filter_condition: filterCondition },
  });
}

export async function deleteResourceDocumentsBySelector(
  ctx: RequestContext,
  resourceId: string,
  selector: Record<string, unknown>,
): Promise<unknown> {
  return request(ctx, `${BASE}/${encodeURIComponent(resourceId)}/data`, {
    method: "POST",
    headers: { "X-HTTP-Method-Override": "DELETE" },
    body: { filter_condition: normalizeDocumentDeletionSelector(selector) },
  });
}
