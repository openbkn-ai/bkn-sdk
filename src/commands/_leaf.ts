// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/** Building blocks of the `bkn` commands: flags several of them take, and a command as one call. */
import type { Command } from "commander";
import type { BknClient } from "../client.js";
import { group } from "../help/grouped-help.js";
import { InputError } from "../utils/errors.js";
import { printJson } from "../utils/output.js";
import { clientFrom, nonNegativeInt, oneOf, outputOptions, positiveInt } from "./_shared.js";

/** The version a read looks at, from the flags of `readFlags`. */
export const reads = (options: Options) => ({
  branch: options.branch as string | undefined,
  knVersion: options.knVersion as "running" | "draft" | number | undefined,
  draftRevision: options.draftRevision as bigint | undefined,
});

export type Flag = (command: Command) => Command;

export const flag =
  (spec: string, description: string, parse?: (value: string) => unknown): Flag =>
  (command) =>
    parse ? command.option(spec, description, parse) : command.option(spec, description);

export const required =
  (spec: string, description: string, parse?: (value: string) => unknown): Flag =>
  (command) =>
    parse
      ? command.requiredOption(spec, description, parse)
      : command.requiredOption(spec, description);

/** A flag whose values are the words given, checked and named in the help. */
export const choice = (name: string, values: readonly string[], meaning?: string): Flag =>
  flag(`${name} <value>`, [meaning, values.join(" | ")].filter(Boolean).join(": "), (value) =>
    oneOf(name, values)(value),
  );

export const integer = (name: string, description: string, max?: number): Flag =>
  flag(`${name} <n>`, description, positiveInt(name, max));

export const boolean =
  (name: string) =>
  (value: string): boolean =>
    oneOf(name, ["true", "false"])(value) === "true";

/** Revisions pass 2^53, so they are read as big integers. */
export const revision =
  (name: string) =>
  (value: string): bigint => {
    if (!/^\d+$/.test(value)) {
      throw new InputError(`${name} must be a non-negative integer (got '${value}')`);
    }
    return BigInt(value);
  };

export const branch: Flag = flag("--branch <b>", "branch (default: main)");

/** What a read looks at: a branch, or a version of a versioned network. */
export const readFlags: Flag[] = [
  branch,
  flag(
    "--kn-version <version>",
    "running, draft, or a published version number; not with --branch (published versions: Professional)",
    (value) =>
      value === "running" || value === "draft" ? value : positiveInt("--kn-version")(value),
  ),
  flag(
    "--draft-revision <n>",
    "with --kn-version draft, the draft revision to expect (Professional)",
    revision("--draft-revision"),
  ),
];

const ifMatch = flag(
  "--if-match <revision>",
  "the definition's revision as read; an update with --branch draft needs it (Professional)",
);
export const expectedDraft = flag(
  "--expected-draft-revision <n>",
  "the draft's revision; an import or a delete of several with --branch draft needs it (Professional)",
  revision("--expected-draft-revision"),
);

export const updateFlags: Flag[] = [branch, ifMatch];
export const deleteFlags: Flag[] = [branch, ifMatch, expectedDraft];

const strict = flag("--no-strict-mode", "skip dependency validation (strict_mode=false)");
export const strictFlags: Flag[] = [strict];
export const IMPORT_MODES = ["normal", "overwrite", "ignore"] as const;
export const importMode = flag(
  "--import-mode <mode>",
  "existing ids/names: normal (default, error) | overwrite | ignore",
  oneOf("--import-mode", IMPORT_MODES),
);
/** What a create, an import and their validation take. */
export const importFlags: Flag[] = [
  strict,
  importMode,
  flag(
    "--confirm-clear-declarations",
    "with overwrite, let a definition without aliases, lifecycle or property declarations clear the stored ones",
  ),
];

/** The SDK write options from parsed flags; unset flags stay unset so nothing extra is sent. */
export function writeModes(options: Options) {
  return {
    branch: options.branch as string | undefined,
    // `--no-strict-mode` makes commander default it to true, which is not the caller's word.
    strictMode: options.strictMode === false ? false : undefined,
    importMode: options.importMode as (typeof IMPORT_MODES)[number] | undefined,
    confirmClearDeclarations: options.confirmClearDeclarations as boolean | undefined,
    ifMatch: options.ifMatch as string | undefined,
    expectedDraftRevision: options.expectedDraftRevision as bigint | undefined,
  };
}

/** 1–1000 per page, or -1 for every row. */
export function limitOrAll(value: string): number {
  if (value === "-1") return -1;
  const n = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!(n >= 1 && n <= 1000)) {
    throw new InputError(
      `--limit must be an integer from 1 to 1000, or -1 for all (got '${value}')`,
    );
  }
  return n;
}

const DIRECTIONS = ["asc", "desc"] as const;
const direction: Flag = flag("--direction <dir>", "asc | desc", oneOf("--direction", DIRECTIONS));
export const sorted = (fields: readonly string[]): Flag[] => [
  flag("--sort <field>", fields.join(" | "), oneOf("--sort", fields)),
  direction,
];

/** For the lists that answer everything unless told otherwise. */
export const allUnlessLimited: Flag[] = [
  flag("--offset <n>", "skip this many", nonNegativeInt("--offset")),
  flag("--limit <n>", "page size, 1–1000 (default: -1, all)", limitOrAll),
];

/** What the lists of definitions share. */
export const listFlags: Flag[] = [
  ...readFlags,
  flag("--name-pattern <s>", "fuzzy name filter"),
  flag("--tag <s>", "exact tag filter"),
  ...sorted(["update_time", "name"]),
  ...allUnlessLimited,
];

export const pageFlags = (max?: number, fallback?: string): Flag[] => [
  flag("--offset <n>", "skip this many", nonNegativeInt("--offset")),
  integer("--limit", `page size${max ? `, 1–${max}` : ""}${fallback ? ` (${fallback})` : ""}`, max),
];

export const bodyFlags = (what: string): Flag[] => [
  flag("--body <json>", what),
  flag("--body-file <path>", "read the JSON body from a file"),
];

type Kn = BknClient["kn"];
// Commander's parsed options carry no type; each flag's parser has checked its value.
// biome-ignore lint/suspicious/noExplicitAny: see above
export type Options = Record<string, any>;

/**
 * Add one command that makes one call and prints the answer. `run` gets the options as
 * commander names them, which is how the SDK names them, then the arguments in the order of `usage`.
 */
export function leaf(
  parent: Command,
  section: "READ" | "RUN" | "WRITE",
  usage: string,
  description: string,
  flags: Flag[],
  run: (kn: Kn, options: Options, ...args: [string, string, string]) => unknown,
): Command {
  const command = parent.command(usage).description(description);
  for (const add of flags) add(command);
  command.action(async (...passed: unknown[]) => {
    const self = passed.pop() as Command;
    const options = passed.pop() as Options;
    const args = passed as [string, string, string];
    printJson(await run(clientFrom(self).kn, options, ...args), outputOptions(self));
  });
  return group(command, section);
}

/** Print a check's answer, and exit 1 when it says no. */
export async function verdict<T extends { valid?: boolean }>(answer: Promise<T>): Promise<T> {
  const result = await answer;
  if (result?.valid === false) process.exitCode = 1;
  return result;
}
