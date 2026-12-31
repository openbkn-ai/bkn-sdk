// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Modelling operations of a knowledge network beside the CRUD of object, relation and action
 * types: value and risk types, checks and comparisons, the resource behind an object type,
 * the managed proxy account, and trying or following up an action.
 */
import type { RequestContext } from "../types.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import {
  type BranchOptions,
  type DraftWriteOptions,
  type ImportMode,
  type ImportWriteOptions,
  type KnReadOptions,
  type StrictWriteOptions,
  draftWriteQuery,
  idSegment,
  ifMatchHeader,
  versionReadQuery,
  writeQuery,
} from "./bkn-backend.js";
import { type RequestInitEx, request } from "./http.js";
import { forNetwork, segment } from "./kn-lifecycle.js";
import {
  CREATE_OVER_POST,
  type InstanceReadOptions,
  QUERY_OVER_POST,
  type SchemaKind,
  entriesBody,
  instanceReadQuery,
} from "./knowledge-networks.js";

const BACKEND = "/api/bkn-backend/v1";

const branchQuery = (opts: BranchOptions = {}) => ({ branch: opts.branch || undefined });
const flag = (value: boolean | undefined) => (value === undefined ? undefined : String(value));

/** The query service's view of one network. */
function forQueries(ctx: RequestContext, knId: string) {
  const base = `/api/ontology-query/v1/knowledge-networks/${segment(knId)}`;
  return <T = unknown>(path: string, init?: RequestInitEx) =>
    request<T>(ctx, base + path, { responseParser: parseBigIntJSON, ...init });
}

export interface DefinitionListOptions extends KnReadOptions {
  /** Substring of the name or id. */
  namePattern?: string;
  /** Exact tag match. */
  tag?: string;
  sort?: "name" | "update_time";
  direction?: "asc" | "desc";
  offset?: number;
  /** -1 = all, the default here: the backend's own default of 10 truncates silently. */
  limit?: number;
}

export interface DefinitionCreateOptions extends BranchOptions {
  importMode?: ImportMode;
}

const listQuery = (opts: DefinitionListOptions) => ({
  ...versionReadQuery(opts),
  name_pattern: opts.namePattern || undefined,
  tag: opts.tag || undefined,
  sort: opts.sort,
  direction: opts.direction,
  offset: opts.offset,
  limit: opts.limit ?? -1,
});

export interface RiskTypeInput {
  id?: string;
  name: string;
  tags?: string[];
  comment?: string;
  icon?: string;
  color?: string;
}

/** Risk types: the levels an action type can name. */
export function knRiskTypes(ctx: RequestContext, knId: string) {
  const call = forNetwork(ctx, knId);
  const base = "/risk-types";
  return {
    list: (opts: DefinitionListOptions = {}) => call(base, { query: listQuery(opts) }),
    /** Several ids answer together; one that does not exist refuses all of them with 404. */
    get: (ids: string | string[], opts: KnReadOptions = {}) =>
      call(`${base}/${idSegment(ids)}`, { query: versionReadQuery(opts) }),
    create: (entries: RiskTypeInput[], opts: DefinitionCreateOptions = {}) =>
      call(base, {
        method: "POST",
        headers: CREATE_OVER_POST,
        query: writeQuery(opts),
        body: { entries },
      }),
    /** Replaces the whole definition. */
    update: (id: string, body: RiskTypeInput, opts: DraftWriteOptions = {}) =>
      call<void>(`${base}/${segment(id)}`, {
        method: "PUT",
        query: draftWriteQuery(opts),
        headers: ifMatchHeader(opts),
        body,
      }),
    delete: (ids: string | string[], opts: DraftWriteOptions = {}) =>
      call<void>(`${base}/${idSegment(ids)}`, {
        method: "DELETE",
        query: draftWriteQuery(opts),
        headers: ifMatchHeader(opts),
      }),
  };
}

export interface ValueTypeInput extends RiskTypeInput {
  base_type:
    | "string"
    | "keyword"
    | "integer"
    | "unsigned integer"
    | "float"
    | "decimal"
    | "date"
    | "datetime"
    | "timestamp";
  enum?: Array<{ value: string; display: string; deprecated?: boolean; description?: string }>;
  range?: { min?: unknown; max?: unknown };
  length?: { min?: number; max?: number };
  pattern?: string;
  unit?: string;
}

