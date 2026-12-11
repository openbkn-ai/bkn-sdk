import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markVersionCompatibleForTest } from "../../src/api/version-check.js";
import { bknCommand } from "../../src/commands/bkn.js";
import { kn } from "../../src/resources/knowledge-networks.js";
import type { RequestContext } from "../../src/types.js";
import { validateBknDirectory } from "../../src/utils/bkn-validate.js";
import { InputError } from "../../src/utils/errors.js";

const temps: string[] = [];
function bkn(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "bkn-val-"));
  temps.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const ot = (id: string, name: string) => `---\ntype: object_type\nid: ${id}\nname: ${name}\n---\n`;
const network = "---\ntype: knowledge_network\nid: kn1\nname: KN One\n---\n";
const otWithMaskRules = (rows: Array<[string, string, string]>) => `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field | Mask Rule |
|------|--------------|------|-------------|--------------|-----------|
${rows.map(([name, type, rule]) => `| ${name} | ${name} | ${type} | | ${name} | ${rule} |`).join("\n")}
`;
const legacyOtWithoutMaskRule = `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| secret | Secret | String | | secret |
`;

describe("bkn validate", () => {
  it("accepts a well-formed network", () => {
    const dir = bkn({
      "network.bkn": "---\ntype: knowledge_network\nid: kn1\nname: KN One\n---\n",
      "object_types/a.bkn": ot("a", "Alpha"),
      "object_types/b.bkn": ot("b", "Beta"),
      "relation_types/r.bkn":
        "---\ntype: relation_type\nid: r\nname: R\n---\n\n### Endpoint\n\n| Source | Target | Type |\n|--|--|--|\n| a | b | direct |\n",
    });
    const r = validateBknDirectory(dir);
    expect(r.valid).toBe(true);
    expect(r.networkId).toBe("kn1");
    expect(r.counts).toEqual({
      objectTypes: 2,
      relationTypes: 1,
      conceptGroups: 0,
      valueTypes: 0,
    });
    expect(r.warnings).toEqual([]);
  });

  it("validates Object Metric V1 archive identities and owners", () => {
    const record = (id: string, version: number, owner = "a") =>
      JSON.stringify({ definition: { id, version, owner_object_type_id: owner } });
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": ot("a", "Alpha"),
      "object_metrics/m1@1.json": record("m1", 1),
    });
    expect(validateBknDirectory(dir).valid).toBe(true);

    const bad = bkn({
      "network.bkn": network,
      "object_types/a.bkn": ot("a", "Alpha"),
      "object_metrics/wrong.json": record("m1", 1),
      "object_metrics/m2@1.json": record("m2", 1, "missing"),
      "object_metrics/broken@1.json": "{invalid",
    });
    const result = validateBknDirectory(bad);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toContain("filename must be m1@1.json");
    expect(result.errors.join(" ")).toContain("owner object type is absent");
    expect(result.errors.join(" ")).toContain("invalid Object Metric V1 JSON");

    const legacy = bkn({ "network.bkn": network, "metrics/old.bkn": "legacy" });
    expect(validateBknDirectory(legacy).errors.join(" ")).toContain("Legacy metrics/");
  });

  it("flags missing network.bkn", () => {
    const r = validateBknDirectory(bkn({ "object_types/a.bkn": ot("a", "A") }));
    expect(r.valid).toBe(false);
    expect(r.networkId).toBe("");
    expect(r.errors.join()).toContain("Missing network.bkn");
  });

  it("accepts 128-codepoint names for every BKN resource kind", () => {
    const longName = "名".repeat(128);
    const dir = bkn({
      "network.bkn": `---\ntype: knowledge_network\nid: kn1\nname: ${longName}\n---\n`,
      "object_types/a.bkn": ot("a", longName),
      "relation_types/r.bkn": `---\ntype: relation_type\nid: r\nname: ${longName}\n---\n`,
      "action_types/a.bkn": `---\ntype: action_type\nid: a\nname: ${longName}\n---\n`,
      "concept_groups/c.bkn": `---\ntype: concept_group\nid: c\nname: ${longName}\n---\n`,
      "risk_types/r.bkn": `---\ntype: risk_type\nid: r\nname: ${longName}\n---\n`,
      "value_types/v.bkn": `---\ntype: value_type\nid: v\nname: ${longName}\n---\n`,
    });

    expect(validateBknDirectory(dir).valid).toBe(true);
  });

  it("flags a 129-codepoint resource name and duplicate object-type ids", () => {
    const long = "名".repeat(129);
    const dir = bkn({
      "network.bkn": `---\ntype: knowledge_network\nid: k\nname: ${long}\n---\n`,
      "object_types/a.bkn": ot("dup", long),
      "object_types/b.bkn": ot("dup", "Beta"),
      "relation_types/r.bkn": `---\ntype: relation_type\nid: r\nname: ${long}\n---\n`,
      "action_types/a.bkn": `---\ntype: action_type\nid: a\nname: ${long}\n---\n`,
      "concept_groups/c.bkn": `---\ntype: concept_group\nid: c\nname: ${long}\n---\n`,
      "risk_types/r.bkn": `---\ntype: risk_type\nid: r\nname: ${long}\n---\n`,
      "value_types/v.bkn": `---\ntype: value_type\nid: v\nname: ${long}\n---\n`,
    });
    const r = validateBknDirectory(dir);
    expect(r.valid).toBe(false);
    expect(r.errors.filter((e) => e.includes("exceeds"))).toHaveLength(7);
    expect(r.errors.some((e) => e.includes("Duplicate object_type id"))).toBe(true);
  });

  it("warns on an endpoint referencing an unknown object type", () => {
    const dir = bkn({
      "network.bkn": "---\ntype: knowledge_network\nid: k\nname: K\n---\n",
      "object_types/a.bkn": ot("a", "A"),
      "relation_types/r.bkn":
        "---\ntype: relation_type\nid: r\nname: R\n---\n\n### Endpoint\n\n| Source | Target | Type |\n|--|--|--|\n| a | ghost | direct |\n",
    });
    const r = validateBknDirectory(dir);
    expect(r.valid).toBe(true); // unknown endpoint is a warning, not an error
    expect(r.warnings.some((w) => w.includes("ghost"))).toBe(true);
  });

  it("accepts every supported mask-rule kind and Unicode boundaries", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": otWithMaskRules([
        ["secret", "String", `{"kind":"fixed","replacement":"保密"}`],
        [
          "account",
          "keyword",
          `{"kind":"partial","keep_start":0,"keep_end":64,"replacement":"\\u007c"}`,
        ],
        [
          "email",
          "text",
          `{"kind":"email","local_keep_start":64,"preserve_domain":false,"replacement":"●"}`,
        ],
        ["amount", "decimal", `{"kind":"round","step":0.000001}`],
        ["created_at", "DATETIME", `{"kind":"date_granularity","granularity":"day"}`],
      ]),
    });

    expect(validateBknDirectory(dir).errors).toEqual([]);
  });

  it.each([
    ["malformed JSON", "string", "{"],
    ["unknown kind", "string", `{"kind":"regex","replacement":"*"}`],
    ["unknown field", "string", `{"kind":"fixed","replacement":"*","keep_strat":1}`],
    ["type mismatch", "boolean", `{"kind":"fixed","replacement":"*"}`],
    ["keep bound", "string", `{"kind":"partial","keep_start":65,"keep_end":0,"replacement":"*"}`],
    ["non-printable replacement", "string", JSON.stringify({ kind: "fixed", replacement: "\n" })],
    ["round step", "integer", `{"kind":"round","step":0}`],
    ["date precision", "date", `{"kind":"date_granularity","granularity":"day"}`],
    ["unsupported property type", "vector", `{"kind":"fixed","replacement":"*"}`],
  ])("rejects an invalid mask rule: %s", (_name, type, rule) => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": otWithMaskRules([["secret", type, rule]]),
    });

    const result = validateBknDirectory(dir);
    expect(result.valid).toBe(false);
    expect(result.errors.some((error) => error.includes("data property 'secret'"))).toBe(true);
  });

  it("rejects an invalid mask rule before push performs network I/O", async () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": otWithMaskRules([
        ["secret", "json", `{"kind":"fixed","replacement":"*"}`],
      ]),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ctx: RequestContext = {
      baseUrl: "https://demo.example.com",
      token: "token",
      insecure: false,
    };

    await expect(kn(ctx).push(dir)).rejects.toBeInstanceOf(InputError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("locates shifted table columns and a multiline description in each file", () => {
    const propertyTable = (description: string) => `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | ${description} | id |
`;
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": propertyTable("comment with | pipe"),
      "object_types/b.bkn": propertyTable("first line\nsecond line"),
    });

    const result = validateBknDirectory(dir);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "object_types/a.bkn:13: table row has 6 columns; expected 5. Check for a pipe or newline inside a cell.",
    );
    expect(result.errors).toContain(
      "object_types/b.bkn:13: table row has 4 columns; expected 5. Check for a pipe or newline inside a cell.",
    );
  });

  it("rejects Markdown escaped pipes because the backend still splits them", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | a\\|b | id |
`,
    });

    expect(validateBknDirectory(dir).errors).toContain(
      "object_types/a.bkn:13: escaped pipe '\\|' is still a column separator to the BKN parser; replace the pipe in this cell.",
    );
  });

  it("rejects a malformed table before push packages or uploads it", async () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | pipe | inside comment | id |
`,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ctx: RequestContext = {
      baseUrl: "https://demo.example.com",
      token: "token",
      insecure: false,
    };

    await expect(kn(ctx).push(dir)).rejects.toThrow(/object_types\/a\.bkn:13: table row/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prints file and line diagnostics from the offline validate command", async () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | a | b | id |
`,
    });
    const originalExitCode = process.exitCode;
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await bknCommand().parseAsync(["node", "bkn", "validate", dir]);
      const result = JSON.parse(output.mock.calls.map(([chunk]) => String(chunk)).join("")) as {
        errors: string[];
      };
      expect(result.errors[0]).toMatch(/^object_types\/a\.bkn:13: table row/);
      expect(process.exitCode).toBe(1);
    } finally {
      output.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it("rejects legacy metric files, while leaving unknown notes and risk-type prose alone", () => {
    const dir = bkn({
      "network.bkn": network,
      "metrics/count.bkn": `---
type: metric
id: count
name: Count
---

## Metric: Count

### Metric attributes

| Metric Type | Unit Type | Unit |
|-------------|-----------|------|
| count | quantity | pieces | extra |

### Business Notes

| Sentence | Owner |
|----------|-------|
| prose | with | a pipe |
`,
      "risk_types/risk.bkn": `---
type: risk_type
id: risk
name: Risk
---

## Risk: Risk

### Business Notes

| Sentence | Owner |
|----------|-------|
| prose | with | a pipe |
`,
    });

    const result = validateBknDirectory(dir);
    expect(result.errors).toEqual([
      "Legacy metrics/ is unsupported; migrate to object_metrics/ before push.",
    ]);
  });

  it("accepts an unknown object-type section as description Markdown", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${legacyOtWithoutMaskRule}
### Business Notes

| Sentence | Owner |
|----------|-------|
| prose | with | a pipe |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([]);
  });

  it("rejects tables without a leading pipe in a structured section", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

Name | Display Name | Type | Description | Mapped Field
-----|--------------|------|-------------|-------------
id | ID | string | comment | id
`,
      "metrics/m.bkn": `---
type: metric
id: m
name: M
---

## Metric: M

### Scope

| Scope Type | Scope Ref |
|------------|-----------|
network | kn1
`,
    });

    const result = validateBknDirectory(dir);
    expect(result.errors).toEqual([
      "object_types/a.bkn:11: table header must start with '|'; the BKN parser skips it.",
      "Legacy metrics/ is unsupported; migrate to object_metrics/ before push.",
    ]);
  });

  it("checks only the parsed labels in nested logic-property sections", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Logic Properties

#### calculation

**Notes**
| Sentence | Owner |
|----------|-------|
| prose | with | a pipe |

**Meta**
| Display Name | Type | Description |
|--------------|------|-------------|
| Calculation | string | a | b |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([
      "object_types/a.bkn:21: table row has 4 columns; expected 3. Check for a pipe or newline inside a cell.",
    ]);
  });

  it.each([
    [
      "nested Meta",
      "#### order_count\n\n**Meta**\n\n| Display Name | Type |\n|--|--|\n| Order count | metric |",
    ],
    [
      "nested Source",
      "#### order_count\n\n**Source**\n\n| Source Type | Source ID |\n|--|--|\n| metric | m1 |",
    ],
    ["flat table", "| Name | Type |\n|--|--|\n| order_count | metric |"],
  ])("rejects metric logic properties in %s before upload", async (_format, section) => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}\n## ObjectType: Alpha\n\n### Logic Properties\n\n${section}\n`,
    });
    const diagnostic = /object_types\/a\.bkn:\d+:.*object-metric create/;
    const result = validateBknDirectory(dir);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([expect.stringMatching(diagnostic)]);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      kn({ baseUrl: "https://demo.example.com", token: "token", insecure: false }).push(dir),
    ).rejects.toThrow(diagnostic);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a cypher logic property with a fenced Statement block", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Logic Properties

