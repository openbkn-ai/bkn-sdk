// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Structural validation of a local BKN directory. This is a slim, dependency-free
 * check (the full network model is not vendored): it parses the
 * frontmatter of every `.bkn` file and the identity of each Object Metric V1
 * archive record, and verifies the network is internally
 * consistent enough to push — required files, well-formed frontmatter, object-type
 * name limits, unique ids, and relation endpoints that reference real object types.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import yaml from "js-yaml";
import type { DataPropertyMaskRule } from "../types.js";

// validateObjectName parity: BKN resource names are capped at 128 Unicode codepoints.
export const BKN_RESOURCE_NAME_MAX_LENGTH = 128;

/**
 * A declared capability that push is certain to leave unbound, on whatever platform receives
 * it. Same shape and reason codes as the `capabilities.skipped` entries push answers with.
 */
export interface CapabilitySkipPreview {
  capability_type: "skill" | "function" | "mcp_tool" | "knowledge_base";
  name?: string;
  reason: "not_found";
  detail: string;
}

export interface CapabilityCheck {
  /** Entries declared across skills, functions, mcp_tools and knowledge_bases. */
  declared: number;
  /** Set when the section cannot be decoded: push then drops all of it, silently. */
  malformed?: string;
  skipped: CapabilitySkipPreview[];
}

export interface ValidationResult {
  valid: boolean;
  dir: string;
  /** `network.bkn` frontmatter id, or an empty string when none can be read. */
  networkId: string;
  counts: {
    objectTypes: number;
    relationTypes: number;
    conceptGroups: number;
    /** BKN spec 3.0 `value_types/` definitions; a 2.x package has none. */
    valueTypes: number;
  };
  /** network.bkn's `capabilities:` section: how many entries it declares, and which cannot bind. */
  capabilities: CapabilityCheck;
  errors: string[];
  warnings: string[];
}

export interface Frontmatter {
  type?: string;
  id?: string;
  name?: string;
}

interface DataPropertyRow {
  Name?: string;
  Type?: string;
  "Mask Rule"?: string;
}

const STRING_MASK_TYPES = new Set(["string", "text", "keyword"]);
const NUMBER_MASK_TYPES = new Set(["integer", "unsigned integer", "float", "decimal"]);
const DATE_MASK_GRANULARITIES: Readonly<Record<string, ReadonlySet<string>>> = {
  date: new Set(["year", "month"]),
  time: new Set(["hour"]),
  datetime: new Set(["year", "month", "day", "hour"]),
  timestamp: new Set(["year", "month", "day", "hour"]),
};
const PRINTABLE_CODE_POINT = /^[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}]$/u;

/** Parse a leading `--- ... ---` YAML-ish frontmatter block (flat scalars only). */
export function parseFrontmatter(text: string): Frontmatter | null {
  if (!text.startsWith("---")) return null;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return null;
  const block = text.slice(3, end);
  const fm: Frontmatter = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*(type|id|name)\s*:\s*(.+?)\s*$/);
    if (m?.[1]) fm[m[1] as keyof Frontmatter] = m[2]?.replace(/^["']|["']$/g, "");
  }
  return fm;
}

export function bknFiles(dir: string): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".bkn"))
    .map((f) => join(dir, f));
}

function validateResourceName(
  name: string | undefined,
  rel: string,
  resourceType: string,
): string[] {
  if (!name || [...name].length <= BKN_RESOURCE_NAME_MAX_LENGTH) return [];
  return [
    `${rel}: ${resourceType} name exceeds ${BKN_RESOURCE_NAME_MAX_LENGTH} codepoints ('${name}').`,
  ];
}

const STRUCTURED_TABLE_SECTIONS = {
  object_types: new Set(["Data Source", "Data Properties", "Logic Properties"]),
  relation_types: new Set([
    "Endpoint",
    "Mapping Rules",
    "Backing Resource",
    "Source Mapping",
    "Target Mapping",
    // Spec 3.0: an indirect relation's properties, same table as an object type's.
    "Data Properties",
  ]),
  action_types: new Set([
    "Bound Object",
    "Affect Object",
    "Action Source",
    "Tool Configuration",
    "Parameter Binding",
    "Schedule",
  ]),
  concept_groups: new Set(["Object Types"]),
  metrics: new Set(["Metric attributes", "Scope", "Time Dimension", "Analysis Dimensions"]),
  // Risk types have only frontmatter and prose; the backend parses no tables.
  risk_types: new Set<string>(),
} as const;
type BknTableKind = keyof typeof STRUCTURED_TABLE_SECTIONS;
const LOGIC_PROPERTY_TABLE_LABELS = new Set([
  "Meta",
  "Source",
  "Parameters",
  "Analysis Dimensions",
]);
const TABLE_DIVIDER = /^\|?[\s:*-]+(?:\|[\s:*-]+)*\|?$/;

