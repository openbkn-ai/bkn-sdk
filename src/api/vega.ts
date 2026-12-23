// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Vega backend client — catalog/resource reads + BuildTask (index build).
 * Build config is snapshotted from the Resource's schema_definition/features and
 * index_config when the BuildTask is created.
 */
import { z } from "zod";
import { DEFAULT_LIST_LIMIT, type RequestContext } from "../types.js";
import { HttpError, InputError } from "../utils/errors.js";
import { parseBigIntJSON, parsePreciseJSON } from "../utils/json-bigint.js";
import { request } from "./http.js";
import {
  ListResourcesResponse,
  type ListResourcesResponse as ListResourcesResult,
} from "./resources.js";

// Vega backend base path.
const VEGA_BASE = "/api/vega-backend/v1";

export const BuildMode = z.enum(["batch", "streaming"]);
export type BuildMode = z.infer<typeof BuildMode>;

export const BuildTaskExecuteType = z.enum(["incremental", "full", "keys"]);
export type BuildTaskExecuteType = z.infer<typeof BuildTaskExecuteType>;

export const BuildTaskStatus = z.enum([
  "pending",
  "running",
  "stopping",
  "stopped",
  "completed",
  "failed",
  "cancelled",
]);
export type BuildTaskStatus = z.infer<typeof BuildTaskStatus>;

export const BuildTaskSort = z.enum([
  "create_time",
  "start_time",
  "finish_time",
  "last_progress_time",
]);
export type BuildTaskSort = z.infer<typeof BuildTaskSort>;

export const SortDirection = z.enum(["asc", "desc"]);
export type SortDirection = z.infer<typeof SortDirection>;

export const CatalogHealthCheckScheduleMode = z.enum(["inherit", "enabled", "disabled"]);
export type CatalogHealthCheckScheduleMode = z.infer<typeof CatalogHealthCheckScheduleMode>;

export const CatalogHealthCheckStatus = z.enum([
  "healthy",
  "degraded",
  "unhealthy",
  "offline",
  "unchecked",
]);
export type CatalogHealthCheckStatus = z.infer<typeof CatalogHealthCheckStatus>;

export const ConnectorMode = z.enum(["local", "remote"]);
export type ConnectorMode = z.infer<typeof ConnectorMode>;

export const ConnectorCategory = z.enum([
  "table",
  "index",
  "topic",
  "file",
  "fileset",
  "metric",
  "api",
]);
export type ConnectorCategory = z.infer<typeof ConnectorCategory>;

const nullAsAbsent = <T extends z.ZodTypeAny>(schema: T) =>
  schema.nullish().transform((value) => value ?? undefined);

export const ConnectorFieldConfig = z
  .object({
    name: z.string(),
    type: z.enum(["string", "integer", "number", "boolean", "object", "array"]),
    description: z.string().optional(),
    required: z.boolean().optional(),
    encrypted: z.boolean().optional(),
  })
  .passthrough();
export type ConnectorFieldConfig = z.infer<typeof ConnectorFieldConfig>;

export const ConnectorTypeSummary = z
  .object({
    type: z.string(),
    name: z.string(),
    tags: nullAsAbsent(z.array(z.string())),
    description: z.string().optional(),
    mode: ConnectorMode,
    category: ConnectorCategory,
    endpoint: z.string().optional(),
    enabled: z.boolean(),
    available: z.boolean(),
    // Absent when the server does not report this connector's static capability.
    support_discover: nullAsAbsent(z.boolean()),
    operations: nullAsAbsent(z.array(z.string())),
    // The lowest edition that includes this connector; absent on older platforms.
    required_edition: nullAsAbsent(z.string()),
  })
  .passthrough();
export type ConnectorTypeSummary = z.infer<typeof ConnectorTypeSummary>;

export const ConnectorType = ConnectorTypeSummary.extend({
  field_config: z.record(ConnectorFieldConfig).optional(),
});
export type ConnectorType = z.infer<typeof ConnectorType>;

export const ListConnectorTypesResponse = z
  .object({ entries: z.array(ConnectorTypeSummary), total_count: z.number() })
  .passthrough();
export type ListConnectorTypesResponse = z.infer<typeof ListConnectorTypesResponse>;

