// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { randomUUID } from "node:crypto";
import { Command } from "commander";
import type {
  BusinessTerm,
  BusinessTermImportResult,
  BusinessTermInput,
  BusinessTermSpelling,
} from "../api/business-terms.js";
import { groupChildren, guide } from "../help/grouped-help.js";
import { DEFAULT_LIST_LIMIT } from "../types.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { draftFlags, draftFromText, draftRequest, textFlags } from "./_drafting.js";
import { leaf } from "./_leaf.js";
import {
  clientFrom,
  csv,
  nonNegativeInt,
  oneOf,
  outputOptions,
  positiveInt,
  readBody,
} from "./_shared.js";

/** The server's default limits on one import request and on one list page. */
const IMPORT_BATCH = 5000;
const PAGE = 1000;

const termsOf = (command: Command, knId: string) => clientFrom(command).kn.businessTerms(knId);

type SpellingFlags = { english?: string; abbreviations?: string; aliases?: string };

/** The given kinds replace the current spellings of that kind; the others stay. */
function spellings(
  flags: SpellingFlags,
  current: BusinessTermSpelling[] = [],
): BusinessTermSpelling[] {
  const given = {
    english: flags.english,
    abbreviation: flags.abbreviations,
    alias: flags.aliases,
  };
  return (Object.keys(given) as Array<keyof typeof given>).flatMap((kind) =>
    given[kind] === undefined
      ? current.filter((spelling) => (spelling.kind ?? "alias") === kind)
      : (csv(given[kind]) ?? []).map((text) => ({ text, kind })),
  );
}

function termFields(command: Command): Command {
  return command
    .option("--definition <text>", "what the term means")
    .option("--category <name>", "category")
    .option("--source <source>", "where the term comes from")
    .option("--english <texts>", "English names (comma-joined)")
    .option("--abbreviations <texts>", "abbreviations (comma-joined)")
    .option("--aliases <texts>", "other spellings (comma-joined)");
}

/** The platform has no read of a single term, so this pages through the list. */
async function findTerm(terms: ReturnType<typeof termsOf>, termId: string): Promise<BusinessTerm> {
  for (let offset = 0; ; offset += PAGE) {
    const page = await terms.list({ offset, limit: PAGE });
    const found = page.entries.find((term) => term.id === termId);
    if (found) return found;
    if (page.entries.length === 0 || offset + PAGE >= page.total_count) {
      throw new InputError(`Term ${termId} is not in this network.`);
    }
  }
}

function importRows(body: unknown): BusinessTermInput[] {
  const rows = Array.isArray(body) ? body : (body as { terms?: unknown } | null)?.terms;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new InputError('Give a non-empty JSON array of terms, or {"terms": [...]}.');
  }
  return rows as BusinessTermInput[];
}

