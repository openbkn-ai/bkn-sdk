// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn bkn <definition> …` — what a network is made of, one command group per kind. */
import type { Command } from "commander";
import type { DeletedDataset, ObjectTypeDeletionImpact } from "../api/kn-modelling.js";
import { isDryRun } from "../utils/dry-run.js";
import { InputError } from "../utils/errors.js";
import {
  type Flag,
  allUnlessLimited,
  bodyFlags,
  branch,
  choice,
  deleteFlags,
  flag,
  importFlags,
  importMode,
  leaf,
  listFlags,
  pageFlags,
  readFlags,
  sorted,
  strictFlags,
  updateFlags,
  verdict,
  writeModes,
} from "./_leaf.js";
import { csv, oneOf, readBody } from "./_shared.js";

const DOCS = "docs: https://openbkn-ai.github.io/bkn-foundry/";
const MODEL = `(bkn-backend) — ${DOCS}`;
const QUERY = `(ontology-query) — ${DOCS}`;
const entriesFlags = bodyFlags(`body JSON {entries:[…]}; a bare array is wrapped ${MODEL}`);
const replaceFlags = bodyFlags(
  `body JSON, a full replacement: read it first with \`get\` ${MODEL}`,
);
const searchFlags = bodyFlags(
  `{"condition":…, "concept_groups":[…], "sort":[…], "limit":n, "cursor":"…"} ${MODEL}`,
);
const yes = flag("-y, --yes", "skip confirmation");

const SYSTEM_PROPERTIES = ["_instance_id", "_instance_identity", "_display"] as const;
/** The flags of a read of instances. */
export const instanceFlags: Flag[] = [
  ...readFlags,
  flag(
    "--exclude-system-properties <list>",
    "drop system fields: _instance_id,_instance_identity,_display",
    (value) =>
      csv(value)?.map((name) => oneOf("--exclude-system-properties", SYSTEM_PROPERTIES)(name)),
  ),
];
export const localIndexFlag = flag(
  "--ignore-local-index",
  "bypass the table resource local index and query its source",
);
export const logicParamsFlag = flag(
  "--include-logic-params",
  "include the computation parameters of logic properties",
);

const OPERATION_KINDS = ["object", "relation", "tool", "event"];
const SCHEMA_KINDS = [
  {
    name: "object-type",
    sdk: "objectType",
    about: "Object types — define, check, search, and read their instances",
    filters: [
      flag("--kind <kind>", "include event classes only", oneOf("--kind", ["event"])),
      flag("--exclude-kind <kind>", "exclude event classes", oneOf("--exclude-kind", ["event"])),
    ],
  },
  {
    name: "relation-type",
    sdk: "relationType",
    about: "Relation types — define, check, search",
    filters: [
      flag("--source-object-type-id <id>", "only from this object type"),
      flag("--target-object-type-id <id>", "only to this object type"),
      flag("--bound-object-type-id <ids>", "only with one of these object types on either end"),
    ],
  },
  {
    name: "action-type",
    sdk: "actionType",
    about: "Action types — define, check, try, execute (Professional)",
    filters: [
      choice("--operation-kind", OPERATION_KINDS),
      flag("--event-class <id>", "filter recognition actions by event class"),
      choice("--exclude-operation-kind", OPERATION_KINDS, "leave out"),
      choice("--relation-operation", ["create", "delete"]),
      choice("--action-type", ["add", "modify", "delete"]),
      flag("--object-type-id <id>", "only actions bound to this object type"),
    ],
  },
] as const;

