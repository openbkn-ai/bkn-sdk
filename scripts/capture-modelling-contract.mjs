// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Freeze the platform's documented knowledge-network modelling API: concept model, dynamic
 * model, business rules and terms. test/unit/modelling-contract.test.ts holds the SDK and the
 * CLI to this snapshot, so an operation the platform documents cannot stay unnoticed here.
 *
 *   node scripts/capture-modelling-contract.mjs <bkn-foundry checkout> <openbkn-ee checkout>
 *   node scripts/capture-modelling-contract.mjs <…> <…> --check   # fail when it is out of date
 *
 * CI cannot read the private documents, so the snapshot names the package version it was taken
 * for, and the same test refuses any other version: every release starts with a new snapshot.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";

const OUTPUT = new URL("../test/contracts/modelling-api.json", import.meta.url);
const METHODS = ["get", "post", "put", "patch", "delete"];
// Directories are read whole, so a new contract file is picked up without a change here.
const SOURCES = [
  { repo: "bkn-foundry", dir: "docs/api/bkn" },
  { repo: "bkn-foundry", dir: "docs/api/ontology-query" },
  { repo: "openbkn-ee", dir: "docs/api/dynamic-model" },
  { repo: "openbkn-ee", dir: "docs/api/dynamic-model/schemas" },
  // Of the agent only the executions that draft a definition belong to modelling. This repository
  // is public, so other routes of these private documents are named on the screen, not stored.
  {
    repo: "openbkn-ee",
    dir: "docs/api/bkn-agent",
    only: /\/v1\/(business-knowledge|metric-design|handling-inputs)\/executions\b/,
  },
];

const args = process.argv.slice(2);
const check = args.includes("--check");
const [foundry, ee] = args.filter((arg) => arg !== "--check");
if (!foundry || !ee) {
  console.error(
    "Usage: node scripts/capture-modelling-contract.mjs <bkn-foundry checkout> <openbkn-ee checkout> [--check]",
  );
  process.exit(2);
}
const roots = { "bkn-foundry": resolve(foundry), "openbkn-ee": resolve(ee) };

const files = new Map();
const readYaml = (file) => {
  if (!files.has(file)) files.set(file, load(readFileSync(file, "utf8")));
  return files.get(file);
};

/** Follow a `$ref`, in the same file or another; answers the node and the file that holds it. */
function follow(node, file) {
  let current = { node, file };
  while (current.node?.$ref) {
    const [target, pointer = ""] = current.node.$ref.split("#");
    const holder = target ? join(dirname(current.file), target) : current.file;
    const next = pointer
      .split("/")
      .filter(Boolean)
      .reduce(
        (value, key) => value?.[key.replaceAll("~1", "/").replaceAll("~0", "~")],
        readYaml(holder),
      );
    current = { node: next, file: holder };
  }
  return current;
}

function serverPrefix(spec) {
  const url = spec.servers?.[0]?.url ?? "";
  return url.replace(/^https?:\/\/[^/]+/, "").replace(/\/$/, "");
}

/**
 * One route can hold two operations: with `X-HTTP-Method-Override: GET` a create becomes a
 * search. The document shows it only as an allowed value of the header, so it is counted here.
 */
function searches(item, operation) {
  const override = [...(item.node.parameters ?? []), ...(operation.parameters ?? [])]
    .map((parameter) => follow(parameter, item.file).node)
    .find((parameter) => parameter.name?.toLowerCase() === "x-http-method-override");
  const values = override?.schema?.enum ?? [];
  return values.includes("GET") && values.includes("POST");
}

const operations = new Map();
const left = new Set();
for (const { repo, dir, only } of SOURCES) {
  const folder = join(roots[repo], dir);
  if (!existsSync(folder)) throw new Error(`${repo} has no ${dir}`);
  for (const name of readdirSync(folder).sort()) {
    if (!/\.ya?ml$/.test(name)) continue;
    const file = join(folder, name);
    const spec = readYaml(file);
    for (const [path, rawItem] of Object.entries(spec?.paths ?? {})) {
      const item = follow(rawItem, file);
      const route = (path.startsWith("/api/") ? path : serverPrefix(spec) + path).replace(
        /\{[^}]+\}/g,
        "{}",
      );
      // `/in/` routes are for calls between services; the gateway does not expose them.
      if (route.includes("/in/")) continue;
      if (only && !only.test(route)) {
        left.add(route);
        continue;
      }
      for (const method of METHODS) {
        const operation = item.node?.[method];
        if (!operation) continue;
        const parameters = [...(item.node.parameters ?? []), ...(operation.parameters ?? [])]
          .map((parameter) => follow(parameter, item.file).node)
          .filter((parameter) => parameter.in === "query" || parameter.in === "header")
          .map((parameter) =>
            parameter.in === "header"
              ? `header:${parameter.name.toLowerCase()}`
              : `query:${parameter.name}`,
          );
        const key = `${method.toUpperCase()} ${route}`;
        for (const operationKey of [key, ...(searches(item, operation) ? [`${key} [GET]`] : [])]) {
          const known = operations.get(operationKey);
          operations.set(operationKey, {
            source: known?.source ?? repo,
            parameters: [...new Set([...(known?.parameters ?? []), ...parameters])].sort(),
          });
        }
      }
    }
  }
}

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const snapshot = `${JSON.stringify(
  {
    takenFor: version,
    operations: Object.fromEntries(
      [...operations].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  },
  null,
  2,
)}\n`;
if (check) {
  const current = existsSync(OUTPUT) ? JSON.parse(readFileSync(OUTPUT, "utf8")) : {};
  if (`${JSON.stringify(current, null, 2)}\n` !== snapshot) {
    console.error(
      "The modelling API changed. Run this script without --check, then cover the difference in test/unit/modelling-contract.test.ts.",
    );
    process.exit(1);
  }
  console.log(`The snapshot matches: ${operations.size} modelling operations.`);
} else {
  writeFileSync(OUTPUT, snapshot);
  execFileSync("npx", ["biome", "format", "--write", fileURLToPath(OUTPUT)], { stdio: "ignore" });
  console.log(`Wrote ${operations.size} modelling operations.`);
}
if (left.size) {
  console.log(
    `Left out. Add one to SOURCES if it drafts a definition:\n  ${[...left].join("\n  ")}`,
  );
}