export interface ListConnectorTypesOptions {
  name?: string;
  tag?: string;
  mode?: ConnectorMode;
  category?: ConnectorCategory;
  enabled?: boolean;
  available?: boolean;
  limit?: number;
  offset?: number;
  sort?: "name";
  direction?: SortDirection;
}

export const CatalogConnectorTypeStat = z.object({
  catalog_type: z.enum(["physical", "logical"]),
  connector_type: z.string(),
  catalog_count: z.number(),
});
export type CatalogConnectorTypeStat = z.infer<typeof CatalogConnectorTypeStat>;

export const CatalogConnectorTypeStatsResponse = z
  .object({ entries: z.array(CatalogConnectorTypeStat) })
  .passthrough();
export type CatalogConnectorTypeStatsResponse = z.infer<typeof CatalogConnectorTypeStatsResponse>;

/**
 * Published `GET /index-capabilities` response. Legacy deployments may omit or
 * return null for an empty analyzer list, or not expose the endpoint at all.
 */
export const IndexCapabilities = z
  .object({
    fulltext_analyzers: z
      .array(z.object({ id: z.string() }).passthrough())
      .nullish()
      .transform((value) => value ?? []),
    checked_at: z.number(),
  })
  .passthrough();
export type IndexCapabilities = z.infer<typeof IndexCapabilities>;

export const Catalog = z
  .object({
    id: z.string(),
    name: z.string(),
    tags: z.array(z.string()).optional(),
    description: z.string().optional(),
    type: z.string(),
    enabled: z.boolean(),
    built_in: z.boolean().optional(),
    connector_type: z.string(),
    // Read-only connector category; logical catalogs return an empty string.
    // Optional for responses from deployments predating this field.
    category: z.string().optional(),
    // A built-in (logical) catalog has no connector: the service answers
    // `connector_config: null` there, so null must parse.
    connector_config: z.record(z.unknown()).nullish(),
    metadata: z.record(z.unknown()).nullish(),
    health_check_status: z.string().optional(),
    last_check_time: z.number().optional(),
    health_check_result: z.string().optional(),
    creator: z
      .object({
        id: z.string().optional(),
        type: z.string().optional(),
        name: z.string().optional(),
      })
      .passthrough()
      .optional(),
    create_time: z.number().optional(),
    updater: z
      .object({
        id: z.string().optional(),
        type: z.string().optional(),
        name: z.string().optional(),
      })
      .passthrough()
      .optional(),
    // Optional in the contract (Catalog and CatalogSummary require only id, name,
    // type, enabled and connector_type).
    update_time: z.number().optional(),
    operations: z.array(z.string()).optional(),
  })
  .passthrough();
export type Catalog = z.infer<typeof Catalog>;

/** Catalog fields returned by list endpoints; connection configuration and metadata require a detail read. */
export const CatalogSummary = Catalog.omit({ connector_config: true, metadata: true });
export type CatalogSummary = z.infer<typeof CatalogSummary>;

export const ListCatalogsResponse = z
  .object({ entries: z.array(CatalogSummary), total_count: z.number() })
  .passthrough();
export type ListCatalogsResponse = z.infer<typeof ListCatalogsResponse>;

export const BatchCatalogsResponse = z.object({ entries: z.array(Catalog) }).passthrough();
export type BatchCatalogsResponse = z.infer<typeof BatchCatalogsResponse>;

export const CatalogRef = z.object({ id: z.string() }).passthrough();
export type CatalogRef = z.infer<typeof CatalogRef>;

export const CatalogHealthStatus = z
  .object({
    id: z.string(),
    health_check_status: z.string(),
    last_check_time: z.number().optional(),
    health_check_result: z.string().optional(),
  })
  .passthrough();
export type CatalogHealthStatus = z.infer<typeof CatalogHealthStatus>;

export type CatalogHealthCheckScheduleConfig =
  | { mode: "enabled"; cronExpr: string }
  | { mode: "inherit" | "disabled"; cronExpr?: never };

export type CatalogHealthCheckScheduleRequest = CatalogHealthCheckScheduleConfig & {
  /** Required optimistic-lock version from the latest schedule `update_time`. */
  expectedUpdateTime: number;
};

export const CatalogHealthCheckSchedule = z
  .object({
    catalog_id: z.string(),
    mode: z.string(),
    cron_expr: z.string().optional(),
    last_run: z.number(),
    next_run: z.number(),
    update_time: z.number().optional(),
  })
  .passthrough();