/** Every kind of definition is written alike; the answer of an update or a delete is empty. */
export function addDefinitionCommands(bkn: Command): void {
  for (const { name, sdk, about, filters } of SCHEMA_KINDS) {
    const group = bkn.command(name).description(about);
    const route = `${name}s` as const;
    leaf(
      group,
      "READ",
      "list <kn-id>",
      `List ${name}s`,
      [...listFlags, ...filters],
      (kn, o, knId) => kn[`${sdk}s`](knId, o),
    );
    // The route takes a list of ids, so a single get answers an envelope.
    leaf(
      group,
      "READ",
      "get <kn-id> <id>",
      `Get ${name} → {entries}; several ids are comma-joined`,
      readFlags,
      (kn, o, knId, id) => kn[`${sdk}Get`](knId, id, o),
    );
    leaf(
      group,
      "READ",
      "search <kn-id>",
      `Search ${name} definitions by condition; match and knn use the concept index`,
      [...searchFlags, ...readFlags],
      (kn, o, knId) => kn.searchDefinitions(knId, route, readBody(o), o),
    );
    leaf(
      group,
      "RUN",
      "validate <kn-id>",
      `Check ${name}s on the platform without saving; exits 1 when invalid`,
      [...entriesFlags, branch, ...importFlags],
      (kn, o, knId) => verdict(kn.validateDefinitions(knId, route, readBody(o), writeModes(o))),
    );
    leaf(
      group,
      "WRITE",
      "create <kn-id>",
      `Create ${name}s (--body / --body-file) → body is {entries:[…]}`,
      [...entriesFlags, branch, ...importFlags],
      (kn, o, knId) => kn[`${sdk}Create`](knId, readBody(o), writeModes(o)),
    );
    leaf(
      group,
      "WRITE",
      "update <kn-id> <id>",
      `Update ${name} (--body / --body-file)`,
      [...replaceFlags, ...updateFlags, ...strictFlags],
      (kn, o, knId, id) => kn[`${sdk}Update`](knId, id, readBody(o), writeModes(o)),
    );
    leaf(
      group,
      "WRITE",
      "delete <kn-id> <id>",
      `Delete ${name}; several ids are comma-joined`,
      [
        yes,
        ...deleteFlags,
        ...(name === "object-type"
          ? [
              flag("--force", "delete even when a relation or action type binds it (force_delete)"),
              flag(
                "--delete-dataset",
                "also delete its Dataset with all rows; without --yes only shows them",
              ),
            ]
          : []),
      ],
      async (kn, o, knId, id) => {
        if (o.deleteDataset && (csv(id)?.length ?? 0) > 1) {
          throw new InputError("--delete-dataset takes one object type at a time.");
        }
        if (o.deleteDataset && !o.yes && !isDryRun()) {
          await refuseUnconfirmed(kn.objectTypeData(knId, id).deletionImpact({ branch: o.branch }));
        }
        const answer = await kn[`${sdk}Delete`](knId, id, {
          ...writeModes(o),
          forceDelete: o.force,
          deleteDataset: o.deleteDataset,
        });
        if (o.deleteDataset) warnKeptDataset(answer);
        return answer;
      },
    );
    if (name === "object-type") addObjectTypeCommands(group);
    if (name === "action-type") addActionTypeCommands(group);
  }
  addValueAndRiskTypes(bkn);
  addConceptGroups(bkn);
  addActionSchedules(bkn);
  addProxyAccounts(bkn);
}

/** Say what would be lost and stop: the rows of a Dataset cannot be restored. */
async function refuseUnconfirmed(impact: Promise<ObjectTypeDeletionImpact>): Promise<never> {
  const { dataset, relation_types, action_types } = await impact;
  if (!dataset) {
    throw new InputError(
      "Nothing was deleted: no Dataset is bound to this object type, or none you may see. Drop --delete-dataset.",
    );
  }
  const rows = dataset.row_count === undefined ? "rows not counted" : `${dataset.row_count} rows`;
  const say = (line: string) => process.stderr.write(`delete: ${line}\n`);
  say(`Dataset "${dataset.name}" (${dataset.id}), ${rows}`);
  for (const use of dataset.usages.entries) {
    say(`used by ${use.kind} "${use.name}" in "${use.kn_name}" (${use.branch})`);
  }
  if (dataset.usages.has_hidden) say("used by others that you may not see");
  for (const user of [...relation_types, ...action_types]) {
    say(`named by "${user.name}" (${user.id})${user.blocks_deletion ? ", which blocks it" : ""}`);
  }
  throw new InputError(
    dataset.deletable
      ? "Nothing was deleted. The rows cannot be restored: add --yes once the user agrees, or drop --delete-dataset to keep them."
      : `Nothing was deleted. This Dataset cannot be deleted together (${dataset.kept_reason}): drop --delete-dataset to keep it.`,
  );
}

