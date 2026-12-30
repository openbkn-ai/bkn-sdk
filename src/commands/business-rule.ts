// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { Command } from "commander";
import type { BusinessRuleLinkRef } from "../api/business-rules.js";
import { groupChildren, guide } from "../help/grouped-help.js";
import { DEFAULT_LIST_LIMIT } from "../types.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { clientFrom, csv, nonNegativeInt, oneOf, outputOptions, positiveInt } from "./_shared.js";

const bool = (flag: string) => (value: string) => oneOf(flag, ["true", "false"])(value) === "true";

const rulesOf = (command: Command, knId: string) => clientFrom(command).kn.businessRules(knId);

function linkRefs(options: { objectTypes?: string; actionTypes?: string }): BusinessRuleLinkRef[] {
  return [
    ...(csv(options.objectTypes) ?? []).map((id) => ({ kind: "object_type" as const, id })),
    ...(csv(options.actionTypes) ?? []).map((id) => ({ kind: "action_type" as const, id })),
  ];
}

function ruleFields(command: Command): Command {
  return command
    .option("--title <title>", "short title")
    .option("--source <source>", "where the rule comes from")
    .option("--effective-date <date>", "day it takes effect, YYYY-MM-DD; empty means at once")
    .option("--enabled <bool>", "true | false; agents receive enabled rules", bool("--enabled"));
}

export function businessRuleCommand(): Command {
  const command = new Command("business-rule").description(
    "Build and maintain the business rules agents receive with a network (Professional)",
  );

  command
    .command("list <kn-id>")
    .description("List business rules with their links")
    .option("--keyword <text>", "text in the code, title, text or source")
    .option("--enabled <bool>", "true | false; default: both", bool("--enabled"))
    .option("--object-type <id>", "only rules linked to this object type")
    .option("--action-type <id>", "only rules linked to this action type")
    .option("--missing-link", "only rules with a link whose target no longer exists")
    .option("--offset <n>", "skip this many rules", nonNegativeInt("--offset"))
    .option("--limit <n>", "maximum rules", positiveInt("--limit"), DEFAULT_LIST_LIMIT)
    .action(async (knId: string, options, leaf: Command) => {
      const result = await rulesOf(leaf, knId).list({
        keyword: options.keyword,
        enabled: options.enabled,
        object_type_id: options.objectType,
        action_type_id: options.actionType,
        missing_link: options.missingLink,
        offset: options.offset,
        limit: options.limit,
      });
      printJson(result, outputOptions(leaf));
    });

  command
    .command("get <kn-id> <rule-id>")
    .description("Read one business rule with its links")
    .action(async (knId: string, ruleId: string, _options, leaf: Command) => {
      printJson(await rulesOf(leaf, knId).get(ruleId), outputOptions(leaf));
    });

  command
    .command("revisions <kn-id> <rule-id>")
    .description("List what a business rule was after each change, newest first")
    .action(async (knId: string, ruleId: string, _options, leaf: Command) => {
      printJson(await rulesOf(leaf, knId).revisions(ruleId), outputOptions(leaf));
    });

  ruleFields(
    command
      .command("create <kn-id>")
      .description("Create a business rule, enabled unless --enabled false")
      .requiredOption("--text <text>", "the rule itself"),
  )
    .option("--object-types <ids>", "link to these object types (comma-joined ids)")
    .option("--action-types <ids>", "link to these action types (comma-joined ids)")
    .action(async (knId: string, options, leaf: Command) => {
      const result = await rulesOf(leaf, knId).create({
        text: options.text,
        title: options.title,
        source: options.source,
        effective_date: options.effectiveDate,
        enabled: options.enabled,
        links: linkRefs(options),
      });
      printJson(result, outputOptions(leaf));
    });

  ruleFields(
    command
      .command("update <kn-id> <rule-id>")
      .description("Change the given fields of a business rule and keep the others")
      .option("--text <text>", "the rule itself"),
  ).action(async (knId: string, ruleId: string, options, leaf: Command) => {
    const { text, title, source, effectiveDate, enabled } = options;
    if ([text, title, source, effectiveDate, enabled].every((value) => value === undefined)) {
      throw new InputError(
        "Nothing to change: give --text, --title, --source, --effective-date or --enabled.",
      );
    }
    const rules = rulesOf(leaf, knId);
    // The server replaces every field, so the ones not given are sent back as read.
    const current = await rules.get(ruleId);
    const result = await rules.update(ruleId, {
      text: text ?? current.text,
      title: title ?? current.title,
      source: source ?? current.source,
      effective_date: effectiveDate ?? current.effective_date,
      enabled,
      revision: current.revision,
    });
    printJson(result, outputOptions(leaf));
  });

  command
    .command("delete <kn-id> <rule-id>")
    .description("Delete a business rule and its links")
    .action(async (knId: string, ruleId: string, _options, leaf: Command) => {
      await rulesOf(leaf, knId).delete(ruleId);
      printJson({ deleted: ruleId }, outputOptions(leaf));
    });

  for (const [verb, summary] of [
    ["link", "Link a business rule to one object type or action type"],
    ["unlink", "Remove one link of a business rule"],
  ] as const) {
    command
      .command(`${verb} <kn-id> <rule-id>`)
      .description(summary)
      .option("--object-type <id>", "the object type")
      .option("--action-type <id>", "the action type")
      .action(async (knId: string, ruleId: string, options, leaf: Command) => {
        if (Boolean(options.objectType) === Boolean(options.actionType)) {
          throw new InputError("Give either --object-type or --action-type.");
        }
        const target: BusinessRuleLinkRef = options.objectType
          ? { kind: "object_type", id: options.objectType }
          : { kind: "action_type", id: options.actionType };
        printJson(await rulesOf(leaf, knId)[verb](ruleId, target), outputOptions(leaf));
      });
  }

  command
    .command("restore <kn-id> <rule-id>")
    .description("Bring back an earlier revision as a new one; links stay as they are")
    .requiredOption("--revision <n>", "revision to bring back", positiveInt("--revision"))
    .action(async (knId: string, ruleId: string, options, leaf: Command) => {
      const rules = rulesOf(leaf, knId);
      const current = await rules.get(ruleId);
      printJson(
        await rules.restore(ruleId, options.revision, current.revision),
        outputOptions(leaf),
      );
    });

  groupChildren(command, {
    READ: ["list", "get", "revisions"],
    WRITE: ["create", "update", "delete", "link", "unlink", "restore"],
  });
  guide(
    command,
    `EDITION
  Business rules need the Professional edition or above.

  HOW RULES REACH AGENTS
  A rule belongs to the network, not to a version: a change takes effect when it
  is saved, without a publish. Link a rule to the object types and action types
  it is about; agents receive it with them. A link target must exist in the
  published network.

  Commands take the rule id, not the code agents cite (R-001); list shows both.
  With rule review on, enabling a rule, or changing or deleting an enabled one,
  needs the authorize permission on the network. Without it a new rule is saved
  disabled: read enabled in the answer.

  These are not the check rules of "openbkn eval", which test a network.`,
  );
  return command;
}