/** Value types: a named range of values that data properties share. */
export function knValueTypes(ctx: RequestContext, knId: string) {
  const call = forNetwork(ctx, knId);
  const base = "/value-types";
  const item = (id: string) => `${base}/${segment(id)}`;
  return {
    list: (opts: DefinitionListOptions & { includeReferenceCount?: boolean } = {}) =>
      call(base, {
        query: { ...listQuery(opts), include_reference_count: flag(opts.includeReferenceCount) },
      }),
    get: (id: string, opts: KnReadOptions = {}) =>
      call(item(id), { query: versionReadQuery(opts) }),
    /** The data properties that use it; while there is one, a delete is refused. */
    references: (id: string, opts: KnReadOptions = {}) =>
      call(`${item(id)}/references`, { query: versionReadQuery(opts) }),
    create: (entries: ValueTypeInput[], opts: DefinitionCreateOptions = {}) =>
      call(base, { method: "POST", query: writeQuery(opts), body: { entries } }),
    /** Replaces the whole definition. */
    update: (id: string, body: ValueTypeInput, opts: DraftWriteOptions = {}) =>
      call<void>(item(id), {
        method: "PUT",
        query: draftWriteQuery(opts),
        headers: ifMatchHeader(opts),
        body,
      }),
    delete: (id: string, opts: DraftWriteOptions = {}) =>
      call<void>(item(id), {
        method: "DELETE",
        query: draftWriteQuery(opts),
        headers: ifMatchHeader(opts),
      }),
  };
}

/**
 * Search definitions by condition: `{condition?, concept_groups?, sort?, limit?, need_total?,
 * cursor?}`. Operations `match` and `knn` search the concept index.
 */
export function searchDefinitions(
  ctx: RequestContext,
  knId: string,
  kind: SchemaKind | "risk-types",
  body: unknown,
  opts: KnReadOptions = {},
): Promise<unknown> {
  return forNetwork(ctx, knId)(`/${kind}`, {
    method: "POST",
    headers: QUERY_OVER_POST,
    query: versionReadQuery(opts),
    body,
  });
}

export type ValidationResult = { valid: boolean; detail?: string };

/**
 * Check definitions against the platform without saving them. `network` takes the body of a
 * network create, so its parts may refer to each other; the others take `{entries: […]}`.
 */
export function validateDefinitions(
  ctx: RequestContext,
  knId: string,
  scope: "network" | "concept-groups" | SchemaKind,
  body: unknown,
  opts: Omit<ImportWriteOptions, "ifMatch" | "expectedDraftRevision"> = {},
): Promise<ValidationResult> {
  return forNetwork(ctx, knId)<ValidationResult>(
    scope === "network" ? "/validation" : `/${scope}/validation`,
    {
      method: "POST",
      query: writeQuery(opts),
      body: scope === "network" ? body : entriesBody(body),
    },
  );
}

/** Report the logic property parameters that execution drops and a BKN 3.0 package refuses. */
export function checkNetwork(
  ctx: RequestContext,
  knId: string,
  opts: KnReadOptions = {},
): Promise<unknown> {
  return request(ctx, `${BACKEND}/bkns/${segment(knId)}/check`, { query: versionReadQuery(opts) });
}

export interface NetworkSide {
  kn_id: string;
  branch?: string;
  /** `running`, `draft` or a version number of a versioned network; not with `branch`. */
  kn_version?: string;
}
export interface NetworkDiffInput {
  base: NetworkSide;
  target: NetworkSide;
  /** Pair definitions that share no id by their name. */
  fallback_by_name?: boolean;
  include_unchanged?: boolean;
}

/** Compare two networks, or two versions of one, definition by definition. */
export function diffNetworks(ctx: RequestContext, body: NetworkDiffInput): Promise<unknown> {
  return request(ctx, `${BACKEND}/bkns/diff`, { method: "POST", body });
}

/** Count rows and distinct keys behind one object type on each side; reads the source data. */
export function diffObjectData(
  ctx: RequestContext,
  body: Record<"base" | "target", NetworkSide & { ot_id: string }>,
): Promise<unknown> {
  return request(ctx, `${BACKEND}/bkns/diff/object-data-stats`, {
    method: "POST",
    body,
    // The source database answers this one.
    timeoutMs: 120_000,
  });
}

/** Names of networks by id; an unknown id is left out of the answer. */
export function networkNames(
  ctx: RequestContext,
  ids: string[],
): Promise<{ entries: Array<{ id: string; name: string }> }> {
  return request(ctx, `${BACKEND}/knowledge-networks/names`, { method: "POST", body: { ids } });
}

