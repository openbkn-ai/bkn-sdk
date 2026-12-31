// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { DEFAULT_LIST_LIMIT, type RequestContext } from "../types.js";
/**
 * bkn-backend client (concept-groups, action-schedules). Read side.
 * Passed through as parsed JSON.
 */
import { HttpError, InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { authFetch } from "./auth-fetch.js";
import { httpErrorFor } from "./edition.js";
import { buildHeaders } from "./headers.js";
import { request } from "./http.js";
import { tlsFetch } from "./tls.js";
import { ensureCompatible } from "./version-check.js";

const BASE = "/api/bkn-backend/v1/knowledge-networks";
const BKNS = "/api/bkn-backend/v1/bkns";

function knPath(knId: string, path: string): string {
  return `${BASE}/${encodeURIComponent(knId)}/${path}`;
}

/**
 * Turn caller ids (a comma-joined string or a list) into one path segment: each id
 * encoded on its own, the separating commas kept literal.
 */
export function idSegment(ids: string | string[]): string {
  const list = (Array.isArray(ids) ? ids : ids.split(",")).map((id) => id.trim()).filter(Boolean);
  // An empty segment would leave a trailing slash on a DELETE route: refuse it here.
  if (list.length === 0) throw new InputError("Name at least one id.");
  return list.map(encodeURIComponent).join(",");
}

/** How a create treats a concept whose id or name already exists. */
export type ImportMode = "normal" | "overwrite" | "ignore";

/** `branch` alone: the query flag every bkn-backend route under a network takes. */
export interface BranchOptions {
  branch?: string;
}

/** Which version of a network a read looks at. */
export interface KnReadOptions extends BranchOptions {
  knVersion?: "running" | "draft" | number;
  draftRevision?: number | bigint;
}

export function versionReadQuery(opts: KnReadOptions, legacyBranch?: string) {
  if (opts.knVersion !== undefined && opts.branch) {
    throw new InputError("knVersion and branch cannot be combined.");
  }
  if (opts.draftRevision !== undefined && opts.knVersion !== "draft") {
    throw new InputError("draftRevision requires knVersion set to draft.");
  }
  return {
    branch: opts.knVersion === undefined ? opts.branch || legacyBranch : undefined,
    kn_version: opts.knVersion,
    draft_revision: opts.draftRevision?.toString(),
  };
}

/**
 * A write to `branch=draft` of a versioned network says what it was based on, or the
 * platform refuses it with 428. A write that does not name the draft needs neither.
 */
export interface DraftWriteOptions extends BranchOptions {
  /** `revision` of the one definition this write changes or deletes. */
  ifMatch?: string | number | bigint;
  /** Draft revision: for an import, or a delete of several definitions. */
  expectedDraftRevision?: number | bigint;
}

/** The query of a write that takes no import or validation mode. */
export function draftWriteQuery(opts: DraftWriteOptions = {}) {
  return {
    branch: opts.branch || undefined,
    expected_draft_revision: opts.expectedDraftRevision?.toString(),
  };
}

export function ifMatchHeader(opts: DraftWriteOptions = {}): Record<string, string> | undefined {
  if (opts.ifMatch === undefined) return undefined;
  const revision = String(opts.ifMatch).trim();
  if (!revision) throw new InputError("A definition revision is required.");
  return { "If-Match": revision };
}

/** `branch` + `strict_mode`: updates and member edits. */
export interface StrictWriteOptions extends DraftWriteOptions {
  /** Validate that dependencies exist (backend default true); false skips the check. */
  strictMode?: boolean;
}

/** `branch` + `strict_mode` + `import_mode`: creates and their validations. */
export interface ImportWriteOptions extends StrictWriteOptions {
  /** Duplicate concepts: `normal` errors (backend default), `overwrite` replaces, `ignore` skips. */
  importMode?: ImportMode;
  /**
   * With `overwrite`, let a definition written without aliases, lifecycle or property
   * declarations clear the stored ones; otherwise the platform refuses it with 409.
   */
  confirmClearDeclarations?: boolean;
}

/** The query string of a bkn-backend write; flags left unset are not sent. */
export function writeQuery(opts: ImportWriteOptions = {}) {
  return {
    ...draftWriteQuery(opts),
    strict_mode: opts.strictMode === undefined ? undefined : String(opts.strictMode),
    import_mode: opts.importMode || undefined,
    confirm_clear_declarations: opts.confirmClearDeclarations ? "true" : undefined,
  };
}

/** Query flags `bkn push` (`POST /bkns`) accepts besides the branch. */
export interface BknImportOptions extends Omit<ImportWriteOptions, "importMode" | "ifMatch"> {
  /**
   * As on a create, but omitted means `overwrite`. Only an upload takes `replace`: `overwrite`
   * that also deletes every definition and capability binding the package leaves out.
   */
  importMode?: ImportMode | "replace";
  /** With `replace`, also discard the unpublished changes of a versioned network's draft. */
  overwriteChanges?: boolean;
  /** `preserve` keeps environment-local bindings; `detach` drops them. */
  bindingPolicy?: "preserve" | "detach";
  /**
   * Create a Dataset for each object type that has no data, neither in the package nor on the
   * platform, and bind the object type to it. The answer lists them in `datasets`.
   */
  newDatasets?: boolean;
  /** With `newDatasets`, the catalog to create them in; the platform chooses one when omitted. */
  catalogId?: string;
}

/**
 * Upload a BKN tar to import it as a knowledge network.
 * `POST /api/bkn-backend/v1/bkns?branch=<branch>`, multipart `file`.
 * Returns the raw response (created kn id / status), passed through.
 */
export async function uploadBkn(
  ctx: RequestContext,
  tarBuffer: Buffer,
  opts: BknImportOptions = {},
): Promise<unknown> {
  const url = new URL(`${ctx.baseUrl}${BKNS}`);
  url.searchParams.set("branch", opts.branch ?? "main");
  if (opts.importMode) url.searchParams.set("import_mode", opts.importMode);
  if (opts.strictMode !== undefined) url.searchParams.set("strict_mode", String(opts.strictMode));
  if (opts.bindingPolicy) url.searchParams.set("binding_policy", opts.bindingPolicy);
  if (opts.newDatasets) url.searchParams.set("new_datasets", "true");
  if (opts.catalogId) url.searchParams.set("catalog_id", opts.catalogId);
  if (opts.overwriteChanges) url.searchParams.set("overwrite_changes", "true");
  if (opts.confirmClearDeclarations) {
    url.searchParams.set("confirm_clear_declarations", "true");
  }
  if (opts.expectedDraftRevision !== undefined) {
    url.searchParams.set("expected_draft_revision", String(opts.expectedDraftRevision));
  }
  await ensureCompatible(ctx, url);
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(tarBuffer)], { type: "application/octet-stream" }),
    "bkn.tar",
  );
  // Let fetch set the multipart boundary; only send auth/domain headers.
  const res = await authFetch(ctx, () =>
    tlsFetch(ctx, url, { method: "POST", headers: buildHeaders(ctx), body: form }),
  );
  const text = await res.text();
  if (!res.ok) throw await httpErrorFor(ctx, url, res, text, "POST");
  return text ? parseBigIntJSON(text) : undefined;
}

