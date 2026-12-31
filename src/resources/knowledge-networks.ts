// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type ActionScheduleListOptions,
  type BknExportOptions,
  type BknImportOptions,
  type BknResourceListOptions,
  type BranchOptions,
  type CapabilityAttachEntry,
  type CapabilityListOptions,
  type ConceptGroupGetOptions,
  type ConceptGroupListOptions,
  type DraftWriteOptions,
  type ImportWriteOptions,
  type StrictWriteOptions,
  addConceptGroupMembers,
  attachCapabilities,
  createActionSchedule,
  createConceptGroup,
  deleteActionSchedules,
  deleteConceptGroup,
  detachCapabilities,
  downloadBkn,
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
} from "../api/bkn-backend.js";
import { knBusinessRules } from "../api/business-rules.js";
import { knBusinessTerms } from "../api/business-terms.js";
import { platformEdition } from "../api/edition.js";
import { knDrafting } from "../api/kn-drafting.js";
import { knEvents, knVersions } from "../api/kn-lifecycle.js";
import {
  type ActionResultListOptions,
  type OverviewGraphOptions,
  actionTypeDigest,
  checkNetwork,
  dataResourceUsages,
  diffNetworks,
  diffObjectData,
  knObjectTypeData,
  knProxyAccounts,
  knRiskTypes,
  knValueTypes,
  listActionResults,
  networkNames,
  overviewGraph,
  retryActionIndexSync,
  runActionSchedule,
  searchDefinitions,
  subgraphOfObjects,
  trialAction,
  validateDefinitions,
} from "../api/kn-modelling.js";

/** Knowledge-network resource surface (the exported SDK API). */
import {
  type ActionLogGetOptions,
  type ActionLogListOptions,
  type ActionTypeQueryOptions,
  type CreateKnOptions,
  type DeleteSchemaItemOptions,
  type GetKnOptions,
  type KnReadOptions,
  type ListActionTypesOptions,
  type ListKnOptions,
  type ListObjectTypesOptions,
  type ListRelationTypesOptions,
  type ObjectQueryOptions,
  type SearchInstanceOptions,
  type SubgraphQueryOptions,
  type UpdateSchemaItemOptions,
  cancelActionLog,
  createKnowledgeNetwork,
  createSchemaItem,
  deleteKnowledgeNetwork,
  deleteSchemaItem,
  executeActionType,
  getActionExecution,
  getActionLog,
  getKnowledgeNetwork,
  getSchemaItem,
  knDraft,
  listActionLogs,
  listActionTypes,
  listKnowledgeNetworks,
  listObjectTypes,
  listRelationTypes,
  queryActionType,
  queryObjectTypeInstances,
  querySubgraph,
  searchInstance,
  updateKnowledgeNetwork,
  updateSchemaItem,
} from "../api/knowledge-networks.js";
import {
  type ObjectMetricDraftInput,
  getObjectMetricAuthoringSchema,
  getObjectMetricExample,
} from "../api/object-metric-authoring.js";
import {
  type ListObjectMetricsOptions,
  type ObjectMetricDrillThroughRequest,
  type ObjectMetricOptions,
  type ObjectMetricQuery,
  type ObjectMetricReadOptions,
  type ObjectMetricTrial,
  type ObjectMetricUpdateOptions,
  type ObjectMetricVersionOptions,
  type ObjectMetricWriteOptions,
  checkObjectMetricDeletion,
  createNextObjectMetricDraftVersion,
  createObjectMetricDraft,
  deleteObjectMetricDraft,
  deprecateObjectMetric,
  drillThroughObjectMetric,
  drillThroughObjectMetricTrial,
  getObjectMetric,
  getObjectMetricCapabilities,
  listObjectMetricVersions,
  listObjectMetrics,
  previewObjectMetric,
  publishObjectMetric,
  queryObjectMetric,
  trialObjectMetric,
  updateObjectMetricDraft,
  validateObjectMetric,
  validateSavedObjectMetric,
} from "../api/object-metrics.js";
import type { RequestContext } from "../types.js";
import { describeEditionBoundContent, scanEditionBoundContent } from "../utils/bkn-edition-scan.js";
import { validateBknDirectory } from "../utils/bkn-validate.js";
import { isDryRun } from "../utils/dry-run.js";
import { HttpError, InputError } from "../utils/errors.js";
import { lostIndexWarnings, snapshotObjectTypes } from "../utils/push-integrity.js";
import { type ReplaceChanges, replaceChanges } from "../utils/push-replace.js";
import { extractTarToDirectory, packDirectoryToTar } from "../utils/tar.js";
import { type CreateFromCatalogOptions, createFromCatalog } from "./bkn-create.js";
import { type MigrateKnowledgeNetworkOptions, migrateKnowledgeNetwork } from "./bkn-migration.js";

