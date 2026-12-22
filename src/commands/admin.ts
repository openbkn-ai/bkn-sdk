// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * `openbkn admin …` — the operator CLI, nested as a subcommand. org/user/role
 * reads + writes (create/update/delete/reset-password) and org tree are real
 * and live-verified; operator `auth` reuses the top-level `openbkn auth`.
 */
import { readFileSync } from "node:fs";
import { Command, Option } from "commander";
import { rawCall } from "../api/call.js";
import type {
  PreviewDataPermissionInput,
  PublishDataPermissionInput,
  SaveDataPermissionDraftInput,
  ValidateDataPermissionRelationInput,
} from "../api/data-permissions.js";
import {
  AUDIT_FAILED_OUTCOMES,
  AUDIT_LOG_CATEGORIES,
  AUDIT_LOG_MAX_LIMIT,
  AUDIT_LOG_MIN_LIMIT,
} from "../api/observability-logs.js";
import type { RowFilterPolicy } from "../api/safe.js";
import { resolveContext } from "../config/resolve.js";
import { activePlatform, setActivePlatform } from "../config/store.js";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import { DEFAULT_LIST_LIMIT } from "../types.js";
import { trimTrailingSlashes } from "../utils/base-url.js";
import { InputError } from "../utils/errors.js";
import { parseBigIntJSON } from "../utils/json-bigint.js";
import { renderOrgTree } from "../utils/org-tree.js";
import { printJson } from "../utils/output.js";
import { promptLine } from "../utils/prompt.js";
import { clientFrom, csv, oneOf, outputOptions, readBody, retryOptionsFrom } from "./_shared.js";
import { registerAuthLeaves } from "./auth.js";

const int = (v: string) => Number.parseInt(v, 10);
/** Env var `admin user create` reads the initial password from when no flag gives one. */
export const NEW_USER_PASSWORD_ENV = "BKN_NEW_USER_PASSWORD";

/** The initial password for `user create`: flag, then prompt, then env — never a default. */
async function newUserPassword(opts: {
  password?: string;
  promptPassword?: boolean;
}): Promise<string> {
  if (opts.password) return opts.password;
  if (opts.promptPassword) {
    const typed = await promptLine("Initial password: ", true);
    if (typed) return typed;
    throw new InputError("No password entered.");
  }
  const fromEnv = process.env[NEW_USER_PASSWORD_ENV];
  if (fromEnv) return fromEnv;
  throw new InputError(
    `A new user needs an initial password: pass --password, --prompt-password, or set ${NEW_USER_PASSWORD_ENV}.`,
  );
}

/** Department ids from a variadic flag; "-1" was the legacy spelling of "none". */
function departmentIds(values: string[] | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  return values
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => v && v !== "-1");
}
/** Platform initial password — what `reset-password` resets to by default. */
const DEFAULT_RESET_PASSWORD = "openbkn";

/**
 * Read a .lic file and import it. A `stored: true` result (imported fine but
 * the issuer refused activation) prints both facts and exits nonzero so
 * scripts notice the activation still needs resolving.
 */
async function importLicenseFile(cmd: Command, file: string, receipt: boolean): Promise<void> {
  const text = readFileSync(file, "utf8");
  const res = await clientFrom(cmd).admin.licenseImport(text, { receipt });
  printJson(res, outputOptions(cmd));
  if ("stored" in res && res.stored) process.exitCode = 1;
}

