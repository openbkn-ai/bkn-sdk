import { describe, expect, it } from "vitest";

import { buildProgram } from "../../src/cli-program.js";
import { describeCommandTree } from "../../src/commands/describe.js";

/**
 * The help is a product surface an agent reads before it can do anything, and
 * it lives in template literals that a stray backtick can break. These pin the
 * parts a reader depends on: the vocabulary, that every command carries it, and
 * that the machine-readable view agrees with the prose one.
 */
const SECTIONS = ["GROUPS", "READ", "RUN", "WRITE"];

interface Described {
  path: string;
  section: string;
  summary: string;
  /** Absent on a leaf, which is why the walk has to tolerate it. */
  commands?: Described[];
}

function flatten(cmds: Described[]): Described[] {
  return cmds.flatMap((c) => [c, ...flatten(c.commands ?? [])]);
}

function tree() {
  return describeCommandTree(buildProgram()) as {
    sections: Record<string, string>;
    guide: string;
    commands: Described[];
  };
}

describe("root help", () => {
  it("explains the section vocabulary it sorts every group by", () => {
    const guide = tree().guide;
    for (const section of SECTIONS) expect(guide).toContain(section);
    // The reader needs the point of the split, not just the words.
    expect(guide).toContain("confirm those");
  });

  it("tells a first-time caller how to start and where to look a path up", () => {
    const guide = tree().guide;
    expect(guide).toContain("openbkn auth login");
    expect(guide).toContain("https://openbkn-ai.github.io/bkn-foundry/");
  });
});

describe("command tree", () => {
  it("sorts every command into a section", () => {
    const unsorted = flatten(tree().commands).filter((c) => !SECTIONS.includes(c.section));
    // Top-level commands carry the root's own task-shaped sections instead.
    const nested = unsorted.filter((c) => c.path.includes(" "));
    expect(nested.map((c) => `${c.path} → ${c.section}`)).toEqual([]);
  });

  it("gives every command a summary", () => {
    const silent = flatten(tree().commands).filter((c) => !c.summary.trim());
    expect(silent.map((c) => c.path)).toEqual([]);
  });

  it("ships the meaning of each section, not just its name", () => {
    const { sections } = tree();
    for (const section of SECTIONS) {
      expect(sections[section]?.length ?? 0).toBeGreaterThan(10);
    }
  });

  it("makes the opt-in ContextLoader receipt contract discoverable", () => {
    const context = buildProgram().commands.find((command) => command.name() === "context");
    const toolCall = context?.commands.find((command) => command.name() === "tool-call");
    const help = toolCall?.helpInformation() ?? "";
    expect(help).toContain("--receipt");
    expect(help).toContain("requires --json or --compact");
  });

  it("explains how to migrate object pagination from search_after", () => {
    const context = buildProgram().commands.find((command) => command.name() === "context");
    const query = context?.commands.find((command) => command.name() === "query-object-instance");
    let help = "";
    query
      ?.configureOutput({
        writeOut: (text) => {
          help += text;
        },
      })
      .outputHelp();
    expect(help).toContain("search_after is ignored");
    expect(help).toContain('paging_mode: "cursor"');
    expect(help).toContain("previous response's cursor");
  });

  it("describes semantic result application as a write with a resolvable task id", () => {
    const apply = describeCommandTree(buildProgram(), {
      path: ["vega", "semantic-task", "apply"],
    });
    expect(apply).toMatchObject({
      section: "WRITE",
      arguments: [{ name: "id", from: "openbkn vega semantic-task list" }],
    });
    const semantic = describeCommandTree(buildProgram(), { path: ["vega", "semantic-task"] });
    expect(semantic).toMatchObject({
      guide: expect.stringContaining("--apply-mode dry_run"),
    });
    expect(semantic).toMatchObject({
      guide: expect.stringContaining("successful apply sets applied=true"),
    });
    expect(semantic).toMatchObject({
      guide: expect.stringContaining("different strategy requires a new task"),
    });
  });
});

/**
 * Edition tags. A Community user who follows an untagged paid workflow gets a
 * refusal, so the tag is part of the contract (#269). Wording only: the paths
 * below are the groups and commands each edition gates.
 */
describe("edition tags", () => {
  const PROFESSIONAL = [
    "toolbox",
    "toolbox export",
    "toolbox import",
    "function",
    "api",
    "tool",
    "sandbox",
    "skill",
    "mcp",
    "eval",
    "admin role create",
    "admin role update",
    "admin role delete",
    "admin role grant-perm",
    "admin role revoke-perm",
    "bkn action-type",
    "bkn action-log",
    "bkn action-execution",
    "bkn action-schedule",
    "bkn capability",
    "bkn version",
    "bkn event",
    "bkn business-rule",
    "bkn business-term",
    "bkn object-metric",
    "vega resource preview",
  ];
  const ENTERPRISE = ["admin row-filter"];

  function summaryOf(path: string): string {
    const found = flatten(tree().commands).find((c) => c.path === path);
    return found?.summary ?? `<missing: ${path}>`;
  }

  it("tags every Professional group and command in its description", () => {
    const untagged = PROFESSIONAL.filter((p) => !summaryOf(p).includes("(Professional)"));
    expect(untagged).toEqual([]);
  });

  it("tags every Enterprise group in its description", () => {
    const untagged = ENTERPRISE.filter((p) => !summaryOf(p).includes("(Enterprise)"));
    expect(untagged).toEqual([]);
  });

  it("marks the paid tasks in the root guide and leads with Community ones", () => {
    const guide = tree().guide;
    expect(guide).toContain("Ship an API (Professional)");
    expect(guide).toContain("Ship some code (Professional)");
    expect(guide.indexOf("Answer a question")).toBeLessThan(guide.indexOf("Ship an API"));
  });
});