export interface BknExportOptions extends KnReadOptions {
  /**
   * Specification of the package. Left out, the platform writes 3.0 for a network that only
   * 3.0 can hold, else 2.x; `2.0` and `2.1` drop declarations that need 3.0.
   */
  bknSpec?: "2.0" | "2.1" | "3.0";
}

/**
 * Download a knowledge network as a BKN tar.
 * `GET /api/bkn-backend/v1/bkns/<knId>?branch=<branch>` → raw tar bytes.
 */
export async function downloadBkn(
  ctx: RequestContext,
  knId: string,
  opts: BknExportOptions = {},
): Promise<Buffer> {
  const url = new URL(`${ctx.baseUrl}${BKNS}/${encodeURIComponent(knId)}`);
  for (const [name, value] of Object.entries(versionReadQuery(opts, "main"))) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  if (opts.bknSpec) url.searchParams.set("bkn_spec", opts.bknSpec);
  await ensureCompatible(ctx, url);
  const res = await authFetch(ctx, () =>
    tlsFetch(ctx, url, { method: "GET", headers: buildHeaders(ctx) }),
  );
  if (!res.ok) throw new HttpError(res.status, res.statusText, await res.text());
  return Buffer.from(await res.arrayBuffer());
}

export interface BknResourceListOptions {
  /** Name keyword filter. */
  keyword?: string;
  offset?: number;
  limit?: number;
  /** Sort field (backend default `name`). */
  sort?: string;
  direction?: "asc" | "desc";
}