export function adminCommand(): Command {
  const admin = new Command("admin").description("Orgs, users, roles, license, audit log");

  // Operator auth = the same leaves as top-level `openbkn auth` (1:1 nest).
  registerAuthLeaves(admin.command("auth").description("Operator authentication"));

  const org = admin.command("org").description("Departments and org structure");
  org
    .command("list")
    .description("List departments → {departments, total}")
    .option("--name <s>", "filter by name")
    .option("--limit <n>", "page size", int, 100)
    .option("--offset <n>", "page offset", int, 0)
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.orgList({
          name: opts.name,
          limit: opts.limit,
          offset: opts.offset,
        }),
        outputOptions(cmd),
      );
    });
  org
    .command("get <id>")
    .description("Get one department")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.orgGet(id), outputOptions(cmd));
    });
  org
    .command("members <id>")
    .description("List direct members of a department → {users, total}")
    .option("--limit <n>", "page size (default: all members)", int)
    .option("--offset <n>", "page offset", int)
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.orgMembers(id, {
          limit: opts.limit,
          offset: opts.offset,
        }),
        outputOptions(cmd),
      );
    });
  org
    .command("create")
    .description("Create a department")
    .requiredOption("--name <s>", "department name")
    .option("--parent <id>", "parent department id (omit for a root department)")
    .option("--code <s>", "department code")
    .option("--remark <s>", "remark")
    .option("--email <s>", "email")
    .option("--manager <id>", "manager user id")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.orgCreate({
          name: opts.name,
          // "-1" was the legacy spelling of "no parent"; bkn-safe wants none.
          parentId: opts.parent === "-1" ? undefined : opts.parent,
          code: opts.code,
          remark: opts.remark,
          email: opts.email,
          managerID: opts.manager,
        }),
        outputOptions(cmd),
      );
    });
  org
    .command("update <id>")
    .description("Update a department (only provided fields change)")
    .option("--name <s>", "new name")
    .option("--code <s>", "department code")
    .option("--remark <s>", "remark")
    .option("--email <s>", "email")
    .option("--manager <id>", "manager user id")
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.orgUpdate(id, {
          name: opts.name,
          code: opts.code,
          remark: opts.remark,
          email: opts.email,
          managerID: opts.manager,
        }),
        outputOptions(cmd),
      );
    });
  org
    .command("delete <id>")
    .description("Delete a department")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.orgDelete(id), outputOptions(cmd));
    });
  org
    .command("tree")
    .description("Print the department hierarchy")
    .action(async (_opts, cmd: Command) => {
      const tree = await clientFrom(cmd).admin.orgTree();
      const out = outputOptions(cmd);
      if (out.json) printJson(tree, out);
      else console.log(renderOrgTree(tree as Parameters<typeof renderOrgTree>[0]));
    });

  const user = admin.command("user").description("User management");
  user
    .command("list")
    .description("List users → {users, total}")
    .option("--org <id>", "only direct members of this department")
    .option("--keyword <s>", "filter by name")
    .option("--limit <n>", "page size", int, 100)
    .option("--offset <n>", "page offset", int, 0)
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.userList({
          orgId: opts.org,
          name: opts.keyword,
          limit: opts.limit,
          offset: opts.offset,
        }),
        outputOptions(cmd),
      );
    });
  user
    .command("assign-role <user> <role>")
    .description("Grant a role to a user")
    .action(async (userId: string, roleId: string, _opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.addRoleMember(roleId, userId, "user"),
        outputOptions(cmd),
      );
    });
  user
    .command("revoke-role <user> <role>")
    .description("Revoke a role from a user")
    .action(async (userId: string, roleId: string, _opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.removeRoleMember(roleId, userId, "user"),
        outputOptions(cmd),
      );
    });
  user
    .command("get <id>")
    .description("Get one user")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.userGet(id), outputOptions(cmd));
    });
  user
    .command("roles <user>")
    .description("List roles granted to a user")
    .action(async (userId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.userRoles(userId), outputOptions(cmd));
    });
  user
    .command("create")
    .description("Create a user with an explicit initial password (must change on first login)")
    .requiredOption("--login <name>", "login name")
    .option("--password <s>", `initial password (or set ${NEW_USER_PASSWORD_ENV})`)
    .option("--prompt-password", "type the initial password interactively (input hidden)")
    .option("--display-name <s>", "display name")
    .option("--email <s>", "email")
    .option("--department <id...>", "initial department id(s)")
    .option("--tel <s>", "telephone")
    .action(async (opts, cmd: Command) => {
      const password = await newUserPassword(opts);
      printJson(
        await clientFrom(cmd).admin.userCreate({
          loginName: opts.login,
          password,
          displayName: opts.displayName,
          email: opts.email,
          departmentIds: departmentIds(opts.department),
          telNumber: opts.tel,
        }),
        outputOptions(cmd),
      );
    });
  user
    .command("update <id>")
    .description("Update a user (only provided fields change)")
    .option("--display-name <s>", "display name")
    .option("--email <s>", "email")
    .option("--tel <s>", "telephone")
    .option("--department <id...>", "replace department membership with these id(s)")
    .action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.userUpdate(id, {
          displayName: opts.displayName,
          email: opts.email,
          telNumber: opts.tel,
          departmentIds: opts.department === undefined ? undefined : departmentIds(opts.department),
        }),
        outputOptions(cmd),
      );
    });
  user
    .command("delete <id>")
    .description("Delete a user")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.userDelete(id), outputOptions(cmd));
    });
  user
    .command("reset-password [id]")
    .description("Reset a user's password (defaults to the platform initial password)")
    .option("--id <userId>", "explicit user UUID (alt to the positional id)")
    .option("--user <account>", "resolve the user by account / login name")
    .option("--password <s>", "the new password (default: platform initial 'openbkn')")
    .option("--new-password <s>", "the new password (alias of --password)")
    .option("--prompt-password", "type the new password interactively (input hidden)")
    .option("-y, --yes", "skip confirmation")
    .action(async (id: string | undefined, opts, cmd: Command) => {
      const userId = id ?? opts.id ?? opts.user;
      if (!userId) throw new Error("Provide a user id (positional or --id).");
      // Reset = set the platform initial password (forced-change on next login)
      // unless an explicit new password is given (flag or interactive prompt).
      let explicit = opts.password ?? opts.newPassword;
      if (!explicit && opts.promptPassword) {
        explicit = await promptLine("New password: ", true);
        if (!explicit) throw new InputError("No password entered.");
      }
      const pwd = explicit ?? DEFAULT_RESET_PASSWORD;
      const r = await clientFrom(cmd).admin.userResetPassword(userId, pwd);
      const out = outputOptions(cmd);
      if (out.json || out.compact) printJson(r, out);
      else if (explicit) process.stdout.write(`Password reset for ${userId}.\n`);
      else
        process.stdout.write(
          `Password reset for ${userId} to the initial password '${DEFAULT_RESET_PASSWORD}' (must change on next login).\n`,
        );
    });

  const role = admin.command("role").description("Role management");
  role
    .command("list")
    .description("List roles → {roles, total}")
    .option("--keyword <s>", "filter by keyword")
    .option("--limit <n>", "page size", int, 100)
    .option("--offset <n>", "page offset", int, 0)
    .option("--source <s>", "role source filter (system | business | custom)")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.roleList({
          keyword: opts.keyword,
          limit: opts.limit,
          offset: opts.offset,
          source: opts.source,
        }),
        outputOptions(cmd),
      );
    });
  role
    .command("get <role>")
    .description("Get a role by id")
    .option("--view <mode>", "detail view mode")
    .action(async (roleId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.roleGet(roleId), outputOptions(cmd));
    });
  role
    .command("members <role>")
    .description("List members of a role → {members, total}")
    .option("--limit <n>", "page size (default: all members)", int)
    .option("--offset <n>", "page offset", int)
    .action(async (roleId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.roleMembers(roleId, {
          offset: opts.offset,
          limit: opts.limit,
        }),
        outputOptions(cmd),
      );
    });
  role
    .command("add-member <role> <id>")
    .description("Add a member to a role")
    .option("--type <t>", "member type", "user")
    .option("--member <spec...>", "member(s) as '<type>:<id-or-name>' (alt to <id>)")
    .action(async (roleId: string, id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.addRoleMember(roleId, id, opts.type),
        outputOptions(cmd),
      );
    });
  role
    .command("remove-member <role> <id>")
    .description("Remove a member from a role")
    .option("--type <t>", "member type", "user")
    .option("--member <spec...>", "member(s) as '<type>:<id-or-name>' (alt to <id>)")
    .action(async (roleId: string, id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.removeRoleMember(roleId, id, opts.type),
        outputOptions(cmd),
      );
    });
  role
    .command("create")
    .description("Create a custom role (bkn-safe; built-in roles are read-only) (Professional)")
    .requiredOption("--name <name>", "role name")
    .option("--description <text>", "role description")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.roleCreate(opts.name, opts.description),
        outputOptions(cmd),
      );
    });
  role
    .command("update <role>")
    .description("Update a custom role's name/description (403 on built-in) (Professional)")
    .option("--name <name>", "new name")
    .option("--description <text>", "new description")
    .action(async (roleId: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.roleUpdate(roleId, {
          name: opts.name,
          description: opts.description,
        }),
        outputOptions(cmd),
      );
    });
  role
    .command("delete <role>")
    .description("Delete a custom role (403 on built-in) (Professional)")
    .option("-y, --yes", "skip confirmation")
    .action(async (roleId: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.roleDelete(roleId), outputOptions(cmd));
    });
  for (const [verb, grant] of [
    ["grant-perm", true],
    ["revoke-perm", false],
  ] as const) {
    role
      .command(`${verb} <role>`)
      .description(
        `${grant ? "Grant" : "Revoke"} a permission on a custom role (403 on built-in) (Professional)`,
      )
      .requiredOption(
        "--resource-type <t>",
        "resource type: knowledge_network|catalog|resource|tool_box|function|mcp|skill",
      )
      .option("--resource-id <id>", "resource id ('*' = whole type)", "*")
      .requiredOption("--operations <list>", "comma-separated operations")
      .action(async (roleId: string, opts, cmd: Command) => {
        printJson(
          await clientFrom(cmd).admin.rolePermission(
            roleId,
            grant,
            opts.resourceType,
            opts.resourceId,
            csv(opts.operations) ?? [],
          ),
          outputOptions(cmd),
        );
      });
  }

  const rowFilter = admin
    .command("row-filter")
    .description("Fixed-condition row filtering for object queries (Enterprise)");
  guide(
    rowFilter,
    `Enterprise edition only; Community and Professional platforms serve none of this group, reads included.
Row filters only narrow rows after base query_data authorization succeeds.
Read a snapshot first and carry its revision into apply/delete. Omit
--expected-revision only when creating a new policy or deleting one known to be absent.`,
  );
  const rowFilterTarget = (command: Command): Command =>
    command
      .requiredOption(
        "--object-type <kn/object>",
        "canonical knowledge-network/object-type reference",
      )
      .requiredOption(
        "--subject-type <type>",
        "policy subject: user or role",
        oneOf("--subject-type", ["user", "role"] as const),
      )
      .requiredOption("--subject-id <id>", "user or role id");
  const targetFrom = (opts: {
    objectType: string;
    subjectType: "user" | "role";
    subjectId: string;
  }) => ({
    objectTypeRef: opts.objectType,
    subject: { type: opts.subjectType, id: opts.subjectId },
  });

  rowFilterTarget(
    rowFilter.command("get").description("Get the direct policy, revision, and available fields"),
  ).action(async (opts, cmd: Command) => {
    printJson(await clientFrom(cmd).admin.rowFilterGet(targetFrom(opts)), outputOptions(cmd));
  });

  rowFilterTarget(
    rowFilter.command("apply").description("Create or replace a fixed-condition policy from JSON"),
  )
    .option("--expected-revision <revision>", "revision returned by get; omit only for create")
    .requiredOption("--reason <text>", "audit reason, 1-512 characters")
    .option("--body <json>", "policy JSON: {relation, conditions}")
    .option("--body-file <path>", "read policy JSON from a file")
    .action(async (opts, cmd: Command) => {
      if (opts.body !== undefined && opts.bodyFile !== undefined) {
        throw new InputError("--body and --body-file cannot be combined.");
      }
      const policy = readBody(opts);
      if (policy === null || typeof policy !== "object" || Array.isArray(policy)) {
        throw new InputError("--body must contain a non-null row-filter policy JSON object.");
      }
      printJson(
        await clientFrom(cmd).admin.rowFilterApply({
          ...targetFrom(opts),
          expectedRevision: opts.expectedRevision ?? null,
          policy: policy as RowFilterPolicy,
          reason: opts.reason,
        }),
        outputOptions(cmd),
      );
    });

  rowFilterTarget(
    rowFilter
      .command("delete")
      .description("Delete the direct policy so the subject inherits other applicable rules"),
  )
    .option(
      "--expected-revision <revision>",
      "revision returned by get; omit only if no policy exists",
    )
    .requiredOption("--reason <text>", "audit reason, 1-512 characters")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.rowFilterDelete({
          ...targetFrom(opts),
          expectedRevision: opts.expectedRevision ?? null,
          reason: opts.reason,
        }),
        outputOptions(cmd),
      );
    });

  rowFilterTarget(
    rowFilter
      .command("explain")
      .description("Explain the selected subject's currently effective rule sources"),
  ).action(async (opts, cmd: Command) => {
    printJson(await clientFrom(cmd).admin.rowFilterExplain(targetFrom(opts)), outputOptions(cmd));
  });
  groupChildren(rowFilter, { READ: ["get", "explain"], WRITE: ["apply", "delete"] });
  const dataPermission = admin
    .command("data-permission")
    .description("Automatic row and column permission templates (Enterprise)");
  dataPermission
    .command("draft")
    .description("Read the configuration draft and revisions")
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.dataPermissionGetDraft(), outputOptions(cmd));
    });
  dataPermission
    .command("published")
    .description("Read the active configuration")
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.dataPermissionGetPublished(), outputOptions(cmd));
    });
  dataPermission
    .command("model")
    .description("Read published object mapping capabilities")
    .requiredOption("--object-type <kn/object>", "canonical object type reference")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.dataPermissionGetModel(opts.objectType),
        outputOptions(cmd),
      );
    });
  const permissionBody = (command: Command) =>
    command
      .option("--body <json>", "JSON request")
      .option("--body-file <path>", "JSON request file");
  dataPermission
    .command("directory")
    .description("List synchronized business systems, departments and position titles")
    .option("--provider <id>", "identity provider")
    .option("--system <key>", "business system")
    .option("--offset <number>", "department offset", "0")
    .option("--limit <number>", "department page size", "100")
    .option("--include-organization-roots", "include departments across the selected organization")
    .option("--include-positions", "include exact synchronized position titles")
    .action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).admin.dataPermissionGetDirectory({
          provider_id: opts.provider,
          system_key: opts.system,
          offset: Number(opts.offset),
          limit: Number(opts.limit),
          include_organization_roots: opts.includeOrganizationRoots,
          include_positions: opts.includePositions,
        }),
        outputOptions(cmd),
      );
    });
  permissionBody(
    dataPermission.command("validate").description("Validate a proposed draft without saving it"),
  ).action(async (opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).admin.dataPermissionValidateDraft(
        readBody(opts) as SaveDataPermissionDraftInput,
      ),
      outputOptions(cmd),
    );
  });
  permissionBody(
    dataPermission
      .command("save-draft")
      .description("Save a configuration with its expected draft revision"),
  ).action(async (opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).admin.dataPermissionSaveDraft(
        readBody(opts) as SaveDataPermissionDraftInput,
      ),
      outputOptions(cmd),
    );
  });
  permissionBody(
    dataPermission.command("preview").description("Evaluate a draft for a user and object type"),
  ).action(async (opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).admin.dataPermissionPreview(
        readBody(opts) as PreviewDataPermissionInput,
      ),
      outputOptions(cmd),
    );
  });
  permissionBody(
    dataPermission
      .command("publish")
      .description("Publish a validated draft with expected revisions"),
  ).action(async (opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).admin.dataPermissionPublish(
        readBody(opts) as PublishDataPermissionInput,
      ),
      outputOptions(cmd),
    );
  });
  permissionBody(
    dataPermission.command("relation-model").description("Validate a published relation path"),
  ).action(async (opts, cmd: Command) => {
    printJson(
      await clientFrom(cmd).admin.dataPermissionValidateRelation(
        readBody(opts) as ValidateDataPermissionRelationInput,
      ),
      outputOptions(cmd),
    );
  });
  groupChildren(dataPermission, {
    READ: ["draft", "published", "model", "preview", "relation-model", "directory", "validate"],
    WRITE: ["save-draft", "publish"],
  });

  // Models management reuses the (validated) mf-model-manager client. Granular
  // flags assemble the request body; `--body`/`--body-file` override wins.
  const modelBody = (opts: Record<string, unknown>): unknown => {
    if (opts.body || opts.bodyFile) return readBody(opts as { body?: string; bodyFile?: string });
    const mc: Record<string, unknown> = {};
    if (opts.apiModel) mc.api_model = opts.apiModel;
    if (opts.apiUrl) mc.api_url = opts.apiUrl;
    if (opts.apiBase) mc.api_url = opts.apiBase;
    if (opts.apiKey) mc.api_key = opts.apiKey;
    const body: Record<string, unknown> = {};
    if (opts.name) body.model_name = opts.name;
    if (opts.series) body.model_series = opts.series;
    if (opts.type) body.model_type = opts.type;
    if (opts.icon) body.icon = opts.icon;
    if (opts.embeddingDim !== undefined) body.model_dimensions = opts.embeddingDim;
    if (opts.maxTokens !== undefined) body.max_model_len = opts.maxTokens;
    if (opts.batchSize !== undefined) body.batch_size = opts.batchSize;
    if (Object.keys(mc).length > 0) body.model_config = mc;
    return body;
  };
  for (const kind of ["llm", "small-model"] as const) {
    const isLlm = kind === "llm";
    const m = admin.command(kind).description(`${kind} management`);
    const ns = isLlm ? "llm" : "small";

    const list = m
      .command("list")
      .description(`List ${kind} models`)
      .option("--name <s>", "filter by name")
      .option("--page <n>", "page", int, 1)
      .option("--size <n>", "page size", int, DEFAULT_LIST_LIMIT);
    // No `--series` on llm list: mf-model-manager validates `series` but never
    // filters by it, so the flag only looked like a filter.
    list.option("--type <t>", "model type filter").action(async (opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).models[ns].list({
          name: opts.name,
          page: opts.page,
          limit: opts.size,
          modelType: opts.type,
        }),
        outputOptions(cmd),
      );
    });

    m.command("get <modelid>")
      .description(`Get a ${kind} model`)
      .action(async (id: string, _opts, cmd: Command) => {
        printJson(await clientFrom(cmd).models[ns].get(id), outputOptions(cmd));
      });

    const add = m
      .command("add")
      .description(`Register a ${kind} model (granular flags or --body/--body-file)`)
      .option("--name <s>", "model name")
      .option("--api-model <s>", "upstream API model id")
      .option("--api-key <s>", "upstream API key")
      .option(
        "--body <json>",
        "model config JSON (overrides flags) — docs: https://openbkn-ai.github.io/bkn-foundry/ (mf-model-manager)",
      )
      .option("--body-file <path>", "read config JSON from a file");
    if (isLlm) {
      add
        .option("--series <s>", "model series")
        .option("--api-base <url>", "upstream API base URL")
        .option("--icon <url>", "icon URL");
    } else {
      add
        .option("--type <t>", "small-model type (embedding|reranker)")
        .option("--api-url <url>", "upstream API URL")
        .option("--embedding-dim <n>", "embedding dimensions", int)
        .option("--max-tokens <n>", "max tokens", int)
        .option("--batch-size <n>", "batch size", int);
    }
    add.action(async (opts, cmd: Command) => {
      printJson(await clientFrom(cmd).models[ns].add(modelBody(opts)), outputOptions(cmd));
    });

    const edit = m
      .command("edit <modelid>")
      .description(`Edit a ${kind} model (granular flags or --body/--body-file)`)
      .option("--name <s>", "model name")
      .option(
        "--body <json>",
        "model config JSON (overrides flags) — docs: https://openbkn-ai.github.io/bkn-foundry/ (mf-model-manager)",
      )
      .option("--body-file <path>", "read config JSON from a file");
    if (isLlm) {
      edit.option("--icon <url>", "icon URL");
    } else {
      edit
        .option("--api-model <s>", "upstream API model id")
        .option("--api-url <url>", "upstream API URL");
    }
    edit.action(async (id: string, opts, cmd: Command) => {
      printJson(
        await clientFrom(cmd).models[ns].edit({ model_id: id, ...(modelBody(opts) as object) }),
        outputOptions(cmd),
      );
    });

    m.command("delete <modelid...>")
      .description(`Delete ${kind} model(s)`)
      .action(async (ids: string[], _opts, cmd: Command) => {
        printJson(await clientFrom(cmd).models[ns].delete(ids), outputOptions(cmd));
      });

    m.command("test <modelid>")
      .description(`Test a ${kind} model`)
      .option(
        "--body <json>",
        "test request JSON — docs: https://openbkn-ai.github.io/bkn-foundry/ (mf-model-manager)",
      )
      .option("--body-file <path>", "read test request JSON from a file")
      .action(async (id: string, opts, cmd: Command) => {
        const body = opts.body || opts.bodyFile ? (readBody(opts) as object) : {};
        printJson(
          await clientFrom(cmd).models[ns].test({ model_id: id, ...body }),
          outputOptions(cmd),
        );
      });
  }

  // ── license (cluster license hub on bkn-safe; super-admin only) ──
  const license = admin.command("license").description("Cluster license management");
  license
    .command("show")
    .description("Current license detail (state/edition/expiry/features)")
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.licenseGet(), outputOptions(cmd));
    });
  license
    .command("import <file>")
    .description("Import a .lic license file (online deployments auto-activate)")
    .action(async (file: string, _opts, cmd: Command) => {
      await importLicenseFile(cmd, file, false);
    });
  license
    .command("receipt <file>")
    .description("Import an offline activation receipt (.lic from the license portal)")
    .action(async (file: string, _opts, cmd: Command) => {
      await importLicenseFile(cmd, file, true);
    });
  license
    .command("activate")
    .description("Report the installed license to the issuer (online deployments)")
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.licenseActivate(), outputOptions(cmd));
    });
  license
    .command("remove")
    .description("Remove the installed license (back to unactivated)")
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.licenseRemove(), outputOptions(cmd));
    });
  license
    .command("fingerprint")
    .description(
      "This cluster's machine code (paste into the license portal for offline activation)",
    )
    .action(async (_opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.licenseFingerprint(), outputOptions(cmd));
    });

  const audit = admin
    .command("audit")
    .description(
      "Operation audit trail: management and security audit records (observability service)",
    );
  const csv = (v: string): string[] =>
    v
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  audit
    .command("list")
    .description(
      "List audit records, newest first → {data, next_cursor, count, pagination, partial, source_status}",
    )
    .option(
      "--category <list>",
      `comma-separated log categories (default ${AUDIT_LOG_CATEGORIES.join(",")})`,
      csv,
    )
    .option("--q <text>", "free-text search over the safe summary (max 512 chars)")
    .option("--actor-id <id>", "token subject id of the actor")
    .option("--actor <name>", "actor display-name search")
    .option("--request-id <id>", "records written for one request")
    .option("--action <verb>", "business verb, e.g. create, grant, revoke, reset_password")
    .option("--target-type <type>", "target type, e.g. user, role, policy")
    .option("--target-id <id>", "target id")
    .option("--outcome <list>", "comma-separated: success,failure,denied,canceled,unknown", csv)
    .option("--failed-only", "shorthand for --outcome failure,denied")
    .option("--from <time>", "event time at or after this RFC 3339 timestamp (inclusive)")
    .option("--to <time>", "event time before this RFC 3339 timestamp (exclusive)")
    .option("--page <n>", "one-based page number (default 1)", int)
    .option("--cursor <token>", "continue from a previous next_cursor (overrides --page)")
    .option(
      "--limit <n>",
      `page size, ${AUDIT_LOG_MIN_LIMIT}..${AUDIT_LOG_MAX_LIMIT}`,
      int,
      DEFAULT_LIST_LIMIT,
    )
    // Earlier spellings of the time bounds; hidden so help shows one name each.
    .addOption(new Option("--start <time>", "alias of --from").hideHelp())
    .addOption(new Option("--end <time>", "alias of --to").hideHelp())
    .action(async (opts, cmd: Command) => {
      if (opts.start !== undefined && opts.from !== undefined) {
        throw new InputError("--start is an alias of --from; pass only one.");
      }
      if (opts.end !== undefined && opts.to !== undefined) {
        throw new InputError("--end is an alias of --to; pass only one.");
      }
      if (opts.failedOnly && opts.outcome !== undefined) {
        throw new InputError("--failed-only is shorthand for --outcome failure,denied; pass one.");
      }
      printJson(
        await clientFrom(cmd).admin.auditList({
          categories: opts.category,
          q: opts.q,
          actorId: opts.actorId,
          actor: opts.actor,
          requestId: opts.requestId,
          action: opts.action,
          targetType: opts.targetType,
          targetId: opts.targetId,
          outcomes: opts.failedOnly ? AUDIT_FAILED_OUTCOMES : opts.outcome,
          from: opts.from ?? opts.start,
          to: opts.to ?? opts.end,
          page: opts.page,
          cursor: opts.cursor,
          limit: opts.limit,
        }),
        outputOptions(cmd),
      );
    });
  audit
    .command("get <id>")
    .description("Get one audit record by event_id → {data, field_projection}")
    .action(async (id: string, _opts, cmd: Command) => {
      printJson(await clientFrom(cmd).admin.auditGet(id), outputOptions(cmd));
    });
  const adminConfig = admin.command("config").description("Admin CLI config (active platform)");
  adminConfig
    .command("show")
    .description("Show the active platform")
    .action((_opts, cmd: Command) => {
      printJson({ baseUrl: activePlatform() }, outputOptions(cmd));
    });
  adminConfig
    .command("set <key> <value>")
    .description("Set a config value (baseUrl)")
    .action((key: string, value: string, _opts, cmd: Command) => {
      if (key !== "baseUrl") {
        throw new Error(`Unknown config key: ${key} (only baseUrl supported)`);
      }
      setActivePlatform(trimTrailingSlashes(value));
      printJson({ ok: true, baseUrl: value }, outputOptions(cmd));
    });
  admin
    .command("call <url>")
    .description(
      "Operator API passthrough (curl-style; auto-injected auth) — paths at https://openbkn-ai.github.io/bkn-foundry/",
    )
    .option("-X, --request <method>", "HTTP method")
    .option(
      "-H, --header <header>",
      'extra header "Name: value" (repeatable)',
      (v, a: string[]) => {
        a.push(v);
        return a;
      },
      [] as string[],
    )
    .option("-d, --data <body>", "request body (JSON content-type if unset)")
    .action(async (url: string, opts, cmd: Command) => {
      const g = cmd.optsWithGlobals();
      const res = await rawCall(
        resolveContext({
          baseUrl: g.baseUrl,
          token: g.token,
          user: g.user,
          insecure: g.insecure,
          versionCheckMode: "cli",
          ...retryOptionsFrom(g),
        }),
        url,
        { method: opts.request, header: opts.header, data: opts.data },
      );
      const out = outputOptions(cmd);
      try {
        printJson(parseBigIntJSON(res.body), out);
      } catch {
        process.stdout.write(res.body.endsWith("\n") ? res.body : `${res.body}\n`);
      }
      if (res.status >= 400) {
        if (res.hint) console.error(res.hint);
        process.exitCode = 1;
      }
    });

  groupChildren(admin, {
    GROUPS: [
      "org",
      "user",
      "role",
      "row-filter",
      "data-permission",
      "llm",
      "small-model",
      "license",
      "audit",
      "auth",
      "config",
    ],
    RUN: ["call"],
  });

  return group(admin, "ADMINISTRATION");
}