#### order_count

**Meta**

| Display Name | Type | Description |
|--------------|------|-------------|
| Order count | cypher | orders of this customer |

**Source**

| Source Type |
|-------------|
| cypher |

**Statement**

\`\`\`cypher
MATCH (a:a {id: $id})-[:placed]->(o:order)
RETURN count(o)
\`\`\`

**Parameters**

| Name | Type | Source | Operation | ValueFrom | Value | Description |
|------|------|--------|-----------|-----------|-------|-------------|
| id | string | Query | | property | id | key |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([]);
  });

  it("rejects a single-line first pipe block even when a later table looks complete", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| partial header |
ordinary explanation
| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | comment | id |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([
      "object_types/a.bkn:11: first table block has only one line; the BKN parser ignores it.",
    ]);
  });

  it("accepts prose immediately after a complete table, as the backend parser does", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | comment | id |
Data comes from the catalog.
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([]);
  });

  it("rejects later pipe rows that a structured section silently drops", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| id | ID | string | first row | id |

| title | Title | string | second row | title |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([
      "object_types/a.bkn:15: pipe row resumes after a table break; the BKN parser ignores rows after the first block. Keep table rows contiguous.",
    ]);
  });

  it("rejects resumed pipe rows that the nested logic parser merges", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Logic Properties

#### calculation

**Parameters**
| Name | Type | Description |
|------|------|-------------|
| first | string | okay |

Explanation between rows.
| second | string | okay |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([
      "object_types/a.bkn:19: pipe row resumes after text in Logic Properties 'Parameters'; the BKN parser merges it with the previous table.",
    ]);
  });

  it("allows prose after a nested logic table when no pipe rows resume", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Logic Properties

#### calculation

**Meta**
| Display Name | Type | Description |
|--------------|------|-------------|
| Calculation | string | derived field |
Explanatory prose follows immediately.
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([]);
  });

  it("rejects a flat logic table mixed with property subsections", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": `${ot("a", "Alpha")}