/**
 * List BKN-backend resources (global, not per-KN).
 * `resource_type` is required and `knowledge_network` is the only value the backend
 * recognizes; without it the backend answers 200 with an empty body.
 */
export function listBknResources(
  ctx: RequestContext,
  opts: BknResourceListOptions = {},
): Promise<unknown> {
  return request(ctx, "/api/bkn-backend/v1/resources", {
    query: {
      resource_type: "knowledge_network",
      keyword: opts.keyword || undefined,
      offset: opts.offset,
      limit: opts.limit ?? DEFAULT_LIST_LIMIT,
      sort: opts.sort || undefined,
      direction: opts.direction || undefined,
    },
  });
}

/** Body of a Cypher query sent straight to bkn-backend. */
export interface CypherQueryBody {
  query: string;
  /** Values for the `$name` parameters; values only, never identifiers. */
  parameters?: Record<string, unknown>;
}

/**
 * Compile and run one read-only Cypher query against a knowledge network.
 * `POST /api/bkn-backend/v1/knowledge-networks/{kn_id}/cypher-queries[?branch=]`.
 *
 * A genuine POST, unlike the reads tunnelled below: no method override. Answers
 * `{columns, entries}`; the generated SQL is never returned.
 */
export function runCypherQuery(
  ctx: RequestContext,
  knId: string,
  body: CypherQueryBody,
  opts: KnReadOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "cypher-queries"), {
    method: "POST",
    body,
    query: versionReadQuery(opts),
    // Entries are raw row values: a BIGINT column past 2^53 must not be rounded.
    responseParser: parseBigIntJSON,
  });
}

/**
 * Query relation-type paths between object types (POST, caller-supplied body).
 * A read tunnelled over POST: without the override header the backend answers
 * `InvalidParameter.OverrideMethod` before it looks at the body. The published
 * spec does not declare that header on this route; the SDK keeps sending it.
 *
 * Body `direction`: `forward | backward | bidirectional`. The spec's enum says
 * `reverse`, but the backend answers 400 InvalidParameter.Direction for it
 * (verified on 14.103.77.23); its description and example say `backward`.
 */
export function relationTypePaths(
  ctx: RequestContext,
  knId: string,
  body: unknown,
  opts: KnReadOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "relation-type-paths"), {
    method: "POST",
    headers: { "X-HTTP-Method-Override": "GET" },
    query: versionReadQuery(opts),
    body,
  });
}

export interface ConceptGroupListOptions extends KnReadOptions {
  namePattern?: string;
  /** Exact tag match. */
  tag?: string;
  /** `update_time` | `name`. */
  sort?: string;
  direction?: "asc" | "desc";
  offset?: number;
  /** -1 = all. Defaults to -1: the backend's own default of 10 truncates silently. */
  limit?: number;
}

export function listConceptGroups(
  ctx: RequestContext,
  knId: string,
  opts: ConceptGroupListOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "concept-groups"), {
    query: {
      ...versionReadQuery(opts),
      name_pattern: opts.namePattern || undefined,
      tag: opts.tag || undefined,
      sort: opts.sort || undefined,
      direction: opts.direction || undefined,
      offset: opts.offset,
      limit: opts.limit ?? -1,
    },
  });
}

