// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** `openbkn vega …` — Catalog reads + index BuildTask. */
import { Command } from "commander";
import type { APIDefinition } from "../api/api-definition.js";
import {
  type CompositeLogicalViewDefinition,
  type PreviewResourceRequest,
  ResourceCategory,
  type ResourceIndexConfig,
  type ResourceProperty,
  type ResourcePropertyUpdate,
  type SQLQueryViewDefinition,
  parsePreviewedViewSchema,
} from "../api/resources.js";
import {
  DiscoverScheduleSort,
  DiscoverStrategy,
  DiscoverTaskSort,
  DiscoverTaskTriggerType,
  VegaTaskStatus,
} from "../api/vega-discovery.js";
import {
  SemanticUnderstandingApplyMode,
  SemanticUnderstandingScope,
  SemanticUnderstandingTaskSort,
} from "../api/vega-semantic.js";
import {
  BuildMode,
  type BuildTask,
  BuildTaskExecuteType,
  BuildTaskKeys,
  BuildTaskSort,
  BuildTaskStatus,
  type CatalogHealthCheckScheduleConfig,
  CatalogHealthCheckStatus,
  ConnectorCategory,
  ConnectorMode,
  type RawQueryRequest,
  SortDirection,
} from "../api/vega.js";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import { buildTaskState, isBuildTaskUnsuccessful } from "../resources/vega.js";
import { DEFAULT_LIST_LIMIT, DEFAULT_QUERY_LIMIT } from "../types.js";
import { buildProgressReporter } from "../utils/build-progress.js";
import { InputError, WaitTimeoutError } from "../utils/errors.js";
import { parseBigIntJSON, parsePreciseJSON } from "../utils/json-bigint.js";
import { printJson, printTable } from "../utils/output.js";
import { clientFrom, csv, oneOf, outputOptions } from "./_shared.js";
import {
  addResourceListOptions,
  addResourceQueryOptions,
  keepAliveSec,
  resourceListOptionsFrom,
  resourceQueryOptionsFrom,
} from "./resource.js";

const int = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new InputError(`expected an integer, received "${value}"`);
  }
  return parsed;
};
const nonNegativeInt =
  (flag: string) =>
  (value: string): number => {
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) {
      throw new InputError(`${flag} must be an integer 0 or greater (got '${value}')`);
    }
    return parsed;
  };
const seconds = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InputError(
      `--timeout must be a whole number of seconds (0 = no limit), received "${value}"`,
    );
  }
  return parsed;
};

/**
 * Wait on a BuildTask with a progress line on stderr, then print where it
 * ended. The command fails unless the task completed: a build that failed, was
 * stopped, or outlived the wait must not exit 0, or a script reads it as built.
 * The task is printed either way, so its id and state are there to act on.
 */
async function waitAndReport(
  cmd: Command,
  wait: (onProgress: (task: BuildTask) => void) => Promise<BuildTask>,
): Promise<void> {
  const progress = buildProgressReporter();
  let task: BuildTask;
  try {
    task = await wait((t) => progress.update(t));
  } catch (err) {
    progress.end();
    if (err instanceof WaitTimeoutError) printJson(err.last, outputOptions(cmd));
    throw err;
  }
  progress.end();
  printJson(task, outputOptions(cmd));
  if (isBuildTaskUnsuccessful(task)) {
    const reason = (task as { error_msg?: unknown }).error_msg;
    throw new Error(
      `BuildTask ${task.id} ended ${buildTaskState(task)}${typeof reason === "string" && reason ? `: ${reason}` : "."}`,
    );
  }
}