/** The parameters of an API function after its request context. */
type Tail<F> = F extends (ctx: RequestContext, ...args: infer A) => unknown ? A : never;

/** Concurrent per-id detail reads when hydrating object-type summaries. */
const DETAIL_CONCURRENCY = 6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A schema read that answered but cannot back the integrity comparison. */
class IntegrityReadError extends Error {}

/**
 * List every object type with its `data_properties`. The list endpoint returns
 * summaries without them (and `snapshotObjectTypes` would read that as "no
 * properties"), so a summary is replaced by its per-id detail read. An entry
 * that already carries `data_properties` is kept as is.
 */
async function listObjectTypesWithDetails(
  ctx: RequestContext,
  knId: string,
  branch: string,
): Promise<unknown> {
  const listing = await listObjectTypes(ctx, knId, { branch });
  if (!isRecord(listing) || !Array.isArray(listing.entries)) return listing;
  const entries: unknown[] = [...listing.entries];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < entries.length; i = next++) {
      const entry = entries[i];
      if (!isRecord(entry) || Array.isArray(entry.data_properties)) continue;
      const id = entry.id;
      if (typeof id !== "string" || !id) continue; // snapshotObjectTypes rejects it
      let payload: unknown;
      try {
        payload = await getSchemaItem(ctx, knId, "object-types", id, { branch });
      } catch (error) {
        // Deleted between the listing and this read: nothing of it to compare.
        if (error instanceof HttpError && error.status === 404 && !error.gateway) {
          entries[i] = undefined;
          continue;
        }
        throw error;
      }
      const candidates =
        isRecord(payload) && Array.isArray(payload.entries) ? payload.entries : [payload];
      const detail = candidates.find((c) => isRecord(c) && c.id === id);
      if (!isRecord(detail)) {
        throw new IntegrityReadError(`object-type '${id}' detail is missing`);
      }
      // The backend omits an empty data_properties (`omitempty`), which the
      // snapshot reads as none; the detail read is authoritative either way.
      entries[i] = detail;
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DETAIL_CONCURRENCY, entries.length) }, () => worker()),
  );
  return { ...listing, entries: entries.filter((e) => e !== undefined) };
}