export interface ConceptGroupGetOptions extends KnReadOptions {
  /** Calculate and return statistics. */
  includeStatistics?: boolean;
  /** Response view mode; the default view when empty. */
  mode?: string;
}

export function getConceptGroup(
  ctx: RequestContext,
  knId: string,
  cgId: string,
  opts: ConceptGroupGetOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `concept-groups/${encodeURIComponent(cgId)}`), {
    query: {
      ...versionReadQuery(opts),
      include_statistics: opts.includeStatistics ? "true" : undefined,
      mode: opts.mode || undefined,
    },
  });
}
export function createConceptGroup(
  ctx: RequestContext,
  knId: string,
  body: unknown,
  opts: ImportWriteOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "concept-groups"), {
    method: "POST",
    query: writeQuery(opts),
    body,
  });
}
export function updateConceptGroup(
  ctx: RequestContext,
  knId: string,
  cgId: string,
  body: unknown,
  opts: StrictWriteOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `concept-groups/${encodeURIComponent(cgId)}`), {
    method: "PUT",
    query: writeQuery(opts),
    headers: ifMatchHeader(opts),
    body,
  });
}
export function deleteConceptGroup(
  ctx: RequestContext,
  knId: string,
  cgId: string,
  opts: DraftWriteOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `concept-groups/${encodeURIComponent(cgId)}`), {
    method: "DELETE",
    query: draftWriteQuery(opts),
    headers: ifMatchHeader(opts),
  });
}
export function addConceptGroupMembers(
  ctx: RequestContext,
  knId: string,
  cgId: string,
  body: unknown,
  opts: StrictWriteOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `concept-groups/${encodeURIComponent(cgId)}/object-types`), {
    method: "POST",
    query: writeQuery(opts),
    headers: ifMatchHeader(opts),
    body,
  });
}
export function removeConceptGroupMembers(
  ctx: RequestContext,
  knId: string,
  cgId: string,
  otIds: string | string[],
  opts: DraftWriteOptions = {},
): Promise<unknown> {
  return request(
    ctx,
    knPath(knId, `concept-groups/${encodeURIComponent(cgId)}/object-types/${idSegment(otIds)}`),
    {
      method: "DELETE",
      query: draftWriteQuery(opts),
      headers: ifMatchHeader(opts),
    },
  );
}

/**
 * One capability to bind: a skill or a knowledge base by id, a tool box tool
 * by `(box_id, capability_id)`, an MCP Server tool by `(box_id = mcp_id, capability_id =
 * tool name)`. `all_tools` names a box or server and is expanded by the backend at write
 * time into one binding per tool it holds right now.
 */
export interface CapabilityAttachEntry {
  capability_type: "skill" | "function" | "mcp_tool" | "knowledge_base";
  box_id?: string;
  capability_id?: string;
  all_tools?: boolean;
  comment?: string;
}

export interface CapabilityListOptions extends KnReadOptions {
  /** `skill`, `function`, `mcp_tool` or `knowledge_base`. */
  type?: string;
  /** Only stored bindings, without the tools that object and action types refer to. */
  mountedOnly?: boolean;
  /** Narrow function / mcp_tool bindings to one tool box or MCP Server. */
  boxId?: string;
  /** `openapi` or `function`: the kind of tool box behind a function binding. */
  metadataType?: string;
  /** Also backfill description and status — one extra call per skill. */
  withDetail?: boolean;
  limit?: number;
  offset?: number;
  /** `create_time` | `update_time`. */
  sort?: string;
  direction?: "asc" | "desc";
}

/**
 * List what a knowledge network branch has bound, with names backfilled from the
 * execution factory. `GET …/knowledge-networks/{kn_id}/capabilities`.
 */
export function listCapabilities(
  ctx: RequestContext,
  knId: string,
  opts: CapabilityListOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "capabilities"), {
    query: {
      ...versionReadQuery(opts),
      type: opts.type || undefined,
      mounted_only: opts.mountedOnly ? "true" : undefined,
      box_id: opts.boxId || undefined,
      metadata_type: opts.metadataType || undefined,
      with_detail: opts.withDetail ? "true" : undefined,
      limit: opts.limit,
      offset: opts.offset,
      sort: opts.sort || undefined,
      direction: opts.direction || undefined,
    },
  });
}

