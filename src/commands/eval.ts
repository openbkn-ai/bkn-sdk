import { Command } from "commander";
import type { EvalOperationInput, EvalQuery } from "../api/evals.js";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { clientFrom, oneOf, outputOptions, positiveInt, readBody } from "./_shared.js";

function networkCommand(parent: Command, name: string, summary: string): Command {
  return parent.command(name).description(summary).argument("<kn-id>", "knowledge network ID");
}

function pageLimit(command: Command): Command {
  return command.option(
    "--limit <n>",
    "maximum entries (default: 30)",
    positiveInt("--limit", 100),
    30,
  );
}

function offset(value: string): number {
  return /^0+$/.test(value) ? 0 : positiveInt("--offset", 100000)(value);
}

type BodyOperation =
  | "previewEvalRuleMatches"
  | "saveEvalTemplateConfig"
  | "previewEvalRuleApplication"
  | "saveEvalRuleApplication"
  | "createEvalSuite"
  | "previewEvalRunSelection"
  | "createEvalRun"
  | "beginEvalRunAuthorization";

function bodyCommand<Operation extends BodyOperation>(
  parent: Command,
  name: string,
  summary: string,
  operation: Operation,
): void {
  networkCommand(parent, name, summary)
    .option("--body <json>", "request JSON object")
    .option("--body-file <path>", "read the request JSON object from a file")
    .action(
      async (knId: string, options: { body?: string; bodyFile?: string }, command: Command) => {
        if (options.body !== undefined && options.bodyFile !== undefined) {
          throw new InputError("--body and --body-file cannot be combined.");
        }
        const body = readBody(options);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new InputError("Eval request body must be a JSON object.");
        }
        const result = await clientFrom(command)
          .evals.forNetwork(knId)
          .request(operation, { body } as EvalOperationInput<Operation>);
        printJson(result, outputOptions(command));
      },
    );
}