/** Match the backend's first pipe-prefixed table in a structured section. */
function validateTableSection(
  lines: string[],
  rel: string,
  start: number,
  end: number,
  nested = false,
  metricBindingColumn?: "Type" | "Source Type",
): string[] {
  const errors: string[] = [];
  const cells = (line: string): string[] =>
    line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");

  const first = lines.findIndex(
    (line, index) => index >= start && index < end && line.trim().startsWith("|"),
  );
  // An unprefixed header before the first backend-visible row is invisible to parseTable.
  for (let i = start; i + 1 < (first < 0 ? end : first); i++) {
    const header = lines[i]?.trim() ?? "";
    const divider = lines[i + 1]?.trim() ?? "";
    if (
      header.includes("|") &&
      !header.startsWith("|") &&
      divider.includes("|") &&
      TABLE_DIVIDER.test(divider)
    ) {
      errors.push(`${rel}:${i + 1}: table header must start with '|'; the BKN parser skips it.`);
      return errors;
    }
  }

  if (first < 0) return errors;
  let blockEnd = first;
  while (blockEnd < end && lines[blockEnd]?.trim().startsWith("|")) blockEnd++;
  const next = lines[blockEnd]?.trim() ?? "";
  const separator = lines[first + 1]?.trim() ?? "";
  if (blockEnd === first + 1) {
    if (next.includes("|") && TABLE_DIVIDER.test(next)) {
      errors.push(
        `${rel}:${first + 2}: table separator must start with '|'; the BKN parser stops before its rows.`,
      );
    } else if (next.includes("|")) {
      errors.push(`${rel}:${first + 2}: table row must start with '|'; the BKN parser skips it.`);
    } else {
      errors.push(
        `${rel}:${first + 1}: first table block has only one line; the BKN parser ignores it.`,
      );
    }
    return errors;
  }

  const header = cells(lines[first] ?? "").map((cell) => cell.trim());
  const expected = header.length;
  const metricColumn = metricBindingColumn ? header.indexOf(metricBindingColumn) : -1;
  const dataStart = TABLE_DIVIDER.test(separator) ? first + 2 : first + 1;
  for (let row = dataStart; row < blockEnd; row++) {
    const line = lines[row] ?? "";
    const values = cells(line);
    if (line.includes("\\|")) {
      errors.push(
        `${rel}:${row + 1}: escaped pipe '\\|' is still a column separator to the BKN parser; replace the pipe in this cell.`,
      );
    } else if (values.length !== expected) {
      errors.push(
        `${rel}:${row + 1}: table row has ${values.length} columns; expected ${expected}. Check for a pipe or newline inside a cell.`,
      );
    } else if (values[metricColumn]?.trim().toLowerCase() === "metric") {
      errors.push(
        `${rel}:${row + 1}: metric logic properties are unsupported. Use cypher for a per-object value or 'openbkn bkn object-metric create' for an Object Metric V1 draft.`,
      );
    }
  }
  if (!nested && next && blockEnd === dataStart && !/^#{1,6}\s/.test(next)) {
    errors.push(`${rel}:${blockEnd + 1}: table row must start with '|'; the BKN parser skips it.`);
  }
  if (!nested) {
    const resumed = lines.findIndex(
      (line, index) => index > blockEnd && index < end && line.trim().startsWith("|"),
    );
    if (resumed >= 0) {
      errors.push(
        `${rel}:${resumed + 1}: pipe row resumes after a table break; the BKN parser ignores rows after the first block. Keep table rows contiguous.`,
      );
    }
  }
  return errors;
}

/**
 * The backend only parses tables in named `###` sections after the entity's `##`
 * heading. Unknown sections and risk-type tables are retained as description.
 */
