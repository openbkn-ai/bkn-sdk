// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * What `import_mode=replace` takes away: the definitions, group members and
 * capability bindings of the platform's package that a local one leaves out.
 * Both sides are read as BKN directories, so they are compared in one format.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import yaml from "js-yaml";
import {
  CAPABILITY_LISTS,
  bknFiles,
  declaresSpec3,
  field,
  markdownSection,
  markdownTable,
  parseFrontmatter,
} from "./bkn-validate.js";

const KINDS = {
  object_types: "object type",
  relation_types: "relation type",
  action_types: "action type",
  concept_groups: "concept group",
  risk_types: "risk type",
  value_types: "value type",
} as const;
type KindDirectory = keyof typeof KINDS;

export interface ReplacedDefinition {
  kind: (typeof KINDS)[KindDirectory];
  id: string;
  name?: string;
}

export interface ReplaceChanges {
  /** Definitions on the platform that the package leaves out; replace deletes them. */
  deleted: ReplacedDefinition[];
  /** Groups kept with other members. Members that are deleted themselves are not repeated here. */
  groups: Array<{ id: string; removed: string[]; added: string[] }>;
  /** Capability bindings the package does not declare; replace drops them. */
  capabilities: Array<{ type: string; name: string }>;
}

interface PackageContent {
  definitions: ReplacedDefinition[];
  members: Map<string, Set<string>>;
  capabilities: Array<{ type: string; name: string; keys: string[] }>;
}

/** The ways an entry can name its capability; two entries sharing one name the same. */
function capabilityKeys(type: string, entry: Record<string, unknown>): string[] {
  const pairs: string[][] =
    type === "function"
      ? [
          ["box_id", "tool_id"],
          ["box_name", "tool_name"],
        ]
      : type === "mcp_tool"
        ? [
            ["mcp_id", "tool_name"],
            ["mcp_name", "tool_name"],
          ]
        : [["id"], ["name"]];
  return pairs
    .filter((names) => names.every((name) => field(entry, name)))
    .map((names) => JSON.stringify([type, ...names.flatMap((name) => [name, field(entry, name)])]));
}

function readCapabilities(networkText: string): PackageContent["capabilities"] {
  const end = networkText.indexOf("\n---", 3);
  if (!networkText.startsWith("---") || end === -1) return [];
  let section: unknown;
  try {
    section = (yaml.load(networkText.slice(3, end)) as Record<string, unknown> | null)
      ?.capabilities;
  } catch {
    return [];
  }
  if (!section || typeof section !== "object") return [];
  return Object.entries(CAPABILITY_LISTS).flatMap(([list, type]) => {
    const entries = (section as Record<string, unknown>)[list];
    if (!Array.isArray(entries)) return [];
    return entries
      .filter((entry) => entry && typeof entry === "object")
      .map((entry: Record<string, unknown>) => ({
        type,
        name:
          ["tool_name", "name", "tool_id", "id"].map((key) => field(entry, key)).find(Boolean) ??
          "",
        keys: capabilityKeys(type, entry),
      }));
  });
}

function readPackage(dir: string): PackageContent {
  const networkPath = join(dir, "network.bkn");
  const networkText = existsSync(networkPath) ? readFileSync(networkPath, "utf8") : "";
  const definitions: ReplacedDefinition[] = [];
  const members = new Map<string, Set<string>>();
  for (const directory of Object.keys(KINDS) as KindDirectory[]) {
    // The platform reads value_types/ only in a 3.0 package.
    if (directory === "value_types" && !declaresSpec3(networkText)) continue;
    for (const file of bknFiles(join(dir, directory))) {
      const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
      const { id, name } = parseFrontmatter(text) ?? {};
      if (!id) continue;
      definitions.push({ kind: KINDS[directory], id, ...(name ? { name } : {}) });
      if (directory === "concept_groups") {
        const rows = markdownTable(markdownSection(text, "Object Types") ?? "");
        members.set(id, new Set(rows.map((row) => row.ID ?? "").filter(Boolean)));
      }
    }
  }
  return { definitions, members, capabilities: readCapabilities(networkText) };
}

/** Compare the platform's package with the one about to replace it. */
export function replaceChanges(
  platformDir: string,
  packageDir: string,
  opts: { bindingPolicy?: "preserve" | "detach" } = {},
): ReplaceChanges {
  const before = readPackage(platformDir);
  const after = readPackage(packageDir);
  const key = (item: ReplacedDefinition) => `${item.kind} ${item.id}`;
  const kept = new Set(after.definitions.map(key));
  const deleted = before.definitions.filter((item) => !kept.has(key(item)));
  const deletedObjects = new Set(
    deleted.filter((item) => item.kind === "object type").map((item) => item.id),
  );
  const groups: ReplaceChanges["groups"] = [];
  for (const [id, was] of before.members) {
    const now = after.members.get(id);
    if (!now) continue;
    const removed = [...was].filter((member) => !now.has(member) && !deletedObjects.has(member));
    const added = [...now].filter((member) => !was.has(member));
    if (removed.length + added.length > 0) groups.push({ id, removed, added });
  }
  // A detached import mounts none of the capabilities it declares.
  const declared = new Set(
    opts.bindingPolicy === "detach" ? [] : after.capabilities.flatMap((item) => item.keys),
  );
  const capabilities = before.capabilities
    .filter((item) => !item.keys.some((name) => declared.has(name)))
    .map(({ type, name }) => ({ type, name }));
  return { deleted, groups, capabilities };
}

/** True when the replace takes something away, not only adds or updates. */
export function replaceRemoves(changes: ReplaceChanges): boolean {
  return (
    changes.deleted.length + changes.capabilities.length > 0 ||
    changes.groups.some((group) => group.removed.length > 0)
  );
}

/** One line per change, for a person to read before agreeing to it. */
export function describeReplace(changes: ReplaceChanges): string[] {
  return [
    ...changes.deleted.map(
      ({ kind, id, name }) => `delete ${kind} '${id}'${name && name !== id ? ` (${name})` : ""}`,
    ),
    ...changes.groups.flatMap(({ id, removed, added }) => [
      ...(removed.length ? [`concept group '${id}' loses: ${removed.join(", ")}`] : []),
      ...(added.length ? [`concept group '${id}' gains: ${added.join(", ")}`] : []),
    ]),
    ...changes.capabilities.map(({ type, name }) => `unbind ${type} '${name}'`),
  ];
}