## ObjectType: Alpha

### Logic Properties

| Name | Type | Description |
|------|------|-------------|
| flat | string | ignored |

#### calculation

**Meta**
| Display Name | Type | Description |
|--------------|------|-------------|
| Calculation | string | derived field |
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([
      "object_types/a.bkn:11: flat Logic Properties table appears before a '####' subsection; the BKN parser ignores flat rows when subsections exist.",
    ]);
  });

  it("requires a leading pipe even on a one-column structured table row", () => {
    const dir = bkn({
      "network.bkn": network,
      "action_types/a.bkn": `---
type: action_type
id: a
name: A
---

## ActionType: A

### Bound Object

| Bound Object |
|--------------|
node
`,
    });

    expect(validateBknDirectory(dir).errors).toEqual([
      "action_types/a.bkn:13: table row must start with '|'; the BKN parser skips it.",
    ]);
  });

  it("allows a legacy package without a Mask Rule column to reach upload", async () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": legacyOtWithoutMaskRule,
    });
    const fetchMock = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        new Response('{"id":"kn1"}', { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const ctx: RequestContext = {
      baseUrl: "https://demo.example.com",
      token: "token",
      insecure: false,
    };
    markVersionCompatibleForTest(ctx);

    await expect(kn(ctx).push(dir)).resolves.toEqual({ id: "kn1" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const uploadUrl = fetchMock.mock.calls[0]?.[0];
    expect(uploadUrl).toBeDefined();
    expect(new URL(uploadUrl as string | URL).pathname).toBe("/api/bkn-backend/v1/bkns");
  });
});