function validateMarkdownTables(text: string, rel: string, kind: BknTableKind): string[] {
  const lines = text.split(/\r?\n/);
  const errors: string[] = [];
  const bodyStart = lines.findIndex((line) => /^##\s+/.test(line));
  if (bodyStart < 0) return errors;

  const validateSection = (name: string, start: number, end: number) => {
    if (!STRUCTURED_TABLE_SECTIONS[kind].has(name)) return;
    if (kind !== "object_types" || name !== "Logic Properties") {
      errors.push(...validateTableSection(lines, rel, start, end));
      return;
    }

    // Logic Properties use either one flat table or `#### property` subsections.
    const nested = lines.findIndex(
      (line, index) => index >= start && index < end && /^####\s+/.test(line),
    );
    if (nested < 0) {
      errors.push(...validateTableSection(lines, rel, start, end, false, "Type"));
      return;
    }
    const flatTable = lines.findIndex(
      (line, index) => index >= start && index < nested && line.trim().startsWith("|"),
    );
    if (flatTable >= 0) {
      errors.push(
        `${rel}:${flatTable + 1}: flat Logic Properties table appears before a '####' subsection; the BKN parser ignores flat rows when subsections exist.`,
      );
    }
    let label = "";
    let labelStart = nested + 1;
    for (let i = nested + 1; i <= end; i++) {
      const nextLabel = i < end ? /^\*\*(.+?)\*\*$/.exec(lines[i]?.trim() ?? "") : null;
      if (i < end && !nextLabel && !/^####\s+/.test(lines[i] ?? "")) continue;
      if (LOGIC_PROPERTY_TABLE_LABELS.has(label)) {
        const metricBindingColumn =
          label === "Meta" ? "Type" : label === "Source" ? "Source Type" : undefined;
        errors.push(...validateTableSection(lines, rel, labelStart, i, true, metricBindingColumn));
        let lastPipe = -1;
        for (let row = labelStart; row < i; row++) {
          if (!lines[row]?.trim().startsWith("|")) continue;
          if (lastPipe >= 0 && row > lastPipe + 1) {
            errors.push(
              `${rel}:${row + 1}: pipe row resumes after text in Logic Properties '${label}'; the BKN parser merges it with the previous table.`,
            );
            break;
          }
          lastPipe = row;
        }
      }
      label = nextLabel?.[1] ?? "";
      labelStart = i + 1;
    }
  };

  let name = "";
  let sectionStart = bodyStart + 1;
  for (let i = bodyStart + 1; i <= lines.length; i++) {
    const heading = i < lines.length ? /^###\s+(.+)$/.exec(lines[i] ?? "") : null;
    if (i < lines.length && !heading) continue;
    if (name) validateSection(name, sectionStart, i);
    name = heading?.[1]?.trim() ?? "";
    sectionStart = i + 1;
  }
  return errors;
}

export function markdownSection(text: string, heading: string): string | undefined {
  const pattern = new RegExp(`^###\\s+${heading}\\s*$`, "m");
  const match = pattern.exec(text);
  if (!match) return undefined;
  const after = text.slice(match.index + match[0].length);
  const next = /^###\s+/m.exec(after);
  return next ? after.slice(0, next.index) : after;
}

export function markdownTable(section: string): Array<Record<string, string>> {
  const lines = section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|"));
  if (lines.length < 2) return [];

  const split = (line: string): string[] =>
    line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  const headers = split(lines[0] ?? "");
  const divider = /^:?-+:?$/;
  const dataStart = split(lines[1] ?? "").every((cell) => divider.test(cell)) ? 2 : 1;

  return lines.slice(dataStart).map((line) => {
    const cells = split(line);
    return Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ""]));
  });
}

/** The first key not in `allowed`, as an error; nothing else is let through. */
function strictKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string | undefined {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(value).find((key) => !allowedSet.has(key));
  return unknown ? `unknown field '${unknown}'` : undefined;
}

/** A masking rule's keys: `kind`, which names the rule, and the ones that rule takes. */
function expectKeys(rule: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return strictKeys(rule, ["kind", ...allowed]);
}

function replacementError(value: unknown): string | undefined {
  if (typeof value !== "string") return "replacement must be a string";
  const codePoints = [...value];
  if (codePoints.length < 1 || codePoints.length > 8) {
    return "replacement must contain 1 to 8 Unicode code points";
  }
  if (!codePoints.every((codePoint) => PRINTABLE_CODE_POINT.test(codePoint))) {
    return "replacement must contain only printable Unicode code points";
  }
  return undefined;
}

function boundedIntegerError(name: string, value: unknown): string | undefined {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 64) {
    return `${name} must be an integer between 0 and 64`;
  }
  return undefined;
}

function incompatible(kind: string, propertyType: string): string {
  return `mask rule kind '${kind}' does not support property type '${propertyType}'`;
}

function validateMaskRule(propertyType: string, value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "Mask Rule must be a JSON object";
  }
  const rule = value as Record<string, unknown>;
  const kind = rule.kind;
  if (typeof kind !== "string") return "kind is required and must be a string";

  let error: string | undefined;
  switch (kind) {
    case "fixed":
      if (!STRING_MASK_TYPES.has(propertyType)) return incompatible(kind, propertyType);
      return expectKeys(rule, ["replacement"]) ?? replacementError(rule.replacement);
    case "partial":
      if (!STRING_MASK_TYPES.has(propertyType)) return incompatible(kind, propertyType);
      error = expectKeys(rule, ["keep_start", "keep_end", "replacement"]);
      if (error) return error;
      return (
        boundedIntegerError("keep_start", rule.keep_start) ??
        boundedIntegerError("keep_end", rule.keep_end) ??
        replacementError(rule.replacement)
      );
    case "email":
      if (!STRING_MASK_TYPES.has(propertyType)) return incompatible(kind, propertyType);
      error = expectKeys(rule, ["local_keep_start", "preserve_domain", "replacement"]);
      if (error) return error;
      if (typeof rule.preserve_domain !== "boolean") {
        return "preserve_domain is required and must be a boolean";
      }
      return (
        boundedIntegerError("local_keep_start", rule.local_keep_start) ??
        replacementError(rule.replacement)
      );
    case "round":
      if (!NUMBER_MASK_TYPES.has(propertyType)) return incompatible(kind, propertyType);
      error = expectKeys(rule, ["step"]);
      if (error) return error;
      if (typeof rule.step !== "number" || !Number.isFinite(rule.step) || rule.step <= 0) {
        return "step must be a finite number greater than 0";
      }
      return undefined;
    case "date_granularity": {
      const granularities = DATE_MASK_GRANULARITIES[propertyType];
      if (!granularities) return incompatible(kind, propertyType);
      error = expectKeys(rule, ["granularity"]);
      if (error) return error;
      if (typeof rule.granularity !== "string" || !granularities.has(rule.granularity)) {
        return `granularity '${String(rule.granularity ?? "")}' is not coarser than property type '${propertyType}'`;
      }
      return undefined;
    }
    default:
      return `unsupported mask rule kind '${kind}'`;
  }
}

