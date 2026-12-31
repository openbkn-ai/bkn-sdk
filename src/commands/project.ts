// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { Command } from "commander";
import { z } from "zod";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import type { ConstructionFileRef } from "../resources/project-construction.js";
import { isDryRun } from "../utils/dry-run.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import {
  clientFrom,
  nonNegativeInt,
  oneOf,
  outputOptions,
  positiveInt,
  readBody,
} from "./_shared.js";

const id = z.union([z.number().int().positive(), z.bigint().positive()]);
const fileRef = z.object({
  base_id: id,
  file_id: id,
  content_version_id: z
    .string()
    .min(1)
    .refine((value) => value === value.trim()),
});
const selection = z
  .object({
    round: z.number().int().positive(),
    draft_revision: z.union([z.number().int().nonnegative(), z.bigint().nonnegative()]),
    file_refs: z.array(fileRef).min(1),
    model_budget: z
      .object({ max_agent_tasks: id.optional(), max_tokens: id.optional() })
      .strict()
      .optional(),
  })
  .strict();

const configuration = z
  .object({
    goal: z.string().optional(),
    config: z
      .object({
        files: z.array(fileRef.extend({ name: z.string().trim().min(1) }).passthrough()).min(1),
        tables: z.array(z.never()).optional(),
        build_table_ids: z.array(z.never()).optional(),
      })
      .passthrough(),
  })
  .strict();

function fileKey(file: Pick<ConstructionFileRef, "base_id" | "file_id">) {
  return `${file.base_id}/${file.file_id}`;
}

function request<
  T extends { config: { files: ConstructionFileRef[] } } | { file_refs: ConstructionFileRef[] },
>(schema: z.ZodType<T>, opts: { body?: string; bodyFile?: string }): T {
  if (opts.body && opts.bodyFile) throw new InputError("Use either --body or --body-file.");
  const result = schema.safeParse(readBody(opts));
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new InputError(
      `Invalid project input at ${issue?.path.join(".") || "root"}: ${issue?.message}`,
    );
  }
  const files = "config" in result.data ? result.data.config.files : result.data.file_refs;
  if (new Set(files.map(fileKey)).size !== files.length) {
    throw new InputError("Select each file once.");
  }
  return result.data;
}