describe("validateBknDirectory — capabilities section", () => {
  const withCapabilities = (yamlBlock: string) =>
    `---\ntype: knowledge_network\nid: kn1\nname: KN One\n${yamlBlock}---\n`;

  it("counts declared entries and warns about none when every entry has ids and names", () => {
    const dir = bkn({
      "network.bkn": withCapabilities(
        [
          "capabilities:",
          "  skills:",
          "    - id: s1",
          "      name: 盘点",
          "  functions:",
          "    - box_id: b1",
          "      tool_id: t1",
          "      box_name: 采购",
          "      tool_name: 下单",
          "  mcp_tools:",
          "    - mcp_id: m1",
          "      mcp_name: 搜索服务",
          "      tool_name: search",
          "",
        ].join("\n"),
      ),
    });
    const r = validateBknDirectory(dir);
    expect(r.valid).toBe(true);
    expect(r.capabilities).toEqual({ declared: 3, skipped: [] });
    expect(r.warnings).toEqual([]);
  });

  it("knows knowledge_bases: a named one binds, one with neither id nor name is skipped", () => {
    const dir = bkn({
      "network.bkn": withCapabilities(
        [
          "capabilities:",
          "  knowledge_bases:",
          '    - id: "7"',
          "      name: 合同库",
          "    - {}",
          "",
        ].join("\n"),
      ),
    });
    const r = validateBknDirectory(dir);
    expect(r.valid).toBe(true);
    expect(r.capabilities).toEqual({
      declared: 2,
      skipped: [
        {
          capability_type: "knowledge_base",
          reason: "not_found",
          detail: "a knowledge base needs an id or a name",
        },
      ],
    });
    expect(r.warnings).toEqual([
      "network.bkn: push will skip knowledge_base (unnamed): a knowledge base needs an id or a name.",
    ]);
  });

  it("reports an entry with nothing to resolve by as a certain skip, without failing", () => {
    const dir = bkn({
      "network.bkn": withCapabilities(
        [
          "capabilities:",
          "  skills:",
          "    - {}",
          "  functions:",
          "    - box_id: b1",
          "      tool_name: 下单",
          "  mcp_tools:",
          "    - mcp_name: 搜索服务",
          "",
        ].join("\n"),
      ),
    });
    const r = validateBknDirectory(dir);
    expect(r.valid).toBe(true);
    expect(r.capabilities.declared).toBe(3);
    expect(r.capabilities.skipped).toEqual([
      { capability_type: "skill", reason: "not_found", detail: "a skill needs an id or a name" },
      {
        capability_type: "function",
        name: "下单",
        reason: "not_found",
        detail: "a function needs box_id with tool_id, or box_name with tool_name",
      },
      { capability_type: "mcp_tool", reason: "not_found", detail: "an mcp tool needs tool_name" },
    ]);
    expect(r.warnings.filter((w) => w.includes("push will skip"))).toHaveLength(3);
  });

  it("warns that an id-only entry binds only where it was exported", () => {
    const dir = bkn({
      "network.bkn": withCapabilities("capabilities:\n  skills:\n    - id: s1\n"),
    });
    const r = validateBknDirectory(dir);
    expect(r.capabilities).toEqual({ declared: 1, skipped: [] });
    expect(r.warnings).toEqual([
      "network.bkn: capabilities.skills entry 's1' has ids but no names; it binds only on the platform it was exported from.",
    ]);
  });

  it.each([
    [
      'capabilities: "not a mapping"\n',
      "is not a mapping of skills / functions / mcp_tools / knowledge_bases",
    ],
    ["capabilities:\n  skills: s1\n", ".skills is not a list"],
    ["capabilities:\n  functions:\n    - t1\n", ".functions has an entry that is not a mapping"],
  ])("flags a section push would drop whole: %j", (block, detail) => {
    const r = validateBknDirectory(bkn({ "network.bkn": withCapabilities(block) }));
    expect(r.valid).toBe(true);
    expect(r.capabilities).toEqual({ declared: 0, malformed: detail, skipped: [] });
    expect(r.warnings.some((w) => w.includes("push ignores the whole section"))).toBe(true);
  });

  it("warns about a list push does not know, which it would ignore", () => {
    const r = validateBknDirectory(
      bkn({ "network.bkn": withCapabilities("capabilities:\n  tools:\n    - tool_id: t1\n") }),
    );
    expect(r.capabilities).toEqual({ declared: 0, skipped: [] });
    expect(r.warnings).toEqual([
      "network.bkn: capabilities.tools is not a known list (skills, functions, mcp_tools, knowledge_bases); push ignores it.",
    ]);
  });

  it("says the section went unchecked when the frontmatter is not valid YAML", () => {
    const r = validateBknDirectory(
      bkn({
        "network.bkn": withCapabilities("capabilities:\n  skills:\n    - id: s1\nname: again\n"),
      }),
    );
    expect(r.valid).toBe(true);
    expect(r.capabilities).toEqual({ declared: 0, skipped: [] });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(
      /^network\.bkn: frontmatter is not valid YAML \(.+\); capabilities was not checked\.$/,
    );
  });

  it("reports nothing for a network without the section", () => {
    const r = validateBknDirectory(bkn({ "network.bkn": network }));
    expect(r.capabilities).toEqual({ declared: 0, skipped: [] });
  });
});