/** The object type is gone either way, so an answer that reads as done must not hide the rest. */
function warnKeptDataset(answer: unknown): void {
  const dataset = (answer as { dataset?: DeletedDataset } | undefined)?.dataset;
  if (dataset?.deleted) return;
  process.exitCode = 1;
  process.stderr.write(
    `warning: the object type is deleted, its Dataset is not: ${
      dataset ? `${dataset.id}, ${dataset.kept_reason}` : "this platform does not support it yet"
    }.\n`,
  );
}

function addObjectTypeCommands(group: Command): void {
  const sampleFlags = [
    ...readFlags,
    ...pageFlags(100),
    flag("--need-total", "also return total_count"),
  ];
  leaf(
    group,
    "READ",
    "query <kn-id> <ot-id>",
    "Query instances of an object type (--body / --body-file JSON)",
    [
      ...bodyFlags(`query JSON ${QUERY}`),
      ...instanceFlags,
      flag("--include-type-info", "include the object type definition"),
      logicParamsFlag,
      localIndexFlag,
    ],
    (kn, o, knId, otId) => kn.objectTypeQuery(knId, otId, readBody(o), o),
  ).addHelpText(
    "after",
    `
Object queries default to "paging_mode": "single" and return one page.
Use "paging_mode": "cursor" on the first request and every continuation.
Keep the query unchanged and set "cursor" to the previous paging.next_cursor.
Restart from the first page if pagination began with the old implicit mode.

  openbkn bkn object-type query <kn-id> <ot-id> --body '{"limit": 20}'
  openbkn bkn object-type query <kn-id> <ot-id> --body '{"limit": 20, "paging_mode": "cursor"}'
  openbkn bkn object-type query <kn-id> <ot-id> --body '{"limit": 20, "paging_mode": "cursor", "cursor": "<next_cursor>"}'`,
  );
  leaf(
    group,
    "READ",
    "properties <kn-id> <ot-id>",
    "Read data and logic property values of the instances named in the body",
    [
      ...bodyFlags(
        `{"_instance_identities":[{"<key>":…}], "properties":["…"], "dynamic_params":{…}} ${QUERY}`,
      ),
      ...instanceFlags,
      flag("--include-type-info", "include the object type definition"),
      localIndexFlag,
    ],
    (kn, o, knId, otId) => kn.objectTypeData(knId, otId).propertyValues(readBody(o) as never, o),
  );
  leaf(
    group,
    "READ",
    "mapping-schema <kn-id> <ot-id>",
    "Read the fields of the bound resource, to map properties to",
    readFlags,
    (kn, o, knId, otId) => kn.objectTypeData(knId, otId).mappingSchema(o),
  );
  leaf(
    group,
    "READ",
    "deletion-impact <kn-id> <ot-id>",
    "Show what a deletion affects: relation and action types, the Dataset and its rows",
    [branch, choice("--kn-version", ["draft"], "judge the draft by name")],
    (kn, o, knId, otId) => kn.objectTypeData(knId, otId).deletionImpact(o),
  );
  leaf(
    group,
    "READ",
    "sample <kn-id> <ot-id>",
    "Read some instances under the mapping as saved, to check it",
    [
      ...sampleFlags,
      flag("--search-after <json>", "JSON array from the previous page", (value) => {
        const cursor = readBody({ body: value });
        if (!Array.isArray(cursor)) throw new InputError("--search-after must be a JSON array");
        return cursor;
      }),
    ],
    (kn, o, knId, otId) => kn.objectTypeData(knId, otId).sample(o),
  );
  leaf(
    group,
    "READ",
    "published-schema <kn-id> <ot-id>",
    "Read the schema of the published resource with the network's proxy account",
    [branch],
    (kn, o, knId, otId) => kn.objectTypeData(knId, otId).publishedSchema(o),
  );
  leaf(
    group,
    "READ",
    "published-sample <kn-id> <ot-id>",
    "Read rows of the published resource with the network's proxy account",
    sampleFlags,
    (kn, o, knId, otId) => kn.objectTypeData(knId, otId).publishedSample(o),
  );
  leaf(
    group,
    "WRITE",
    "update-properties <kn-id> <ot-id> <property-names>",
    "Replace the named data properties (comma-joined) and leave the others",
    [
      ...bodyFlags(`the full definitions, {entries:[…]} or a bare array ${MODEL}`),
      ...updateFlags,
      ...strictFlags,
    ],
    (kn, o, knId, otId, names) =>
      kn.objectTypeData(knId, otId).updateProperties(names, readBody(o), writeModes(o)),
  );
}