export type CatalogHealthCheckSchedule = z.infer<typeof CatalogHealthCheckSchedule>;

export interface CatalogConnectionTestRequest {
  connectorType: string;
  connectorConfig: Record<string, unknown>;
}

export const CatalogConnectionTestResult = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .passthrough();
export type CatalogConnectionTestResult = z.infer<typeof CatalogConnectionTestResult>;

export interface CatalogWriteOptions {
  allowUnhealthy?: boolean;
}

export const CatalogDeletionBlocker = z.enum([
  "protected_resources",
  "build_tasks_running_or_stopping",
  "discover_tasks_running",
  "semantic_understanding_tasks_running",
]);
export type CatalogDeletionBlocker = z.infer<typeof CatalogDeletionBlocker>;
const UnknownCatalogDeletionBlocker = z.string() as z.ZodType<string & {}>;

export const CatalogDeletionTaskImpact = z.object({
  will_delete: z.number().int(),
  blocking: z.number().int(),
});
export type CatalogDeletionTaskImpact = z.infer<typeof CatalogDeletionTaskImpact>;

export const CatalogDeletionImpact = z
  .object({
    catalog_id: z.string(),
    can_delete: z.boolean(),
    blockers: z.array(CatalogDeletionBlocker.or(UnknownCatalogDeletionBlocker)),
    resources: z.number().int(),
    protected_resources: z.number().int(),
    build_tasks: CatalogDeletionTaskImpact,
    catalog_health_check_schedules: z.number().int(),
    discover_schedules: z.number().int(),
    discover_tasks: CatalogDeletionTaskImpact,
    semantic_understanding_tasks: CatalogDeletionTaskImpact,
  })
  .passthrough();
export type CatalogDeletionImpact = z.infer<typeof CatalogDeletionImpact>;

export interface DeleteCatalogOptions {
  dryRun?: boolean;
}

export type DeleteCatalogResult<T extends DeleteCatalogOptions | undefined> = T extends undefined
  ? undefined
  : T extends { dryRun: true }
    ? CatalogDeletionImpact
    : T extends { dryRun?: false | undefined }
      ? undefined
      : CatalogDeletionImpact | undefined;

const BuildTaskRequestBase = z.object({
  resource_id: z.string().min(1),
  mode: z.literal("batch"),
});

// Vega checks each key against the resource's configured primary-key fields.
// Numbers outside JavaScript's safe integer range must be passed as bigint.
const BuildTaskKey = z
  .preprocess(
    (key) =>
      z.getParsedType(key) === z.ZodParsedType.object
        ? Object.entries(key as Record<string, unknown>)
        : undefined,
    z
      .array(
        z.tuple([
          z.string().min(1),
          z.union([z.string().min(1), z.number().int().safe(), z.bigint()]),
        ]),
      )
      .min(1, "primary key must not be empty"),
  )
  // Preserve names such as "__proto__" as own data properties.
  .transform((entries) => Object.fromEntries(entries));

export const BuildTaskKeys = z.array(BuildTaskKey).min(1);
export type BuildTaskKeys = z.infer<typeof BuildTaskKeys>;

/** POST /build-tasks body. Streaming builds are not currently supported. */
export const CreateBuildTaskRequest = z.union([
  BuildTaskRequestBase.extend({
    execute_type: BuildTaskExecuteType.exclude(["keys"]).optional(),
    keys: z.never().optional(),
  }),
  BuildTaskRequestBase.extend({
    execute_type: z.literal("keys"),
    keys: BuildTaskKeys,
  }),
]);
export type CreateBuildTaskRequest = z.infer<typeof CreateBuildTaskRequest>;

// Lenient: create vs status responses carry different subsets (the create
// response carries only `id`). `status`, `mode` and `execute_type` are read as
// plain strings so a value this SDK does not know yet never fails a poll —
// {@link BuildTaskStatus} lists the documented statuses.
export const BuildTask = z
  .object({
    id: z.string(),
    resource_id: z.string().optional(),
    resource_name: z.string().optional(),
    catalog_id: z.string().optional(),
    catalog_name: z.string().optional(),
    mode: z.string().optional(),
    status: z.string().optional(),
    execute_type: z.string().optional(),
    keys: BuildTaskKeys.optional(),
    index_name: z.string().optional(),
    total_count: z.number().optional(),
    synced_count: z.number().optional(),
    synced_mark: z.string().optional(),
    error_msg: z.string().optional(),
    creator: z
      .object({
        id: z.string(),
        name: z.string().optional(),
        type: z.string(),
      })
      .optional(),
    create_time: z.number().optional(),
    start_time: z.number().optional(),
    finish_time: z.number().optional(),
    last_progress_time: z.number().optional(),
    failure_detail: z.string().optional(),
    index_config: z.unknown().optional(),
  })
  .passthrough();