export function evalCommand(): Command {
  const command = new Command("eval").description(
    "Evaluate knowledge-network resources with rules and Suites (Professional)",
  );
  const kinds = [
    "objectType",
    "relationType",
    "action",
    "metric",
    "function",
    "api",
    "mcp",
    "skill",
  ] as const;

  networkCommand(
    command,
    "capabilities",
    "Check access and enabled Eval management features",
  ).action(async (knId: string, _options, leaf: Command) => {
    const result = await clientFrom(leaf).evals.forNetwork(knId).request("getEvalCapabilities", {});
    printJson(result, outputOptions(leaf));
  });

  networkCommand(
    command,
    "rules",
    "Read current rule definitions and applicability settings",
  ).action(async (knId: string, _options, leaf: Command) => {
    const result = await clientFrom(leaf)
      .evals.forNetwork(knId)
      .request("getEvalTemplateConfig", {});
    printJson(result, outputOptions(leaf));
  });

  pageLimit(
    networkCommand(command, "resources", "List resources available for rule-based evaluation"),
  )
    .option("--kind <kind>", "filter by resource kind", oneOf("--kind", kinds))
    .option("--q <text>", "search resource names")
    .option("--offset <n>", "skip this many entries", offset)
    .action(async (knId: string, query: EvalQuery, leaf: Command) => {
      const result = await clientFrom(leaf)
        .evals.forNetwork(knId)
        .request("listEvalCaseResources", { query });
      printJson(result, outputOptions(leaf));
    });

  bodyCommand(
    command,
    "match-rule",
    "Preview which resources a draft rule's applicability would match",
    "previewEvalRuleMatches",
  );
  bodyCommand(
    command,
    "update-rules",
    "Replace the rule library: add, edit, enable or disable rule definitions",
    "saveEvalTemplateConfig",
  );
  bodyCommand(
    command,
    "preview-rules",
    "Preview rule matches for selected resources",
    "previewEvalRuleApplication",
  );
  bodyCommand(
    command,
    "save-rules",
    "Generate and save cases for selected resources and rules",
    "saveEvalRuleApplication",
  );
  bodyCommand(
    command,
    "create-suite",
    "Create a versioned Suite from saved case IDs",
    "createEvalSuite",
  );
  bodyCommand(
    command,
    "preview-run",
    "Check which cases in a Suite version are runnable",
    "previewEvalRunSelection",
  );
  bodyCommand(
    command,
    "start-run",
    "Start an evaluation Run with an explicit scope and idempotency key",
    "createEvalRun",
  );

  bodyCommand(
    command,
    "authorize-run",
    "Begin user authorization for a Run",
    "beginEvalRunAuthorization",
  );
  networkCommand(
    command,
    "list-functions",
    "List functions callable by the current user for evaluation",
  ).action(async (knId: string, _opts, leaf: Command) => {
    printJson(
      await clientFrom(leaf).evals.forNetwork(knId).request("listEvalReviewedFunctions", {}),
      outputOptions(leaf),
    );
  });

  pageLimit(
    networkCommand(command, "list-runs", "List recent Runs and their outcome counts"),
  ).action(async (knId: string, query: EvalQuery, leaf: Command) => {
    const result = await clientFrom(leaf)
      .evals.forNetwork(knId)
      .request("listRecentEvalRuns", { query });
    printJson(result, outputOptions(leaf));
  });

  networkCommand(command, "get-run", "Read Run status and outcome counts")
    .argument("<run-id>", "Run returned by start-run or list-runs")
    .action(async (knId: string, runId: string, _options, leaf: Command) => {
      const result = await clientFrom(leaf)
        .evals.forNetwork(knId)
        .request("getEvalRun", { path: { run_id: runId } });
      printJson(result, outputOptions(leaf));
    });

  pageLimit(networkCommand(command, "run-cases", "List case outcomes for a Run"))
    .argument("<run-id>", "Run returned by start-run or list-runs")
    .option("--cursor <cursor>", "continue from the previous page")
    .action(async (knId: string, runId: string, query: EvalQuery, leaf: Command) => {
      const result = await clientFrom(leaf)
        .evals.forNetwork(knId)
        .request("listEvalCaseRuns", {
          path: { run_id: runId },
          query,
        });
      printJson(result, outputOptions(leaf));
    });

  groupChildren(command, {
    READ: [
      "capabilities",
      "rules",
      "resources",
      "match-rule",
      "preview-rules",
      "preview-run",
      "list-runs",
      "list-functions",
      "get-run",
      "run-cases",
    ],
    WRITE: ["update-rules", "save-rules", "create-suite"],
    RUN: ["authorize-run", "start-run"],
  });
  guide(
    command,
    `EDITION
  Eval needs the Professional edition or above; Community platforms refuse it.

  WORKFLOW
  Check capabilities, then list resources and rules. Preview selected resources
  with preview-rules before saving cases with save-rules. Create a Suite from
  those case IDs, then use preview-run on the returned Suite ID and version.
  Start the Run only after reviewing selected and blocked cases. Read progress
  with get-run and results with run-cases. This needs a signed-in Eval user.

  RULE LIBRARY
  update-rules changes the rule definitions themselves; save-rules only
  generates cases from them. Read the library with rules, edit its rules list,
  and send it back with the revision and checksum from that read. The list
  replaces the saved one: keep every built-in rule first and in order (only
  enabled and preset may change), then the custom rules; a custom rule left
  out is removed. A custom rule needs an id starting with custom-, origin
  custom, generationMode manual, and title, group, description, appliesWhen,
  evidence and check. match-rule takes the kind and applicability of a draft
  rule; {"all":[]} matches every resource of the kind. A conflict means the
  library changed since the read: read it again. Both commands need a
  signed-in user with the authorize permission on the knowledge network.`,
  );
  return group(command, "DATA & KNOWLEDGE");
}