function validateDataPropertyMaskRules(text: string, rel: string): string[] {
  const section = markdownSection(text, "Data Properties");
  if (!section) return [];

  const errors: string[] = [];
  for (const row of markdownTable(section) as DataPropertyRow[]) {
    const rawRule = row["Mask Rule"]?.trim();
    if (!rawRule) continue;
    const propertyName = row.Name?.trim() || "<unnamed>";
    const propertyType = row.Type?.trim().toLowerCase() || "";
    let parsed: DataPropertyMaskRule;
    try {
      parsed = JSON.parse(rawRule) as DataPropertyMaskRule;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      errors.push(`${rel}: data property '${propertyName}' has invalid Mask Rule JSON: ${detail}`);
      continue;
    }
    const error = validateMaskRule(propertyType, parsed);
    if (error)
      errors.push(`${rel}: data property '${propertyName}' has invalid Mask Rule: ${error}.`);
  }
  return errors;
}

/** Pull (source, target) object-type ids out of a relation file's Endpoint table. */
function endpointRefs(text: string): Array<{ source: string; target: string }> {
  const refs: Array<{ source: string; target: string }> = [];
  const idx = text.indexOf("### Endpoint");
  if (idx === -1) return refs;
  // Only the Endpoint section — stop at the next heading (e.g. Mapping Rules).
  const after = text.slice(idx + "### Endpoint".length);
  const next = after.indexOf("\n###");
  const section = next === -1 ? after : after.slice(0, next);
  for (const line of section.split("\n")) {
    const cells = line
      .split("|")
      .map((c) => c.trim())
      .filter(Boolean);
    if (cells.length < 2) continue;
    const [source, target] = cells;
    if (!source || !target) continue;
    if (/^source$/i.test(source) || /^-+$/.test(source)) continue; // header / divider
    refs.push({ source, target });
  }
  return refs;
}

export const CAPABILITY_LISTS = {
  skills: "skill",
  functions: "function",
  mcp_tools: "mcp_tool",
  knowledge_bases: "knowledge_base",
} as const;

export function field(entry: Record<string, unknown>, key: string): string {
  const value = entry[key];
  return value === undefined || value === null ? "" : String(value).trim();
}

/**
 * Check network.bkn's `capabilities:` section the way bkn-backend reads it on import.
 *
 * The import never fails over this section. A section it cannot decode is dropped whole —
 * push then reports nothing bound and nothing skipped — and an entry it cannot resolve is
 * skipped. Only what holds on every platform is decided here: a malformed section or key,
 * and an entry with neither ids nor names to resolve by. Entries that carry ids alone are
 * warned about, since ids are local to the platform that exported them.
 */