export type BuildTask = z.infer<typeof BuildTask>;

/** Lightweight BuildTask representation returned by list APIs. */
export const BuildTaskSummary = z
  .object({
    id: z.string(),
    resource_id: z.string(),
    resource_name: z.string().optional(),
    catalog_id: z.string(),
    catalog_name: z.string().optional(),
    // Plain strings in the contract: a status or mode added server-side must not
    // fail the whole list parse.
    status: z.string(),
    mode: z.string(),
    execute_type: z.string().optional(),
    index_name: z.string().optional(),
    total_count: z.number(),
    synced_count: z.number(),
    synced_mark: z.string(),
    error_msg: z.string().optional(),
    creator: z.object({
      id: z.string(),
      name: z.string().optional(),
      type: z.string(),
    }),
    create_time: z.number(),
    start_time: z.number().optional(),
    finish_time: z.number().optional(),
    last_progress_time: z.number().optional(),
  })
  .passthrough();
export type BuildTaskSummary = z.infer<typeof BuildTaskSummary>;

export const ListBuildTasksResponse = z
  .object({
    entries: z.array(BuildTaskSummary),
    total_count: z.number(),
  })
  .passthrough();
export type ListBuildTasksResponse = z.infer<typeof ListBuildTasksResponse>;

/** Create an index BuildTask for a resource. Returns the task (with its id). */
export async function createBuildTask(
  ctx: RequestContext,
  req: CreateBuildTaskRequest,
): Promise<BuildTask> {
  const body = CreateBuildTaskRequest.parse(req);
  const res = await request<unknown>(ctx, `${VEGA_BASE}/build-tasks`, { method: "POST", body });
  return BuildTask.parse(res);
}

export interface ListBuildTasksOptions {
  limit?: number;
  offset?: number;
  resourceId?: string;
  catalogId?: string;
  status?: BuildTaskStatus | BuildTaskStatus[];
  mode?: BuildMode;
  executeType?: BuildTaskExecuteType;
  sort?: BuildTaskSort;
  direction?: SortDirection;
}

export async function listBuildTasks(
  ctx: RequestContext,
  opts: ListBuildTasksOptions = {},
): Promise<ListBuildTasksResponse> {
  const legacy = opts as ListBuildTasksOptions & { orderBy?: unknown; order?: unknown };
  if (legacy.orderBy !== undefined || legacy.order !== undefined) {
    throw new InputError(
      'orderBy/order were replaced by sort ("create_time" | "start_time" | "finish_time" | "last_progress_time") and direction ("asc" | "desc")',
    );
  }
  if (opts.sort !== undefined && !BuildTaskSort.safeParse(opts.sort).success) {
    throw new InputError(
      `invalid build task sort "${opts.sort}"; expected one of ${BuildTaskSort.options.join(", ")}`,
    );
  }
  const res = await request<unknown>(ctx, `${VEGA_BASE}/build-tasks`, {
    query: {
      limit: opts.limit ?? DEFAULT_LIST_LIMIT,
      offset: opts.offset,
      resource_id: opts.resourceId || undefined,
      catalog_id: opts.catalogId || undefined,
      status: opts.status || undefined,
      mode: opts.mode,
      execute_type: opts.executeType,
      sort: opts.sort,
      direction: opts.direction,
    },
  });
  return ListBuildTasksResponse.parse(res);
}

function parseBuildTaskDetail(text: string): unknown {
  const task = JSON.parse(text) as Record<string, unknown> | null;
  if (task !== null && typeof task === "object" && Object.hasOwn(task, "keys")) {
    // Preserve the existing numeric representation for task metadata.
    task.keys = (parseBigIntJSON(text) as Record<string, unknown>).keys;
  }
  return task;
}