function addActionTypeCommands(group: Command): void {
  leaf(
    group,
    "RUN",
    "query <kn-id> <at-id>",
    "Query an action type (--body / --body-file JSON)",
    [
      ...bodyFlags(`query JSON ${QUERY}`),
      ...instanceFlags,
      flag("--include-type-info", "include the action type definition"),
    ],
    (kn, o, knId, atId) => kn.actionTypeQuery(knId, atId, readBody(o), o),
  );
  leaf(
    group,
    "RUN",
    "execute <kn-id> <at-id>",
    "Execute an action type (--body / --body-file envelope JSON)",
    [...bodyFlags(`execution envelope JSON ${QUERY}`), ...readFlags],
    (kn, o, knId, atId) => kn.actionTypeExecute(knId, atId, readBody(o), o),
  );
  leaf(
    group,
    "RUN",
    "trial <kn-id>",
    "Show which objects a definition, saved or not, would hit now; runs nothing",
    [
      ...bodyFlags(`action type definition, with trial_inputs for its inputs ${QUERY}`),
      ...readFlags,
    ],
    (kn, o, knId) => kn.actionTrial(knId, readBody(o), o),
  );
  leaf(
    group,
    "READ",
    "digest <kn-id> <at-id>",
    "Read the digest of the published definition, to bind an approval to it",
    [],
    (kn, _o, knId, atId) => kn.actionTypeDigest(knId, atId),
  );
  leaf(
    group,
    "RUN",
    "suggest-inputs <kn-id> <at-id>",
    "Let a model propose input values for an action that handles an event; saves nothing",
    bodyFlags('{"event":{…}, "event_class":{…}, "subject":{…}, "inputs":[…], "model_id":"…"}'),
    (kn, o, knId, atId) =>
      kn.drafting(knId).handlingInputs({
        ...(readBody(o) as Parameters<ReturnType<typeof kn.drafting>["handlingInputs"]>[0]),
        scope: { action_type_id: atId },
      }),
  );
}

