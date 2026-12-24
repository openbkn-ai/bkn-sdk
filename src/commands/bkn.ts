// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn bkn …` — knowledge networks. */
import { Command } from "commander";
import { z } from "zod";
import type { CapabilityAttachEntry } from "../api/bkn-backend.js";
import {
  type ObjectMetricDraftInput,
  getObjectMetricAuthoringSchema,
  getObjectMetricExample,
} from "../api/object-metric-authoring.js";
import type { ObjectMetricQuery, ObjectMetricTrial } from "../api/object-metrics.js";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import { DEFAULT_LIST_LIMIT } from "../types.js";
import { type CapabilityCheck, validateBknDirectory } from "../utils/bkn-validate.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { parsePkMap } from "../utils/pk-detection.js";
import { type ReplaceChanges, describeReplace, replaceRemoves } from "../utils/push-replace.js";
import {
  clientFrom,
  csv,
  cypherParams,
  oneOf,
  outputOptions,
  positiveInt,
  readBody,
} from "./_shared.js";

const int = (v: string) => Number.parseInt(v, 10);

/**
 * `bkn search` lets unknown options through so a query may start with "-"
 * ("-40℃"). Refuse what that lets in by mistake: an argument shaped like a long
 * flag (`--rerankk`) that was not placed after a `--` separator, and any
 * argument beyond <kn-id> <query>.
 */
function rejectUnknownSearchOptions(cmd: Command): void {
  let root = cmd;
  while (root.parent) root = root.parent;
  // Commander drops `--` before the action sees the operands; only the root's
  // untyped `rawArgs` still shows where the caller put it.
  const raw = (root as Command & { rawArgs?: string[] }).rawArgs ?? [];
  const separator = raw.indexOf("--");
  const afterSeparator = separator < 0 ? [] : raw.slice(separator + 1);
  for (const arg of cmd.args) {
    if (/^--[A-Za-z]/.test(arg) && !afterSeparator.includes(arg)) {
      throw new InputError(
        `unknown option '${arg}' for bkn search (see --help); to search for text that starts with "--", put it after a -- separator`,
      );
    }
  }
  if (cmd.args.length > 2) {
    throw new InputError(
      `bkn search takes <kn-id> <query>, received ${cmd.args.length} arguments; quote a multi-word query`,
    );
  }
}

const SYSTEM_PROPERTIES = ["_instance_id", "_instance_identity", "_display"] as const;

/** Sort enums, per endpoint, as the bkn-backend OpenAPI spec declares them. */
const DIRECTIONS = ["asc", "desc"] as const;
const NAME_OR_UPDATE_TIME = ["update_time", "name"] as const;
const SCHEDULE_SORTS = [
  "create_time",
  "update_time",
  "next_run_time",
  "last_run_time",
  "name",
] as const;
const CAPABILITY_SORTS = ["create_time", "update_time"] as const;
const sortDirection = oneOf("--direction", DIRECTIONS);
const IMPORT_MODES = ["normal", "overwrite", "ignore"] as const;
const BINDING_POLICIES = ["preserve", "detach"] as const;

/** `bkn list --limit`: 1–1000 per page, or -1 for every row. */
function knListLimit(v: string): number {
  if (v === "-1") return -1;
  const n = /^\d+$/.test(v) ? Number(v) : Number.NaN;
  if (!(n >= 1 && n <= 1000)) {
    throw new InputError(`--limit must be an integer from 1 to 1000, or -1 for all (got '${v}')`);
  }
  return n;
}

/** A non-negative integer flag (an offset). */
const nonNegativeInt = (flag: string) => (v: string) => {
  const n = /^\d+$/.test(v) ? Number(v) : Number.NaN;
  if (!Number.isSafeInteger(n)) {
    throw new InputError(`${flag} must be a non-negative integer (got '${v}')`);
  }
  return n;
};

/** `--keyword` of `action-log list`: the backend refuses more than 128 characters. */
function actionLogKeyword(v: string): string {
  // Measure what is sent: the value goes out untrimmed.
  if (v.length > 128) {
    throw new InputError(`--keyword must be at most 128 characters (got ${v.length})`);
  }
  return v;
}

/** Add `--no-strict-mode` (and `--import-mode` when `withImportMode`) to a write command. */
function writeModeFlags(cmd: Command, withImportMode: boolean): Command {
  cmd.option("--no-strict-mode", "skip dependency validation (strict_mode=false)");
  if (withImportMode) {
    cmd.option(
      "--import-mode <mode>",
      "existing ids/names: normal (default, error) | overwrite | ignore",
      oneOf("--import-mode", IMPORT_MODES),
    );
  }
  return cmd;
}

/** The SDK write options from parsed flags; unset flags stay unset so nothing extra is sent. */
function writeModes(opts: Record<string, unknown>) {
  return {
    branch: opts.branch as string | undefined,
    strictMode: opts.strictMode === false ? false : undefined,
    importMode: opts.importMode as (typeof IMPORT_MODES)[number] | undefined,
  };
}

/** `--exclude-system-properties a,b` → the validated list. */
function systemProperties(value: string | undefined) {
  const list = csv(value);
  for (const p of list ?? []) oneOf("--exclude-system-properties", SYSTEM_PROPERTIES)(p);
  return list as Array<(typeof SYSTEM_PROPERTIES)[number]> | undefined;
}

const CAPABILITY_TYPES = ["skill", "function", "mcp_tool"];

/**
 * Turn `capability attach` flags into mount entries. Exactly one target kind per call, and
 * a box or server needs --tool or --all-tools: a binding is always to tools, so a bare box
 * has no default meaning and is refused rather than read as "all of it".
 */
export function capabilityEntries(opts: {
  skill?: string;
  box?: string;
  mcp?: string;
  tool?: string;
  allTools?: boolean;
  comment?: string;
}): CapabilityAttachEntry[] {
  const targets = [opts.skill, opts.box, opts.mcp].filter((v) => v !== undefined);
  if (targets.length !== 1) {
    throw new InputError(
      "Name exactly one of --skill <ids>, --box <box-id> or --mcp <mcp-id> to attach.",
    );
  }
  const comment = opts.comment || undefined;
  if (opts.skill !== undefined) {
    if (opts.tool !== undefined || opts.allTools) {
      throw new InputError("--tool and --all-tools go with --box or --mcp, not --skill.");
    }
    const ids = csv(opts.skill) ?? [];
    if (ids.length === 0) throw new InputError("--skill needs at least one skill id.");
    return ids.map((id) => ({ capability_type: "skill", capability_id: id, comment }));
  }

  const flag = opts.box !== undefined ? "--box" : "--mcp";
  const owner = (opts.box ?? opts.mcp ?? "").trim();
  const type = opts.box !== undefined ? "function" : "mcp_tool";
  if (!owner) throw new InputError(`${flag} needs an id.`);
  if (opts.tool !== undefined && opts.allTools) {
    throw new InputError("Use --tool or --all-tools, not both.");
  }
  if (opts.allTools) return [{ capability_type: type, box_id: owner, all_tools: true, comment }];
  const tools = csv(opts.tool) ?? [];
  if (tools.length === 0) {
    throw new InputError(
      `${flag} binds tools, not the container: add --tool <ids> or --all-tools.`,
    );
  }
  return tools.map((tool) => ({
    capability_type: type,
    box_id: owner,
    capability_id: tool,
    comment,
  }));
}

/** What a `capabilities.skipped[].reason` means, for the reasons that need saying. */
const SKIP_REASONS: Record<string, string> = {
  edition_restricted:
    "the platform's edition does not include capability mounts; they need the Professional edition",
};