function checkCapabilities(text: string, warnings: string[]): CapabilityCheck {
  const result: CapabilityCheck = { declared: 0, skipped: [] };
  if (!text.startsWith("---")) return result;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return result;
  let frontmatter: unknown;
  try {
    frontmatter = yaml.load(text.slice(3, end));
  } catch (error) {
    // The line-by-line reader above still finds type/id/name in YAML like this, so without a
    // word here validate would pass a section it never looked at.
    const reason = error instanceof Error ? error.message.split("\n")[0] : "parse failed";
    warnings.push(
      `network.bkn: frontmatter is not valid YAML (${reason}); capabilities was not checked.`,
    );
    return result;
  }
  if (!frontmatter || typeof frontmatter !== "object") return result;
  const section = (frontmatter as Record<string, unknown>).capabilities;
  if (section === undefined || section === null) return result;

  const malformed = (detail: string): CapabilityCheck => {
    warnings.push(`network.bkn: capabilities ${detail}; push ignores the whole section.`);
    return { declared: 0, malformed: detail, skipped: [] };
  };
  if (typeof section !== "object" || Array.isArray(section)) {
    return malformed("is not a mapping of skills / functions / mcp_tools / knowledge_bases");
  }
  const lists = section as Record<string, unknown>;
  for (const [key, value] of Object.entries(lists)) {
    if (!(key in CAPABILITY_LISTS)) {
      warnings.push(
        `network.bkn: capabilities.${key} is not a known list (skills, functions, mcp_tools, knowledge_bases); push ignores it.`,
      );
      continue;
    }
    if (value === null || value === undefined) continue;
    if (!Array.isArray(value)) return malformed(`.${key} is not a list`);
    if (value.some((item) => item !== null && (typeof item !== "object" || Array.isArray(item)))) {
      return malformed(`.${key} has an entry that is not a mapping`);
    }
  }

  for (const [key, type] of Object.entries(CAPABILITY_LISTS)) {
    const entries = (lists[key] as Array<Record<string, unknown> | null> | undefined) ?? [];
    for (const entry of entries) {
      if (!entry) continue;
      result.declared += 1;
      const skip = (name: string, detail: string) =>
        result.skipped.push({
          capability_type: type,
          ...(name ? { name } : {}),
          reason: "not_found",
          detail,
        });
      const idsOnly = (label: string) =>
        warnings.push(
          `network.bkn: capabilities.${key} entry '${label}' has ids but no names; it binds only on the platform it was exported from.`,
        );
      if (type === "skill" || type === "knowledge_base") {
        // Knowledge base ids are local integers, so like skill ids they bind only where exported.
        const [id, name] = [field(entry, "id"), field(entry, "name")];
        const label = type === "skill" ? "a skill" : "a knowledge base";
        if (!id && !name) skip("", `${label} needs an id or a name`);
        else if (!name) idsOnly(id);
      } else if (type === "function") {
        const [boxId, toolId] = [field(entry, "box_id"), field(entry, "tool_id")];
        const [boxName, toolName] = [field(entry, "box_name"), field(entry, "tool_name")];
        const label = toolName || toolId;
        if (!(boxId && toolId) && !(boxName && toolName)) {
          skip(label, "a function needs box_id with tool_id, or box_name with tool_name");
        } else if (!(boxName && toolName)) idsOnly(label);
      } else {
        const [mcpId, mcpName] = [field(entry, "mcp_id"), field(entry, "mcp_name")];
        const toolName = field(entry, "tool_name");
        if (!toolName) skip("", "an mcp tool needs tool_name");
        else if (!mcpId && !mcpName) skip(toolName, "an mcp tool needs mcp_id or mcp_name");
        else if (!mcpName) idsOnly(toolName);
      }
    }
  }
  for (const s of result.skipped) {
    warnings.push(
      `network.bkn: push will skip ${s.capability_type} ${s.name ? `'${s.name}'` : "(unnamed)"}: ${s.detail}.`,
    );
  }
  return result;
}

/** True when network.bkn declares `bkn_spec` 3.0 (`3`, `3.0` or `3.0.x`; YAML may read `3.0` as 3). */
export function declaresSpec3(networkText: string): boolean {
  const end = networkText.indexOf("\n---", 3);
  if (!networkText.startsWith("---") || end === -1) return false;
  try {
    const fm = yaml.load(networkText.slice(3, end)) as Record<string, unknown> | null;
    const spec = fm && typeof fm === "object" ? fm.bkn_spec : undefined;
    return spec !== undefined && spec !== null && /^3(\.0(\.\d+)?)?$/.test(String(spec).trim());
  } catch {
    return false;
  }
}

const RELATION_OPERATION_FIELDS = [
  "relation_type_id",
  "relation_operation",
  "anchor_role",
  "other_object_condition",
] as const;
// A recognition action (type event, Professional) records the events of an event class, and may
// select its objects by targets. An object operation that modifies or deletes, or a tool operation
// on an object type, may name the objects it applies to by targets too (BKN 2.1, Professional):
// a Cypher query or a function, in place of its condition.
const OPERATION_CONFIG_FIELDS = [
  "type",
  ...RELATION_OPERATION_FIELDS,
  "event_class",
  "targets",
] as const;
const EVENT_TARGET_KINDS = ["cypher", "function", "metric"] as const;
const APPLICABILITY_TARGET_KINDS = ["cypher", "function"] as const;
const TARGET_PARAMETER_FIELDS = ["value_from", "value"];
// The fields of each kind of targets, as the platform's parser knows them.
const TARGET_FIELDS: Record<string, readonly string[]> = {
  cypher: ["query", "parameters"],
  function: ["box_id", "tool_id", "parameters"],
  metric: ["metric_id", "version", "operator", "value", "subject_key"],
};
const CONDITION_FIELDS = [
  "object_type_id",
  "field",
  "operation",
  "sub_conds",
  "value_from",
  "value",
];