/** Fetch a BuildTask's progress/state, including saved keys for a key task. */
export async function getBuildTask(ctx: RequestContext, taskId: string): Promise<BuildTask> {
  const res = await request<unknown>(
    ctx,
    `${VEGA_BASE}/build-tasks/${encodeURIComponent(taskId)}`,
    {
      responseParser: parseBuildTaskDetail,
    },
  );
  return BuildTask.parse(res);
}

export interface DeleteBuildTasksOptions {
  ignoreMissing?: boolean;
}

export function deleteBuildTasks(
  ctx: RequestContext,
  ids: string[],
  opts: DeleteBuildTasksOptions = {},
): Promise<unknown> {
  return request(ctx, `${VEGA_BASE}/build-tasks/${ids.map(encodeURIComponent).join(",")}`, {
    method: "DELETE",
    query: {
      ignore_missing: opts.ignoreMissing === undefined ? undefined : String(opts.ignoreMissing),
    },
  });
}

export function startBuildTask(
  ctx: RequestContext,
  taskId: string,
  opts: { reset?: boolean } = {},
): Promise<unknown> {
  return request(ctx, `${VEGA_BASE}/build-tasks/${encodeURIComponent(taskId)}/start`, {
    method: "POST",
    body: opts.reset === undefined ? {} : { reset: opts.reset },
  });
}

export function stopBuildTask(ctx: RequestContext, taskId: string): Promise<unknown> {
  return request(ctx, `${VEGA_BASE}/build-tasks/${encodeURIComponent(taskId)}/stop`, {
    method: "POST",
  });
}

export type QueryPagingMode = "single" | "cursor";

/** Paging options for an initial Vega raw query. */
export interface RawQueryPaging {
  mode?: QueryPagingMode;
  offset?: number;
  limit?: number;
  keep_alive_sec?: number;
}

/** Opaque cursor continuation. No initial-query fields may accompany it. */
export interface RawQueryContinuationRequest {
  paging: { cursor: string };
  /** Accepted by the API but cannot override the value frozen on the first page. */
  need_total?: boolean;
}

interface RawQueryInitialBase {
  paging?: RawQueryPaging;
  /** Per-page timeout in seconds (1–3600); defaults to 60 server-side. */
  query_timeout_sec?: number;
  need_total?: boolean;
}

export interface SqlRawQueryRequest extends RawQueryInitialBase {
  query: string;
  query_format: "sql";
}

export interface DslRawQueryRequest extends RawQueryInitialBase {
  query: Record<string, unknown>;
  query_format: "dsl";
}

/** Request contract for POST /resources/query. */
export type RawQueryRequest = SqlRawQueryRequest | DslRawQueryRequest | RawQueryContinuationRequest;

/** @deprecated Use RawQueryRequest. */
export type SqlQueryRequest = RawQueryRequest;

/**
 * Run SQL (or an OpenSearch DSL) directly against a data source. vega-backend
 * connects through the resource's Catalog connector — reference the resource in
 * the SQL with a `{{<resource-id>}}` placeholder. SQL can also reference saved
 * derived, query and composite views with SQL-capable physical table dependencies
 * in the same Catalog. `POST /api/vega-backend/v1/resources/query`.
 */
export async function runSql(ctx: RequestContext, body: RawQueryRequest): Promise<unknown> {
  return request(ctx, `${VEGA_BASE}/resources/query`, {
    method: "POST",
    body,
    responseParser: parseBigIntJSON,
  });
}

export interface ListCatalogsOptions {
  limit?: number;
  offset?: number;
  name?: string;
  tag?: string;
  type?: "physical" | "logical";
  connectorType?: string;
  enabled?: boolean;
  healthCheckStatus?: CatalogHealthCheckStatus;
  sort?: "name" | "create_time" | "update_time";
  direction?: "asc" | "desc";
}

export async function listCatalogs(
  ctx: RequestContext,
  opts: ListCatalogsOptions = {},
): Promise<ListCatalogsResponse> {
  const result = await request<unknown>(ctx, `${VEGA_BASE}/catalogs`, {
    query: {
      limit: opts.limit ?? DEFAULT_LIST_LIMIT,
      offset: opts.offset,
      name: opts.name || undefined,
      tag: opts.tag || undefined,
      type: opts.type || undefined,
      connector_type: opts.connectorType || undefined,
      enabled: opts.enabled === undefined ? undefined : String(opts.enabled),
      health_check_status: opts.healthCheckStatus || undefined,
      sort: opts.sort,
      direction: opts.direction,
    },
  });
  return ListCatalogsResponse.parse(result);
}