/** List what a replace takes away, and stop it unless the caller already agreed. */
function confirmReplace(changes: ReplaceChanges, agreed: boolean): void {
  for (const line of describeReplace(changes)) process.stderr.write(`replace: ${line}\n`);
  if (agreed || !replaceRemoves(changes)) return;
  throw new InputError(
    "Nothing was pushed: replace would remove what is listed above. Add --yes to go ahead, or drop --import-mode replace to keep it.",
  );
}

/**
 * Say on stderr what push left unbound. The JSON answer carries `capabilities.skipped`,
 * but a push that answers with a kn_id reads as done, and a skipped capability is exactly
 * what that reader misses: the network imports, and its SKILLs list is empty. A section
 * the backend could not decode is dropped without a skip entry, so the local check names it.
 */
export function warnUnboundCapabilities(result: unknown, declared: CapabilityCheck): void {
  if (declared.malformed) {
    process.stderr.write(
      `warning: network.bkn capabilities ${declared.malformed}; none of it was bound.\n`,
    );
  }
  const report = (result as { capabilities?: { skipped?: unknown } } | undefined)?.capabilities;
  // `skipped` is not in the published contract: anything but a list of objects reads as unknown.
  const skipped = Array.isArray(report?.skipped)
    ? (report.skipped as unknown[]).filter(
        (s): s is Record<string, unknown> => typeof s === "object" && s !== null,
      )
    : [];
  if (skipped.length === 0) return;
  const noun = skipped.length === 1 ? "capability was" : "capabilities were";
  process.stderr.write(`warning: ${skipped.length} declared ${noun} not bound:\n`);
  for (const skip of skipped) {
    const owner = skip.box_name ? `${skip.box_name} / ` : "";
    const name = skip.name || skip.declared_id || "(unnamed)";
    const detail = skip.detail ? ` — ${skip.detail}` : "";
    const meaning = SKIP_REASONS[String(skip.reason)];
    process.stderr.write(
      `  ${skip.capability_type} ${owner}${name}: ${skip.reason}${meaning ? ` (${meaning})` : ""}${detail}\n`,
    );
  }
}