function addValueAndRiskTypes(bkn: Command): void {
  for (const { name, sdk, about, id, filters } of [
    {
      name: "value-type",
      sdk: "valueTypes",
      about: "Value types — value rules that data properties share by name",
      id: "value-type-id",
      filters: [flag("--include-reference-count", "count the data properties that use each one")],
    },
    {
      name: "risk-type",
      sdk: "riskTypes",
      about: "Risk types — the risk levels an action type can name",
      id: "risk-type-id",
      filters: [],
    },
  ] as const) {
    const group = bkn.command(name).description(about);
    leaf(
      group,
      "READ",
      "list <kn-id>",
      `List ${name}s`,
      [...listFlags, ...filters],
      (kn, o, knId) => kn[sdk](knId).list(o),
    );
    leaf(group, "READ", `get <kn-id> <${id}>`, `Get one ${name}`, readFlags, (kn, o, knId, item) =>
      kn[sdk](knId).get(item, o),
    );
    if (sdk === "valueTypes") {
      leaf(
        group,
        "READ",
        `references <kn-id> <${id}>`,
        "List the data properties that use it; it cannot be deleted while there is one",
        readFlags,
        (kn, o, knId, item) => kn.valueTypes(knId).references(item, o),
      );
    } else {
      leaf(
        group,
        "READ",
        "search <kn-id>",
        "Search risk types by condition; match and knn use the concept index",
        [...searchFlags, ...readFlags],
        (kn, o, knId) => kn.searchDefinitions(knId, "risk-types", readBody(o), o),
      );
    }
    leaf(
      group,
      "WRITE",
      "create <kn-id>",
      `Create ${name}s (--body / --body-file) → body is {entries:[…]}`,
      [...entriesFlags, branch, importMode],
      (kn, o, knId) => kn[sdk](knId).create(entriesOf(readBody(o)) as never, writeModes(o)),
    );
    leaf(
      group,
      "WRITE",
      `update <kn-id> <${id}>`,
      `Update one ${name} (--body / --body-file)`,
      [...replaceFlags, ...updateFlags],
      (kn, o, knId, item) => kn[sdk](knId).update(item, readBody(o) as never, writeModes(o)),
    );
    leaf(
      group,
      "WRITE",
      `delete <kn-id> <${id}>`,
      `Delete one ${name}`,
      [yes, ...deleteFlags],
      (kn, o, knId, item) => kn[sdk](knId).delete(item, writeModes(o)),
    );
  }
}

/** The definitions of `{entries:[…]}` or of a bare array. */
export function entriesOf(body: unknown): unknown[] {
  const entries = Array.isArray(body) ? body : (body as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new InputError('Give a non-empty JSON array of definitions, or {"entries": [...]}.');
  }
  return entries;
}

function addConceptGroups(bkn: Command): void {
  const group = bkn
    .command("concept-group")
    .description("Concept groups — sort object types into named groups");
  leaf(
    group,
    "READ",
    "list <kn-id>",
    "List concept groups (all of them unless --limit is given)",
    listFlags,
    (kn, o, knId) => kn.conceptGroups(knId, o),
  );
  leaf(
    group,
    "READ",
    "get <kn-id> <cg-id>",
    "Get a concept group",
    [
      ...readFlags,
      flag("--stats", "include statistics"),
      flag("--mode <mode>", "response view mode (default view when omitted)"),
    ],
    (kn, o, knId, cgId) => kn.conceptGroup(knId, cgId, { ...o, includeStatistics: o.stats }),
  );
  leaf(
    group,
    "RUN",
    "validate <kn-id>",
    "Check concept groups on the platform without saving; exits 1 when invalid",
    [...entriesFlags, branch, ...importFlags],
    (kn, o, knId) =>
      verdict(kn.validateDefinitions(knId, "concept-groups", readBody(o), writeModes(o))),
  );
  leaf(
    group,
    "WRITE",
    "create <kn-id>",
    "Create a concept group (--body / --body-file)",
    [...bodyFlags(`body JSON ${MODEL}`), branch, ...importFlags],
    (kn, o, knId) => kn.conceptGroupCreate(knId, readBody(o), writeModes(o)),
  );
  leaf(
    group,
    "WRITE",
    "update <kn-id> <cg-id>",
    "Update a concept group (--body / --body-file)",
    [...replaceFlags, ...updateFlags, ...strictFlags],
    (kn, o, knId, cgId) => kn.conceptGroupUpdate(knId, cgId, readBody(o), writeModes(o)),
  );
  leaf(
    group,
    "WRITE",
    "delete <kn-id> <cg-id>",
    "Delete a concept group",
    deleteFlags,
    (kn, o, knId, cgId) => kn.conceptGroupDelete(knId, cgId, writeModes(o)),
  );
  leaf(
    group,
    "WRITE",
    "add-members <kn-id> <cg-id>",
    "Add object types to a concept group (--body / --body-file)",
    [
      ...bodyFlags(`{"entries":[{"id":"<object type id>"}]} ${MODEL}`),
      ...updateFlags,
      ...strictFlags,
    ],
    (kn, o, knId, cgId) => kn.conceptGroupAddMembers(knId, cgId, readBody(o), writeModes(o)),
  );
  leaf(
    group,
    "WRITE",
    "remove-members <kn-id> <cg-id> <ot-ids>",
    "Remove object types (comma-joined ids) from a concept group",
    deleteFlags,
    (kn, o, knId, cgId, otIds) => kn.conceptGroupRemoveMembers(knId, cgId, otIds, writeModes(o)),
  );
}