function conditionFieldError(value: unknown, path: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "object" || Array.isArray(value))
    return `${path} must be a condition object`;
  const condition = value as Record<string, unknown>;
  const unknown = strictKeys(condition, CONDITION_FIELDS);
  if (unknown) return `${path}: ${unknown}`;
  const children = condition.sub_conds;
  if (children === undefined || children === null) return undefined;
  if (!Array.isArray(children)) return `${path}.sub_conds must be a list`;
  for (const [index, child] of children.entries()) {
    const error = conditionFieldError(child, `${path}.sub_conds[${index}]`);
    if (error) return error;
  }
  return undefined;
}

/**
 * The targets of an action, when not its condition: exactly one of the kinds the operation takes
 * (a recognition action's cypher, function or metric; another action's cypher or function). The
 * platform checks their values; this checks their fields.
 */
function targetsError(value: unknown, allowed: readonly string[]): string | undefined {
  if (value === undefined || value === null) return undefined;
  const path = "operation_config.targets";
  if (typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
  const targets = value as Record<string, unknown>;
  const unknown = strictKeys(targets, Object.keys(TARGET_FIELDS));
  if (unknown) return `${path}: ${unknown}`;
  const kinds = Object.keys(TARGET_FIELDS).filter(
    (kind) => targets[kind] !== undefined && targets[kind] !== null,
  );
  const refused = kinds.find((kind) => !allowed.includes(kind));
  if (refused) return `${path}.${refused} is only valid for event operations`;
  if (kinds.length !== 1) {
    return `${path} holds exactly one of ${allowed.slice(0, -1).join(", ")} and ${allowed.at(-1)}`;
  }
  const kind = kinds[0] as string;
  const target = targets[kind];
  if (typeof target !== "object" || Array.isArray(target))
    return `${path}.${kind} must be an object`;
  const fields = target as Record<string, unknown>;
  const field = strictKeys(fields, TARGET_FIELDS[kind] ?? []);
  if (field) return `${path}.${kind}: ${field}`;
  const parameters = fields.parameters;
  if (parameters === undefined || parameters === null) return undefined;
  if (typeof parameters !== "object" || Array.isArray(parameters)) {
    return `${path}.${kind}.parameters must map each parameter name to its value`;
  }
  for (const [name, parameter] of Object.entries(parameters as Record<string, unknown>)) {
    if (!parameter || typeof parameter !== "object" || Array.isArray(parameter)) {
      return `${path}.${kind}.parameters.${name} must be an object`;
    }
    const error = strictKeys(parameter as Record<string, unknown>, TARGET_PARAMETER_FIELDS);
    if (error) return `${path}.${kind}.parameters.${name}: ${error}`;
  }
  return undefined;
}

/**
 * OpenBKN 0.2.2 rejects an action type without `### Operation Config` and parses that section
 * strictly. Platforms 0.2.1 and earlier do not know the section, so its absence only warns.
 */
function validateOperationConfig(
  text: string,
  rel: string,
): { errors: string[]; warnings: string[] } {
  const lines = text.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^###\s+Operation Config\s*$/.test(line));
  if (heading < 0) {
    return {
      errors: [],
      warnings: [
        `${rel}: no '### Operation Config' section; OpenBKN 0.2.2 and later reject action types without it. Leave it out only for platforms 0.2.1 and earlier.`,
      ],
    };
  }
  const fail = (detail: string) => ({ errors: [`${rel}:${heading + 1}: ${detail}`], warnings: [] });
  // The section ends at the next heading outside a code fence; YAML comments start with '#'.
  let end = lines.length;
  let fenced = false;
  for (let index = heading + 1; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (/^```/.test(line)) fenced = !fenced;
    else if (!fenced && /^#{1,3}\s/.test(line)) {
      end = index;
      break;
    }
  }
  const body = lines.slice(heading + 1, end).join("\n");
  const block = /```yaml\s*\n([\s\S]*?)```/.exec(body);
  if (!block) return fail("Operation Config requires a ```yaml block");
  let payload: unknown;
  try {
    payload = yaml.load(block[1] ?? "");
  } catch (error) {
    return fail(`Operation Config is not valid YAML (${(error as Error).message.split("\n")[0]})`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("Operation Config requires an operation_config key");
  }
  const outer = strictKeys(payload as Record<string, unknown>, ["operation_config"]);
  if (outer) return fail(`Operation Config: ${outer}`);
  const config = (payload as Record<string, unknown>).operation_config;
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return fail("Operation Config requires an operation_config object");
  }
  const fields = config as Record<string, unknown>;
  const unknown = strictKeys(fields, OPERATION_CONFIG_FIELDS);
  if (unknown) return fail(`operation_config: ${unknown}`);
  const type = fields.type;
  if (type !== "object" && type !== "relation" && type !== "tool" && type !== "event") {
    return fail("operation_config.type must be object, relation, tool or event");
  }
  const given = (key: string) =>
    fields[key] !== undefined && fields[key] !== null && fields[key] !== "";
  const relationField = RELATION_OPERATION_FIELDS.find(given);
  if (type !== "relation" && relationField) {
    return fail(`operation_config.${relationField} is only valid for relation operations`);
  }
  if (type !== "event" && given("event_class")) {
    return fail("operation_config.event_class is only valid for event operations");
  }
  if (type === "relation" && given("targets")) {
    return fail("operation_config.targets is only valid for event, object and tool operations");
  }
  if (type === "event") {
    // The platform checks the class, the bound object, the condition and the schedule.
    if (typeof fields.event_class !== "string" || fields.event_class.trim() === "") {
      return fail("an event operation requires operation_config.event_class");
    }
    const targets = targetsError(fields.targets, EVENT_TARGET_KINDS);
    return targets ? fail(targets) : { errors: [], warnings: [] };
  }
  if (type !== "relation") {
    // The platform checks that the operation modifies or deletes objects, or is a tool operation
    // whose condition names only its object type, and the parameters' values.
    const targets = targetsError(fields.targets, APPLICABILITY_TARGET_KINDS);
    return targets ? fail(targets) : { errors: [], warnings: [] };
  }
  if (typeof fields.relation_type_id !== "string" || fields.relation_type_id.trim() === "") {
    return fail("a relation operation requires operation_config.relation_type_id");
  }
  if (fields.relation_operation !== "create" && fields.relation_operation !== "delete") {
    return fail("operation_config.relation_operation must be create or delete");
  }
  const role = fields.anchor_role;
  if (
    role !== undefined &&
    role !== null &&
    role !== "" &&
    role !== "source" &&
    role !== "target"
  ) {
    return fail("operation_config.anchor_role must be source or target");
  }
  const condition = conditionFieldError(
    fields.other_object_condition,
    "operation_config.other_object_condition",
  );
  return condition ? fail(condition) : { errors: [], warnings: [] };
}

const SPEC3_SECTION = /^###\s+(Property Constraints|Relation Constraints)\s*$/m;
// An object type has Data Properties in either spec; only a relation's are 3.0 content.
const SPEC3_RELATION_SECTION =
  /^###\s+(Property Constraints|Relation Constraints|Data Properties)\s*$/m;

export function validateBknDirectory(dirPath: string): ValidationResult {
  const dir = resolve(dirPath);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return {
      valid: false,
      dir,
      networkId: "",
      counts: { objectTypes: 0, relationTypes: 0, conceptGroups: 0, valueTypes: 0 },
      capabilities: { declared: 0, skipped: [] },
      errors: [`Not a directory: ${dir}`],
      warnings: [],
    };
  }

  // network.bkn — required, must declare a knowledge_network.
  const networkPath = join(dir, "network.bkn");
  let networkId = "";
  let spec3 = false;
  let capabilities: CapabilityCheck = { declared: 0, skipped: [] };
  // 3.0 content that a package without `bkn_spec: "3.0"` would lose without an error.
  const spec3Content: string[] = [];
  if (!existsSync(networkPath)) {
    errors.push("Missing network.bkn at the BKN root.");
  } else {
    const networkText = readFileSync(networkPath, "utf8");
    const fm = parseFrontmatter(networkText);
    if (!fm) errors.push("network.bkn has no frontmatter block.");
    else {
      networkId = fm.id ?? "";
      if (fm.type !== "knowledge_network")
        errors.push(`network.bkn type must be 'knowledge_network', got '${fm.type ?? ""}'.`);
      if (!fm.id) errors.push("network.bkn is missing 'id'.");
      if (!fm.name) errors.push("network.bkn is missing 'name'.");
      errors.push(...validateResourceName(fm.name, "network.bkn", "knowledge_network"));
      capabilities = checkCapabilities(networkText, warnings);
      spec3 = declaresSpec3(networkText);
    }
  }

  // Object types.
  const otIds = new Set<string>();
  const otFiles = bknFiles(join(dir, "object_types"));
  for (const file of otFiles) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text);
    const rel = file.slice(dir.length + 1);
    errors.push(...validateMarkdownTables(text, rel, "object_types"));
    if (SPEC3_SECTION.test(text)) spec3Content.push(rel);
    if (!fm || fm.type !== "object_type") {
      errors.push(`${rel}: not a valid object_type (missing/wrong frontmatter type).`);
      continue;
    }
    if (!fm.id) errors.push(`${rel}: object_type missing 'id'.`);
    if (!fm.name) errors.push(`${rel}: object_type missing 'name'.`);
    errors.push(...validateResourceName(fm.name, rel, "object_type"));
    if (fm.id) {
      if (otIds.has(fm.id)) errors.push(`Duplicate object_type id '${fm.id}'.`);
      otIds.add(fm.id);
    }
    errors.push(...validateDataPropertyMaskRules(text, rel));
  }

  // Relation types — validate frontmatter + endpoint references.
  const rtFiles = bknFiles(join(dir, "relation_types"));
  for (const file of rtFiles) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text);
    const rel = file.slice(dir.length + 1);
    errors.push(...validateMarkdownTables(text, rel, "relation_types"));
    if (SPEC3_RELATION_SECTION.test(text)) spec3Content.push(rel);
    if (!fm || fm.type !== "relation_type") {
      errors.push(`${rel}: not a valid relation_type (missing/wrong frontmatter type).`);
      continue;
    }
    if (!fm.id) errors.push(`${rel}: relation_type missing 'id'.`);
    errors.push(...validateResourceName(fm.name, rel, "relation_type"));
    for (const { source, target } of endpointRefs(text)) {
      if (otIds.size > 0 && !otIds.has(source))
        warnings.push(`${rel}: endpoint source '${source}' is not a known object_type.`);
      if (otIds.size > 0 && !otIds.has(target))
        warnings.push(`${rel}: endpoint target '${target}' is not a known object_type.`);
    }
  }

  const cgFiles = bknFiles(join(dir, "concept_groups"));
  for (const kind of ["action_types", "concept_groups", "risk_types"] as const) {
    for (const file of kind === "concept_groups" ? cgFiles : bknFiles(join(dir, kind))) {
      const text = readFileSync(file, "utf8");
      const rel = file.slice(dir.length + 1);
      errors.push(...validateMarkdownTables(text, rel, kind));
      errors.push(...validateResourceName(parseFrontmatter(text)?.name, rel, kind.slice(0, -1)));
      if (kind === "action_types") {
        const operation = validateOperationConfig(text, rel);
        errors.push(...operation.errors);
        warnings.push(...operation.warnings);
      }
    }
  }
  const vtFiles = bknFiles(join(dir, "value_types"));
  if (vtFiles.length > 0) spec3Content.unshift("value_types/");
  for (const file of vtFiles) {
    const text = readFileSync(file, "utf8");
    const rel = file.slice(dir.length + 1);
    errors.push(...validateResourceName(parseFrontmatter(text)?.name, rel, "value_type"));
  }

  if (!spec3 && existsSync(networkPath) && spec3Content.length > 0) {
    warnings.push(
      `network.bkn has no bkn_spec "3.0", so the platform reads this package as 2.x: value_types/ is ignored and Property Constraints / Relation Constraints sections and relation Data Properties become description text (${spec3Content.join(", ")}). Add bkn_spec: "3.0" to write BKN 3.0 (platform 0.2.1 and later); to stay on BKN 2.x, remove them and write their content in descriptions.`,
    );
  }

  if (existsSync(join(dir, "metrics"))) {
    errors.push("Legacy metrics/ is unsupported; migrate to object_metrics/ before push.");
  }

  // V1 metrics are complete JSON records, not the retired metrics/*.bkn files.
  const metricDir = join(dir, "object_metrics");
  const metricVersions = new Set<string>();
  if (existsSync(metricDir) && statSync(metricDir).isDirectory()) {
    for (const entry of readdirSync(metricDir)) {
      const file = join(metricDir, entry);
      const rel = file.slice(dir.length + 1);
      if (!statSync(file).isFile() || !entry.endsWith(".json")) {
        errors.push(`${rel}: Object Metric V1 archives must be flat JSON files.`);
        continue;
      }
      let record: unknown;
      try {
        record = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        errors.push(`${rel}: invalid Object Metric V1 JSON.`);
        continue;
      }
      const definition =
        record && typeof record === "object" && "definition" in record
          ? record.definition
          : undefined;
      if (!definition || typeof definition !== "object") {
        errors.push(`${rel}: missing Object Metric V1 definition.`);
        continue;
      }
      const metric = definition as Record<string, unknown>;
      const id = metric.id;
      const version = metric.version;
      if (
        typeof id !== "string" ||
        !/^[A-Za-z0-9_.-]+$/.test(id) ||
        id === "." ||
        id === ".." ||
        typeof version !== "number" ||
        !Number.isSafeInteger(version) ||
        version < 1
      ) {
        errors.push(`${rel}: invalid Object Metric V1 id or version.`);
        continue;
      }
      const key = `${id}@${version}`;
      if (basename(file) !== `${key}.json`) errors.push(`${rel}: filename must be ${key}.json.`);
      if (metricVersions.has(key)) {
        errors.push(`${rel}: duplicate Object Metric V1 version ${key}.`);
      }
      metricVersions.add(key);
      if (
        typeof metric.owner_object_type_id !== "string" ||
        !otIds.has(metric.owner_object_type_id)
      ) {
        errors.push(`${rel}: owner object type is absent from this archive.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    dir,
    networkId,
    counts: {
      objectTypes: otFiles.length,
      relationTypes: rtFiles.length,
      conceptGroups: cgFiles.length,
      valueTypes: vtFiles.length,
    },
    capabilities,
    errors,
    warnings,
  };
}