export function bknCommand(): Command {
  const bkn = new Command("bkn").description(
    "Knowledge networks: schema, metrics, search, import/export",
  );

  bkn
    .command("list")
    .description("List knowledge networks")
    .option("--limit <n>", "page size, 1–1000, or -1 for all", knListLimit, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--name-pattern <s>", "filter by name pattern")
    .option("--tag <s>", "filter by tag")
    .option(
      "--sort <field>",
      "update_time | name",
      oneOf("--sort", NAME_OR_UPDATE_TIME),
      "update_time",
    )
    .option("--direction <dir>", "asc | desc", sortDirection, "desc")
    .action(async (_opts, cmd: Command) => {
      const o = cmd.optsWithGlobals();
      const data = await clientFrom(cmd).kn.list({
        limit: o.limit,
        offset: o.offset,
        namePattern: o.namePattern,
        tag: o.tag,
        sort: o.sort,
        direction: o.direction,
      });
      printJson(data, outputOptions(cmd));
    });

  bkn
    .command("get <kn-id>")
    .description("Get a knowledge network (use --stats or --export)")
    .option("--stats", "include statistics")
    .option("--export", "return the full export payload")
    .option("--branch <b>", "branch (default: main)")
    .option(
      "--detail-level <level>",
      "full (default) | summary — sent as detail_level; the service applies it only with --export (openbkn-ai/bkn-foundry#1632)",
      oneOf("--detail-level", ["full", "summary"]),
    )
    .action(async (knId: string, opts, cmd: Command) => {
      const data = await clientFrom(cmd).kn.get(knId, {
        stats: opts.stats,
        exportMode: opts.export,
        branch: opts.branch,
        detailLevel: opts.detailLevel,
      });
      printJson(data, outputOptions(cmd));
    });

  bkn
    .command("search <kn-id> <query>")
    // A search question may begin with a minus sign (for example, "-40℃").
    // Commander otherwise treats that second positional argument as an option.
    // The action still refuses a query shaped like a long flag (`--rerankk`),
    // so a mistyped option errors instead of becoming the search text.
    .allowUnknownOption()
    .allowExcessArguments()
    .description(
      "Recall instances from a plain sentence — no object type or field names needed → {nodes, object_types}",
    )
    .option("--object-types <ids>", "pin recall to these object-type ids (comma-separated)")
    .option("--exclude-object-types <ids>", "drop these object-type ids (comma-separated)")
    .option("--concept-groups <names>", "limit recall to these concept groups (comma-separated)")
    .option(
      "--max-object-types <n>",
      "positive count of object types that may take part",
      positiveInt("--max-object-types"),
    )
    .option(
      "--max-instances <n>",
      "positive count of instances per object type",
      positiveInt("--max-instances"),
    )
    .option("--rerank", "re-rank hits with a cross-encoder (needs a rerank model deployed)")
    .option("--no-object-types-detail", "omit the object-type definitions that come with hits")
    .action(async (knId: string, query: string, opts, cmd: Command) => {
      rejectUnknownSearchOptions(cmd);
      const data = await clientFrom(cmd).kn.search(knId, query, {
        objectTypes: csv(opts.objectTypes),
        excludeObjectTypes: csv(opts.excludeObjectTypes),
        conceptGroups: csv(opts.conceptGroups),
        maxObjectTypes: opts.maxObjectTypes,
        maxInstancesPerType: opts.maxInstances,
        rerank: opts.rerank,
        includeObjectTypes: opts.objectTypesDetail === false ? false : undefined,
      });
      printJson(data, outputOptions(cmd));
    });

  // Schema groups: real list; object-type/relation-type also get real CRUD.
  const schemaGroups: Array<
    [string, "objectTypes" | "relationTypes" | "actionTypes", "objectType" | "relationType" | null]
  > = [
    ["object-type", "objectTypes", "objectType"],
    ["relation-type", "relationTypes", "relationType"],
    ["action-type", "actionTypes", null],
  ];
  for (const [name, listMethod, crud] of schemaGroups) {
    const g = bkn
      .command(name)
      .description(`${name} list/get/...${name === "action-type" ? " (Professional)" : ""}`);
    const listCommand = g
      .command("list <kn-id>")
      .description(`List ${name}s`)
      .option("--branch <b>", "branch (default: main)")
      .option(
        "--kn-version <version>",
        "running, draft, or a published version number (published versions: Professional)",
      )
      .option("--draft-revision <n>", "expected draft revision (Professional)", (value: string) =>
        BigInt(value),
      )
      .option("--name-pattern <s>", "fuzzy name filter")
      .option("--tag <s>", "exact tag filter")
      .action(async (knId: string, opts, cmd: Command) => {
        printJson(
          await clientFrom(cmd).kn[listMethod](knId, {
            branch: opts.knVersion === undefined ? (opts.branch ?? "main") : opts.branch,
            knVersion:
              opts.knVersion === "running" || opts.knVersion === "draft"
                ? opts.knVersion
                : opts.knVersion === undefined
                  ? undefined
                  : positiveInt("--kn-version")(opts.knVersion),
            draftRevision: opts.draftRevision,
            namePattern: opts.namePattern,
            tag: opts.tag,
            ...(name === "action-type"
              ? {
                  operationKind: opts.operationKind,
                  excludeOperationKind: opts.excludeOperationKind,
                  eventClass: opts.eventClass,
                  relationOperation: opts.relationOperation,
                }
              : name === "object-type"
                ? { kind: opts.kind, excludeKind: opts.excludeKind }
                : {}),
          }),
          outputOptions(cmd),
        );
      });
    if (name === "action-type") {
      listCommand
        .option(
          "--operation-kind <kind>",
          "filter by object, relation, tool or event",
          oneOf("--operation-kind", ["object", "relation", "tool", "event"] as const),
        )
        .option("--event-class <id>", "filter recognition actions by event class")
        .option(
          "--exclude-operation-kind <kind>",
          "exclude an operation kind",
          oneOf("--exclude-operation-kind", ["object", "relation", "tool", "event"] as const),
        )
        .option(
          "--relation-operation <operation>",
          "filter by create or delete relation operation",
          oneOf("--relation-operation", ["create", "delete"] as const),
        );
    }
    if (name === "object-type") {
      listCommand
        .option("--kind <kind>", "include event classes only", oneOf("--kind", ["event"] as const))
        .option(
          "--exclude-kind <kind>",
          "exclude event classes",
          oneOf("--exclude-kind", ["event"] as const),
        );
    }
    if (crud) {
      g.command("get <kn-id> <id>")
        // The backend route takes a list of ids, so a single get answers an envelope.
        .description(`Get ${name} → {entries}`)
        .option("--branch <b>", "branch (default: main)")
        .action(async (knId: string, id: string, opts, cmd: Command) => {
          printJson(
            await clientFrom(cmd).kn[`${crud}Get`](knId, id, { branch: opts.branch }),
            outputOptions(cmd),
          );
        });
      writeModeFlags(
        g
          .command("create <kn-id>")
          .description(`Create ${name}s (--body / --body-file) → body is {entries:[…]}`)
          .option(
            "--body <json>",
            "body JSON {entries:[…]} (a bare array is wrapped) — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
          )
          .option("--body-file <path>", "read body JSON from a file")
          .option("--branch <b>", "branch (default: main)"),
        true,
      ).action(async (knId: string, opts, cmd: Command) => {
        printJson(
          await clientFrom(cmd).kn[`${crud}Create`](knId, readBody(opts), writeModes(opts)),
          outputOptions(cmd),
        );
      });
      g.command("update <kn-id> <id>")
        .description(`Update ${name} (--body / --body-file)`)
        .option(
          "--body <json>",
          "body JSON (full replacement; read it first with `get`) — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
        )
        .option("--body-file <path>", "read body JSON from a file")
        .option("--branch <b>", "branch (default: main)")
        .option("--no-strict-mode", "skip dependency validation (strict_mode=false)")
        .action(async (knId: string, id: string, opts, cmd: Command) => {
          printJson(
            await clientFrom(cmd).kn[`${crud}Update`](knId, id, readBody(opts), {
              branch: opts.branch,
              strictMode: opts.strictMode === false ? false : undefined,
            }),
            outputOptions(cmd),
          );
        });
      const del = g
        .command("delete <kn-id> <id>")
        .description(`Delete ${name}`)
        .option("-y, --yes", "skip confirmation")
        .option("--branch <b>", "branch (default: main)");
      if (crud === "objectType") {
        del.option("--force", "delete even when a relation type still binds it (force_delete)");
      }
      del.action(async (knId: string, id: string, opts, cmd: Command) => {
        printJson(
          await clientFrom(cmd).kn[`${crud}Delete`](knId, id, {
            branch: opts.branch,
            forceDelete: opts.force,
          }),
          outputOptions(cmd),
        );
      });
    }
  }

  // Real action-type query + execute on the action-type group.
  const actionType = bkn.commands.find((c) => c.name() === "action-type");
  actionType
    ?.command("query <kn-id> <at-id>")
    .description("Query an action type (--body / --body-file JSON)")
    .option(
      "--body <json>",
      "query JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (ontology-query)",
    )
    .option("--body-file <path>", "read query JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .option("--include-type-info", "include the action type definition")
    .option(
      "--exclude-system-properties <list>",
      "drop system fields: _instance_id,_instance_identity,_display",
    )
    .action(async (knId: string, atId: string, opts, cmd: Command) => {
      const excludeSystemProperties = systemProperties(opts.excludeSystemProperties);
      printJson(
        await clientFrom(cmd).kn.actionTypeQuery(knId, atId, readBody(opts), {
          branch: opts.branch,
          includeTypeInfo: opts.includeTypeInfo,
          excludeSystemProperties,
        }),
        outputOptions(cmd),
      );
    });
  actionType
    ?.command("execute <kn-id> <at-id>")
    .description("Execute an action type (--body / --body-file envelope JSON)")
    .option(
      "--body <json>",
      "execution envelope JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (ontology-query)",
    )
    .option("--body-file <path>", "read envelope JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, atId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionTypeExecute(knId, atId, readBody(opts), {
          branch: opts.branch,
        }),
        outputOptions(cmd),
      );
    });
  actionType
    ?.command("get <kn-id> <at-id>")
    .description("Get an action type")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, atId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionTypeGet(knId, atId, { branch: opts.branch }),
        outputOptions(cmd),
      );
    });

  // stats/export are aliases of `get --stats` / `get --export`.
  bkn
    .command("stats <kn-id>")
    .description("Get knowledge-network statistics (alias for get --stats)")
    .action(async (knId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).kn.get(knId, { stats: true }), outputOptions(cmd));
    });
  bkn
    .command("export <kn-id>")
    .description("Export a knowledge network (alias for get --export)")
    .action(async (knId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).kn.get(knId, { exportMode: true }), outputOptions(cmd));
    });

  // Real object-type instance query + properties (the rest are stubs above).
  const objectType = bkn.commands.find((c) => c.name() === "object-type");
  objectType
    ?.command("query <kn-id> <ot-id>")
    .description("Query instances of an object type (--body / --body-file JSON)")
    .option(
      "--body <json>",
      "query JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (ontology-query)",
    )
    .option("--body-file <path>", "read query JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .option("--include-type-info", "include the object type definition")
    .option("--include-logic-params", "include the computation parameters of logic properties")
    .option(
      "--exclude-system-properties <list>",
      "drop system fields: _instance_id,_instance_identity,_display",
    )
    .option("--ignore-local-index", "bypass the table resource local index and query its source")
    .addHelpText(
      "after",
      `
Object queries default to "paging_mode": "single" and return one page.
Use "paging_mode": "cursor" on the first request and every continuation.
Keep the query unchanged and set "cursor" to the previous paging.next_cursor.
Restart from the first page if pagination began with the old implicit mode.

  openbkn bkn object-type query <kn-id> <ot-id> --body '{"limit": 20}'
  openbkn bkn object-type query <kn-id> <ot-id> --body '{"limit": 20, "paging_mode": "cursor"}'
  openbkn bkn object-type query <kn-id> <ot-id> --body '{"limit": 20, "paging_mode": "cursor", "cursor": "<next_cursor>"}'`,
    )
    .action(async (knId: string, otId: string, opts, cmd: Command) => {
      const excludeSystemProperties = systemProperties(opts.excludeSystemProperties);
      printJson(
        await clientFrom(cmd).kn.objectTypeQuery(knId, otId, readBody(opts), {
          branch: opts.branch,
          includeTypeInfo: opts.includeTypeInfo,
          includeLogicParams: opts.includeLogicParams,
          excludeSystemProperties,
          ignoreLocalIndex: opts.ignoreLocalIndex,
        }),
        outputOptions(cmd),
      );
    });
  // `object-type properties` is gone: the ontology-query route was removed.
  // Computed/logic properties come from the MCP surface now
  // (`openbkn context get-logic-properties`).

  bkn
    .command("create <name>")
    .description("Create an (empty) knowledge network")
    .option(
      "--mcp-ignore-local-index <boolean>",
      "read exact MCP instance queries from their sources",
      oneOf("--mcp-ignore-local-index", ["true", "false"]),
    )
    .option("--branch <b>", "branch, sent in both the query and the body", "main")
    .option(
      "--import-mode <mode>",
      "an existing id/name: normal (default, error) | overwrite | ignore",
      oneOf("--import-mode", IMPORT_MODES),
    )
    .option("--no-strict-mode", "skip dependency validation (strict_mode=false)")
    .option(
      "--binding-policy <policy>",
      "environment-local bindings: preserve (default) | detach",
      oneOf("--binding-policy", BINDING_POLICIES),
    )
    .action(async (name: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.create({
          name,
          ...writeModes(opts),
          bindingPolicy: opts.bindingPolicy,
          mcpIgnoreLocalIndex:
            opts.mcpIgnoreLocalIndex === undefined
              ? undefined
              : opts.mcpIgnoreLocalIndex === "true",
        }),
        outputOptions(cmd),
      );
    });

  writeModeFlags(
    bkn
      .command("update <kn-id>")
      .description("Update a knowledge network (--body / --body-file)")
      .option(
        "--body <json>",
        "update body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
      )
      .option("--body-file <path>", "read update body JSON from a file")
      .option("--branch <b>", "branch (default: the body's branch, else main)"),
    true,
  ).action(async (knId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.update(knId, readBody(opts), writeModes(opts)),
      outputOptions(cmd),
    );
  });

  bkn
    .command("delete <kn-id>")
    .description("Delete the entire knowledge network across all branches")
    .option("-y, --yes", "skip confirmation")
    .option(
      "--branch <b>",
      "network lookup branch (default: main; other branches are only for networks without main)",
    )
    .action(async (knId: string, opts, cmd: Command) => {
      printJson(await clientFrom(cmd).kn.delete(knId, { branch: opts.branch }), outputOptions(cmd));
    });

  bkn
    .command("subgraph <kn-id>")
    .description("Query a subgraph (--body / --body-file JSON)")
    .option(
      "--body <json>",
      "subgraph query JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (ontology-query)",
    )
    .option("--body-file <path>", "read subgraph query JSON from a file")
    .option(
      "--query-type <type>",
      "relation_path to follow given paths (default: explore from a start point)",
      oneOf("--query-type", ["", "relation_path"]),
    )
    .option("--branch <b>", "branch (default: main)")
    .option("--include-logic-params", "include the computation parameters of logic properties")
    .option(
      "--exclude-system-properties <list>",
      "drop system fields: _instance_id,_instance_identity,_display",
    )
    .option("--ignore-local-index", "bypass the table resource local index and query its source")
    .action(async (knId: string, opts, cmd: Command) => {
      const excludeSystemProperties = systemProperties(opts.excludeSystemProperties);
      printJson(
        await clientFrom(cmd).kn.subgraph(knId, readBody(opts), {
          queryType: opts.queryType,
          branch: opts.branch,
          includeLogicParams: opts.includeLogicParams,
          excludeSystemProperties,
          ignoreLocalIndex: opts.ignoreLocalIndex,
        }),
        outputOptions(cmd),
      );
    });

  const actionLog = bkn
    .command("action-log")
    .description("Action logs — list/get/cancel; list pages with --search-after (Professional)");
  actionLog
    .command("list <kn-id>")
    .description("List action logs")
    .option(
      "--status <s>",
      "pending | running | completed | failed | cancelled",
      oneOf("--status", ["pending", "running", "completed", "failed", "cancelled"]),
    )
    .option("--action-type-id <id>", "filter by action type")
    .option(
      "--trigger-type <t>",
      "manual | scheduled",
      oneOf("--trigger-type", ["manual", "scheduled"]),
    )
    .option(
      "--keyword <s>",
      "case-insensitive substring of the execution id (max 128 characters)",
      actionLogKeyword,
    )
    .option("--start-time-from <ms>", "start time lower bound, epoch milliseconds", int)
    .option("--start-time-to <ms>", "start time upper bound, epoch milliseconds", int)
    .option("--limit <n>", "page size, 1–1000", positiveInt("--limit", 1000), DEFAULT_LIST_LIMIT)
    .option(
      "--offset <n>",
      "page offset; not allowed with --search-after",
      nonNegativeInt("--offset"),
    )
    .option("--need-total", "also return total_count")
    .option("--search-after <cursor>", "deep-paging cursor from the previous page (comma-joined)")
    .action(async (knId: string, opts, cmd: Command) => {
      // Two paging strategies, one request: the deploy answers 500 when both
      // arrive (openbkn-ai/bkn-foundry#1669), so refuse the pair here.
      if (opts.searchAfter !== undefined && opts.offset !== undefined) {
        throw new InputError("--offset cannot be combined with --search-after; use one of them");
      }
      printJson(
        await clientFrom(cmd).kn.actionLogs(knId, {
          status: opts.status,
          actionTypeId: opts.actionTypeId,
          triggerType: opts.triggerType,
          keyword: opts.keyword,
          startTimeFrom: opts.startTimeFrom,
          startTimeTo: opts.startTimeTo,
          limit: opts.limit,
          offset: opts.offset,
          needTotal: opts.needTotal,
          searchAfter: opts.searchAfter,
        }),
        outputOptions(cmd),
      );
    });
  actionLog
    .command("get <kn-id> <log-id>")
    .description("Get an action log")
    .option(
      "--results-limit <n>",
      "page size of the embedded results, 1–1000",
      positiveInt("--results-limit", 1000),
    )
    .option(
      "--results-offset <n>",
      "offset into the embedded results; offset + limit must not exceed 10000",
      nonNegativeInt("--results-offset"),
    )
    .option(
      "--results-status <s>",
      "success | failed",
      oneOf("--results-status", ["success", "failed"]),
    )
    .action(async (knId: string, logId: string, opts, cmd: Command) => {
      // The backend's own results_limit default is 100 when the flag is left out.
      const window = (opts.resultsOffset ?? 0) + (opts.resultsLimit ?? 100);
      if (opts.resultsOffset !== undefined && window > 10000) {
        throw new InputError(
          `--results-offset + --results-limit must not exceed 10000 (got ${window})`,
        );
      }
      printJson(
        await clientFrom(cmd).kn.actionLog(knId, logId, {
          resultsLimit: opts.resultsLimit,
          resultsOffset: opts.resultsOffset,
          resultsStatus: opts.resultsStatus,
        }),
        outputOptions(cmd),
      );
    });
  actionLog
    .command("cancel <kn-id> <log-id>")
    .description("Cancel a running action")
    .option("--reason <text>", "why it was cancelled")
    .action(async (knId: string, logId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.cancelActionLog(knId, logId, { reason: opts.reason }),
        outputOptions(cmd),
      );
    });

  bkn
    .command("action-execution <kn-id> <execution-id>")
    .description("Get action execution status (Professional)")
    .action(async (knId: string, execId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).kn.actionExecution(knId, execId), outputOptions(cmd));
    });

  const objectMetric = registerObjectMetricCommands(bkn);

  const cg = bkn.command("concept-group").description("Concept groups — list/get");
  cg.command("list <kn-id>")
    .description("List concept groups (all of them unless --limit is given)")
    .option("--branch <b>", "branch (default: main)")
    .option("--name-pattern <s>", "fuzzy name filter")
    .option("--tag <s>", "exact tag filter")
    .option("--sort <field>", "update_time | name", oneOf("--sort", NAME_OR_UPDATE_TIME))
    .option("--direction <dir>", "asc | desc", sortDirection)
    .option("--offset <n>", "page offset", int)
    .option("--limit <n>", "page size (default: -1, all)", int)
    .action(async (knId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.conceptGroups(knId, {
          branch: opts.branch,
          namePattern: opts.namePattern,
          tag: opts.tag,
          sort: opts.sort,
          direction: opts.direction,
          offset: opts.offset,
          limit: opts.limit,
        }),
        outputOptions(cmd),
      );
    });
  cg.command("get <kn-id> <cg-id>")
    .description("Get a concept group")
    .option("--branch <b>", "branch (default: main)")
    .option("--stats", "include statistics")
    .option("--mode <mode>", "response view mode (default view when omitted)")
    .action(async (knId: string, cgId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.conceptGroup(knId, cgId, {
          branch: opts.branch,
          includeStatistics: opts.stats,
          mode: opts.mode,
        }),
        outputOptions(cmd),
      );
    });
  writeModeFlags(
    cg
      .command("create <kn-id>")
      .description("Create a concept group (--body / --body-file)")
      .option(
        "--body <json>",
        "body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
      )
      .option("--body-file <path>", "read body JSON from a file")
      .option("--branch <b>", "branch (default: main)"),
    true,
  ).action(async (knId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.conceptGroupCreate(knId, readBody(opts), writeModes(opts)),
      outputOptions(cmd),
    );
  });
  writeModeFlags(
    cg
      .command("update <kn-id> <cg-id>")
      .description("Update a concept group (--body / --body-file)")
      .option(
        "--body <json>",
        "body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
      )
      .option("--body-file <path>", "read body JSON from a file")
      .option("--branch <b>", "branch (default: main)"),
    false,
  ).action(async (knId: string, cgId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.conceptGroupUpdate(knId, cgId, readBody(opts), writeModes(opts)),
      outputOptions(cmd),
    );
  });
  cg.command("delete <kn-id> <cg-id>")
    .description("Delete a concept group")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, cgId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.conceptGroupDelete(knId, cgId, { branch: opts.branch }),
        outputOptions(cmd),
      );
    });
  writeModeFlags(
    cg
      .command("add-members <kn-id> <cg-id>")
      .description("Add object types to a concept group (--body / --body-file)")
      .option(
        "--body <json>",
        "body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
      )
      .option("--body-file <path>", "read body JSON from a file")
      .option("--branch <b>", "branch (default: main)"),
    false,
  ).action(async (knId: string, cgId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.conceptGroupAddMembers(knId, cgId, readBody(opts), writeModes(opts)),
      outputOptions(cmd),
    );
  });
  cg.command("remove-members <kn-id> <cg-id> <ot-ids>")
    .description("Remove object types (comma-joined ids) from a concept group")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, cgId: string, otIds: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.conceptGroupRemoveMembers(knId, cgId, otIds, {
          branch: opts.branch,
        }),
        outputOptions(cmd),
      );
    });

  const sched = bkn
    .command("action-schedule")
    .description("Action schedules — list/get (Professional)");
  sched
    .command("list <kn-id>")
    .description("List action schedules (all of them unless --limit is given)")
    .option("--branch <b>", "branch (default: main)")
    .option("--name-pattern <s>", "fuzzy name filter")
    .option("--action-type-id <id>", "filter by bound action type")
    .option("--status <s>", "active | inactive", oneOf("--status", ["active", "inactive"]))
    .option("--sort <field>", SCHEDULE_SORTS.join(" | "), oneOf("--sort", SCHEDULE_SORTS))
    .option("--direction <dir>", "asc | desc", sortDirection)
    .option("--offset <n>", "page offset", int)
    .option("--limit <n>", "page size (default: -1, all)", int)
    .action(async (knId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionSchedules(knId, {
          branch: opts.branch,
          namePattern: opts.namePattern,
          actionTypeId: opts.actionTypeId,
          status: opts.status,
          sort: opts.sort,
          direction: opts.direction,
          offset: opts.offset,
          limit: opts.limit,
        }),
        outputOptions(cmd),
      );
    });
  sched
    .command("get <kn-id> <schedule-id>")
    .description("Get an action schedule")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, sId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionSchedule(knId, sId, { branch: opts.branch }),
        outputOptions(cmd),
      );
    });
  sched
    .command("create <kn-id>")
    .description("Create an action schedule (--body / --body-file)")
    .option(
      "--body <json>",
      "body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
    )
    .option("--body-file <path>", "read body JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionScheduleCreate(knId, readBody(opts), {
          branch: opts.branch,
        }),
        outputOptions(cmd),
      );
    });
  sched
    .command("update <kn-id> <schedule-id>")
    .description("Update an action schedule (--body / --body-file)")
    .option(
      "--body <json>",
      "body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
    )
    .option("--body-file <path>", "read body JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, sId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionScheduleUpdate(knId, sId, readBody(opts), {
          branch: opts.branch,
        }),
        outputOptions(cmd),
      );
    });
  sched
    .command("set-status <kn-id> <schedule-id>")
    .description("Set an action schedule's status (--body / --body-file)")
    .option(
      "--body <json>",
      "body JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
    )
    .option("--body-file <path>", "read body JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, sId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionScheduleSetStatus(knId, sId, readBody(opts), {
          branch: opts.branch,
        }),
        outputOptions(cmd),
      );
    });
  sched
    .command("delete <kn-id> <schedule-ids>")
    .description("Delete action schedule(s) (comma-joined ids)")
    .option("--branch <b>", "branch (default: main)")
    .action(async (knId: string, ids: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.actionScheduleDelete(knId, ids, { branch: opts.branch }),
        outputOptions(cmd),
      );
    });

  const capability = bkn
    .command("capability")
    .description(
      "Skills, tool box tools and MCP tools bound to a network — list/attach/detach (Professional)",
    );
  capability
    .command("list <kn-id>")
    .description("List what the network has bound → {entries, boxes, total_count, …}")
    .option("--type <type>", "skill | function | mcp_tool")
    .option("--box <box-id>", "only the tools of this tool box or MCP Server")
    .option(
      "--metadata-type <kind>",
      "only function bindings whose tool box is openapi | function",
      oneOf("--metadata-type", ["openapi", "function"]),
    )
    .option("--with-detail", "also fill description and status (one extra call per skill)")
    .option("--branch <name>", "knowledge network branch (default: main)")
    .option("--limit <n>", "page size", int)
    .option("--offset <n>", "page offset", int)
    .option("--sort <field>", "create_time | update_time", oneOf("--sort", CAPABILITY_SORTS))
    .option("--direction <dir>", "asc | desc", sortDirection)
    .action(async (knId: string, opts, cmd: Command) => {
      if (opts.type && !CAPABILITY_TYPES.includes(opts.type)) {
        throw new InputError(`--type must be one of ${CAPABILITY_TYPES.join(", ")}.`);
      }
      printJson(
        await clientFrom(cmd).kn.capabilityList(knId, {
          branch: opts.branch,
          type: opts.type,
          boxId: opts.box,
          metadataType: opts.metadataType,
          withDetail: opts.withDetail,
          limit: opts.limit,
          offset: opts.offset,
          sort: opts.sort,
          direction: opts.direction,
        }),
        outputOptions(cmd),
      );
    });
  capability
    .command("attach <kn-id>")
    .description("Bind skills, tool box tools or MCP tools; binding one twice is a no-op")
    .option("--skill <ids>", "skill ids (comma-separated)")
    .option("--box <box-id>", "a tool box — name its tools with --tool, or take --all-tools")
    .option("--mcp <mcp-id>", "an MCP Server — name its tools with --tool, or take --all-tools")
    .option("--tool <ids>", "tool ids for --box, tool names for --mcp (comma-separated)")
    .option("--all-tools", "every enabled tool the box or server holds now")
    .option("--comment <text>", "note stored on each new binding")
    .option("--branch <name>", "knowledge network branch (default: main)")
    .addHelpText(
      "after",
      `
A binding is always to a tool, never to a box. --all-tools is expanded when you run it
into one binding per tool the box holds at that moment; a tool added to the box later is
not bound until you attach it (\`capability list\` counts it under boxes[].unmounted_tools).

  openbkn bkn capability attach <kn-id> --skill <skill-id>
  openbkn bkn capability attach <kn-id> --box <box-id> --tool <tool-id>[,<tool-id>]
  openbkn bkn capability attach <kn-id> --box <box-id> --all-tools
  openbkn bkn capability attach <kn-id> --mcp <mcp-id> --tool <tool-name>`,
    )
    .action(async (knId: string, opts, cmd: Command) => {
      const entries = capabilityEntries(opts);
      printJson(
        await clientFrom(cmd).kn.capabilityAttach(knId, entries, { branch: opts.branch }),
        outputOptions(cmd),
      );
    });
  capability
    .command("detach <kn-id> <binding-ids>")
    .description("Release bindings by id (comma-separated, from `capability list`)")
    .option("--branch <name>", "knowledge network branch (default: main)")
    .action(async (knId: string, ids: string, opts, cmd: Command) => {
      const bindingIds = csv(ids) ?? [];
      if (bindingIds.length === 0) throw new InputError("Name at least one binding id.");
      await clientFrom(cmd).kn.capabilityDetach(knId, bindingIds, { branch: opts.branch });
      printJson(
        { kn_id: knId, branch: opts.branch ?? "main", detached: bindingIds },
        outputOptions(cmd),
      );
    });

  // `bkn job …` is gone: the backend dropped KN-level build jobs, and index
  // builds are Vega build tasks now (`openbkn vega resource build`).

  bkn
    .command("push <directory>")
    .description("Pack a BKN directory into a tar and import it as a knowledge network")
    .option("--branch <name>", "target branch", "main")
    .option(
      "--import-mode <mode>",
      "import behavior: overwrite (compatibility default) | normal | ignore | replace",
      oneOf("--import-mode", [...IMPORT_MODES, "replace"]),
    )
    .option("-y, --yes", "with --import-mode replace, delete what the package leaves out")
    .option(
      "--overwrite-changes",
      "with --import-mode replace, also discard a versioned network's unpublished changes",
    )
    .option("--strict-mode", "require complete definitions and validate dependencies")
    .option("--no-strict-mode", "use non-strict archive import (compatibility default)")
    .option(
      "--binding-policy <policy>",
      "environment-local bindings: preserve (default) | detach",
      oneOf("--binding-policy", ["preserve", "detach"]),
    )
    .addHelpText(
      "after",
      `
What happens to a network that already exists:
  overwrite  Add and update what the package holds; delete nothing. An object type in the
             package also leaves every concept group where the package does not list it, so a
             package without concept_groups/ takes its object types out of all groups.
  normal     Refuse the import.
  ignore     Leave the network's definitions as they are.
  replace    Make the network equal to the package: overwrite, then delete every definition,
             group member and capability binding the package leaves out, in one transaction.
             Push first lists what would go, and stops unless --yes is given.

In every mode a package that leaves out a stored object metric version is refused.`,
    )
    .action(async (dir: string, opts, cmd: Command) => {
      if (opts.overwriteChanges && opts.importMode !== "replace") {
        throw new InputError("--overwrite-changes needs --import-mode replace.");
      }
      const declared = validateBknDirectory(dir).capabilities;
      const result = await clientFrom(cmd).kn.push(dir, {
        branch: opts.branch,
        importMode: opts.importMode,
        strictMode: typeof opts.strictMode === "boolean" ? opts.strictMode : undefined,
        bindingPolicy: opts.bindingPolicy,
        verifyIntegrity: true,
        onIntegrityWarning: (warning) => process.stderr.write(`warning: ${warning}\n`),
        onEditionWarning: (warning) => process.stderr.write(`warning: ${warning}\n`),
        overwriteChanges: opts.overwriteChanges,
        onReplace: (changes) => confirmReplace(changes, opts.yes === true),
      });
      warnUnboundCapabilities(result, declared);
      printJson(result, outputOptions(cmd));
    });
  bkn
    .command("pull <kn-id> [directory]")
    .description("Download a knowledge network as a BKN tar and extract it locally")
    .option("--branch <name>", "source branch", "main")
    .action(async (knId: string, dir: string | undefined, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.pull(knId, dir ?? knId, { branch: opts.branch }),
        outputOptions(cmd),
      );
    });

  bkn
    .command("relation-type-paths <kn-id>")
    .description("Query relation-type paths between object types (--body / --body-file JSON)")
    .option(
      "--body <json>",
      "request JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (bkn-backend)",
    )
    .option("--body-file <path>", "read request JSON from a file")
    .option("--branch <b>", "branch (default: main)")
    .addHelpText(
      "after",
      `
The body needs source_object_type_id, direction (forward | backward | bidirectional) and
path_length (1–3). The contract's enum spells the reverse direction \`reverse\`, but the
backend refuses it with 400 InvalidParameter.Direction; use \`backward\`.

  openbkn bkn relation-type-paths <kn-id> \\
    --body '{"source_object_type_id": "<ot-id>", "direction": "bidirectional", "path_length": 2}'`,
    )
    .action(async (knId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.relationTypePaths(knId, readBody(opts), { branch: opts.branch }),
        outputOptions(cmd),
      );
    });

  bkn
    .command("cypher <kn-id>")
    .description(
      "Answer a read-only Cypher query over the network's model, outside any Trace session",
    )
    .requiredOption(
      "--query <cypher>",
      "read-only Cypher: labels are object types, relationship types are relation types",
    )
    .option(
      "--params <json>",
      "values for $name placeholders, as a JSON object: '{\"floor\": 100}'",
    )
    .option("--branch <branch>", "knowledge network branch (default: main)")
    .addHelpText(
      "after",
      `
The compiler behind \`openbkn context run-cypher\`, called directly: the same subset,
the same limits, the same refusals naming the construct and its position. Answers
{columns, entries}; the generated SQL is never returned. Nothing is recorded in BKN
Trace — use context run-cypher when the query is part of a conversation an agent
should be able to account for.

  openbkn bkn cypher <kn-id> \\
    --query "MATCH (c:customer)<-[:rel_order_customer]-(o:order) RETURN c.city AS city, count(*) AS orders"`,
    )
    .action(async (knId: string, opts, cmd: Command) => {
      if (!opts.query.trim()) throw new InputError("--query must not be empty.");
      printJson(
        await clientFrom(cmd).kn.cypher(knId, opts.query, {
          branch: opts.branch,
          parameters: cypherParams(opts.params),
        }),
        outputOptions(cmd),
      );
    });

  bkn
    .command("resources")
    .description("List BKN-backend resources (knowledge networks) → {entries, total_count}")
    .option("--keyword <s>", "name keyword filter")
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--sort <field>", "sort field (default: name)")
    .option("--direction <dir>", "asc | desc", sortDirection)
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.bknResources({
          keyword: opts.keyword,
          limit: opts.limit,
          offset: opts.offset,
          sort: opts.sort,
          direction: opts.direction,
        }),
        outputOptions(cmd),
      );
    });

  bkn
    .command("migrate <export-file> <catalog-id>")
    .description("Preview or import a knowledge network with bindings to a target Vega catalog")
    .requiredOption("--id <new-network-id>", "new target knowledge network ID")
    .option("--name <name>", "target network name (default: exported name)")
    .option(
      "--mapping-file <file>",
      "JSON object mapping exported object IDs to target resource IDs",
    )
    .option("--apply", "create the network and apply compatible bindings")
    .action(async (file: string, catalogId: string, opts, cmd: Command) => {
      const report = await clientFrom(cmd).kn.migrate(readBody({ bodyFile: file }), {
        catalogId,
        networkId: opts.id,
        name: opts.name,
        resourceMap: opts.mappingFile
          ? z.record(z.string()).parse(readBody({ bodyFile: opts.mappingFile }))
          : undefined,
        apply: opts.apply,
      });
      printJson(report, outputOptions(cmd));
      if (
        report.mode === "apply" &&
        report.objects.some((object) => object.status.endsWith("_failed"))
      ) {
        process.exitCode = 1;
      }
    });

  bkn
    .command("create-from-catalog <catalog-id>")
    .description("Build a knowledge network from a Vega catalog's tables")
    .requiredOption("--name <name>", "knowledge network name")
    .option("--tables <list>", "comma-separated table names (default: all)")
    .option("--pk-map <map>", "explicit primary keys: '<table>:<col>[,<table>:<col>...]'")
    .option("--no-rollback", "keep a partially-created KN on failure")
    .action(async (catalogId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.createFromCatalog({
          catalogId,
          name: opts.name,
          tables: csv(opts.tables),
          pkMap: opts.pkMap ? parsePkMap(opts.pkMap) : undefined,
          noRollback: opts.rollback === false,
          onProgress: (m) => console.error(m),
        }),
        outputOptions(cmd),
      );
    });

  bkn
    .command("validate <directory>")
    .description("Validate a local BKN directory's structure (offline)")
    .action(async (dir: string, _opts, cmd: Command) => {
      const result = validateBknDirectory(dir);
      printJson(result, outputOptions(cmd));
      if (!result.valid) process.exitCode = 1;
    });

  const version = bkn
    .command("version")
    .description("Read, publish and manage knowledge-network versions (Professional)");
  for (const [verb, help] of [
    ["state", "Read versioning and draft revision"],
    ["list", "List published versions"],
    ["history", "Read version events"],
  ] as const) {
    version
      .command(`${verb} <kn-id>`)
      .description(help)
      .action(async (knId, _opts, cmd: Command) => {
        printJson(await clientFrom(cmd).kn.versions(knId)[verb](), outputOptions(cmd));
      });
  }
  version
    .command("get <kn-id> <version>")
    .description("Read one published version")
    .action(async (knId, number, _opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.versions(knId).get(positiveInt("version")(number)),
        outputOptions(cmd),
      );
    });
  for (const [verb, method, help] of [
    ["publish", "publish", "Publish the draft with expected running and draft revisions"],
    ["reset-draft", "resetDraft", "Reset the draft using its expected revision"],
  ] as const) {
    version
      .command(`${verb} <kn-id>`)
      .description(help)
      .option("--body <json>", "request JSON")
      .option("--body-file <path>", "read request JSON from a file")
      .option("--idempotency-key <key>", "retry key for this operation")
      .action(async (knId, opts, cmd: Command) => {
        const api = clientFrom(cmd).kn.versions(knId);
        const body = readBody(opts);
        const result =
          method === "publish"
            ? await api.publish(body as Parameters<typeof api.publish>[0], opts.idempotencyKey)
            : await api.resetDraft(
                body as Parameters<typeof api.resetDraft>[0],
                opts.idempotencyKey,
              );
        printJson(result, outputOptions(cmd));
      });
  }
  const events = bkn
    .command("event")
    .description("Read network events and rule checks (Professional)");
  events
    .command("list <kn-id>")
    .description("List event instances")
    .option("--event-type <id>", "filter by event class")
    .option("--status <status>", "filter by event status")
    .option("--cursor <cursor>", "continue a result page")
    .option("--limit <n>", "page size", positiveInt("--limit"))
    .action(async (knId, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn.events(knId).list({
          event_type: opts.eventType,
          status: opts.status,
          cursor: opts.cursor,
          limit: opts.limit,
        }),
        outputOptions(cmd),
      );
    });
  events
    .command("get <kn-id> <id>")
    .description("Read one event instance")
    .action(async (knId, id, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).kn.events(knId).get(id), outputOptions(cmd));
    });
  events
    .command("rule-checks <kn-id>")
    .description("List the last checks of rule event classes")
    .action(async (knId, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).kn.events(knId).ruleChecks(), outputOptions(cmd));
    });

  groupChildren(version, {
    READ: ["state", "list", "history", "get"],
    WRITE: ["publish", "reset-draft"],
  });
  groupChildren(events, { READ: ["list", "get", "rule-checks"] });

  groupChildren(bkn, {
    GROUPS: [
      "object-type",
      "relation-type",
      "action-type",
      "object-metric",
      "concept-group",
      "capability",
      "action-log",
      "action-schedule",
      "version",
      "event",
    ],
    READ: [
      "pull",
      "list",
      "get",
      "stats",
      "export",
      "search",
      "subgraph",
      "relation-type-paths",
      "cypher",
      "resources",
      "action-execution",
      "validate",
    ],
    WRITE: ["create", "update", "delete", "push", "migrate", "create-from-catalog"],
  });

  groupChildren(objectMetric, {
    READ: ["schema", "example", "capabilities", "list", "get", "versions"],
    RUN: ["validate", "preview", "trial", "query"],
    WRITE: [
      "create",
      "update",
      "delete-draft",
      "next-draft",
      "validate-saved",
      "publish",
      "deprecate",
    ],
  });
  guide(
    objectMetric,
    `OBJECT METRIC LIFECYCLE
  Run schema or example atomic offline to discover the definition format.
  capabilities returns the deployed registry versions and supported operations.
  Create or update a draft, validate-saved it, then publish that exact --metric-version.
  Read a versioned network draft with --kn-version draft and use its metric revision as --if-match.
  Publish the network draft separately to make the metric live on a versioned network.
  Query requires a published --metric-version; trial takes {definition, query} without saving.
  A completed validate with valid=false prints issues and exits with status 1.

FINDING METRIC IDS
  list --status published returns one page, not every metric. Check total_count
  and request later pages with --offset and --limit (maximum 500).`,
  );

  groupChildren(capability, {
    READ: ["list"],
    WRITE: ["attach", "detach"],
  });

  guide(
    bkn,
    `WHERE IDS COME FROM
  \`list\` gives kn ids; \`object-type list <kn-id>\` and \`search <kn-id> "<q>"\` give the rest.

SEARCH VS THE MCP SIDE
  \`search\` recalls instance rows from one sentence and ships the object-type definitions
  needed to read them — start here when you do not know the schema yet. It only reaches
  properties indexed for match/knn, so an unindexed object type yields nothing, and no hits
  comes back as empty nodes with a message rather than an error. For schema alone use
  \`openbkn context search-schema\`; for a structured filter use \`object-type query\`.
  Object-type reads may omit data_properties when there are none; treat omission as an
  empty property list.

EDITING SCHEMA AS FILES
  pull <kn-id> ./dir  ->  edit  ->  validate ./dir  ->  push ./dir
  \`validate\` is offline and catches structure errors before the upload.
  network.bkn may declare the skills and tools the network depends on under
  \`capabilities:\`. push binds them by id, then by name; one this platform cannot
  resolve is skipped, not fatal, and push lists every skip on stderr.

CAPABILITIES
  \`capability list <kn-id>\` shows what a network has bound — the set Context Loader
  recalls skills and tools from; a network with nothing bound recalls nothing.

REQUEST BODIES
  create/update take a definition; query/execute/dry-run take a query. Both are documented
  at https://openbkn-ai.github.io/bkn-foundry/ — definitions under bkn-backend, reads and
  executions under ontology-query. Each command's --body flag names its own module.

CREATING FROM DATA
  create-from-catalog <catalog-id> --name "<n>" builds a network from a Vega catalog,
  then \`openbkn vega resource build <resource-id>\` produces the index. There is no
  whole-network build.

MIGRATING AN EXPORT
  \`get <kn-id> --export\` produces the JSON for \`migrate <export-file> <catalog-id> --id <new-id>\`.
  Inspect the preview before adding --apply. A --mapping-file maps exported object type IDs
  to resource IDs from the selected catalog. Any unresolved bindings stay detached.
  Review the per-object report after apply, including sample query and dependency results.`,
  );
  return group(bkn, "DATA & KNOWLEDGE");
}

