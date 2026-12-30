// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { Command } from "commander";
import type { BusinessRuleLinkRef } from "../api/business-rules.js";
import { groupChildren, guide } from "../help/grouped-help.js";
import { DEFAULT_LIST_LIMIT } from "../types.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { draftFlags, draftFromText, textFlags } from "./_drafting.js";
import { boolean, flag, leaf, required } from "./_leaf.js";
import { clientFrom, csv, nonNegativeInt, oneOf, outputOptions, positiveInt } from "./_shared.js";

const TARGET_KINDS = ["logic_property", "metric", "action_policy", "action_type"] as const;
const kinds = (value: string) =>
  (csv(value) ?? []).map((kind) => oneOf("--kinds", TARGET_KINDS)(kind));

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
    .option("--enabled <bool>", "true | false; agents receive enabled rules", boolean("--enabled"));
}

export function businessRuleCommand(): Command {
  const command = new Command("business-rule").description(
    "Build and maintain the business rules agents receive with a network (Professional)",
  );

  command
    .command("list <kn-id>")
    .description("List business rules with their links")
    .option("--keyword <text>", "text in the code, title, text or source")
    .option("--enabled <bool>", "true | false; default: both", boolean("--enabled"))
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

  leaf(
    command,
    "READ",
    "conversions <kn-id> <rule-id>",
    "List what a rule was turned into: properties, metrics, action rules",
    [],
    (kn, _o, knId, ruleId) => kn.businessRules(knId).conversions(ruleId),
  );
  leaf(
    command,
    "WRITE",
    "record-conversion <kn-id> <rule-id>",
    "Record that a rule was turned into a definition that you created",
    [
      required("--kind <kind>", TARGET_KINDS.join(" | "), oneOf("--kind", TARGET_KINDS)),
      required("--target-id <id>", "id of that definition"),
      flag("--target-name <name>", "its name"),
      flag("--rule-revision <n>", "revision it was made from", positiveInt("--rule-revision")),
    ],
    (kn, o, knId, ruleId) =>
      kn.businessRules(knId).recordConversion(ruleId, {
        target_kind: o.kind,
        target_id: o.targetId,
        target_name: o.targetName,
        rule_revision: o.ruleRevision,
      }),
  );
  leaf(
    command,
    "WRITE",
    "delete-conversion <kn-id> <rule-id> <conversion-id>",
    "Remove the record of a conversion; the definition stays",
    [],
    async (kn, _o, knId, ruleId, id) => {
      await kn.businessRules(knId).deleteConversion(ruleId, id);
      return { deleted: id };
    },
  );
  leaf(
    command,
    "READ",
    "settings <kn-id>",
    "Read whether rules need a review, and whether you are a reviewer",
    [],
    (kn, _o, knId) => kn.businessRules(knId).settings(),
  );
  leaf(
    command,
    "WRITE",
    "set-review <kn-id> <on-or-off>",
    "Turn rule review on or off; needs the authorize permission on the network",
    [],
    (kn, _o, knId, value) =>
      kn.businessRules(knId).saveSettings({
        rule_review: oneOf("<on-or-off>", ["on", "off"])(value) === "on",
      }),
  );
  leaf(
    command,
    "RUN",
    "suggest <kn-id>",
    "Let a model propose the title and links of a rule text; saves nothing",
    [...textFlags, ...draftFlags],
    (kn, o, knId) => kn.drafting(knId).businessKnowledge(draftFromText("suggest_rule", o)),
  );
  leaf(
    command,
    "RUN",
    "extract <kn-id>",
    "Let a model find rules in a text; saves nothing",
    [...textFlags, ...draftFlags],
    (kn, o, knId) => kn.drafting(knId).businessKnowledge(draftFromText("extract_rules", o)),
  );
  leaf(
    command,
    "RUN",
    "convert <kn-id> <rule-id>",
    "Let a model propose how to configure a rule; saves nothing",
    [flag("--kinds <list>", `what it may become: ${TARGET_KINDS.join(",")}`, kinds), ...draftFlags],
    async (kn, o, knId, ruleId) => {
      const { text } = await kn.businessRules(knId).get(ruleId);
      const request = draftFromText("convert_rule", { ...o, text });
      // Every kind but a control rule of an existing action needs an object type to sit on.
      const possible = request.objects ? TARGET_KINDS : ["action_policy"];
      return kn.drafting(knId).businessKnowledge({
        ...request,
        allowed_kinds: o.kinds ?? request.allowed_kinds ?? possible,
      });
    },
  );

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

  FROM A DOCUMENT TO RULES
  extract proposes rules from a text, suggest completes one rule text, and convert
  proposes how a rule could become a property, a metric or an action rule. They save
  nothing: check the proposal, then create it. Name the types that rules may link
  to in --body as "targets"; convert needs the "objects" or "actions" it may use.
  They need a chat model on the platform and a user account, not an app key.

  These are not the check rules of "openbkn eval", which test a network.`,
  );
  return command;
}