export function projectCommand(): Command {
  const cmd = new Command("project").description(
    "Build a candidate knowledge network from selected project files (Professional)",
  );
  cmd
    .command("list")
    .description("List your projects → {entries, total}")
    .option("--keyword <text>", "filter by name")
    .option("--limit <n>", "page size", positiveInt("--limit"))
    .action(async (opts, c: Command) => {
      printJson(await clientFrom(c).project.list(opts), outputOptions(c));
    });
  cmd
    .command("create <name>")
    .description("Create a project for a new network → {id, round, draft_revision, config}")
    .action(async (name: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.create({ name, mode: "new" }), outputOptions(c));
    });
  cmd
    .command("configure <project-id>")
    .description("Replace the project configuration with pinned files and no tables")
    .option("--body <json>", "configuration with goal and config.files")
    .option("--body-file <path>", "read configuration JSON from a file")
    .action(async (projectId: string, opts, c: Command) => {
      const body = request(configuration, opts);
      const project = clientFrom(c).project.forProject(projectId);
      printJson(await project.configure(body), outputOptions(c));
    });

  for (const action of ["extract", "build"] as const) {
    cmd
      .command(`${action} <project-id>`)
      .description(
        action === "extract"
          ? "Extract concepts for selected revisions → workflow"
          : "Build only the selected file revisions → workflow",
      )
      .option("--body <json>", "round, draft_revision and nonempty file_refs")
      .option("--body-file <path>", "read selection JSON from a file")
      .action(async (projectId: string, opts, c: Command) => {
        const body = request(selection, opts);
        const project = clientFrom(c).project.forProject(projectId);
        if (!isDryRun()) {
          const current = await project.get();
          if (current.round !== body.round || current.draft_revision !== body.draft_revision) {
            throw new InputError(
              "The project changed. Read the current round and draft revision with project get.",
            );
          }
          const sources = new Map(
            (current.config.files ?? []).map((file) => [fileKey(file), file]),
          );
          for (const ref of body.file_refs) {
            const source = sources.get(fileKey(ref));
            if (
              !source ||
              source.content_version_id !== ref.content_version_id ||
              (source.purposes?.length && !source.purposes.includes("fact"))
            ) {
              throw new InputError(
                `File ${fileKey(ref)} is not a configured fact source at that revision. Check project get.`,
              );
            }
          }
        }
        const result =
          action === "extract"
            ? await project.startWorkflow({ ...body, file_extraction: "concepts" })
            : await project.startScopedWorkflow(body);
        printJson(result, outputOptions(c));
      });
  }

  cmd
    .command("get <project-id>")
    .description("Read the current round, draft revision and configured sources")
    .action(async (id: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).get(), outputOptions(c));
    });
  cmd
    .command("progress <project-id>")
    .description("Read lightweight task progress and file extraction status")
    .action(async (id: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).getTaskProgress(), outputOptions(c));
    });
  cmd
    .command("tasks <project-id>")
    .description("List tasks and their current status → {entries, total, next_cursor}")
    .option("--cursor <cursor>", "next_cursor of the previous page")
    .action(async (id: string, opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).listTasks(opts), outputOptions(c));
    });
  cmd
    .command("preview-template <project-id>")
    .description(
      "Check a template and preview matching records for a pinned file without writing instances",
    )
    .option("--body <json>", "template and optional file reference")
    .option("--body-file <path>", "read the preview request from JSON")
    .action(async (id: string, opts, c: Command) => {
      if (opts.body && opts.bodyFile) throw new InputError("Use either --body or --body-file.");
      const input = z
        .object({
          template: z
            .object({
              id: z.string().min(1),
              name: z.string().min(1),
              definition: z
                .object({ objects: z.array(z.object({}).passthrough()).min(1) })
                .passthrough(),
              file_ids: z
                .array(z.union([z.number().int().positive(), z.bigint().positive()]))
                .optional(),
            })
            .strict(),
          file: fileRef.optional(),
        })
        .strict()
        .safeParse(readBody(opts));
      if (!input.success)
        throw new InputError("Provide a template and optionally a pinned file reference.");
      printJson(
        await clientFrom(c).project.forProject(id).previewFileRecordTemplate(input.data),
        outputOptions(c),
      );
    });
  cmd
    .command("workflow <project-id>")
    .description("Read the current workflow, including each file's result and next stage")
    .action(async (id: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).getWorkflow(), outputOptions(c));
    });
  cmd
    .command("stop <project-id> <workflow-id>")
    .description("Stop a running file workflow by its current execution ID from project workflow")
    .action(async (id: string, workflowId: string, _opts, c: Command) => {
      if (!workflowId.trim() || workflowId !== workflowId.trim()) {
        throw new InputError("Use the current workflow ID from project workflow.");
      }
      const project = clientFrom(c).project.forProject(id);
      printJson(await project.stopWorkflow(workflowId), outputOptions(c));
    });
  cmd
    .command("versions <project-id>")
    .description("Check pinned file versions for newer revisions or missing sources")
    .action(async (id: string, _opts, c: Command) => {
      printJson(
        await clientFrom(c).project.forProject(id).getFileVersionChanges(),
        outputOptions(c),
      );
    });
  cmd
    .command("file-text <project-id>")
    .description("Read original text for a pinned project file, optionally selecting block IDs")
    .option("--body <json>", "file reference with optional block_ids, offset and limit")
    .option("--body-file <path>", "read the file reference and options from JSON")
    .action(async (id: string, opts, c: Command) => {
      if (opts.body && opts.bodyFile) throw new InputError("Use either --body or --body-file.");
      const query = fileRef
        .extend({
          block_ids: z
            .array(
              z
                .string()
                .min(1)
                .max(128)
                .regex(/^[^,]+$/),
            )
            .max(12)
            .optional(),
          offset: z.number().int().nonnegative().optional(),
          limit: z.number().int().min(1).max(4000).optional(),
        })
        .safeParse(readBody(opts));
      if (!query.success)
        throw new InputError("Provide one pinned file reference and valid text options.");
      const { block_ids, offset, limit, ...file } = query.data;
      const project = clientFrom(c).project.forProject(id);
      printJson(await project.getFileText(file, { block_ids, offset, limit }), outputOptions(c));
    });
  cmd
    .command("file-concepts <project-id>")
    .description("Read file extraction summaries or evidence for a specific pinned revision")
    .option("--body <json>", "one file reference with base_id, file_id and content_version_id")
    .option("--body-file <path>", "read the file reference from JSON")
    .action(async (id: string, opts, c: Command) => {
      const project = clientFrom(c).project.forProject(id);
      if (!opts.body && !opts.bodyFile) {
        printJson(await project.listFileConcepts(), outputOptions(c));
        return;
      }
      if (opts.body && opts.bodyFile) throw new InputError("Use either --body or --body-file.");
      const ref = fileRef.safeParse(readBody(opts));
      if (!ref.success) throw new InputError("Provide one pinned file reference.");
      printJson(await project.getFileConcepts(ref.data), outputOptions(c));
    });
  cmd
    .command("task-items <project-id> <project-task-id>")
    .description("Read execution stages, model usage and errors for a task")
    .option("--offset <n>", "skip items", nonNegativeInt("--offset"))
    .option("--limit <n>", "page size", positiveInt("--limit"))
    .action(async (id: string, taskId: string, opts, c: Command) => {
      printJson(
        await clientFrom(c).project.forProject(id).listTaskItems(taskId, opts),
        outputOptions(c),
      );
    });
  cmd
    .command("retry <project-id> <project-task-id>")
    .description("Retry a recoverable task using its saved scope")
    .action(async (id: string, taskId: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).retryTask(taskId), outputOptions(c));
    });
  cmd
    .command("issues <project-id> <project-task-id>")
    .description("Read unresolved issues and available actions for a task")
    .action(async (id: string, taskId: string, _opts, c: Command) => {
      printJson(
        await clientFrom(c).project.forProject(id).listTaskIssues(taskId),
        outputOptions(c),
      );
    });
  cmd
    .command("concepts <project-id>")
    .description("Read the project concept table and its source evidence")
    .action(async (id: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).getConcepts(), outputOptions(c));
    });
  cmd
    .command("draft <project-id>")
    .description("Read draft object and relation definitions")
    .action(async (id: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).getDraft(), outputOptions(c));
    });
  cmd
    .command("records <project-id> <project-object-id>")
    .description("Read draft records and their source quotes")
    .option("--limit <n>", "page size, up to 200", positiveInt("--limit", 200))
    .option("--offset <n>", "skip records", nonNegativeInt("--offset"))
    .action(async (id: string, objectId: string, opts, c: Command) => {
      printJson(
        await clientFrom(c).project.forProject(id).listRecords(objectId, opts),
        outputOptions(c),
      );
    });
  cmd
    .command("links <project-id> <project-relation-id>")
    .description("Read draft links and the records they connect")
    .option("--limit <n>", "page size, up to 200", positiveInt("--limit", 200))
    .option("--offset <n>", "skip links", nonNegativeInt("--offset"))
    .action(async (id: string, relationId: string, opts, c: Command) => {
      printJson(
        await clientFrom(c).project.forProject(id).listLinks(relationId, opts),
        outputOptions(c),
      );
    });
  cmd
    .command("validate <project-id>")
    .description("Start validation of a specific draft revision")
    .option("--requirements", "check the project's business acceptance assertions")
    .option("--prepare", "prepare validation sets for the selected dimensions")
    .option("--run", "run prepared validation sets for the selected dimensions")
    .option(
      "--dimension <key...>",
      "definition, data, capabilities or scenarios",
      (value: string, previous: string[] = []) => [
        ...previous,
        oneOf("--dimension", ["definition", "data", "capabilities", "scenarios"] as const)(value),
      ],
    )
    .requiredOption("--round <n>", "current project round", positiveInt("--round"))
    .requiredOption("--draft-revision <n>", "current draft revision", (value: string) => {
      if (!/^[1-9]\d*$/.test(value)) throw new InputError("A positive draft revision is required.");
      return BigInt(value);
    })
    .action(async (id: string, opts, c: Command) => {
      const project = clientFrom(c).project.forProject(id);
      const ref = { round: opts.round, draft_revision: opts.draftRevision };
      if ([opts.requirements, opts.prepare, opts.run].filter(Boolean).length > 1) {
        throw new InputError("Choose one of --requirements, --prepare or --run.");
      }
      if (opts.dimension && !opts.prepare && !opts.run) {
        throw new InputError("Use --dimension with --prepare or --run.");
      }
      if (opts.requirements) {
        printJson(await project.validateRequirements(ref), outputOptions(c));
      } else if (opts.prepare || opts.run) {
        const body = { ...ref, keys: opts.dimension };
        const result = opts.prepare
          ? await project.generateValidationSets(body)
          : await project.runValidationSets(body);
        printJson(result, outputOptions(c));
      } else {
        printJson(await project.startValidation(ref), outputOptions(c));
      }
    });
  cmd
    .command("delivery <project-id>")
    .description("Read validation results and publication warnings")
    .action(async (id: string, _opts, c: Command) => {
      printJson(await clientFrom(c).project.forProject(id).getDelivery(), outputOptions(c));
    });
  groupChildren(cmd, {
    READ: [
      "list",
      "get",
      "progress",
      "tasks",
      "workflow",
      "preview-template",
      "versions",
      "file-concepts",
      "file-text",
      "task-items",
      "issues",
      "concepts",
      "draft",
      "records",
      "links",
      "delivery",
    ],
    RUN: ["extract", "build", "validate", "retry", "stop"],
    WRITE: ["create", "configure"],
  });
  guide(
    cmd,
    `FILE CONSTRUCTION
  Create a new project, then configure it with the complete source list. Configure
  replaces the configuration, including the existing sources and requirements.
  Use get to read the current round, draft_revision and config.files. Select
  only fact files, with their exact content_version_id. Use versions to check for
  newer revisions before configuring a new project. Example selection:
    {"round":1,"draft_revision":0,"file_refs":[{"base_id":5,"file_id":12,"content_version_id":"37"}]}
  Set model_budget.max_agent_tasks or model_budget.max_tokens in the selection
  to limit the job. Build starts an asynchronous scoped workflow without tables. Extract runs
  concept extraction alone. Check workflow, progress, tasks and issues before starting
  another job. After a lost response, inspect tasks before resubmitting.
  Use file-text with a pinned file reference and optional block_ids to check
  original evidence. Continue with next_offset until it is absent. This requires
  a server that supports the file-text endpoint. Use the current workflow ID
  for stop and the task ID for retry. Stop applies only during file processing.
  Use preview-template to check a rule before saving it. A sample_only preview
  does not cover the whole file. Read the draft, records and links, then validate the latest revision and
  inspect delivery. Use validate --requirements for business assertions. Use
  validate --prepare and validate --run with --dimension definition data for
  the definition and data checks. A completed workflow alone does not establish quality.`,
  );
  return group(cmd, "DATA & KNOWLEDGE");
}