export async function getCatalog(
  ctx: RequestContext,
  id: string | string[],
  opts: { preciseNumbers?: boolean } = {},
): Promise<BatchCatalogsResponse> {
  const ids = Array.isArray(id) ? id : [id];
  const result = await request<unknown>(
    ctx,
    `${VEGA_BASE}/catalogs/${ids.map(encodeURIComponent).join(",")}`,
    { responseParser: opts.preciseNumbers ? parsePreciseJSON : undefined },
  );
  return BatchCatalogsResponse.parse(result);
}

/** Unwrap the first Catalog from the detail endpoint's batch envelope. */
export function firstCatalog(result: BatchCatalogsResponse): Catalog {
  const catalog = result.entries[0];
  if (!catalog) throw new InputError("catalog detail response contains no entries");
  return catalog;
}

/** POST /catalogs body. `connector_config` shape varies by connector (raw passthrough). */
export interface CreateCatalogRequest {
  name: string;
  /**
   * Required for a physical catalog. Must be omitted with `builtIn: true`: the
   * backend rejects a built-in (logical) catalog that names a connector type.
   */
  connectorType?: string;
  /** Connector configuration; not sent for a built-in catalog. */
  connectorConfig?: Record<string, unknown>;
  tags?: string[];
  description?: string;
  /** Sent explicitly; the backend reads an omitted value as `false`. */
  enabled?: boolean;
  id?: string;
  /** Create a built-in logical catalog. Only valid without a connector type. */
  builtIn?: boolean;
  healthCheckSchedule?: CatalogHealthCheckScheduleConfig | null;
}

/**
 * Patch for `PUT /catalogs/{id}`. The endpoint is a full replacement, so
 * {@link updateCatalog} reads the catalog first and overlays these fields on it:
 * a field left out keeps its current value instead of being cleared.
 */
export interface UpdateCatalogRequest {
  name?: string;
  connectorType?: string;
  /** Must equal the current state; use enable/disable to change it. */
  enabled?: boolean;
  /** Sent only when given; omitted otherwise. */
  connectorConfig?: Record<string, unknown>;
  tags?: string[];
  description?: string;
  /** Optimistic-lock version; defaults to the `update_time` read just before the PUT. */
  expectedUpdateTime?: number;
}

/** A config parsed by the caller can depend on the connector type resolved by the update. */
export type CatalogUpdateInput = Omit<UpdateCatalogRequest, "connectorConfig"> & {
  connectorConfig?:
    | UpdateCatalogRequest["connectorConfig"]
    | ((connectorType: string) => Record<string, unknown>);
};

/** Create a Vega catalog (data source). Returns the created catalog (with its id). */
export async function createCatalog(
  ctx: RequestContext,
  req: CreateCatalogRequest,
  opts: CatalogWriteOptions = {},
): Promise<CatalogRef> {
  if (req.builtIn) {
    if (req.connectorType || req.connectorConfig !== undefined) {
      throw new InputError(
        "a built-in catalog is logical: omit connectorType and connectorConfig (the backend rejects them)",
      );
    }
  } else if (!req.connectorType) {
    throw new InputError("connectorType is required unless builtIn is true");
  }
  return request<unknown>(ctx, `${VEGA_BASE}/catalogs`, {
    method: "POST",
    query: {
      allow_unhealthy: opts.allowUnhealthy === undefined ? undefined : String(opts.allowUnhealthy),
    },
    body: {
      ...(req.id ? { id: req.id } : {}),
      name: req.name,
      ...(req.builtIn ? {} : { connector_type: req.connectorType }),
      ...(!req.builtIn && req.connectorConfig !== undefined
        ? { connector_config: req.connectorConfig }
        : {}),
      ...(req.tags !== undefined ? { tags: req.tags } : {}),
      ...(req.description !== undefined ? { description: req.description } : {}),
      enabled: req.enabled ?? false,
      ...(req.builtIn !== undefined ? { built_in: req.builtIn } : {}),
      ...(req.healthCheckSchedule !== undefined
        ? {
            health_check_schedule:
              req.healthCheckSchedule === null
                ? null
                : mapCatalogHealthCheckScheduleConfig(req.healthCheckSchedule),
          }
        : {}),
    },
    timeoutMs: 60_000,
  }).then((result) => CatalogRef.parse(result));
}