export function kn(ctx: RequestContext) {
  return {
    draft: (knId: string) => knDraft(ctx, knId),
    versions: (knId: string) => knVersions(ctx, knId),
    events: (knId: string) => knEvents(ctx, knId),
    businessRules: (knId: string) => knBusinessRules(ctx, knId),
    businessTerms: (knId: string) => knBusinessTerms(ctx, knId),
    valueTypes: (knId: string) => knValueTypes(ctx, knId),
    riskTypes: (knId: string) => knRiskTypes(ctx, knId),
    objectTypeData: (knId: string, objectTypeId: string) =>
      knObjectTypeData(ctx, knId, objectTypeId),
    /** The object types and relation types that use a data resource, to read before deleting it. */
    dataResourceUsages: (resourceId: string) => dataResourceUsages(ctx, resourceId),
    proxyAccounts: () => knProxyAccounts(ctx),
    drafting: (knId: string) => knDrafting(ctx, knId),
    /** Search object, relation, action or risk types by condition. */
    searchDefinitions: (...args: Tail<typeof searchDefinitions>) => searchDefinitions(ctx, ...args),
    /** Check definitions on the platform without saving them. */
    validateDefinitions: (...args: Tail<typeof validateDefinitions>) =>
      validateDefinitions(ctx, ...args),
    check: (knId: string, opts?: KnReadOptions) => checkNetwork(ctx, knId, opts),
    diff: (...args: Tail<typeof diffNetworks>) => diffNetworks(ctx, ...args),
    diffObjectData: (...args: Tail<typeof diffObjectData>) => diffObjectData(ctx, ...args),
    names: (ids: string[]) => networkNames(ctx, ids),
    overviewGraph: (knId: string, opts?: OverviewGraphOptions) => overviewGraph(ctx, knId, opts),
    list: (opts?: ListKnOptions) => listKnowledgeNetworks(ctx, opts),
    get: (knId: string, opts?: GetKnOptions) => getKnowledgeNetwork(ctx, knId, opts),
    search: (knId: string, query: string, opts?: SearchInstanceOptions) =>
      searchInstance(ctx, knId, query, opts),
    create: (opts: CreateKnOptions) => createKnowledgeNetwork(ctx, opts),
    update: (knId: string, body: unknown, opts?: ImportWriteOptions) =>
      updateKnowledgeNetwork(ctx, knId, body, opts),
    delete: (knId: string, opts?: BranchOptions) => deleteKnowledgeNetwork(ctx, knId, opts),
    subgraph: (knId: string, body: unknown, opts?: SubgraphQueryOptions) =>
      querySubgraph(ctx, knId, body, opts),
    subgraphOfObjects: (...args: Tail<typeof subgraphOfObjects>) => subgraphOfObjects(ctx, ...args),
    actionLogs: (knId: string, opts?: ActionLogListOptions) => listActionLogs(ctx, knId, opts),
    actionLog: (knId: string, logId: string, opts?: ActionLogGetOptions) =>
      getActionLog(ctx, knId, logId, opts),
    actionLogResults: (knId: string, logId: string, opts?: ActionResultListOptions) =>
      listActionResults(ctx, knId, logId, opts),
    cancelActionLog: (knId: string, logId: string, opts?: { reason?: string }) =>
      cancelActionLog(ctx, knId, logId, opts),
    actionExecution: (knId: string, executionId: string) =>
      getActionExecution(ctx, knId, executionId),
    actionExecutionRetryIndexSync: (knId: string, executionId: string) =>
      retryActionIndexSync(ctx, knId, executionId),
    objectMetricList: (knId: string, opts?: ListObjectMetricsOptions) =>
      listObjectMetrics(ctx, knId, opts),
    objectMetricCapabilities: () => getObjectMetricCapabilities(ctx),
    objectMetricSchema: getObjectMetricAuthoringSchema,
    objectMetricExample: getObjectMetricExample,
    objectMetricGet: (
      knId: string,
      metricId: string,
      opts?: ObjectMetricReadOptions & { version?: number },
    ) => getObjectMetric(ctx, knId, metricId, opts),
    objectMetricCreate: (
      knId: string,
      definition: ObjectMetricDraftInput,
      opts?: ObjectMetricOptions,
    ) => createObjectMetricDraft(ctx, knId, definition, opts),
    objectMetricUpdate: (
      knId: string,
      metricId: string,
      definition: ObjectMetricDraftInput,
      opts: ObjectMetricUpdateOptions,
    ) => updateObjectMetricDraft(ctx, knId, metricId, definition, opts),
    objectMetricDeleteDraft: (knId: string, metricId: string, opts: ObjectMetricWriteOptions) =>
      deleteObjectMetricDraft(ctx, knId, metricId, opts),
    objectMetricValidate: (knId: string, definition: unknown, opts?: ObjectMetricOptions) =>
      validateObjectMetric(ctx, knId, definition, opts),
    objectMetricPreview: (knId: string, definition: unknown, opts?: ObjectMetricOptions) =>
      previewObjectMetric(ctx, knId, definition, opts),
    objectMetricTrial: (knId: string, trial: ObjectMetricTrial, opts?: ObjectMetricOptions) =>
      trialObjectMetric(ctx, knId, trial, opts),
    objectMetricQuery: (
      knId: string,
      metricId: string,
      query: ObjectMetricQuery,
      opts: ObjectMetricVersionOptions,
    ) => queryObjectMetric(ctx, knId, metricId, query, opts),
    objectMetricDrillThrough: (
      knId: string,
      metricId: string,
      request: ObjectMetricDrillThroughRequest,
      opts: ObjectMetricVersionOptions,
    ) => drillThroughObjectMetric(ctx, knId, metricId, request, opts),
    objectMetricTrialDrillThrough: (
      knId: string,
      request: ObjectMetricDrillThroughRequest & { definition: unknown },
      opts?: ObjectMetricOptions,
    ) => drillThroughObjectMetricTrial(ctx, knId, request, opts),
    objectMetricVersions: (knId: string, metricId: string, opts?: ObjectMetricReadOptions) =>
      listObjectMetricVersions(ctx, knId, metricId, opts),
    objectMetricNextDraft: (knId: string, metricId: string, opts?: ObjectMetricOptions) =>
      createNextObjectMetricDraftVersion(ctx, knId, metricId, opts),
    objectMetricDeletionCheck: (
      knId: string,
      metricId: string,
      opts: ObjectMetricVersionOptions & ObjectMetricReadOptions,
    ) => checkObjectMetricDeletion(ctx, knId, metricId, opts),
    objectMetricValidateSaved: (knId: string, metricId: string, opts: ObjectMetricVersionOptions) =>
      validateSavedObjectMetric(ctx, knId, metricId, opts),
    objectMetricPublish: (knId: string, metricId: string, opts: ObjectMetricVersionOptions) =>
      publishObjectMetric(ctx, knId, metricId, opts),
    objectMetricDeprecate: (knId: string, metricId: string, opts: ObjectMetricVersionOptions) =>
      deprecateObjectMetric(ctx, knId, metricId, opts),
    objectTypes: (knId: string, opts?: ListObjectTypesOptions) => listObjectTypes(ctx, knId, opts),
    objectTypeQuery: (knId: string, otId: string, body: unknown, opts?: ObjectQueryOptions) =>
      queryObjectTypeInstances(ctx, knId, otId, body, opts),
    objectTypeGet: (knId: string, id: string | string[], opts?: KnReadOptions) =>
      getSchemaItem(ctx, knId, "object-types", id, opts),
    objectTypeCreate: (knId: string, body: unknown, opts?: ImportWriteOptions) =>
      createSchemaItem(ctx, knId, "object-types", body, opts),
    objectTypeUpdate: (knId: string, id: string, body: unknown, opts?: UpdateSchemaItemOptions) =>
      updateSchemaItem(ctx, knId, "object-types", id, body, opts),
    objectTypeDelete: (knId: string, id: string | string[], opts?: DeleteSchemaItemOptions) =>
      deleteSchemaItem(ctx, knId, "object-types", id, opts),
    relationTypes: (knId: string, opts?: ListRelationTypesOptions) =>
      listRelationTypes(ctx, knId, opts),
    relationTypeGet: (knId: string, id: string | string[], opts?: KnReadOptions) =>
      getSchemaItem(ctx, knId, "relation-types", id, opts),
    relationTypeCreate: (knId: string, body: unknown, opts?: ImportWriteOptions) =>
      createSchemaItem(ctx, knId, "relation-types", body, opts),
    relationTypeUpdate: (knId: string, id: string, body: unknown, opts?: UpdateSchemaItemOptions) =>
      updateSchemaItem(ctx, knId, "relation-types", id, body, opts),
    relationTypeDelete: (knId: string, id: string | string[], opts?: DeleteSchemaItemOptions) =>
      deleteSchemaItem(ctx, knId, "relation-types", id, opts),
    actionTypes: (knId: string, opts?: ListActionTypesOptions) => listActionTypes(ctx, knId, opts),
    actionTypeQuery: (knId: string, atId: string, body: unknown, opts?: ActionTypeQueryOptions) =>
      queryActionType(ctx, knId, atId, body, opts),
    actionTypeExecute: (knId: string, atId: string, body: unknown, opts?: KnReadOptions) =>
      executeActionType(ctx, knId, atId, body, opts),
    actionTypeGet: (knId: string, id: string | string[], opts?: KnReadOptions) =>
      getSchemaItem(ctx, knId, "action-types", id, opts),
    actionTypeCreate: (knId: string, body: unknown, opts?: ImportWriteOptions) =>
      createSchemaItem(ctx, knId, "action-types", body, opts),
    actionTypeUpdate: (knId: string, id: string, body: unknown, opts?: UpdateSchemaItemOptions) =>
      updateSchemaItem(ctx, knId, "action-types", id, body, opts),
    actionTypeDelete: (knId: string, id: string | string[], opts?: DeleteSchemaItemOptions) =>
      deleteSchemaItem(ctx, knId, "action-types", id, opts),
    actionTypeDigest: (knId: string, atId: string) => actionTypeDigest(ctx, knId, atId),
    /** Which objects a definition, saved or not, would hit now; nothing runs. */
    actionTrial: (knId: string, definition: unknown, opts?: KnReadOptions) =>
      trialAction(ctx, knId, definition, opts),
    conceptGroups: (knId: string, opts?: ConceptGroupListOptions) =>
      listConceptGroups(ctx, knId, opts),
    conceptGroup: (knId: string, cgId: string, opts?: ConceptGroupGetOptions) =>
      getConceptGroup(ctx, knId, cgId, opts),
    conceptGroupCreate: (knId: string, body: unknown, opts?: ImportWriteOptions) =>
      createConceptGroup(ctx, knId, body, opts),
    conceptGroupUpdate: (knId: string, cgId: string, body: unknown, opts?: StrictWriteOptions) =>
      updateConceptGroup(ctx, knId, cgId, body, opts),
    conceptGroupDelete: (knId: string, cgId: string, opts?: DraftWriteOptions) =>
      deleteConceptGroup(ctx, knId, cgId, opts),
    conceptGroupAddMembers: (
      knId: string,
      cgId: string,
      body: unknown,
      opts?: StrictWriteOptions,
    ) => addConceptGroupMembers(ctx, knId, cgId, body, opts),
    conceptGroupRemoveMembers: (
      knId: string,
      cgId: string,
      otIds: string | string[],
      opts?: DraftWriteOptions,
    ) => removeConceptGroupMembers(ctx, knId, cgId, otIds, opts),
    actionSchedules: (knId: string, opts?: ActionScheduleListOptions) =>
      listActionSchedules(ctx, knId, opts),
    actionSchedule: (knId: string, scheduleId: string, opts?: BranchOptions) =>
      getActionSchedule(ctx, knId, scheduleId, opts),
    actionScheduleCreate: (knId: string, body: unknown, opts?: BranchOptions) =>
      createActionSchedule(ctx, knId, body, opts),
    actionScheduleUpdate: (knId: string, scheduleId: string, body: unknown, opts?: BranchOptions) =>
      updateActionSchedule(ctx, knId, scheduleId, body, opts),
    actionScheduleSetStatus: (
      knId: string,
      scheduleId: string,
      body: unknown,
      opts?: BranchOptions,
    ) => setActionScheduleStatus(ctx, knId, scheduleId, body, opts),
    actionScheduleDelete: (knId: string, ids: string | string[], opts?: BranchOptions) =>
      deleteActionSchedules(ctx, knId, ids, opts),
    actionScheduleRun: (knId: string, scheduleId: string, opts?: BranchOptions) =>
      runActionSchedule(ctx, knId, scheduleId, opts),
    relationTypePaths: (knId: string, body: unknown, opts?: KnReadOptions) =>
      relationTypePaths(ctx, knId, body, opts),
    capabilityList: (knId: string, opts?: CapabilityListOptions) =>
      listCapabilities(ctx, knId, opts),
    capabilityAttach: (
      knId: string,
      entries: CapabilityAttachEntry[],
      opts?: { branch?: string },
    ) => attachCapabilities(ctx, knId, entries, opts?.branch),
    capabilityDetach: (knId: string, bindingIds: string[], opts?: DraftWriteOptions) =>
      detachCapabilities(ctx, knId, bindingIds, opts),
    // Straight to the compiler, outside any Trace session; `context.runCypher` is the
    // same query recorded as part of a conversation.
    cypher: (
      knId: string,
      query: string,
      opts?: KnReadOptions & { parameters?: Record<string, unknown> },
    ) => runCypherQuery(ctx, knId, { query, parameters: opts?.parameters }, opts),
    bknResources: (opts?: BknResourceListOptions) => listBknResources(ctx, opts),
    createFromCatalog: (opts: CreateFromCatalogOptions) => createFromCatalog(ctx, opts),
    migrate: (definition: unknown, opts: MigrateKnowledgeNetworkOptions) =>
      migrateKnowledgeNetwork(ctx, definition, opts),
    /** Pack a local BKN directory and upload it as a knowledge network. */
    push: async (
      dir: string,
      opts?: BknImportOptions & {
        /** Read before/after object-type bindings and index operators. */
        verifyIntegrity?: boolean;
        /**
         * Called for each verified loss, an unreadable post-push check, or a
         * pre-push read refused with 401/403 (the upload still proceeds).
         */
        onIntegrityWarning?: (warning: string) => void;
        /**
         * Called once, before upload, when the directory holds action types,
         * event classes or object metrics and the platform reads as Community,
         * which refuses them. The upload still proceeds. No request is made
         * under `--dry-run` or when the directory holds none of them.
         */
        onEditionWarning?: (warning: string) => void;
        /**
         * With `importMode: "replace"`, called before the upload with what the
         * package takes away from the network; throw to stop the push. Not
         * called for a new network, nor under `--dry-run`.
         */
        onReplace?: (changes: ReplaceChanges) => void;
      },
    ) => {
      const validation = validateBknDirectory(dir);
      if (!validation.valid) {
        throw new InputError(`BKN validation failed:\n${validation.errors.join("\n")}`);
      }
      if (opts?.onEditionWarning && !isDryRun()) {
        const content = scanEditionBoundContent(dir);
        const what = describeEditionBoundContent(content);
        if (what && (await platformEdition(ctx)) === "community") {
          opts.onEditionWarning(
            `this directory holds ${what}, which need the Professional edition; this platform is Community and will refuse them (action types and event classes with HTTP 403, object metrics with HTTP 501). The upload still runs.`,
          );
        }
      }
      const branch = opts?.branch ?? "main";
      const importOptions: BknImportOptions = {
        branch,
        importMode: opts?.importMode,
        strictMode: opts?.strictMode,
        bindingPolicy: opts?.bindingPolicy,
        newDatasets: opts?.newDatasets,
        catalogId: opts?.catalogId,
        overwriteChanges: opts?.overwriteChanges,
        confirmClearDeclarations: opts?.confirmClearDeclarations,
        expectedDraftRevision: opts?.expectedDraftRevision,
      };
      if (opts?.importMode === "replace" && opts.onReplace && !isDryRun()) {
        const changes = await readReplaceChanges(ctx, validation.networkId, dir, importOptions);
        if (changes) opts.onReplace(changes);
      }
      // The request preview must reach the upload itself, without a read first.
      const verify =
        !isDryRun() && (opts?.verifyIntegrity || opts?.onIntegrityWarning !== undefined);
      let before: ReturnType<typeof snapshotObjectTypes> | undefined;
      let warnings: string[] = [];
      if (verify) {
        try {
          before = snapshotObjectTypes(
            await listObjectTypesWithDetails(ctx, validation.networkId, branch),
          );
        } catch (error) {
          if (error instanceof IntegrityReadError) {
            // Not a gate either: the platform answered, just not usably.
            warnings = [
              `integrity not verified: cannot read object types on branch '${branch}' before push (${error.message})`,
            ];
          } else if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
            // The caller may be allowed to import without reading the schema.
            // The check is a safeguard, not a gate: say it was skipped and upload.
            warnings = [
              `integrity not verified: cannot read object types on branch '${branch}' before push (${error.message.trim()})`,
            ];
          } else if (!(error instanceof HttpError && error.status === 404 && !error.gateway)) {
            // 404 is a new network (nothing to lose); anything else is unreadable.
            throw error;
          }
        }
      }
      for (const warning of warnings) opts?.onIntegrityWarning?.(warning);
      const result = await uploadBkn(ctx, packDirectoryToTar(dir), importOptions);
      const found: string[] = [];
      // A platform that does not know the parameter ignores it and answers without the list.
      if (
        opts?.newDatasets &&
        !isDryRun() &&
        !Array.isArray((result as { datasets?: unknown } | null | undefined)?.datasets)
      ) {
        found.push(
          "this platform cannot create Datasets on push, so object types without a Data Source have no data. Upgrade the platform, or create the Datasets and bind the object types to them.",
        );
      }
      if (before) {
        try {
          found.push(
            ...lostIndexWarnings(
              before,
              snapshotObjectTypes(
                await listObjectTypesWithDetails(ctx, validation.networkId, branch),
              ),
              { bindingPolicy: opts?.bindingPolicy, importMode: opts?.importMode },
            ),
          );
        } catch {
          found.push(
            `Could not verify object-type bindings/index operators on branch '${branch}' after push; inspect them before relying on search.`,
          );
        }
      }
      for (const warning of found) opts?.onIntegrityWarning?.(warning);
      return withIntegrityWarnings(result, [...warnings, ...found]);
    },
    /** Download a knowledge network and extract it into a local directory. */
    pull: async (knId: string, dir: string, opts?: BknExportOptions) => {
      const tar = await downloadBkn(ctx, knId, opts);
      mkdirSync(resolve(dir), { recursive: true });
      extractTarToDirectory(tar, dir);
      return { knId, dir: resolve(dir), bytes: tar.length };
    },
  };
}