function registerObjectMetricCommands(bkn: Command): Command {
  const metric = bkn
    .command("object-metric")
    .description("Versioned object metrics — author, publish, query (Professional)");
  const branch = (command: Command) =>
    command.option("--branch <b>", "knowledge network branch (default: main)");
  const read = (command: Command) =>
    branch(command)
      .option(
        "--kn-version <version>",
        "running, draft, or a published network version",
        (value: string) =>
          value === "running" || value === "draft" ? value : positiveInt("--kn-version")(value),
      )
      .option("--draft-revision <n>", "expected network draft revision", (value: string) =>
        BigInt(value),
      );
  const body = (command: Command) =>
    command
      .option("--body <json>", "JSON body")
      .option("--body-file <path>", "read JSON body from a file");
  const version = (command: Command) =>
    command.requiredOption(
      "--metric-version <n>",
      "immutable or draft metric version",
      positiveInt("--metric-version"),
    );

  metric
    .command("schema")
    .description("Print the Object Metric V1 authoring JSON Schema (offline)")
    .action((_opts, cmd: Command) =>
      printJson(getObjectMetricAuthoringSchema(), outputOptions(cmd)),
    );
  metric
    .command("example <kind>")
    .description("Print a complete definition example (offline)")
    .action((kind: string, _opts, cmd: Command) => {
      printJson(
        getObjectMetricExample(oneOf("kind", ["atomic", "derived", "composite"] as const)(kind)),
        outputOptions(cmd),
      );
    });
  metric
    .command("capabilities")
    .description("Read the deployed metric registries and supported operations")
    .action(async (_opts, cmd: Command) =>
      printJson(await clientFrom(cmd).kn.objectMetricCapabilities(), outputOptions(cmd)),
    );

  read(
    metric
      .command("list <kn-id>")
      .description("List one page of latest object-metric versions")
      .option("--owner-object-type-id <id>", "filter by owning object type")
      .option(
        "--metric-type <type>",
        "atomic | derived | composite",
        oneOf("--metric-type", ["atomic", "derived", "composite"] as const),
      )
      .option(
        "--status <status>",
        "draft | validated | published | deprecated",
        oneOf("--status", ["draft", "validated", "published", "deprecated"] as const),
      )
      .option("--keyword <text>", "search code or name")
      .option("--offset <n>", "page offset", nonNegativeInt("--offset"))
      .option("--limit <n>", "page size (maximum 500)", positiveInt("--limit", 500)),
  ).action(async (knId: string, opts, cmd: Command) => {
    printJson(await clientFrom(cmd).kn.objectMetricList(knId, opts), outputOptions(cmd));
  });
  read(
    metric
      .command("get <kn-id> <metric-id>")
      .description("Get one metric, optionally at a version")
      .option("--metric-version <n>", "specific version", positiveInt("--metric-version")),
  ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricGet(knId, metricId, {
        ...opts,
        version: opts.metricVersion,
      }),
      outputOptions(cmd),
    );
  });
  branch(
    body(metric.command("create <kn-id>").description("Create one object-metric draft")),
  ).action(async (knId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricCreate(
        knId,
        readBody(opts) as ObjectMetricDraftInput,
        opts,
      ),
      outputOptions(cmd),
    );
  });
  branch(
    body(
      version(
        metric
          .command("update <kn-id> <metric-id>")
          .description("Replace one draft definition; published versions are immutable")
          .option("--if-match <revision>", "metric revision required for a versioned network"),
      ),
    ),
  ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricUpdate(
        knId,
        metricId,
        readBody(opts) as ObjectMetricDraftInput,
        {
          ...opts,
          version: opts.metricVersion,
        },
      ),
      outputOptions(cmd),
    );
  });
  branch(
    version(
      metric
        .command("delete-draft <kn-id> <metric-id>")
        .description("Delete one draft version; published versions cannot be deleted")
        .option("--if-match <revision>", "metric revision on a versioned network")
        .option(
          "--expected-draft-revision <n>",
          "alternative network draft revision",
          (value: string) => BigInt(value),
        ),
    ),
  ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricDeleteDraft(knId, metricId, {
        ...opts,
        version: opts.metricVersion,
      }),
      outputOptions(cmd),
    );
  });
  branch(
    body(
      metric
        .command("validate <kn-id>")
        .description("Validate an unsaved definition without persisting it"),
    ),
  ).action(async (knId: string, opts, cmd: Command) => {
    const result = await clientFrom(cmd).kn.objectMetricValidate(knId, readBody(opts), opts);
    printJson(result, outputOptions(cmd));
    if (!result.valid) process.exitCode = 1;
  });
  branch(
    body(
      metric
        .command("preview <kn-id>")
        .description("Validate and inspect the output schema without saving"),
    ),
  ).action(async (knId: string, opts, cmd: Command) => {
    const result = await clientFrom(cmd).kn.objectMetricPreview(knId, readBody(opts), opts);
    printJson(result, outputOptions(cmd));
    if ((result as { validation?: { valid?: boolean } }).validation?.valid === false)
      process.exitCode = 1;
  });
  branch(
    body(
      metric
        .command("trial <kn-id>")
        .description("Evaluate an unpublished {definition, query} without saving"),
    ),
  ).action(async (knId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricTrial(
        knId,
        readBody(opts) as unknown as ObjectMetricTrial,
        opts,
      ),
      outputOptions(cmd),
    );
  });
  branch(
    body(
      version(
        metric
          .command("query <kn-id> <metric-id>")
          .description("Query one immutable published object-metric version"),
      ),
    ),
  ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricQuery(
        knId,
        metricId,
        readBody(opts) as ObjectMetricQuery,
        {
          ...opts,
          version: opts.metricVersion,
        },
      ),
      outputOptions(cmd),
    );
  });
  branch(
    metric.command("versions <kn-id> <metric-id>").description("List all metric versions"),
  ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricVersions(knId, metricId, opts),
      outputOptions(cmd),
    );
  });
  branch(
    metric
      .command("next-draft <kn-id> <metric-id>")
      .description("Create a new draft from the latest published version"),
  ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).kn.objectMetricNextDraft(knId, metricId, opts),
      outputOptions(cmd),
    );
  });
  for (const [name, method] of [
    ["validate-saved", "objectMetricValidateSaved"],
    ["publish", "objectMetricPublish"],
    ["deprecate", "objectMetricDeprecate"],
  ] as const) {
    branch(
      version(
        metric
          .command(`${name} <kn-id> <metric-id>`)
          .description(`${name} one object-metric version`),
      ),
    ).action(async (knId: string, metricId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).kn[method](knId, metricId, { ...opts, version: opts.metricVersion }),
        outputOptions(cmd),
      );
    });
  }
  return metric;
}