export function businessTermCommand(): Command {
  const command = new Command("business-term").description(
    "Build and maintain the glossary agents receive with a network (Professional)",
  );

  command
    .command("list <kn-id>")
    .description("List glossary terms with their spellings, and the categories in use")
    .option("--keyword <text>", "text in the term, its definition or a spelling")
    .option("--category <name>", "only this category")
    .option(
      "--status <status>",
      "candidate | active | disabled; default: all",
      oneOf("--status", ["candidate", "active", "disabled"]),
    )
    .option("--offset <n>", "skip this many terms", nonNegativeInt("--offset"))
    .option("--limit <n>", "maximum terms", positiveInt("--limit", PAGE), DEFAULT_LIST_LIMIT)
    .action(async (knId: string, options, leaf: Command) => {
      printJson(await termsOf(leaf, knId).list(options), outputOptions(leaf));
    });

  command
    .command("lookup <kn-id> <texts...>")
    .description("Find the terms whose name or spelling is the same word as each text")
    .action(async (knId: string, texts: string[], _options, leaf: Command) => {
      printJson(await termsOf(leaf, knId).lookup(texts), outputOptions(leaf));
    });

  command
    .command("changes <kn-id>")
    .description("List changes of the glossary, newest first")
    .option("--term <id>", "only changes of this term")
    .option("--offset <n>", "skip this many changes", nonNegativeInt("--offset"))
    .option("--limit <n>", "maximum changes", positiveInt("--limit", PAGE), DEFAULT_LIST_LIMIT)
    .action(async (knId: string, options, leaf: Command) => {
      const { term, offset, limit } = options;
      printJson(
        await termsOf(leaf, knId).changes({ term_id: term, offset, limit }),
        outputOptions(leaf),
      );
    });

  termFields(
    command
      .command("create <kn-id>")
      .description("Create an active term")
      .requiredOption("--term <term>", "the term itself"),
  ).action(async (knId: string, options, leaf: Command) => {
    const { term, definition, category, source } = options;
    const result = await termsOf(leaf, knId).create({
      term,
      definition,
      category,
      source,
      spellings: spellings(options),
    });
    printJson(result, outputOptions(leaf));
  });

  termFields(
    command
      .command("update <kn-id> <term-id>")
      .description("Change the given fields of a term and keep the others")
      .option("--term <term>", "the term itself"),
  ).action(async (knId: string, termId: string, options, leaf: Command) => {
    if (Object.keys(options).length === 0) {
      throw new InputError("Nothing to change: give at least one field to update.");
    }
    const terms = termsOf(leaf, knId);
    // The server replaces every field, so the ones not given are sent back as read.
    const current = await findTerm(terms, termId);
    const result = await terms.update(termId, {
      term: options.term ?? current.term,
      definition: options.definition ?? current.definition,
      category: options.category ?? current.category,
      source: options.source ?? current.source,
      spellings: spellings(options, current.spellings),
    });
    printJson(result, outputOptions(leaf));
  });

  command
    .command("delete <kn-id> <term-id>")
    .description("Delete a term")
    .action(async (knId: string, termId: string, _options, leaf: Command) => {
      await termsOf(leaf, knId).delete(termId);
      printJson({ deleted: termId }, outputOptions(leaf));
    });

  for (const [action, summary] of [
    ["confirm", "Make candidate terms active"],
    ["disable", "Disable active terms, so agents no longer receive them"],
    ["enable", "Make disabled terms active again"],
  ] as const) {
    command
      .command(`${action} <kn-id> <term-ids>`)
      .description(`${summary} (comma-joined ids)`)
      .action(async (knId: string, termIds: string, _options, leaf: Command) => {
        const ids = csv(termIds) ?? [];
        if (ids.length === 0) throw new InputError("Give at least one term id.");
        printJson(await termsOf(leaf, knId).setStatus(ids, action), outputOptions(leaf));
      });
  }

  command
    .command("import <kn-id>")
    .description("Import many terms from a JSON array; exits 1 when a row fails")
    .option("--body <json>", "JSON array of terms")
    .option("--body-file <path>", "read the JSON array from a file")
    .option(
      "--mode <status>",
      "active | candidate; status of the terms added",
      oneOf("--mode", ["active", "candidate"]),
      "active",
    )
    .option(
      "--on-conflict <what>",
      "skip | merge; merge adds the new spellings to a term that exists",
      oneOf("--on-conflict", ["skip", "merge"]),
      "skip",
    )
    .option("--import-id <id>", "name of the import (default: generated)")
    .action(async (knId: string, options, leaf: Command) => {
      const rows = importRows(readBody(options));
      const terms = termsOf(leaf, knId);
      const importId = options.importId ?? randomUUID();
      const total = { added: 0, merged: 0, skipped: 0, failed: 0 };
      const reported: BusinessTermImportResult["rows"] = [];
      for (let start = 0; start < rows.length; start += IMPORT_BATCH) {
        let batch: BusinessTermImportResult;
        try {
          batch = await terms.import({
            import_id: importId,
            mode: options.mode,
            on_conflict: options.onConflict,
            terms: rows.slice(start, start + IMPORT_BATCH),
          });
        } catch (error) {
          if (start > 0) {
            process.stderr.write(
              `The first ${start} rows are imported. To finish the same import, run the command again with --import-id ${importId}.\n`,
            );
          }
          throw error;
        }
        for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += batch[key];
        // Report positions in the caller's file, not in the batch.
        reported.push(...batch.rows.map((row) => ({ ...row, index: row.index + start })));
      }
      printJson({ import_id: importId, ...total, rows: reported }, outputOptions(leaf));
      if (total.failed > 0) process.exitCode = 1;
    });

  leaf(
    command,
    "RUN",
    "suggest <kn-id> <term>",
    "Let a model propose a definition and spellings of one term; saves nothing",
    draftFlags,
    (kn, o, knId, term) =>
      kn
        .drafting(knId)
        .businessKnowledge({ ...draftRequest("suggest_term", o), terms: [{ term }] }),
  );
  leaf(
    command,
    "RUN",
    "extract <kn-id>",
    "Let a model find terms in a text; saves nothing",
    [...textFlags, ...draftFlags],
    (kn, o, knId) => kn.drafting(knId).businessKnowledge(draftFromText("extract_terms", o)),
  );
  leaf(
    command,
    "RUN",
    "define <kn-id> <terms>",
    "Let a model write definitions of up to 50 terms (comma-joined); saves nothing",
    draftFlags,
    (kn, o, knId, terms) =>
      kn.drafting(knId).businessKnowledge({
        ...draftRequest("define_terms", o),
        terms: (csv(terms) ?? []).map((term) => ({ term })),
      }),
  );

  groupChildren(command, {
    READ: ["list", "lookup", "changes"],
    WRITE: ["create", "update", "delete", "confirm", "disable", "enable", "import"],
  });
  guide(
    command,
    `EDITION
  The glossary needs the Professional edition or above.

  HOW TERMS REACH AGENTS
  Agents receive the active terms that match a question. A term belongs to the
  network, not to a version: a change takes effect when it is saved, without a
  publish. Candidates wait for confirm.

  FROM A DOCUMENT TO TERMS
  extract, suggest and define let a model propose terms, spellings and definitions.
  They save nothing: check the proposal, then create or import it. They need a chat
  model on the platform and a user account, not an app key.

  IMPORT
  Each entry of the array is
  {"term": "...", "definition": "...", "category": "...", "source": "...",
   "spellings": [{"text": "PO", "kind": "abbreviation"}]}
  with kind english, abbreviation or alias. Only term is required. The answer
  lists the rows skipped or failed by their position in the array. Running an
  import again is safe: a term that exists is skipped, or merged on request.`,
  );
  return command;
}