describe("bkn validate: BKN spec 3.0", () => {
  const examples = join(__dirname, "..", "..", "skills", "create-bkn", "references", "examples");

  it("passes the create-bkn 3.0 example and counts its value types", () => {
    const r = validateBknDirectory(join(examples, "clinic-lab"));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.counts).toEqual({
      objectTypes: 4,
      relationTypes: 6,
      conceptGroups: 1,
      valueTypes: 3,
    });
  });

  it("passes the 2.x example, which has no 3.0 content", () => {
    const r = validateBknDirectory(join(examples, "clinic-lab-2.x"));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.counts).toEqual({
      objectTypes: 4,
      relationTypes: 4,
      conceptGroups: 1,
      valueTypes: 0,
    });
  });

  it("warns when 3.0 content sits in a package without bkn_spec 3.0", () => {
    const constrained = `${ot("a", "Alpha")}
## ObjectType: Alpha

### Property Constraints

\`\`\`yaml
x:
  unit: 元
\`\`\`
`;
    const files = {
      "object_types/a.bkn": constrained,
      "value_types/v.bkn": "---\ntype: value_type\nid: v\nname: V\n---\n",
    };
    const without = validateBknDirectory(bkn({ "network.bkn": network, ...files }));
    expect(without.valid).toBe(true);
    expect(without.warnings).toHaveLength(1);
    expect(without.warnings[0]).toContain("(value_types/, object_types/a.bkn)");

    // A relation's Data Properties are 3.0 content too; an object type's are not.
    const relationProps = validateBknDirectory(
      bkn({
        "network.bkn": network,
        "object_types/a.bkn": `${ot("a", "Alpha")}\n## ObjectType: Alpha\n\n### Data Properties\n\n| Name | Display Name |\n|------|--------------|\n| x | X |\n`,
        "relation_types/r.bkn":
          "---\ntype: relation_type\nid: r\nname: R\n---\n\n## RelationType: R\n\n### Data Properties\n\n| Name | Display Name |\n|------|--------------|\n| t | T |\n",
      }),
    );
    expect(relationProps.warnings).toHaveLength(1);
    expect(relationProps.warnings[0]).toContain("(relation_types/r.bkn)");

    const spec3 = network.replace("name: KN One\n", 'name: KN One\nbkn_spec: "3.0"\n');
    expect(validateBknDirectory(bkn({ "network.bkn": spec3, ...files })).warnings).toEqual([]);
    // Unquoted 3.0 is the number 3 to YAML and still selects 3.0.
    const unquoted = network.replace("name: KN One\n", "name: KN One\nbkn_spec: 3.0\n");
    expect(validateBknDirectory(bkn({ "network.bkn": unquoted, ...files })).warnings).toEqual([]);
  });

  it("checks the Data Properties table of an indirect relation", () => {
    const dir = bkn({
      "network.bkn": network,
      "object_types/a.bkn": ot("a", "Alpha"),
      "relation_types/r.bkn": `---
type: relation_type
id: r
name: R
---

## RelationType: R

### Endpoint

| Source | Target | Type |
|--------|--------|------|
| a | a | indirect |

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| title | 职务 | string | 主任 | 副主任 | title |
`,
    });
    expect(validateBknDirectory(dir).errors).toEqual([
      "relation_types/r.bkn:19: table row has 6 columns; expected 5. Check for a pipe or newline inside a cell.",
    ]);
  });
});