function addActionSchedules(bkn: Command): void {
  const group = bkn
    .command("action-schedule")
    .description("Action schedules — run an action type on a schedule (Professional)");
  const body = bodyFlags(`body JSON ${MODEL}`);
  leaf(
    group,
    "READ",
    "list <kn-id>",
    "List action schedules (all of them unless --limit is given)",
    [
      branch,
      flag("--name-pattern <s>", "fuzzy name filter"),
      flag("--action-type-id <id>", "filter by bound action type"),
      choice("--status", ["active", "inactive"]),
      ...sorted(["create_time", "update_time", "next_run_time", "last_run_time", "name"]),
      ...allUnlessLimited,
    ],
    (kn, o, knId) => kn.actionSchedules(knId, o),
  );
  leaf(
    group,
    "READ",
    "get <kn-id> <schedule-id>",
    "Get an action schedule",
    [branch],
    (kn, o, knId, id) => kn.actionSchedule(knId, id, o),
  );
  leaf(
    group,
    "RUN",
    "run <kn-id> <schedule-id>",
    "Run a schedule once now → {execution_id}; follow it with action-execution",
    [branch],
    (kn, o, knId, id) => kn.actionScheduleRun(knId, id, o),
  );
  leaf(
    group,
    "WRITE",
    "create <kn-id>",
    "Create an action schedule (--body / --body-file)",
    [...body, branch],
    (kn, o, knId) => kn.actionScheduleCreate(knId, readBody(o), { branch: o.branch }),
  );
  leaf(
    group,
    "WRITE",
    "update <kn-id> <schedule-id>",
    "Update an action schedule (--body / --body-file)",
    [...body, branch],
    (kn, o, knId, id) => kn.actionScheduleUpdate(knId, id, readBody(o), { branch: o.branch }),
  );
  leaf(
    group,
    "WRITE",
    "set-status <kn-id> <schedule-id>",
    "Set an action schedule's status (--body / --body-file)",
    [...bodyFlags(`{"status": "active"} or {"status": "inactive"} ${MODEL}`), branch],
    (kn, o, knId, id) => kn.actionScheduleSetStatus(knId, id, readBody(o), { branch: o.branch }),
  );
  leaf(
    group,
    "WRITE",
    "delete <kn-id> <schedule-ids>",
    "Delete action schedule(s) (comma-joined ids)",
    [branch],
    (kn, o, knId, ids) => kn.actionScheduleDelete(knId, ids, o),
  );
}

function addProxyAccounts(bkn: Command): void {
  const group = bkn
    .command("proxy-account")
    .description("The managed account a published network reads its resources with");
  leaf(
    group,
    "READ",
    "list",
    "List the proxy accounts of networks you hold authorize on",
    [],
    (kn) => kn.proxyAccounts().list(),
  );
  leaf(
    group,
    "READ",
    "get <kn-id>",
    "Get a network's proxy account and its synchronization state",
    [],
    (kn, _o, knId) => kn.proxyAccounts().get(knId),
  );
  leaf(
    group,
    "READ",
    "plan <kn-id>",
    "Preview the resources a sync would grant",
    [],
    (kn, _o, knId) => kn.proxyAccounts().plan(knId),
  );
  leaf(
    group,
    "WRITE",
    "sync <kn-id>",
    "Grant the account what the published network reads, again",
    [],
    (kn, _o, knId) => kn.proxyAccounts().sync(knId),
  );
  leaf(
    group,
    "WRITE",
    "reconcile",
    "Repair the grants of every network; needs authorize on all of them",
    [],
    (kn) => kn.proxyAccounts().reconcile(),
  );
}