/**
 * Update a catalog. `PUT /catalogs/{id}` replaces the whole catalog, so the
 * current catalog is read first and the patch laid over it — the same
 * read-merge {@link updateResource} does — so a partial update never clears
 * tags or a description it did not mention.
 */
export async function updateCatalog(
  ctx: RequestContext,
  id: string,
  req: CatalogUpdateInput,
  opts: CatalogWriteOptions = {},
): Promise<unknown> {
  const current = firstCatalog(await getCatalog(ctx, id));
  const expectedUpdateTime = req.expectedUpdateTime ?? current.update_time;
  if (expectedUpdateTime === undefined) {
    throw new InputError(
      "the catalog carries no update_time to lock on; pass expectedUpdateTime explicitly",
    );
  }
  const tags = req.tags ?? current.tags;
  const description = req.description ?? current.description;
  const connectorType = req.connectorType ?? current.connector_type;
  const connectorConfig =
    typeof req.connectorConfig === "function"
      ? req.connectorConfig(connectorType)
      : req.connectorConfig;
  return request(ctx, `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}`, {
    method: "PUT",
    query: {
      allow_unhealthy: opts.allowUnhealthy === undefined ? undefined : String(opts.allowUnhealthy),
    },
    body: {
      id,
      name: req.name ?? current.name,
      // A logical catalog carries an empty connector type; keep it as read.
      connector_type: connectorType,
      enabled: req.enabled ?? current.enabled,
      ...(connectorConfig !== undefined ? { connector_config: connectorConfig } : {}),
      ...(tags !== undefined ? { tags } : {}),
      ...(description !== undefined ? { description } : {}),
      expected_update_time: expectedUpdateTime,
    },
    timeoutMs: 60_000,
  });
}

/** Enable a catalog (catalogs are created disabled; discovery needs it enabled). */
export function enableCatalog(ctx: RequestContext, id: string): Promise<unknown> {
  return request(ctx, `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}/enable`, { method: "POST" });
}

export function disableCatalog(ctx: RequestContext, id: string): Promise<unknown> {
  return request(ctx, `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}/disable`, {
    method: "POST",
  });
}