/** What a replace takes away from the network on the platform; undefined when there is none yet. */
async function readReplaceChanges(
  ctx: RequestContext,
  knId: string,
  dir: string,
  opts: BknImportOptions,
): Promise<ReplaceChanges | undefined> {
  let tar: Buffer;
  try {
    tar = await downloadBkn(ctx, knId, { branch: opts.branch });
  } catch (error) {
    // Only the service's own 404 means a new network; a proxy's 404 page is not JSON.
    if (error instanceof HttpError && error.status === 404 && /^\s*\{/.test(error.body)) {
      return undefined;
    }
    throw error;
  }
  const platformDir = mkdtempSync(join(tmpdir(), "bkn-replace-"));
  try {
    extractTarToDirectory(tar, platformDir);
    return replaceChanges(platformDir, dir, { bindingPolicy: opts.bindingPolicy });
  } finally {
    rmSync(platformDir, { recursive: true, force: true });
  }
}

/** Attach integrity warnings to a push result; an empty list leaves it untouched. */
function withIntegrityWarnings(result: unknown, warnings: string[]): unknown {
  if (warnings.length === 0) return result;
  return result && typeof result === "object" && !Array.isArray(result)
    ? { ...result, integrity_warnings: warnings }
    : { result, integrity_warnings: warnings };
}