export interface OverviewGraphOptions extends KnReadOptions {
  /** Per page, at most 500. */
  nodeLimit?: number;
  /** Per page, at most 1000. */
  edgeLimit?: number;
  /** `next_cursor` of the page before; not together with `focusObjectTypeId`. */
  cursor?: string;
  /** Only the neighbourhood of this object type. */
  focusObjectTypeId?: string;
  expandDepth?: 1 | 2;
  /** Only this concept group; not together with `focusObjectTypeId`. */
  conceptGroupId?: string;
}

/** Object types and relation types as a graph, bounded for large networks. */
export function overviewGraph(
  ctx: RequestContext,
  knId: string,
  opts: OverviewGraphOptions = {},
): Promise<unknown> {
  return forNetwork(ctx, knId)("/overview-graph", {
    query: {
      ...versionReadQuery(opts),
      node_limit: opts.nodeLimit,
      edge_limit: opts.edgeLimit,
      cursor: opts.cursor || undefined,
      focus_object_type_id: opts.focusObjectTypeId || undefined,
      expand_depth: opts.expandDepth,
      concept_group_id: opts.conceptGroupId || undefined,
    },
  });
}

export interface SampleDataOptions extends KnReadOptions {
  /** At most 100. */
  limit?: number;
  offset?: number;
  needTotal?: boolean;
}

/** Who reads data from a resource: object types and relation types of every network and version. */
export interface DataResourceUsages {
  entries: Array<{
    kind: "object_type" | "relation_type";
    kn_id: string;
    kn_name: string;
    /** `main`, or in a network with versions `draft` or `v` and the version number. */
    branch: string;
    id: string;
    name: string;
  }>;
  /** There are more that the caller may not see. */
  has_hidden: boolean;
}

/** `blocks_deletion`: the object type goes only after this one, or with `forceDelete`. */
type ObjectTypeUser = { id: string; name: string; blocks_deletion: boolean };

export interface ObjectTypeDeletionImpact {
  relation_types: ObjectTypeUser[];
  action_types: ObjectTypeUser[];
  /** Absent when no Dataset is bound, the platform keeps the data, or the caller may not know of it. */
  dataset?: {
    id: string;
    name: string;
    catalog_id?: string;
    catalog_name?: string;
    /** Absent when it could not be counted: treat that as "has data". */
    row_count?: number | bigint;
    /** Whether `deleteDataset` is accepted. */
    deletable: boolean;
    kept_reason?: "forbidden" | "platform_data" | "in_use";
    usages: DataResourceUsages;
  };
}

/** What became of the Dataset of an object type deleted with `deleteDataset`. */
export interface DeletedDataset {
  id: string;
  name: string;
  deleted: boolean;
  kept_reason?: "in_use" | "failed";
}

/** The object types and relation types that use a resource, to look at before deleting it. */
export function dataResourceUsages(
  ctx: RequestContext,
  resourceId: string,
): Promise<DataResourceUsages> {
  return request(ctx, `${BACKEND}/data-resources/${segment(resourceId)}/usages`);
}

/** An object type's bound resource, read while modelling and as published. */
export function knObjectTypeData(ctx: RequestContext, knId: string, objectTypeId: string) {
  const backend = forNetwork(ctx, knId);
  const queries = forQueries(ctx, knId);
  const path = `/object-types/${segment(objectTypeId)}`;
  const page = (opts: SampleDataOptions) => ({
    ...versionReadQuery(opts),
    limit: opts.limit,
    offset: opts.offset,
    need_total: flag(opts.needTotal),
  });
  return {
    /** Fields of the bound resource, to map properties to. Needs `modify`. */
    mappingSchema: (opts: KnReadOptions = {}) =>
      backend(`${path}/mapping-schema`, { query: versionReadQuery(opts) }),
    /** What a deletion affects: relation types, action types and the bound Dataset with its rows. */
    deletionImpact: (
      opts: BranchOptions & { knVersion?: "draft" } = {},
    ): Promise<ObjectTypeDeletionImpact> =>
      backend(`${path}/deletion-impact`, { query: versionReadQuery(opts) }),
    /** Some instances under the mapping of the branch, to check it. */
    sample: (opts: SampleDataOptions & { searchAfter?: unknown[] } = {}) =>
      backend(`${path}/sample-data`, {
        query: {
          ...page(opts),
          search_after: opts.searchAfter ? JSON.stringify(opts.searchAfter) : undefined,
        },
      }),
    /** Schema of the published binding, read with the network's proxy account. */
    publishedSchema: (opts: BranchOptions = {}) =>
      queries(`${path}/schema`, { query: branchQuery(opts) }),
    /** Rows of the published binding, read with the network's proxy account. */
    publishedSample: (opts: SampleDataOptions = {}) =>
      queries(`${path}/sample-data`, { query: page(opts) }),
    /** Values of data and logic properties of the named instances. */
    propertyValues: (
      body: {
        _instance_identities: Array<Record<string, unknown>>;
        properties: string[];
        dynamic_params?: Record<string, unknown>;
      },
      opts: InstanceReadOptions & { includeTypeInfo?: boolean } = {},
    ) =>
      queries(`${path}/properties`, {
        method: "POST",
        headers: QUERY_OVER_POST,
        query: instanceReadQuery(opts),
        body,
      }),
    /** Replace the named data properties and leave the others as they are. */
    updateProperties: (
      names: string | string[],
      properties: unknown,
      opts: StrictWriteOptions = {},
    ) =>
      backend<void>(`${path}/data_properties/${idSegment(names)}`, {
        method: "PUT",
        query: writeQuery(opts),
        headers: ifMatchHeader(opts),
        body: entriesBody(properties),
      }),
  };
}