/**
 * Bind capabilities to a knowledge network branch; repeating a binding is a no-op.
 * `POST …/knowledge-networks/{kn_id}/capabilities` → `{entries, total_count}`.
 */
export function attachCapabilities(
  ctx: RequestContext,
  knId: string,
  capabilities: CapabilityAttachEntry[],
  branch?: string,
): Promise<unknown> {
  return request(ctx, knPath(knId, "capabilities"), {
    method: "POST",
    body: { capabilities },
    query: { branch: branch || undefined },
  });
}

/**
 * Release bindings by id. `DELETE …/knowledge-networks/{kn_id}/capabilities/{ids}`, the
 * ids comma-joined in one path segment.
 */
export function detachCapabilities(
  ctx: RequestContext,
  knId: string,
  bindingIds: string[],
  opts: DraftWriteOptions = {},
): Promise<unknown> {
  return request(
    ctx,
    knPath(knId, `capabilities/${bindingIds.map(encodeURIComponent).join(",")}`),
    { method: "DELETE", query: draftWriteQuery(opts), headers: ifMatchHeader(opts) },
  );
}

export interface ActionScheduleListOptions {
  branch?: string;
  namePattern?: string;
  actionTypeId?: string;
  /** `active` | `inactive`. */
  status?: string;
  /** `create_time` | `update_time` | `next_run_time` | `last_run_time` | `name`. */
  sort?: string;
  direction?: "asc" | "desc";
  offset?: number;
  /** -1 = all. Defaults to -1: the backend's own default of 10 truncates silently. */
  limit?: number;
}

export function listActionSchedules(
  ctx: RequestContext,
  knId: string,
  opts: ActionScheduleListOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "action-schedules"), {
    query: {
      branch: opts.branch || undefined,
      name_pattern: opts.namePattern || undefined,
      action_type_id: opts.actionTypeId || undefined,
      status: opts.status || undefined,
      sort: opts.sort || undefined,
      direction: opts.direction || undefined,
      offset: opts.offset,
      limit: opts.limit ?? -1,
    },
    // `_instance_identities` / `dynamic_params` hold primary-key values that can pass
    // 2^53; rounding them would corrupt the schedule on a read-edit-write round trip.
    responseParser: parseBigIntJSON,
  });
}
export function getActionSchedule(
  ctx: RequestContext,
  knId: string,
  scheduleId: string,
  opts: BranchOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `action-schedules/${encodeURIComponent(scheduleId)}`), {
    query: { branch: opts.branch || undefined },
    responseParser: parseBigIntJSON,
  });
}

export function createActionSchedule(
  ctx: RequestContext,
  knId: string,
  body: unknown,
  opts: BranchOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, "action-schedules"), {
    method: "POST",
    query: { branch: opts.branch || undefined },
    body,
  });
}
export function updateActionSchedule(
  ctx: RequestContext,
  knId: string,
  scheduleId: string,
  body: unknown,
  opts: BranchOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `action-schedules/${encodeURIComponent(scheduleId)}`), {
    method: "PUT",
    query: { branch: opts.branch || undefined },
    body,
  });
}
export function setActionScheduleStatus(
  ctx: RequestContext,
  knId: string,
  scheduleId: string,
  body: unknown,
  opts: BranchOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `action-schedules/${encodeURIComponent(scheduleId)}/status`), {
    method: "PUT",
    query: { branch: opts.branch || undefined },
    body,
  });
}
export function deleteActionSchedules(
  ctx: RequestContext,
  knId: string,
  ids: string | string[],
  opts: BranchOptions = {},
): Promise<unknown> {
  return request(ctx, knPath(knId, `action-schedules/${idSegment(ids)}`), {
    method: "DELETE",
    query: { branch: opts.branch || undefined },
  });
}