const expectedUpdateTime = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InputError("--expected-update-time must be a positive integer timestamp");
  }
  return parsed;
};
const confidenceThreshold = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new InputError("--confidence-threshold must be a number between 0 and 1");
  }
  return parsed;
};
const bool = (value: string): boolean => {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new InputError("boolean value must be true or false");
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJsonObject = (
  value: string,
  flag: string,
  parse = parseBigIntJSON,
): Record<string, unknown> => {
  let parsed: unknown;
  try {
    parsed = parse(value);
  } catch {
    throw new InputError(`${flag} must be valid JSON`);
  }
  if (!isRecord(parsed)) {
    throw new InputError(`${flag} must be a JSON object`);
  }
  return parsed;
};

function prepareConnectorConfig(value: string) {
  const config = parseJsonObject(value, "--connector-config");
  return (connectorType: string) => {
    if (connectorType !== "http") return config;

    const precise = parseJsonObject(value, "--connector-config", parsePreciseJSON);
    // The connector's options and HTTP status codes require integer JSON tokens.
    if (Object.hasOwn(config, "options")) precise.options = config.options;
    const login = config.login_request;
    const preciseLogin = precise.login_request;
    if (isRecord(login) && isRecord(preciseLogin)) {
      const rule = login.success_rule;
      const preciseRule = preciseLogin.success_rule;
      if (isRecord(rule) && isRecord(preciseRule) && Object.hasOwn(rule, "http_status")) {
        preciseRule.http_status = rule.http_status;
      }
    }
    return precise;
  };
}

const parseJsonArray = (value: string, flag: string): Record<string, unknown>[] => {
  let parsed: unknown;
  try {
    parsed = parsePreciseJSON(value);
  } catch {
    throw new InputError(`${flag} must be valid JSON`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.some((item) => typeof item !== "object" || item === null || Array.isArray(item))
  ) {
    throw new InputError(`${flag} must be a JSON array of objects`);
  }
  return parsed as Record<string, unknown>[];
};

function parseBuildTaskKeys(value?: string): BuildTaskKeys {
  if (value === undefined) {
    throw new InputError("--keys is required for --execute-type keys");
  }
  const parsed = BuildTaskKeys.safeParse(parseJsonArray(value, "--keys"));
  if (!parsed.success) {
    throw new InputError(
      "--keys must be a non-empty array of primary-key objects with string or integer values",
    );
  }
  return parsed.data;
}

function parseResourceProperties(value: string, update: true): ResourcePropertyUpdate[];
function parseResourceProperties(value: string): ResourceProperty[];
function parseResourceProperties(value: string, update = false): ResourceProperty[] {
  return parseJsonArray(value, "--schema-definition").map((property) => {
    if (typeof property.name !== "string" || property.name.length === 0) {
      throw new InputError("--schema-definition properties must have a non-empty string name");
    }
    if (update && typeof property.filterable !== "boolean") {
      throw new InputError("--schema-definition field filterable must be an explicit boolean");
    }
    return property as unknown as ResourceProperty;
  });
}

const healthCheckSchedule = (
  mode?: string,
  cronExpr?: string,
): CatalogHealthCheckScheduleConfig | undefined => {
  if (!mode) {
    if (cronExpr) throw new InputError("a health-check cron expression requires enabled mode");
    return undefined;
  }
  if (mode === "enabled") {
    if (!cronExpr) {
      throw new InputError("a health-check cron expression is required in enabled mode");
    }
    return { mode, cronExpr };
  }
  if (mode === "inherit" || mode === "disabled") {
    if (cronExpr) {
      throw new InputError("a health-check cron expression is only valid in enabled mode");
    }
    return { mode };
  }
  throw new InputError("health-check mode must be inherit, enabled, or disabled");
};

const buildTaskStatuses = (raw?: string): BuildTaskStatus[] | undefined => {
  if (raw === undefined) return undefined;
  const statuses = csv(raw);
  if (!statuses?.length) {
    throw new InputError("--status must include at least one build status");
  }
  return statuses.map((status) => {
    const parsed = BuildTaskStatus.safeParse(status);
    if (!parsed.success) {
      throw new InputError(
        `invalid build status "${status}"; expected one of ${BuildTaskStatus.options.join(", ")}`,
      );
    }
    return parsed.data;
  });
};

const buildTaskSort = (raw?: string): BuildTaskSort | undefined => {
  if (raw === undefined) return undefined;
  const parsed = BuildTaskSort.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid build task sort "${raw}"; expected one of ${BuildTaskSort.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const buildTaskExecuteType = (raw?: string): BuildTaskExecuteType | undefined => {
  if (raw === undefined) return undefined;
  const parsed = BuildTaskExecuteType.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid build task execute type "${raw}"; expected one of ${BuildTaskExecuteType.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const discoverStrategy = (raw?: string): DiscoverStrategy | undefined => {
  if (raw === undefined) return undefined;
  const parsed = DiscoverStrategy.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid discover strategy "${raw}"; expected one of ${DiscoverStrategy.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const requiredDiscoverStrategy = (raw: string): DiscoverStrategy =>
  discoverStrategy(raw) as DiscoverStrategy;

const taskStatuses = (raw?: string): VegaTaskStatus[] | undefined => {
  if (raw === undefined) return undefined;
  const values = csv(raw);
  if (!values?.length) throw new InputError("--status must include at least one task status");
  return values.map((value) => {
    const parsed = VegaTaskStatus.safeParse(value);
    if (!parsed.success) {
      throw new InputError(
        `invalid task status "${value}"; expected one of ${VegaTaskStatus.options.join(", ")}`,
      );
    }
    return parsed.data;
  });
};

const semanticScope = (raw?: string): SemanticUnderstandingScope | undefined => {
  if (raw === undefined) return undefined;
  const parsed = SemanticUnderstandingScope.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid semantic task scope "${raw}"; expected one of ${SemanticUnderstandingScope.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const semanticApplyMode = (raw?: string): SemanticUnderstandingApplyMode | undefined => {
  if (raw === undefined) return undefined;
  const parsed = SemanticUnderstandingApplyMode.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid semantic apply mode "${raw}"; expected one of ${SemanticUnderstandingApplyMode.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const discoverScheduleSort = (raw?: string): DiscoverScheduleSort | undefined => {
  if (raw === undefined) return undefined;
  const parsed = DiscoverScheduleSort.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid discover schedule sort "${raw}"; expected one of ${DiscoverScheduleSort.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const discoverTaskSort = (raw?: string): DiscoverTaskSort | undefined => {
  if (raw === undefined) return undefined;
  const parsed = DiscoverTaskSort.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid discover task sort "${raw}"; expected one of ${DiscoverTaskSort.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const discoverTaskTriggerType = (raw?: string): DiscoverTaskTriggerType | undefined => {
  if (raw === undefined) return undefined;
  const parsed = DiscoverTaskTriggerType.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid discover task trigger type "${raw}"; expected one of ${DiscoverTaskTriggerType.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const semanticTaskSort = (raw?: string): SemanticUnderstandingTaskSort | undefined => {
  if (raw === undefined) return undefined;
  const parsed = SemanticUnderstandingTaskSort.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid semantic task sort "${raw}"; expected one of ${SemanticUnderstandingTaskSort.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const sortDirection = (raw?: string): SortDirection | undefined => {
  if (raw === undefined) return undefined;
  const parsed = SortDirection.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid sort direction "${raw}"; expected one of ${SortDirection.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const connectorMode = (raw?: string) => {
  if (raw === undefined) return undefined;
  const parsed = ConnectorMode.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid connector mode "${raw}"; expected one of ${ConnectorMode.options.join(", ")}`,
    );
  }
  return parsed.data;
};

const connectorCategory = (raw?: string) => {
  if (raw === undefined) return undefined;
  const parsed = ConnectorCategory.safeParse(raw);
  if (!parsed.success) {
    throw new InputError(
      `invalid connector category "${raw}"; expected one of ${ConnectorCategory.options.join(", ")}`,
    );
  }
  return parsed.data;
};

export function vegaCommand(): Command {
  const vega = new Command("vega").description(
    "Data sources: catalogs, connectors, SQL, index builds",
  );

  const catalog = vega.command("catalog").description("Catalog entries");
  catalog
    .command("list")
    .description("List catalog entries")
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--name <s>", "filter by name")
    .option("--tag <s>", "filter by tag")
    .option(
      "--type <type>",
      "filter by catalog type: physical | logical",
      oneOf("--type", ["physical", "logical"] as const),
    )
    .option("--connector-type <type>", "filter by connector type")
    .option("--enabled <bool>", "filter by enabled state: true | false", bool)
    .option(
      "--health-check-status <s>",
      `filter by health status: ${CatalogHealthCheckStatus.options.join(" | ")}`,
      oneOf("--health-check-status", CatalogHealthCheckStatus.options),
    )
    .option(
      "--sort <field>",
      "sort field: name | create_time | update_time",
      oneOf("--sort", ["name", "create_time", "update_time"] as const),
    )
    .option(
      "--direction <dir>",
      "sort direction: asc | desc",
      oneOf("--direction", SortDirection.options),
    )
    .action(async (_opts, cmd: Command) => {
      const o = cmd.optsWithGlobals();
      const data = await clientFrom(cmd).vega.catalogs({
        limit: o.limit,
        offset: o.offset,
        name: o.name,
        tag: o.tag,
        type: o.type,
        connectorType: o.connectorType,
        enabled: o.enabled,
        healthCheckStatus: o.healthCheckStatus,
        sort: o.sort,
        direction: o.direction,
      });
      printJson(data, outputOptions(cmd));
    });
  catalog
    .command("get <id>")
    .description("Get a catalog by id")
    .option("--precise-numbers", "retain exact decimal configuration numbers")
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.getCatalog(id, { preciseNumbers: opts.preciseNumbers === true }),
        outputOptions(cmd),
      );
    });
  catalog
    .command("stats")
    .description("Count visible catalogs by catalog and connector type")
    .option("--name <s>", "filter by catalog name before aggregation")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.catalogConnectorTypeStats({ name: opts.name }),
        outputOptions(cmd),
      );
    });
  catalog
    .command("resources <id>")
    .description("List resources under a catalog")
    .option(
      "--category <c>",
      `filter by category: ${ResourceCategory.options.join(" | ")}`,
      oneOf("--category", ResourceCategory.options),
    )
    .option(
      "--limit <n>",
      `page size (default ${DEFAULT_LIST_LIMIT}); page with --offset against total_count`,
      int,
    )
    .option("--offset <n>", "page offset", nonNegativeInt("--offset"), 0)
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.catalogResources(id, opts.category, opts.limit, opts.offset),
        outputOptions(cmd),
      );
    });
  catalog
    .command("health <id>")
    .description("Health-status for a catalog")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.catalogHealth(id), outputOptions(cmd));
    });
  catalog
    .command("create")
    .description("Create a catalog (data source)")
    .requiredOption("--name <s>", "catalog name")
    .option("--connector-type <s>", "connector type (e.g. mysql); required unless --built-in")
    .option("--connector-config <json>", "connector config JSON; not allowed with --built-in")
    .option("--id <id>", "explicit catalog id")
    .option("--tags <t1,t2>", "comma-separated tags")
    .option("--description <s>", "description")
    .option("--enabled", "create enabled (default: disabled)")
    .option("--built-in", "create a built-in (logical) catalog, with no connector")
    .option("--allow-unhealthy", "save the catalog when its connection test fails")
    .option("--health-check-mode <mode>", "health schedule: inherit | enabled | disabled")
    .option("--health-check-cron <expr>", "cron expression for enabled health checks")
    .action(async (opts, cmd: Command) => {
      if (opts.builtIn && (opts.connectorType || opts.connectorConfig)) {
        throw new InputError(
          "--built-in creates a logical catalog: omit --connector-type and --connector-config",
        );
      }
      if (!opts.builtIn && !opts.connectorType) {
        throw new InputError("--connector-type is required unless --built-in");
      }
      const connectorConfig =
        opts.connectorConfig === undefined
          ? undefined
          : prepareConnectorConfig(opts.connectorConfig)(opts.connectorType);
      printJson(
        await clientFrom(cmd).vega.createCatalog(
          {
            id: opts.id,
            name: opts.name,
            connectorType: opts.connectorType,
            connectorConfig,
            tags: opts.tags
              ? String(opts.tags)
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean)
              : undefined,
            description: opts.description,
            enabled: Boolean(opts.enabled),
            builtIn: opts.builtIn ? true : undefined,
            healthCheckSchedule: healthCheckSchedule(opts.healthCheckMode, opts.healthCheckCron),
          },
          { allowUnhealthy: opts.allowUnhealthy ? true : undefined },
        ),
        outputOptions(cmd),
      );
    });
  catalog
    .command("update <id>")
    .description(
      "Update a catalog; fields you leave out keep their current values (read, then full PUT)",
    )
    .option("--name <s>", "catalog name")
    .option("--connector-type <s>", "connector type")
    .option("--enabled <bool>", "current enabled state (must match; use enable/disable)", bool)
    .option("--connector-config <json>", "connector config JSON (sent only when given)")
    .option("--tags <t1,t2>", "comma-separated tags")
    .option("--description <s>", "description")
    .option(
      "--expected-update-time <ms>",
      "optimistic-lock update time (default: the update_time read before the PUT)",
      expectedUpdateTime,
    )
    .option("--allow-unhealthy", "save the update when its connection test fails")
    .action(async (id: string, opts, cmd: Command) => {
      const hasPatch = [
        opts.name,
        opts.connectorType,
        opts.enabled,
        opts.connectorConfig,
        opts.tags,
        opts.description,
      ].some((value) => value !== undefined);
      if (!hasPatch) throw new InputError("provide at least one catalog field to update");
      const connectorConfig = opts.connectorConfig
        ? prepareConnectorConfig(opts.connectorConfig)
        : undefined;
      printJson(
        await clientFrom(cmd).vega.updateCatalog(
          id,
          {
            name: opts.name,
            connectorType: opts.connectorType,
            connectorConfig,
            tags: opts.tags
              ? String(opts.tags)
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean)
              : undefined,
            description: opts.description,
            enabled: opts.enabled,
            expectedUpdateTime: opts.expectedUpdateTime,
          },
          { allowUnhealthy: opts.allowUnhealthy ? true : undefined },
        ),
        outputOptions(cmd),
      );
    });
  catalog
    .command("enable <id>")
    .description("Enable a catalog (required before discovery)")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.enableCatalog(id), outputOptions(cmd));
    });
  catalog
    .command("disable <id>")
    .description("Disable a catalog")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.disableCatalog(id), outputOptions(cmd));
    });
  catalog
    .command("delete <id>")
    .description("Delete a catalog")
    .option("--dry-run", "preview deletion impact without changing data")
    .action(async (id: string, opts, cmd: Command) => {
      const result = opts.dryRun
        ? await clientFrom(cmd).vega.deleteCatalog(id, { dryRun: true })
        : await clientFrom(cmd).vega.deleteCatalog(id);
      printJson(result, outputOptions(cmd));
    });
  catalog
    .command("test-connection <id>")
    .description("Test a catalog connection")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.testCatalogConnection(id), outputOptions(cmd));
    });
  catalog
    .command("test-connection-config")
    .description("Test an unpersisted catalog connection configuration")
    .requiredOption("--connector-type <s>", "connector type")
    .requiredOption("--connector-config <json>", "connector config JSON")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.testCatalogConnectionConfig({
          connectorType: opts.connectorType,
          connectorConfig: prepareConnectorConfig(opts.connectorConfig)(opts.connectorType),
        }),
        outputOptions(cmd),
      );
    });
  catalog
    .command("health-check-schedule <id>")
    .description("Get a catalog health-check schedule")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.catalogHealthCheckSchedule(id), outputOptions(cmd));
    });
  catalog
    .command("set-health-check-schedule <id>")
    .description("Update a catalog health-check schedule")
    .requiredOption("--mode <mode>", "health schedule: inherit | enabled | disabled")
    .option("--cron <expr>", "cron expression for enabled health checks")
    .requiredOption(
      "--expected-update-time <ms>",
      "optimistic-lock update time",
      expectedUpdateTime,
    )
    .action(async (id: string, opts, cmd: Command) => {
      const schedule = healthCheckSchedule(opts.mode, opts.cron);
      if (!schedule) throw new InputError("--mode is required");
      printJson(
        await clientFrom(cmd).vega.updateCatalogHealthCheckSchedule(id, {
          ...schedule,
          expectedUpdateTime: opts.expectedUpdateTime,
        }),
        outputOptions(cmd),
      );
    });
  catalog
    .command("discover <id>")
    .description("Trigger catalog resource discovery")
    .option("--strategy <strategy>", `strategy: ${DiscoverStrategy.options.join(" | ")}`)
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.discoverCatalog(id, {
          strategy: discoverStrategy(opts.strategy),
        }),
        outputOptions(cmd),
      );
    });

  const discoverSchedule = vega
    .command("discover-schedule")
    .description("Resource discovery schedules");
  discoverSchedule
    .command("list")
    .description("List discovery schedules")
    .option("--name <s>", "filter by name")
    .option("--catalog-id <id>", "filter by catalog id")
    .option("--enabled <bool>", "filter by enabled state", bool)
    .option("--strategy <strategy>", `strategy: ${DiscoverStrategy.options.join(" | ")}`)
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--sort <field>", "name | create_time | update_time | next_run")
    .option("--direction <dir>", "asc | desc")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.discoverSchedules({
          name: opts.name,
          catalogId: opts.catalogId,
          enabled: opts.enabled,
          strategy: discoverStrategy(opts.strategy),
          limit: opts.limit,
          offset: opts.offset,
          sort: discoverScheduleSort(opts.sort),
          direction: sortDirection(opts.direction),
        }),
        outputOptions(cmd),
      );
    });
  discoverSchedule
    .command("get <id>")
    .description("Get a discovery schedule")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.getDiscoverSchedule(id), outputOptions(cmd));
    });
  discoverSchedule
    .command("create")
    .description("Create a discovery schedule")
    .requiredOption("--name <s>", "schedule name")
    .requiredOption("--catalog-id <id>", "catalog id")
    .requiredOption("--cron <expr>", "five-field cron expression")
    .option("--start-time <ms>", "start time (0 = no lower bound)", nonNegativeInt("--start-time"))
    .option("--end-time <ms>", "end time (0 = no upper bound)", nonNegativeInt("--end-time"))
    .option("--enabled", "create enabled")
    .option("--strategy <strategy>", `strategy: ${DiscoverStrategy.options.join(" | ")}`)
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.createDiscoverSchedule({
          name: opts.name,
          catalogId: opts.catalogId,
          cronExpr: opts.cron,
          startTime: opts.startTime,
          endTime: opts.endTime,
          enabled: opts.enabled ? true : undefined,
          strategy: discoverStrategy(opts.strategy),
        }),
        outputOptions(cmd),
      );
    });
  discoverSchedule
    .command("update <id>")
    .description("Fully update a discovery schedule")
    .requiredOption("--name <s>", "schedule name")
    .requiredOption("--catalog-id <id>", "current catalog id")
    .requiredOption("--cron <expr>", "five-field cron expression")
    .requiredOption("--enabled <bool>", "current enabled state", bool)
    .requiredOption(
      "--start-time <ms>",
      "start time (0 = no lower bound)",
      nonNegativeInt("--start-time"),
    )
    .requiredOption(
      "--end-time <ms>",
      "end time (0 = no upper bound)",
      nonNegativeInt("--end-time"),
    )
    .requiredOption("--strategy <strategy>", `strategy: ${DiscoverStrategy.options.join(" | ")}`)
    .requiredOption(
      "--expected-update-time <ms>",
      "optimistic-lock update time",
      expectedUpdateTime,
    )
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.updateDiscoverSchedule(id, {
          name: opts.name,
          catalogId: opts.catalogId,
          cronExpr: opts.cron,
          enabled: opts.enabled,
          startTime: opts.startTime,
          endTime: opts.endTime,
          strategy: requiredDiscoverStrategy(opts.strategy),
          expectedUpdateTime: opts.expectedUpdateTime,
        }),
        outputOptions(cmd),
      );
    });
  for (const action of ["enable", "disable", "delete"] as const) {
    discoverSchedule
      .command(`${action} <id>`)
      .description(`${action[0]?.toUpperCase()}${action.slice(1)} a discovery schedule`)
      .action(async (id: string, _opts, cmd: Command) => {
        const api = clientFrom(cmd).vega;
        const result =
          action === "enable"
            ? await api.enableDiscoverSchedule(id)
            : action === "disable"
              ? await api.disableDiscoverSchedule(id)
              : await api.deleteDiscoverSchedule(id);
        printJson(result, outputOptions(cmd));
      });
  }

  const discoverTask = vega.command("discover-task").description("Resource discovery tasks");
  discoverTask
    .command("list")
    .description("List discovery tasks")
    .option("--catalog-id <id>", "filter by catalog id")
    .option("--resource-id <id>", "filter by resource id")
    .option("--schedule-id <id>", "filter by schedule id")
    .option("--status <status>", `comma-separated: ${VegaTaskStatus.options.join(" | ")}`)
    .option("--strategy <strategy>", `strategy: ${DiscoverStrategy.options.join(" | ")}`)
    .option("--trigger-type <type>", "manual | scheduled")
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--sort <field>", "create_time | start_time | finish_time | last_progress_time")
    .option("--direction <dir>", "asc | desc")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.discoverTasks({
          catalogId: opts.catalogId,
          resourceId: opts.resourceId,
          scheduleId: opts.scheduleId,
          status: taskStatuses(opts.status),
          strategy: discoverStrategy(opts.strategy),
          triggerType: discoverTaskTriggerType(opts.triggerType),
          limit: opts.limit,
          offset: opts.offset,
          sort: discoverTaskSort(opts.sort),
          direction: sortDirection(opts.direction),
        }),
        outputOptions(cmd),
      );
    });
  discoverTask
    .command("get <id>")
    .description("Get a discovery task")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.getDiscoverTask(id), outputOptions(cmd));
    });
  discoverTask
    .command("delete <ids...>")
    .description("Delete completed discovery tasks")
    .option("--ignore-missing", "ignore missing task ids")
    .action(async (ids: string[], opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.deleteDiscoverTasks(ids, {
          ignoreMissing: opts.ignoreMissing,
        }),
        outputOptions(cmd),
      );
    });

  const semanticTask = vega.command("semantic-task").description("Semantic-understanding tasks");
  semanticTask
    .command("list")
    .description("List semantic-understanding tasks")
    .option("--scope <scope>", `scope: ${SemanticUnderstandingScope.options.join(" | ")}`)
    .option("--catalog-id <id>", "filter by catalog id")
    .option("--resource-id <id>", "filter by resource id")
    .option("--status <status>", `comma-separated: ${VegaTaskStatus.options.join(" | ")}`)
    .option(
      "--apply-mode <mode>",
      `apply mode: ${SemanticUnderstandingApplyMode.options.join(" | ")}`,
    )
    .option("--applied <bool>", "filter by applied state", bool)
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--sort <field>", "create_time | start_time | finish_time")
    .option("--direction <dir>", "asc | desc")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.semanticUnderstandingTasks({
          scope: semanticScope(opts.scope),
          catalogId: opts.catalogId,
          resourceId: opts.resourceId,
          status: taskStatuses(opts.status),
          applyMode: semanticApplyMode(opts.applyMode),
          applied: opts.applied,
          limit: opts.limit,
          offset: opts.offset,
          sort: semanticTaskSort(opts.sort),
          direction: sortDirection(opts.direction),
        }),
        outputOptions(cmd),
      );
    });
  semanticTask
    .command("create")
    .description("Create a semantic-understanding task")
    .requiredOption("--scope <scope>", "resource | catalog")
    .option("--catalog-id <id>", "catalog id")
    .option("--resource-id <id>", "resource id")
    .option("--apply-mode <mode>", "dry_run | fill_empty | force")
    .option("--confidence-threshold <n>", "minimum confidence (0..1)", confidenceThreshold)
    .option(
      "--language <language>",
      "generated metadata language: zh-CN | en-US; omitted uses server language",
    )
    .option("--include-sample-rows", "include resource sample rows")
    .option("--sample-max-rows <n>", "sample row limit", int)
    .action(async (opts, cmd: Command) => {
      const scope = semanticScope(opts.scope);
      if (!scope) throw new InputError("--scope is required");
      const applyMode = semanticApplyMode(opts.applyMode);
      if (scope === "catalog" && !opts.catalogId) {
        throw new InputError("--catalog-id is required for catalog scope");
      }
      if (scope === "resource" && !opts.resourceId) {
        throw new InputError("--resource-id is required for resource scope");
      }
      if (scope === "catalog" && (opts.includeSampleRows || opts.sampleMaxRows !== undefined)) {
        throw new InputError("sample row options are only valid for resource scope");
      }
      if (scope === "resource" && opts.includeSampleRows && opts.sampleMaxRows === undefined) {
        throw new InputError("--sample-max-rows is required with --include-sample-rows");
      }
      if (scope === "resource" && !opts.includeSampleRows && opts.sampleMaxRows !== undefined) {
        throw new InputError("--sample-max-rows requires --include-sample-rows");
      }
      if (opts.sampleMaxRows !== undefined && (opts.sampleMaxRows < 1 || opts.sampleMaxRows > 20)) {
        throw new InputError("--sample-max-rows must be between 1 and 20");
      }
      if (opts.language !== undefined && opts.language !== "zh-CN" && opts.language !== "en-US") {
        throw new InputError("--language must be zh-CN or en-US");
      }
      const common = {
        language: opts.language as "zh-CN" | "en-US" | undefined,
        applyMode,
        confidenceThreshold: opts.confidenceThreshold,
      };
      const request =
        scope === "catalog"
          ? { scope: "catalog" as const, catalogId: opts.catalogId, ...common }
          : {
              scope: "resource" as const,
              resourceId: opts.resourceId,
              includeSampleRows: opts.includeSampleRows ? true : undefined,
              samplePolicy:
                opts.sampleMaxRows === undefined
                  ? undefined
                  : { masked: false as const, maxRows: opts.sampleMaxRows },
              ...common,
            };
      printJson(
        await clientFrom(cmd).vega.createSemanticUnderstandingTask(request),
        outputOptions(cmd),
      );
    });
  semanticTask
    .command("get <id>")
    .description("Get a semantic-understanding task")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.getSemanticUnderstandingTask(id), outputOptions(cmd));
    });
  semanticTask
    .command("apply <id>")
    .description("Apply a saved dry-run understanding result to its resource")
    .requiredOption(
      "--apply-mode <mode>",
      "write strategy: fill_empty | force",
      oneOf("--apply-mode", ["fill_empty", "force"] as const),
    )
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.applySemanticUnderstandingTask(id, {
          applyMode: opts.applyMode,
        }),
        outputOptions(cmd),
      );
    });
  semanticTask
    .command("delete <ids...>")
    .description("Delete completed semantic-understanding tasks")
    .option("--ignore-missing", "ignore missing task ids")
    .action(async (ids: string[], opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.deleteSemanticUnderstandingTasks(ids, {
          ignoreMissing: opts.ignoreMissing,
        }),
        outputOptions(cmd),
      );
    });

  const connector = vega.command("connector-type").description("Connector types");
  connector
    .command("list")
    .description("List connector types")
    .option("--name <s>", "filter by name")
    .option("--tag <s>", "filter by tag")
    .option("--mode <mode>", `runtime mode: ${ConnectorMode.options.join(" | ")}`)
    .option("--category <category>", `category: ${ConnectorCategory.options.join(" | ")}`)
    .option("--enabled <bool>", "filter by enabled state", bool)
    .option("--available <bool>", "filter by runtime availability", bool)
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--direction <dir>", `sort direction: ${SortDirection.options.join(" | ")}`)
    .action(async (opts, cmd: Command) => {
      const result = await clientFrom(cmd).vega.connectorTypes({
        name: opts.name,
        tag: opts.tag,
        mode: connectorMode(opts.mode),
        category: connectorCategory(opts.category),
        enabled: opts.enabled,
        available: opts.available,
        limit: opts.limit,
        offset: opts.offset,
        direction: sortDirection(opts.direction),
      });
      const out = outputOptions(cmd);
      // The human view pins the columns so `required_edition` (the edition that
      // includes the connector) is never trimmed away; `--json` and `--full`
      // keep the whole record.
      if (out.json || out.compact || out.full || result.entries.length === 0) {
        printJson(result, out);
        return;
      }
      printTable(result.entries, [
        "type",
        "name",
        "category",
        "mode",
        "enabled",
        "available",
        "required_edition",
      ]);
    });
  connector
    .command("get <type>")
    .description("Get a connector type")
    .action(async (type: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.connectorType(type), outputOptions(cmd));
    });

  vega
    .command("index-capabilities")
    .description("List available local-index fulltext analyzers and their check time")
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.indexCapabilities(), outputOptions(cmd));
    });

  vega
    .command("sql")
    .description(
      "Read-only SQL straight against a data source — no knowledge network, no Trace record",
    )
    .option(
      "--query <sql>",
      "SQL string; reference a resource with a {{<resource-id>}} placeholder",
    )
    .option(
      "--paging-mode <mode>",
      "paging mode: single | cursor",
      oneOf("--paging-mode", ["single", "cursor"] as const),
    )
    .option("--limit <n>", "page size (cursor mode requires it)", int)
    .option("--offset <n>", "first-page offset", nonNegativeInt("--offset"))
    .option("--keep-alive-sec <s>", "cursor keep-alive in seconds (60–3600)", keepAliveSec)
    .option("--cursor <cursor>", "opaque cursor returned by the previous page")
    .option("--need-total", "include the complete total count")
    .option("--query-timeout-sec <s>", "query timeout in seconds (1–3600)", int)
    .option(
      "-d, --data <json>",
      "full request body as JSON (advanced; wins over individual query flags)",
    )
    .action(async (opts, cmd: Command) => {
      let body: RawQueryRequest;
      if (opts.data) {
        try {
          body = parseBigIntJSON(opts.data) as RawQueryRequest;
        } catch {
          throw new InputError("--data must be valid JSON");
        }
      } else if (opts.cursor) {
        if (
          opts.query ||
          opts.pagingMode ||
          opts.limit !== undefined ||
          opts.offset !== undefined ||
          opts.keepAliveSec !== undefined ||
          opts.queryTimeoutSec !== undefined
        ) {
          throw new InputError("--cursor cannot be combined with initial-query options");
        }
        body = {
          paging: { cursor: opts.cursor },
          ...(opts.needTotal ? { need_total: true } : {}),
        };
      } else {
        if (!opts.query) {
          throw new InputError("Provide --query, --cursor, or --data.");
        }
        if (opts.pagingMode === "cursor" && opts.limit === undefined) {
          throw new InputError("--limit is required when --paging-mode cursor");
        }
        const paging = {
          ...(opts.pagingMode ? { mode: opts.pagingMode } : {}),
          ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
          ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
          ...(opts.keepAliveSec !== undefined ? { keep_alive_sec: opts.keepAliveSec } : {}),
        };
        body = {
          query: opts.query,
          query_format: "sql",
          ...(Object.keys(paging).length ? { paging } : {}),
          ...(opts.needTotal ? { need_total: true } : {}),
          ...(opts.queryTimeoutSec !== undefined
            ? { query_timeout_sec: opts.queryTimeoutSec }
            : {}),
        };
      }
      printJson(await clientFrom(cmd).vega.sql(body), outputOptions(cmd));
    });

  const resource = vega.command("resource").description("Vega-backend resources");
  addResourceListOptions(resource.command("list").description("List resources"), "--type").action(
    async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.list(resourceListOptionsFrom(opts)),
        outputOptions(cmd),
      );
    },
  );
  resource
    .command("get <id>")
    .description("Get a resource")
    .option("--precise-numbers", "retain exact decimal schema and definition numbers")
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.get(id, { preciseNumbers: opts.preciseNumbers === true }),
        outputOptions(cmd),
      );
    });
  resource
    .command("preview")
    .description(
      "Preview fields and sample rows for an API resource or logical view draft (Professional)",
    )
    .requiredOption("-d, --data <json>", "complete resource draft in Vega JSON format")
    .option("--precise-numbers", "retain exact decimal values in sample rows")
    .action(async (opts, cmd: Command) => {
      const draft = parseJsonObject(
        opts.data,
        "--data",
        parsePreciseJSON,
      ) as PreviewResourceRequest;
      const preview = await clientFrom(cmd).resource.preview(draft, {
        preciseNumbers: opts.preciseNumbers === true,
      });
      const output = outputOptions(cmd);
      if (output.json || output.compact) {
        printJson(preview, output);
        return;
      }
      if ("api_preview" in preview) {
        const { status_code, content_type, state, result_rows_candidates } = preview.api_preview;
        process.stdout.write(
          `Observed HTTP ${status_code} (${JSON.stringify(content_type || "unspecified media type")})\n`,
        );
        if (state === "choose_result_rows") {
          process.stdout.write("Choose result_rows for the observed status and preview again.\n");
          if (result_rows_candidates?.length) printJson({ result_rows_candidates }, output);
        } else if (state === "provide_schema") {
          process.stdout.write(
            "Provide the response schema and field mapping or preview with a more representative sample.\n",
          );
        }
        if (preview.api_definition) {
          process.stdout.write("\nCandidate response definition\n");
          printJson(preview.api_definition, output);
        }
        process.stdout.write("\n");
      }
      process.stdout.write("Columns\n");
      for (const { name, type } of preview.schema_definition) {
        const columnName = JSON.stringify(name);
        process.stdout.write(type ? `${columnName}  ${type}\n` : `${columnName}\n`);
      }
      process.stdout.write("\nSample rows\n");
      printJson({ entries: preview.entries }, output);
    });
  resource
    .command("create")
    .description(
      "Create a dataset, logical-view, or read-only API resource (logical-view and API: Professional)",
    )
    .requiredOption("--catalog-id <id>", "catalog id")
    .requiredOption("--name <s>", "resource name")
    .requiredOption(
      "--category <category>",
      "resource category: dataset | logical_view | api (logical_view and api: Professional)",
    )
    .option("--logical-type <type>", "logical view type: derived | query | composite")
    .option("--api-definition <json>", "complete API HTTP operation definition")
    .option(
      "--api-effect-type <type>",
      "API operation effect: read",
      oneOf("--api-effect-type", ["read"] as const),
    )
    .option("--api-validation <json>", "temporary save-time filter_condition and paging")
    .option("--id <id>", "explicit resource id")
    .option("--tags <t1,t2>", "comma-separated tags")
    .option("--description <s>", "description")
    .option(
      "--schema-definition <json>",
      "schema_definition JSON array from preview for query and composite views",
    )
    .option("--index-config <json>", "index_config JSON object")
    .option("--logical-view-definition <json>", "logical_view_definition JSON object")
    .action(async (opts, cmd: Command) => {
      if (
        opts.category !== "dataset" &&
        opts.category !== "logical_view" &&
        opts.category !== "api"
      ) {
        throw new InputError("--category must be dataset, logical_view, or api");
      }
      if (
        opts.category === "logical_view" &&
        opts.logicalType !== "derived" &&
        opts.logicalType !== "query" &&
        opts.logicalType !== "composite"
      ) {
        throw new InputError(
          "--logical-type derived, query, or composite is required for logical_view",
        );
      }
      if (opts.category !== "logical_view" && opts.logicalType !== undefined) {
        throw new InputError("--logical-type is only valid for logical_view");
      }
      const schemaDefinition =
        opts.schemaDefinition !== undefined
          ? parseResourceProperties(opts.schemaDefinition)
          : undefined;
      const logicalViewDefinition =
        opts.logicalViewDefinition !== undefined
          ? parseJsonObject(
              opts.logicalViewDefinition,
              "--logical-view-definition",
              parsePreciseJSON,
            )
          : undefined;
      if (opts.category === "logical_view" && opts.logicalType === "derived") {
        if (!schemaDefinition?.length) {
          throw new InputError(
            "--schema-definition requires at least one field for a field-mapped logical_view",
          );
        }
        for (const field of schemaDefinition) {
          if (
            typeof field.original_name !== "string" ||
            !field.original_name.trim() ||
            typeof field.type !== "string" ||
            !field.type.trim()
          ) {
            throw new InputError("logical_view fields require name, original_name, and type");
          }
        }
        if (
          typeof logicalViewDefinition?.source_resource_id !== "string" ||
          !logicalViewDefinition.source_resource_id.trim()
        ) {
          throw new InputError(
            "--logical-view-definition requires source_resource_id for logical_view",
          );
        }
      } else if (opts.category === "logical_view") {
        if (!schemaDefinition?.length) {
          throw new InputError(
            "--schema-definition from preview is required for query and composite views",
          );
        }
        if (logicalViewDefinition === undefined) {
          throw new InputError(
            "--logical-view-definition is required for query and composite views",
          );
        }
      } else if (logicalViewDefinition !== undefined) {
        throw new InputError("--logical-view-definition is only valid for logical_view");
      }
      if (
        opts.category !== "api" &&
        (opts.apiDefinition !== undefined ||
          opts.apiEffectType !== undefined ||
          opts.apiValidation !== undefined)
      )
        throw new InputError("API options require --category api");
      if (opts.category === "api" && opts.apiDefinition === undefined)
        throw new InputError("--api-definition is required for API resources");
      const common = {
        id: opts.id,
        catalogId: opts.catalogId,
        name: opts.name,
        ...(opts.tags !== undefined ? { tags: csv(opts.tags) ?? [] } : {}),
        description: opts.description,
        ...(opts.indexConfig !== undefined
          ? {
              indexConfig: parseJsonObject(
                opts.indexConfig,
                "--index-config",
              ) as ResourceIndexConfig,
            }
          : {}),
      };
      if (opts.category === "logical_view" && opts.logicalType !== "derived") {
        const definition =
          opts.logicalType === "composite"
            ? {
                logicalType: "composite" as const,
                logicalViewDefinition: logicalViewDefinition as CompositeLogicalViewDefinition,
              }
            : {
                logicalType: "query" as const,
                logicalViewDefinition: logicalViewDefinition as SQLQueryViewDefinition,
              };
        printJson(
          await clientFrom(cmd).resource.create({
            ...common,
            ...definition,
            category: "logical_view",
            schemaDefinition: parsePreviewedViewSchema(schemaDefinition),
          }),
          outputOptions(cmd),
        );
        return;
      }
      printJson(
        await clientFrom(cmd).resource.create(
          opts.category === "api"
            ? {
                ...common,
                category: "api",
                apiEffectType: "read",
                apiDefinition: parseJsonObject(
                  opts.apiDefinition,
                  "--api-definition",
                  parsePreciseJSON,
                ) as unknown as APIDefinition,
                schemaDefinition: schemaDefinition ?? [],
                ...(opts.apiValidation !== undefined
                  ? {
                      validation: parseJsonObject(
                        opts.apiValidation,
                        "--api-validation",
                        parsePreciseJSON,
                      ),
                    }
                  : {}),
              }
            : opts.category === "logical_view"
              ? {
                  ...common,
                  category: "logical_view",
                  logicalType: "derived",
                  logicalViewDefinition: logicalViewDefinition as { source_resource_id: string },
                  schemaDefinition: schemaDefinition as (ResourceProperty & {
                    original_name: string;
                    type: string;
                  })[],
                }
              : {
                  ...common,
                  category: "dataset",
                  ...(schemaDefinition !== undefined ? { schemaDefinition } : {}),
                },
        ),
        outputOptions(cmd),
      );
    });
  resource
    .command("update <id>")
    .description("Update resource metadata, schema, features, or API definition")
    .option("--api-definition <json>", "replacement API operation definition")
    .option("--api-validation <json>", "temporary save-time filter_condition and paging")
    .option("--name <s>", "resource name")
    .option("--tags <t1,t2>", "comma-separated tags")
    .option("--description <s>", "description")
    .option(
      "--schema-definition <json>",
      "replacement schema_definition JSON array (required for query and composite views). Each field needs a boolean filterable value.",
    )
    .option("--index-config <json>", "replacement index_config JSON object")
    .option("--logical-view-definition <json>", "replacement logical_view_definition JSON object")
    .option("--expected-update-time <ms>", "optimistic-lock update time", expectedUpdateTime)
    .action(async (id: string, opts, cmd: Command) => {
      const hasPatch = [
        opts.name,
        opts.tags,
        opts.description,
        opts.schemaDefinition,
        opts.indexConfig,
        opts.logicalViewDefinition,
        opts.apiDefinition,
        opts.apiValidation,
      ].some((value) => value !== undefined);
      if (!hasPatch) throw new InputError("provide at least one resource field to update");
      printJson(
        await clientFrom(cmd).resource.update(id, {
          name: opts.name,
          ...(opts.tags !== undefined ? { tags: csv(opts.tags) ?? [] } : {}),
          description: opts.description,
          ...(opts.schemaDefinition !== undefined
            ? {
                schemaDefinition: parseResourceProperties(opts.schemaDefinition, true),
              }
            : {}),
          ...(opts.indexConfig !== undefined
            ? {
                indexConfig: parseJsonObject(
                  opts.indexConfig,
                  "--index-config",
                ) as ResourceIndexConfig,
              }
            : {}),
          ...(opts.logicalViewDefinition !== undefined
            ? {
                logicalViewDefinition: parseJsonObject(
                  opts.logicalViewDefinition,
                  "--logical-view-definition",
                  parsePreciseJSON,
                ),
              }
            : {}),
          ...(opts.apiDefinition !== undefined
            ? {
                apiDefinition: parseJsonObject(
                  opts.apiDefinition,
                  "--api-definition",
                  parsePreciseJSON,
                ) as unknown as APIDefinition,
              }
            : {}),
          ...(opts.apiValidation !== undefined
            ? {
                validation: parseJsonObject(
                  opts.apiValidation,
                  "--api-validation",
                  parsePreciseJSON,
                ),
              }
            : {}),
          expectedUpdateTime: opts.expectedUpdateTime,
        }),
        outputOptions(cmd),
      );
    });
  resource
    .command("delete <ids...>")
    .description("Delete one or more resources")
    .option("--ignore-missing", "ignore missing resource ids")
    .option("--only-if-stale", "delete only if every resource is stale and source-missing")
    .action(async (ids: string[], opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.delete(ids, {
          ignoreMissing: opts.ignoreMissing,
          onlyIfStale: opts.onlyIfStale,
        }),
        outputOptions(cmd),
      );
    });
  resource
    .command("discover <id>")
    .description("Refresh resource metadata or its exact row count")
    .option("--strategy <strategy>", "full_sync|count_only", "full_sync")
    .action(async (id: string, opts, cmd: Command) => {
      if (opts.strategy !== "full_sync" && opts.strategy !== "count_only")
        throw new InputError("Resource strategy must be full_sync or count_only");
      printJson(
        await clientFrom(cmd).vega.discoverResource(id, { strategy: opts.strategy }),
        outputOptions(cmd),
      );
    });
  for (const action of ["enable", "disable"] as const) {
    resource
      .command(`${action} <id>`)
      .description(`${action[0]?.toUpperCase()}${action.slice(1)} a resource`)
      .action(async (id: string, _opts, cmd: Command) => {
        const api = clientFrom(cmd).resource;
        const result = action === "enable" ? await api.enable(id) : await api.disable(id);
        printJson(result, outputOptions(cmd));
      });
  }
  addResourceQueryOptions(
    resource
      .command("query <id>")
      .description(`Fetch data rows from a resource (default limit ${DEFAULT_QUERY_LIMIT})`),
  ).action(async (id: string, opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).resource.query(id, resourceQueryOptionsFrom(opts, DEFAULT_QUERY_LIMIT)),
      outputOptions(cmd),
    );
  });
  resource
    .command("document-get <resource-id> <document-ids...>")
    .description("Get dataset documents by id")
    .option("--ignore-missing", "Skip missing documents")
    .action(async (resourceId: string, documentIds: string[], opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.getDocuments(resourceId, documentIds, {
          ignoreMissing: opts.ignoreMissing,
        }),
        outputOptions(cmd),
      );
    });
  resource
    .command("document-create <resource-id>")
    .description("Create one dataset document")
    .requiredOption(
      "--data <json>",
      "Document JSON object — docs: https://openbkn-ai.github.io/bkn-foundry/ (vega-backend)",
    )
    .action(async (resourceId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.createDocument(
          resourceId,
          parseJsonObject(opts.data, "--data"),
        ),
        outputOptions(cmd),
      );
    });
  resource
    .command("document-upsert <resource-id> <docid>")
    .description("Upsert one dataset document")
    .requiredOption(
      "--data <json>",
      "Document JSON object — docs: https://openbkn-ai.github.io/bkn-foundry/ (vega-backend)",
    )
    .action(async (resourceId: string, docid: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.upsertDocument(
          resourceId,
          docid,
          parseJsonObject(opts.data, "--data"),
        ),
        outputOptions(cmd),
      );
    });
  resource
    .command("document-delete <resource-id> <document-ids...>")
    .description("Delete dataset documents by id")
    .option("--ignore-missing", "Skip missing documents")
    .action(async (resourceId: string, documentIds: string[], opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).resource.deleteDocuments(resourceId, documentIds, {
          ignoreMissing: opts.ignoreMissing,
        }),
        outputOptions(cmd),
      );
    });
  resource
    .command("document-delete-filter <resource-id>")
    .description("Delete dataset documents by an equality selector or Vega filter condition")
    .option("--filter <json>", "Vega filter_condition JSON object")
    .option("--selector <json>", "JSON equality selector")
    .action(async (resourceId: string, opts, cmd: Command) => {
      if (Boolean(opts.filter) === Boolean(opts.selector)) {
        throw new InputError("exactly one of --filter or --selector is required");
      }
      const filter = parseJsonObject(
        opts.filter ?? opts.selector,
        opts.filter ? "--filter" : "--selector",
      );
      if (!Object.keys(filter).length) {
        throw new InputError(`${opts.filter ? "--filter" : "--selector"} must not be empty`);
      }
      printJson(
        await (opts.selector
          ? clientFrom(cmd).resource.deleteDocumentsBySelector(resourceId, filter)
          : clientFrom(cmd).resource.deleteDocumentsByFilter(resourceId, filter)),
        outputOptions(cmd),
      );
    });

  resource
    .command("build <resource-id>")
    .description("Create a batch BuildTask from the resource's saved index configuration")
    .option("--execute-type <type>", "batch execution type: incremental | full | keys")
    .option("--keys <json>", "array of complete primary-key objects; required for keys builds")
    .option(
      "--wait",
      "wait for the build to end, with progress on stderr; exits non-zero unless it completes",
    )
    .option(
      "--timeout <s>",
      "with --wait: give up after this many seconds (0 = no limit)",
      seconds,
      300,
    )
    .action(async (resourceId: string, _opts, cmd: Command) => {
      const o = cmd.optsWithGlobals();
      const executeType = buildTaskExecuteType(o.executeType);
      const base = { resource_id: resourceId, mode: "batch" as const };
      const req =
        executeType === "keys"
          ? { ...base, execute_type: executeType, keys: parseBuildTaskKeys(o.keys) }
          : { ...base, execute_type: executeType };
      if (executeType !== "keys" && o.keys !== undefined) {
        throw new InputError("--keys requires --execute-type keys");
      }
      if (!o.wait) {
        printJson(await clientFrom(cmd).vega.build(req), outputOptions(cmd));
        return;
      }
      await waitAndReport(cmd, (onProgress) =>
        clientFrom(cmd).vega.build(req, { wait: true, timeoutMs: o.timeout * 1000, onProgress }),
      );
    });

  const buildTask = vega.command("build-task").description("Resource index BuildTasks");
  buildTask
    .command("get <task-id>")
    .description("Show a BuildTask's state and progress")
    .option(
      "--wait",
      "wait for the task to end, with progress on stderr; exits non-zero unless it completes",
    )
    .option(
      "--timeout <s>",
      "with --wait: give up after this many seconds (0 = no limit)",
      seconds,
      300,
    )
    .action(async (taskId: string, opts, cmd: Command) => {
      if (!opts.wait) {
        printJson(await clientFrom(cmd).vega.buildStatus(taskId), outputOptions(cmd));
        return;
      }
      await waitAndReport(cmd, (onProgress) =>
        clientFrom(cmd).vega.waitForBuild(taskId, { timeoutMs: opts.timeout * 1000, onProgress }),
      );
    });

  buildTask
    .command("list")
    .description("List BuildTasks")
    .option("--limit <n>", "page size", int, DEFAULT_LIST_LIMIT)
    .option("--offset <n>", "page offset", int, 0)
    .option("--resource-id <id>", "filter by resource id")
    .option("--catalog-id <id>", "filter by catalog id")
    .option("--status <status>", `comma-separated statuses: ${BuildTaskStatus.options.join(" | ")}`)
    .option(
      "--mode <mode>",
      `filter by mode: ${BuildMode.options.join(" | ")}`,
      oneOf("--mode", BuildMode.options),
    )
    .option(
      "--execute-type <type>",
      `filter by execution type: ${BuildTaskExecuteType.options.join(" | ")}`,
    )
    .option("--sort <field>", `sort field: ${BuildTaskSort.options.join(" | ")}`)
    .option("--direction <dir>", `sort direction: ${SortDirection.options.join(" | ")}`)
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.buildTasks({
          limit: opts.limit,
          offset: opts.offset,
          resourceId: opts.resourceId,
          catalogId: opts.catalogId,
          status: buildTaskStatuses(opts.status),
          mode: opts.mode,
          executeType: buildTaskExecuteType(opts.executeType),
          sort: buildTaskSort(opts.sort),
          direction: sortDirection(opts.direction),
        }),
        outputOptions(cmd),
      );
    });

  buildTask
    .command("start <task-id>")
    .description("Start a BuildTask")
    .option("--reset", "restart a full task from the beginning (rejected for incremental tasks)")
    .action(async (taskId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.startBuildTask(taskId, { reset: opts.reset }),
        outputOptions(cmd),
      );
    });

  buildTask
    .command("stop <task-id>")
    .description("Stop a BuildTask")
    .action(async (taskId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).vega.stopBuildTask(taskId), outputOptions(cmd));
    });

  buildTask
    .command("delete <ids...>")
    .description("Delete one or more BuildTasks")
    .option("--ignore-missing", "ignore missing task ids")
    .action(async (ids: string[], opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).vega.deleteBuildTasks(ids, {
          ignoreMissing: opts.ignoreMissing,
        }),
        outputOptions(cmd),
      );
    });

  groupChildren(vega, {
    GROUPS: [
      "catalog",
      "resource",
      "build-task",
      "connector-type",
      "discover-schedule",
      "discover-task",
      "semantic-task",
    ],
    READ: ["index-capabilities"],
    RUN: ["sql"],
  });

  guide(
    resource,
    `API RESOURCES
  Use preview --data '<draft-json>' --json to sample an API draft. Supply category api,
  api_effect_type read and catalog_id. On edit, supply id and omit api_definition to reuse
  the saved operation. A new operation may omit response and schema_definition. Set result_rows
  on the observed response status when Vega asks you to choose a path. The candidate only
  includes the response definition. Confirm it and the field mapping before create or update.
  Create with --category api --api-definition <json> --schema-definition <json>.
  For new API fields, set name and original_name to the response key. Vega assigns
  public names for _id and _score. Keep existing public names when updating the schema.
  API operations are read-only and require a compatible Professional backend.
  Create and definition/schema edits perform a real upstream validation call before save;
  --api-validation supplies temporary filter_condition/paging and is never stored.
  Query using --paging null for an unpaged resource, or --paging '{}' to use resource
  defaults. Use --precise-numbers for lossless decimal filter input and response output.
  Destinations and credentials belong to saved Catalog/Resource definitions.
  Metadata-only updates omit schema and API definitions; submitted definitions replace them.
  `,
  );

  groupChildren(resource, {
    READ: ["list", "get", "document-get"],
    RUN: ["query", "discover", "build", "preview"],
    WRITE: [
      "create",
      "update",
      "delete",
      "enable",
      "disable",
      "document-create",
      "document-upsert",
      "document-delete",
      "document-delete-filter",
    ],
  });

  groupChildren(buildTask, {
    READ: ["list", "get"],
    RUN: ["start", "stop"],
    WRITE: ["delete"],
  });

  groupChildren(semanticTask, {
    READ: ["list", "get"],
    WRITE: ["create", "apply", "delete"],
  });

  guide(
    semanticTask,
    `REVIEWING BEFORE APPLYING
  create --scope resource --resource-id <id> --apply-mode dry_run saves an understanding
  result without changing the resource. Use get <task-id> to inspect it, then
  apply <task-id> --apply-mode fill_empty|force to apply that saved result without
  invoking the model again. fill_empty preserves existing business metadata; force
  uses the existing overwrite rules. Catalog-scope creation remains unavailable.

APPLICATION REQUIREMENTS
  Only completed Resource dry-run tasks whose result meets the original confidence
  threshold and matches the current schema fingerprint can be applied. force does
  not bypass these checks. A mismatch or a lower desired threshold requires a new
  task. Applying needs Catalog task_manage and Resource modify permission.
  The task retains apply_mode=dry_run; apply_detail_json records the actual strategy.
  A successful apply sets applied=true even when no resource metadata changes;
  inspect apply_detail_json for those changes or the no-change reason. Repeating
  an already-applied task does not write again. A different strategy requires a new task.

REQUEST PREVIEW
  The global --dry-run only previews the HTTP request and sends nothing. Creating
  a task with --apply-mode dry_run does send a request and runs the understanding.
  The apply action requires a backend implementing saved-result application.`,
  );

  groupChildren(catalog, {
    READ: ["list", "get", "stats", "resources", "health", "health-check-schedule"],
    RUN: ["test-connection", "test-connection-config", "discover"],
    WRITE: ["create", "update", "enable", "disable", "delete", "set-health-check-schedule"],
  });

  guide(
    vega,
    `FINDING DATA
  catalog list -> catalog resources <catalog-id> -> resource get <id>. A physical catalog
  can be discovered and written; a logical one cannot.

QUERYING DIRECTLY
  sql --query "<sql>" runs against the source itself. Name a resource with a
  {{<resource-id>}} placeholder rather than the physical table it happens to have.
  Saved derived, query and composite views with SQL-capable physical table
  dependencies can be referenced alongside tables in the same physical catalog.
  resource query <id> reads rows through the resource: --filter, --sort, --output-fields,
  cursor paging, and --ignore-local-index to read from the source where supported.

CREATING A LOGICAL VIEW
  resource create --category logical_view --logical-type derived uses a --logical-view-definition
  object with source_resource_id and a non-empty --schema-definition array. Supply name (alias),
  original_name (source field), display_name, and type on each field.
  A derived view can use a physical Table, native Index or Dataset as its source.
  Dataset-derived views query the Dataset's managed storage and preserve JSON values.
  For a custom SQL view, use --logical-type query and a definition with query_format "sql"
  and query text. SQL tables may be joined or combined with UNION within a physical catalog.
  For a composite view, use --logical-type composite and a root inner_join, left_join,
  union or union_all over physical table resources in the same catalog.
  Run resource preview --data '<draft-json>' with --json (Professional). Supply catalog_id,
  category, logical_type and logical_view_definition. Add id when editing. A new draft can be
  unnamed. Include the current schema_definition field mappings in a derived draft. For query
  and composite drafts, omit schema_definition to have Vega infer the output fields. Use the
  returned schema_definition in --schema-definition for create or update.
  Edit display_name, description and filterable as needed, and preserve column names, types
  and order. On update, omitting features keeps the saved features for fields with the same
  name and type. An explicit features array replaces them. If Vega rejects the write because
  the output changed, preview the draft again.

BUILDING AN INDEX
  index-capabilities lists available fulltext analyzer IDs and their check time. Read it
  before configuring fulltext features; it changes no configuration and starts no build.
  resource update <resource-id> saves schema_definition and index_config. Then resource build
  <resource-id> creates a BuildTask; build-task get / list follow it.
  API resources, query views and composite views need saved primary key fields and support
  full builds only. build-task start <task-id> retries these builds from the beginning.
  Derived views use their source's index.
  Table incremental builds need a baseline from a completed full build with the current
  incremental fields. To reconcile individual table records, use resource build <resource-id>
  --execute-type keys --keys '[{"id":1}]'. It needs a published writable index.
  Date keys use YYYY-MM-DD; zone-less datetime keys use YYYY-MM-DD HH:MM:SS[.f].
  --wait (on resource build, or build-task get for an existing task) shows progress on stderr
  and exits non-zero unless the task completes. --timeout 0 waits without a limit.`,
  );
  return group(vega, "DATA & KNOWLEDGE");
}