/** The relations between a given set of instances. */
export function subgraphOfObjects(
  ctx: RequestContext,
  knId: string,
  objects: Array<{ object_type_id: string; _instance_identity: Record<string, unknown> }>,
  opts: InstanceReadOptions & { includeTypeInfo?: boolean } = {},
): Promise<unknown> {
  return forQueries(ctx, knId)("/subgraph/objects", {
    method: "POST",
    query: instanceReadQuery(opts),
    body: { entries: objects },
  });
}

/** Proxy accounts: how published object types read their resources for every caller. */
export function knProxyAccounts(ctx: RequestContext) {
  const of = (knId: string) => forNetwork(ctx, knId);
  return {
    list: () => request(ctx, `${BACKEND}/proxy-accounts`),
    get: (knId: string) => of(knId)("/proxy-account"),
    /** The resources a sync would grant. */
    plan: (knId: string) => of(knId)("/proxy-account/plan"),
    sync: (knId: string) => of(knId)("/proxy-account/sync", { method: "POST" }),
    /** Repair every network's grants; needs `authorize` on all of them. */
    reconcile: () =>
      request(ctx, `${BACKEND}/proxy-accounts/reconcile`, { method: "POST", timeoutMs: 300_000 }),
  };
}

/** Run a schedule once now; answers `{execution_id}` and does not wait for the end. */
export function runActionSchedule(
  ctx: RequestContext,
  knId: string,
  scheduleId: string,
  opts: BranchOptions = {},
): Promise<{ execution_id: string }> {
  return forNetwork(ctx, knId)(`/action-schedules/${segment(scheduleId)}/run`, {
    method: "POST",
    query: branchQuery(opts),
  });
}

/** Which objects a saved or unsaved action type definition would hit now; runs nothing. */
export function trialAction(
  ctx: RequestContext,
  knId: string,
  definition: unknown,
  opts: KnReadOptions = {},
): Promise<unknown> {
  return forQueries(ctx, knId)("/action-trial", {
    method: "POST",
    query: versionReadQuery(opts),
    body: definition,
    timeoutMs: 120_000,
  });
}

/** Digest of the published definition, to bind an approval to it. */
export function actionTypeDigest(
  ctx: RequestContext,
  knId: string,
  actionTypeId: string,
): Promise<{ definition_digest: string }> {
  return forQueries(ctx, knId)(`/action-types/${segment(actionTypeId)}/governance-digest`);
}

/** Retry the failed index updates of an execution; the action itself does not run again. */
export function retryActionIndexSync(
  ctx: RequestContext,
  knId: string,
  executionId: string,
): Promise<{ retried_results: number }> {
  return forQueries(ctx, knId)(`/action-executions/${segment(executionId)}/index-sync/retry`, {
    method: "POST",
  });
}

export interface ActionResultListOptions {
  /** `offset + limit` must not exceed 10000. */
  offset?: number;
  /** At most 1000. */
  limit?: number;
  status?: "success" | "failed" | "cancelled";
}

/** Results of one execution, one entry per instance. */
export function listActionResults(
  ctx: RequestContext,
  knId: string,
  logId: string,
  opts: ActionResultListOptions = {},
): Promise<unknown> {
  return forQueries(ctx, knId)(`/action-logs/${segment(logId)}/results`, {
    query: { offset: opts.offset, limit: opts.limit, status: opts.status },
  });
}