describe("bkn validate: action Operation Config", () => {
  const action = (config: string | undefined) => `---
type: action_type
id: a
name: A
action_intent: modify
---

## ActionType: A
${config === undefined ? "" : `\n### Operation Config\n\n${config}\n`}
### Bound Object

| Bound Object |
|--------------|
| a |
`;
  const yamlBlock = (body: string) => `\`\`\`yaml\n${body}\`\`\`\n`;
  const check = (config: string | undefined) =>
    validateBknDirectory(
      bkn({
        "network.bkn": network,
        "object_types/a.bkn": ot("a", "Alpha"),
        "action_types/a.bkn": action(config),
      }),
    );

  it("accepts object, tool and relation operations, with YAML comments inside the block", () => {
    for (const body of [
      "operation_config:\n  type: object\n",
      "# no object\noperation_config:\n  type: tool\n",
      "operation_config:\n  type: relation\n  relation_type_id: r\n  relation_operation: delete\n  anchor_role: target\n  other_object_condition:\n    operation: and\n    sub_conds:\n      - field: status\n        operation: ==\n        value: active\n",
    ]) {
      const r = check(yamlBlock(body));
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([]);
    }
  });

  it("only warns when the section is missing, since platforms before 0.2.2 do not know it", () => {
    const r = check(undefined);
    expect(r.valid).toBe(true);
    expect(r.warnings).toEqual([
      "action_types/a.bkn: no '### Operation Config' section; OpenBKN 0.2.2 and later reject action types without it. Leave it out only for platforms 0.2.1 and earlier.",
    ]);
  });

  it("rejects what the 0.2.2 parser rejects, naming the section line", () => {
    const cases: Array<[string, string]> = [
      ["operation_config: {type: object}\n", "Operation Config requires a ```yaml block"],
      [yamlBlock("type: object\n"), "Operation Config: unknown field 'type'"],
      [
        yamlBlock("operation_config:\n  type: query\n"),
        "operation_config.type must be object, relation, tool or event",
      ],
      [
        yamlBlock("operation_config:\n  type: object\n  target: x\n"),
        "operation_config: unknown field 'target'",
      ],
      // `kind` names a masking rule; it is no field of an operation, at any level.
      [
        yamlBlock("operation_config:\n  type: object\nkind: object\n"),
        "Operation Config: unknown field 'kind'",
      ],
      [
        yamlBlock("operation_config:\n  type: object\n  kind: object\n"),
        "operation_config: unknown field 'kind'",
      ],
      [
        yamlBlock(
          "operation_config:\n  type: relation\n  relation_type_id: r\n  relation_operation: create\n  other_object_condition:\n    kind: x\n",
        ),
        "operation_config.other_object_condition: unknown field 'kind'",
      ],
      [
        yamlBlock("operation_config:\n  type: object\n  relation_type_id: r\n"),
        "operation_config.relation_type_id is only valid for relation operations",
      ],
      [
        yamlBlock("operation_config:\n  type: relation\n  relation_operation: create\n"),
        "a relation operation requires operation_config.relation_type_id",
      ],
      [
        yamlBlock(
          "operation_config:\n  type: relation\n  relation_type_id: r\n  relation_operation: link\n",
        ),
        "operation_config.relation_operation must be create or delete",
      ],
      [
        yamlBlock(
          "operation_config:\n  type: relation\n  relation_type_id: r\n  relation_operation: create\n  anchor_role: both\n",
        ),
        "operation_config.anchor_role must be source or target",
      ],
      [
        yamlBlock(
          "operation_config:\n  type: relation\n  relation_type_id: r\n  relation_operation: create\n  other_object_condition:\n    sub_conds:\n      - feild: status\n",
        ),
        "operation_config.other_object_condition.sub_conds[0]: unknown field 'feild'",
      ],
    ];
    for (const [config, detail] of cases) {
      expect(check(config).errors).toEqual([`action_types/a.bkn:10: ${detail}`]);
    }
  });

  it("accepts an event operation that records an event class, by condition or by targets", () => {
    for (const body of [
      "operation_config:\n  type: event\n  event_class: late_order\n",
      "operation_config:\n  type: event\n  event_class: late_order\n  targets:\n    cypher:\n      query: MATCH (o:purchase_order) WHERE o.due_at < $check_time RETURN o\n      parameters:\n        floor:\n          value_from: const\n          value: 3\n",
      "operation_config:\n  type: event\n  event_class: late_order\n  targets:\n    function:\n      box_id: b\n      tool_id: t\n",
      "operation_config:\n  type: event\n  event_class: late_order\n  targets:\n    metric:\n      metric_id: m\n      version: 2\n      operator: '>'\n      value: 10\n      subject_key: order_no\n",
    ]) {
      const r = check(yamlBlock(body));
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([]);
    }
  });

  it("rejects an event operation the platform's parser rejects", () => {
    const cases: Array<[string, string]> = [
      [
        "operation_config:\n  type: event\n",
        "an event operation requires operation_config.event_class",
      ],
      [
        "operation_config:\n  type: object\n  event_class: late_order\n",
        "operation_config.event_class is only valid for event operations",
      ],
      [
        "operation_config:\n  type: relation\n  relation_type_id: r\n  relation_operation: create\n  targets:\n    cypher:\n      query: q\n",
        "operation_config.targets is only valid for event, object and tool operations",
      ],
      [
        "operation_config:\n  type: event\n  event_class: e\n  relation_type_id: r\n",
        "operation_config.relation_type_id is only valid for relation operations",
      ],
      [
        "operation_config:\n  type: event\n  event_class: e\n  targets:\n    cypher:\n      query: q\n    metric:\n      metric_id: m\n",
        "operation_config.targets holds exactly one of cypher, function and metric",
      ],
      [
        "operation_config:\n  type: event\n  event_class: e\n  targets: {}\n",
        "operation_config.targets holds exactly one of cypher, function and metric",
      ],
      [
        "operation_config:\n  type: event\n  event_class: e\n  targets:\n    sql:\n      query: q\n",
        "operation_config.targets: unknown field 'sql'",
      ],
      [
        "operation_config:\n  type: event\n  event_class: e\n  targets:\n    cypher:\n      statement: q\n",
        "operation_config.targets.cypher: unknown field 'statement'",
      ],
      [
        "operation_config:\n  type: event\n  event_class: e\n  targets:\n    cypher:\n      query: q\n      parameters:\n        since:\n          from: check_time\n",
        "operation_config.targets.cypher.parameters.since: unknown field 'from'",
      ],
    ];
    for (const [body, detail] of cases) {
      expect(check(yamlBlock(body)).errors).toEqual([`action_types/a.bkn:10: ${detail}`]);
    }
  });

  it("accepts an object or tool operation that names its targets by a query or a function", () => {
    for (const body of [
      "operation_config:\n  type: object\n  targets:\n    cypher:\n      query: MATCH (o:purchase_order) WHERE o.region = $region RETURN o\n      parameters:\n        region:\n          value_from: input\n          value: region\n",
      "operation_config:\n  type: tool\n  targets:\n    function:\n      box_id: b\n      tool_id: t\n      parameters:\n        days:\n          value_from: const\n          value: 3\n",
    ]) {
      const r = check(yamlBlock(body));
      expect(r.errors).toEqual([]);
      expect(r.warnings).toEqual([]);
    }
  });

  it("rejects the targets of an object or tool operation the platform's parser rejects", () => {
    const cases: Array<[string, string]> = [
      [
        "operation_config:\n  type: object\n  targets:\n    metric:\n      metric_id: m\n",
        "operation_config.targets.metric is only valid for event operations",
      ],
      [
        "operation_config:\n  type: tool\n  targets:\n    cypher:\n      query: q\n    function:\n      box_id: b\n      tool_id: t\n",
        "operation_config.targets holds exactly one of cypher and function",
      ],
      [
        "operation_config:\n  type: object\n  targets: {}\n",
        "operation_config.targets holds exactly one of cypher and function",
      ],
      [
        "operation_config:\n  type: object\n  targets:\n    function:\n      box_id: b\n      tool: t\n",
        "operation_config.targets.function: unknown field 'tool'",
      ],
    ];
    for (const [body, detail] of cases) {
      expect(check(yamlBlock(body)).errors).toEqual([`action_types/a.bkn:10: ${detail}`]);
    }
  });

  // The applicability rule example of the create-bkn spec, in a package.
  it("passes the create-bkn applicability rule example", () => {
    const r = validateBknDirectory(
      bkn({
        "network.bkn":
          '---\ntype: knowledge_network\nid: kn1\nname: KN One\nbkn_spec: "3.0"\n---\n',
        "object_types/purchase_order.bkn": `${ot("purchase_order", "采购订单")}
## ObjectType: 采购订单

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| order_no | 订单号 | string | | order_no |
| overdue_days | 逾期天数 | integer | | overdue_days |

### Keys

Primary Keys: order_no
Display Key: order_no
`,
        "action_types/hold_overdue_order.bkn": `---
type: action_type
id: hold_overdue_order
name: 暂停逾期订单
action_intent: modify
---

## ActionType: 暂停逾期订单

### Operation Config

\`\`\`yaml
operation_config:
  type: object
  targets:
    cypher:
      query: MATCH (o:purchase_order)-[:supplied_by]->(s:supplier) WHERE s.region = $region AND o.overdue_days >= $days RETURN o
      parameters:
        days:
          value_from: const
          value: 3
        region:
          value_from: input
          value: region
\`\`\`

### Bound Object

| Bound Object |
|--------------|
| purchase_order |

### Action Source

| Type | BoxID | ToolID | McpID | ToolName |
|------|-------|--------|-------|----------|
| tool | box_purchase | tool_hold_order | | |

### Parameter Binding

| Name | Type | Source | Operation | ValueFrom | Value | Description |
|------|------|--------|-----------|-----------|-------|-------------|
| order_no | string | Body | | property | order_no | 采购订单号 |
| region | string | Body | | input | | 只处理该区域供应商的订单 |
`,
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  // The event class and recognition action examples of the create-bkn spec, as one package.
  it("passes the create-bkn event class and recognition action examples", () => {
    const r = validateBknDirectory(
      bkn({
        "network.bkn":
          '---\ntype: knowledge_network\nid: kn1\nname: KN One\nbkn_spec: "3.0"\n---\n',
        "object_types/purchase_order.bkn": `${ot("purchase_order", "采购订单")}
## ObjectType: 采购订单

### Data Properties

| Name | Display Name | Type | Description | Mapped Field |
|------|--------------|------|-------------|--------------|
| order_no | 订单号 | string | | order_no |
| buyer_id | 采购员 | string | | buyer_id |

### Keys

Primary Keys: order_no
Display Key: order_no
`,
        "object_types/late_order.bkn": `---
type: object_type
id: late_order
name: 订单超期
kinds: [event]
---

## ObjectType: 订单超期

### Event

\`\`\`yaml
event:
  source: rule
  subject: purchase_order
  handlings:
    - action_type_id: notify_buyer
      mode: auto
      parameters:
        buyer:
          value_from: property
          value: buyer_id
  escalation:
    after_hours: 72
    severity: 紧急
\`\`\`
`,
        "action_types/late_order_check.bkn": `---
type: action_type
id: late_order_check
name: 识别订单超期
action_intent: add
---

## ActionType: 识别订单超期

### Operation Config

\`\`\`yaml
operation_config:
  type: event
  event_class: late_order
\`\`\`

### Bound Object

| Bound Object |
|--------------|
| purchase_order |

### Trigger Condition

\`\`\`yaml
operation: and
sub_conds:
  - field: status
    operation: ==
    value: 待发货
  - field: due_at
    operation: <
    value_from: check_time
    value: -PT48H
\`\`\`

### Schedule

| Type | Expression | Timezone |
|------|------------|----------|
| CRON | 0 8 * * * | Asia/Shanghai |
`,
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
});