export async function deleteCatalog<T extends DeleteCatalogOptions | undefined = undefined>(
  ctx: RequestContext,
  id: string,
  opts?: T,
): Promise<DeleteCatalogResult<T>> {
  const result = await request<unknown>(ctx, `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    query: { dry_run: opts?.dryRun === undefined ? undefined : String(opts.dryRun) },
  });
  if (opts?.dryRun) {
    const impact = CatalogDeletionImpact.safeParse(result);
    if (!impact.success) {
      const validationIssues = impact.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(
        `The server did not return a Catalog deletion impact for dry_run=true. It may not support deletion preflight; verify whether the Catalog still exists before retrying. Response validation failed — ${validationIssues}`,
      );
    }
    return impact.data as DeleteCatalogResult<T>;
  }
  return undefined as DeleteCatalogResult<T>;
}

export async function testCatalogConnectionConfig(
  ctx: RequestContext,
  req: CatalogConnectionTestRequest,
): Promise<CatalogConnectionTestResult> {
  const result = await request<unknown>(ctx, `${VEGA_BASE}/catalogs/test-connection`, {
    method: "POST",
    body: {
      connector_type: req.connectorType,
      connector_config: req.connectorConfig,
    },
    timeoutMs: 60_000,
  });
  return CatalogConnectionTestResult.parse(result);
}

export async function testCatalogConnection(
  ctx: RequestContext,
  id: string,
): Promise<CatalogConnectionTestResult> {
  const result = await request<unknown>(
    ctx,
    `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}/test-connection`,
    {
      method: "POST",
      timeoutMs: 60_000,
    },
  );
  return CatalogConnectionTestResult.parse(result);
}

export async function getCatalogHealthCheckSchedule(
  ctx: RequestContext,
  id: string,
): Promise<CatalogHealthCheckSchedule> {
  const result = await request<unknown>(
    ctx,
    `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}/health-check-schedule`,
  );
  return CatalogHealthCheckSchedule.parse(result);
}

export async function updateCatalogHealthCheckSchedule(
  ctx: RequestContext,
  id: string,
  req: CatalogHealthCheckScheduleRequest,
): Promise<CatalogHealthCheckSchedule> {
  const result = await request<unknown>(
    ctx,
    `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}/health-check-schedule`,
    {
      method: "PUT",
      body: {
        ...mapCatalogHealthCheckScheduleConfig(req),
        expected_update_time: req.expectedUpdateTime,
      },
    },
  );
  return CatalogHealthCheckSchedule.parse(result);
}

function mapCatalogHealthCheckScheduleConfig(req: CatalogHealthCheckScheduleConfig) {
  return {
    mode: req.mode,
    ...(req.mode === "enabled" ? { cron_expr: req.cronExpr } : {}),
  };
}

/** Resources under a catalog (optionally filtered by category). */
export function listCatalogResources(
  ctx: RequestContext,
  id: string,
  category?: string,
  limit?: number,
  offset?: number,
): Promise<ListResourcesResult> {
  // The backend has no `/catalogs/:id/resources` route — resources are listed
  // via `/resources?catalog_id=…` (same endpoint as `resource list`). Without an
  // explicit `limit` this client sends its list default. The `/resources`
  // contract documents neither a maximum nor `-1`; -1 is still forwarded for
  // deployments that honour it, but page with `offset` against `total_count` to
  // read everything portably.
  return request<unknown>(ctx, `${VEGA_BASE}/resources`, {
    query: {
      catalog_id: id,
      category: category || undefined,
      // Invalid values use the SDK list default.
      limit:
        limit === undefined
          ? DEFAULT_LIST_LIMIT
          : Number.isFinite(limit) && (limit > 0 || limit === -1)
            ? limit
            : DEFAULT_LIST_LIMIT,
      offset: offset || undefined,
    },
  }).then((result) => ListResourcesResponse.parse(result));
}

/** Fetch the latest health-check status for one catalog. */
export async function catalogHealthStatus(
  ctx: RequestContext,
  id: string,
): Promise<CatalogHealthStatus> {
  const result = await request<unknown>(
    ctx,
    `${VEGA_BASE}/catalogs/${encodeURIComponent(id)}/health-status`,
  );
  return CatalogHealthStatus.parse(result);
}

export async function catalogConnectorTypeStats(
  ctx: RequestContext,
  opts: { name?: string } = {},
): Promise<CatalogConnectorTypeStatsResponse> {
  const result = await request<unknown>(ctx, `${VEGA_BASE}/catalogs/stats/by-connector-type`, {
    query: { name: opts.name || undefined },
  });
  return CatalogConnectorTypeStatsResponse.parse(result);
}

export async function listConnectorTypes(
  ctx: RequestContext,
  opts: ListConnectorTypesOptions = {},
): Promise<ListConnectorTypesResponse> {
  const result = await request<unknown>(ctx, `${VEGA_BASE}/connector-types`, {
    query: {
      name: opts.name || undefined,
      tag: opts.tag || undefined,
      mode: opts.mode,
      category: opts.category,
      enabled: opts.enabled === undefined ? undefined : String(opts.enabled),
      available: opts.available === undefined ? undefined : String(opts.available),
      limit: opts.limit ?? DEFAULT_LIST_LIMIT,
      offset: opts.offset,
      sort: opts.sort ?? "name",
      direction: opts.direction ?? "asc",
    },
  });
  return ListConnectorTypesResponse.parse(result);
}

export async function getConnectorType(ctx: RequestContext, type: string): Promise<ConnectorType> {
  const result = await request<unknown>(
    ctx,
    `${VEGA_BASE}/connector-types/${encodeURIComponent(type)}`,
  );
  return ConnectorType.parse(result);
}

/**
 * Read the local index's fulltext analyzers through the published Vega API.
 * A deployment without the endpoint answers 404 — reported as such rather
 * than as a missing record.
 */
export async function getIndexCapabilities(ctx: RequestContext): Promise<IndexCapabilities> {
  let result: unknown;
  try {
    result = await request<unknown>(ctx, `${VEGA_BASE}/index-capabilities`);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404 && !err.gateway) {
      throw new HttpError(
        err.status,
        err.statusText,
        err.body,
        "This deployment does not expose the published Vega API GET /index-capabilities. Check the deployed Vega version and route configuration; use the analyzers your deployment documents.",
      );
    }
    throw err;
  }
  return IndexCapabilities.parse(result);
}
