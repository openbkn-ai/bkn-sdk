// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import {
  ENTRY_NAME,
  addSkill,
  agentClients,
  checkFree,
  localServer,
  removeConnection,
  removeSkill,
  selfCommand,
  tryServer,
  windowsArgument,
} from "../../src/utils/agent-clients.js";

const SKILL = `---\nname: ${ENTRY_NAME}\ndescription: "mine"\n---\n`;
const SERVER = { command: "/bin/node", args: ["/x/cli.js", "app", "mcp"] };
let home: string;

const at = (...path: string[]) => join(home, ...path);
const read = (...path: string[]) => readFileSync(at(...path), "utf8");
function write(path: string, text: string, mode = 0o600) {
  mkdirSync(join(at(path), ".."), { recursive: true });
  writeFileSync(at(path), text);
  chmodSync(at(path), mode);
}
const client = (name: string) => {
  const found = agentClients(home).find((one) => one.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bkn-agent-clients-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
  vi.stubEnv("CODEX_HOME", undefined);
  vi.stubEnv("BKN_CONFIG_DIR", undefined);
  vi.stubEnv("BKN_PROFILE", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("the clients on a computer", () => {
  it("are those with a folder of their own", () => {
    expect(agentClients(home)).toEqual([]);
    mkdirSync(at(".workbuddy"));
    mkdirSync(at("elsewhere"));
    vi.stubEnv("CODEX_HOME", at("elsewhere"));
    expect(agentClients(home).map((one) => one.name)).toEqual(["WorkBuddy", "Codex"]);
    expect(client("Codex").skills).toBe(at("elsewhere", "skills"));
  });
});

describe("WorkBuddy", () => {
  it("gets and loses our connection; everything else in the file stays", () => {
    const before = { theme: 1, mcpServers: { other: { url: "https://o" } } };
    write(".workbuddy/mcp.json", JSON.stringify(before), 0o640);
    expect(client("WorkBuddy").connect(SERVER)).toBe(true);
    expect(JSON.parse(read(".workbuddy/mcp.json"))).toEqual({
      theme: 1,
      mcpServers: { other: { url: "https://o" }, [ENTRY_NAME]: SERVER },
    });
    expect(statSync(at(".workbuddy/mcp.json")).mode & 0o777).toBe(0o640);
    expect(removeConnection(client("WorkBuddy"))).toBe(true);
    expect(JSON.parse(read(".workbuddy/mcp.json"))).toEqual(before);
    expect(removeConnection(client("WorkBuddy"))).toBe(false);
    expect(readdirSync(at(".workbuddy"))).toEqual(["mcp.json"]);
  });

  it("is not written again for the same connection, so it need not be trusted again", () => {
    const own = { ...SERVER, disabled: false };
    write(".workbuddy/mcp.json", JSON.stringify({ mcpServers: { [ENTRY_NAME]: own } }));
    const before = read(".workbuddy/mcp.json");
    expect(client("WorkBuddy").connect(SERVER)).toBe(false);
    expect(read(".workbuddy/mcp.json")).toBe(before);
    expect(client("WorkBuddy").connect({ ...SERVER, env: { A: "1" } })).toBe(true);
  });

  it("is left alone when its file cannot be read as JSON", () => {
    write(".workbuddy/mcp.json", "{ // mine\n}");
    expect(() => client("WorkBuddy").connect(SERVER)).toThrow(/not valid JSON/);
    expect(read(".workbuddy/mcp.json")).toBe("{ // mine\n}");
  });
});

describe("Codex", () => {
  const mine = '# my notes\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "o"\nargs = ["[a]"]\n';

  it("gets one table, replaced and taken out without touching the others", () => {
    write(
      ".codex/config.toml",
      `${mine}\n[mcp_servers."${ENTRY_NAME}"]\nurl = "old"\n\n[last]\nb = 2\n`,
    );
    const connected = { ...SERVER, env: { BKN_PROFILE: 'a"b' } };
    expect(client("Codex").connect(connected)).toBe(true);
    const text = read(".codex/config.toml");
    expect(text.startsWith(mine)).toBe(true);
    expect(text).toContain("[last]\nb = 2\n");
    expect(text).not.toContain("old");
    expect(text).toContain(
      `[mcp_servers.${ENTRY_NAME}]\ncommand = "/bin/node"\nargs = ["/x/cli.js", "app", "mcp"]\nenv = { BKN_PROFILE = "a\\"b" }\n`,
    );
    expect(client("Codex").connect(connected)).toBe(false);
    expect(removeConnection(client("Codex"))).toBe(true);
    expect(read(".codex/config.toml")).toBe(`${mine}\n[last]\nb = 2\n`);
  });

  it("gets its file when there was none", () => {
    mkdirSync(at(".codex"));
    client("Codex").connect(SERVER);
    expect(read(".codex/config.toml").startsWith(`[mcp_servers.${ENTRY_NAME}]`)).toBe(true);
  });
});

describe("an argument on a Windows command line", () => {
  /** Reads one quoted argument as a program on Windows does: 2n+1 backslashes and a quote are n and a quote. */
  const asRead = (text: string) =>
    text
      .slice(1, -1)
      .replace(
        /(\\+)"/g,
        (_all, slashes: string) => `${slashes.slice(0, (slashes.length - 1) / 2)}"`,
      );

  it("keeps quotes and the backslashes before them", () => {
    const entry = JSON.stringify({ command: "C:\\Program Files\\node.exe", args: ["C:\\apps\\"] });
    expect(asRead(windowsArgument(entry))).toBe(entry);
    expect(windowsArgument('a\\"b')).toBe('"a\\\\\\"b"');
    expect(windowsArgument("C:\\apps\\")).toBe('"C:\\apps\\\\"');
  });
});

describe.skipIf(process.platform === "win32")("Claude Code", () => {
  /** Stands in for the command `claude`: notes how it was called, keeps the file as Claude Code would. */
  const CLAUDE = `#!${process.execPath}
const fs = require("fs"), home = process.env.TEST_HOME, file = home + "/.claude.json";
const [, verb, , scope, name, json] = process.argv.slice(2);
fs.appendFileSync(home + "/calls", verb + " " + scope + "\\n");
const all = JSON.parse(fs.readFileSync(file, "utf8"));
if (verb === "remove") delete all.mcpServers[name]; else all.mcpServers[name] = JSON.parse(json);
fs.writeFileSync(file, JSON.stringify(all));
`;

  beforeEach(() => {
    mkdirSync(at(".claude"));
    write(".claude.json", '{"mcpServers":{"other":{}},"projects":{}}');
    write("bin/claude", CLAUDE, 0o755);
    vi.stubEnv("TEST_HOME", home);
  });

  it("is changed through its own command, for the whole user", () => {
    vi.stubEnv("PATH", at("bin"));
    expect(client("Claude Code").connect(SERVER)).toBe(true);
    expect(client("Claude Code").connect(SERVER)).toBe(false);
    expect(client("Claude Code").connect({ ...SERVER, args: ["b", "app", "mcp"] })).toBe(true);
    expect(JSON.parse(read(".claude.json")).mcpServers[ENTRY_NAME].args[0]).toBe("b");
    expect(removeConnection(client("Claude Code"))).toBe(true);
    expect(read("calls").trim().split("\n")).toEqual([
      "add-json user",
      "remove user",
      "add-json user",
      "remove user",
    ]);
    expect(JSON.parse(read(".claude.json"))).toEqual({ mcpServers: { other: {} }, projects: {} });
  });

  it("says so when that command is missing", () => {
    vi.stubEnv("PATH", at("nowhere"));
    expect(() => client("Claude Code").connect(SERVER)).toThrow(/not on the PATH/);
  });
});

describe("the skill", () => {
  beforeEach(() => {
    mkdirSync(at(".claude"));
    mkdirSync(at(".workbuddy"));
  });

  it("is written once and linked into each client, and taken out again", () => {
    write(".claude/skills/other/SKILL.md", "---\nname: other\n---\n");
    const paths = addSkill(SKILL, agentClients(home), home);
    expect(paths).toEqual([
      at(".agents/skills", ENTRY_NAME),
      at(".claude/skills", ENTRY_NAME),
      at(".workbuddy/skills", ENTRY_NAME),
    ]);
    for (const path of paths) expect(readFileSync(join(path, "SKILL.md"), "utf8")).toBe(SKILL);
    if (process.platform !== "win32")
      expect(lstatSync(at(".claude/skills", ENTRY_NAME)).isSymbolicLink()).toBe(true);
    checkFree(agentClients(home), home);
    addSkill(`${SKILL}new`, agentClients(home), home);
    expect(read(".workbuddy/skills", ENTRY_NAME, "SKILL.md")).toContain("new");
    expect(removeSkill(agentClients(home), home)).toHaveLength(3);
    expect(removeSkill(agentClients(home), home)).toEqual([]);
    expect(existsSync(at(".claude/skills/other/SKILL.md"))).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "is there already for a client that shares the folder",
    () => {
      mkdirSync(at(".agents/skills"), { recursive: true });
      symlinkSync(at(".agents/skills"), at(".claude/skills"));
      for (const text of [SKILL, `${SKILL}new`]) {
        for (const path of addSkill(text, agentClients(home), home))
          expect(readFileSync(join(path, "SKILL.md"), "utf8")).toBe(text);
      }
      expect(lstatSync(at(".agents/skills", ENTRY_NAME)).isDirectory()).toBe(true);
      removeSkill(agentClients(home), home);
      for (const folder of [".agents", ".claude", ".workbuddy"])
        expect(existsSync(at(folder, "skills", ENTRY_NAME))).toBe(false);
      expect(lstatSync(at(".claude/skills")).isSymbolicLink()).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")("takes out a link whose files are gone", () => {
    addSkill(SKILL, agentClients(home), home);
    rmSync(at(".agents"), { recursive: true });
    checkFree(agentClients(home), home);
    expect(removeSkill(agentClients(home), home)).toHaveLength(2);
  });

  it("of someone else with our name is neither replaced nor taken out", () => {
    write(`.workbuddy/skills/${ENTRY_NAME}/SKILL.md`, "---\nname: theirs\n---\n");
    expect(() => checkFree(agentClients(home), home)).toThrow(/another skill/);
    expect(removeSkill(agentClients(home), home)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("of someone else linked under our name stays too", () => {
    write("theirs/SKILL.md", "---\nname: theirs\n---\n");
    mkdirSync(at(".claude/skills"));
    symlinkSync(at("theirs"), at(".claude/skills", ENTRY_NAME));
    expect(() => checkFree(agentClients(home), home)).toThrow(/another skill/);
    expect(removeSkill(agentClients(home), home)).toEqual([]);
  });
});

describe("a connection of our name", () => {
  const put = (entry: object) =>
    write(".workbuddy/mcp.json", JSON.stringify({ mcpServers: { [ENTRY_NAME]: entry } }));

  it("made by someone else is neither replaced nor taken out", () => {
    put({ url: "https://theirs/mcp" });
    expect(() => checkFree(agentClients(home), home)).toThrow(/WorkBuddy already has another/);
    expect(removeConnection(client("WorkBuddy"))).toBe(false);
  });

  it("pasted from the platform's page is ours", () => {
    put({ url: "https://p/api/workshop/v1/mcp?app=a" });
    checkFree(agentClients(home), home);
    expect(client("WorkBuddy").connect(SERVER)).toBe(true);
  });
});

describe("how a client starts the connection", () => {
  it("is this command where it is installed", () => {
    vi.stubEnv("BKN_PROFILE", "p1");
    vi.stubEnv("BKN_TOKEN", "secret");
    const server = localServer(at("cli.js"));
    expect(server.args).toEqual([at("cli.js"), "app", "mcp"]);
    expect(server.env).toEqual({ BKN_PROFILE: "p1" });
    expect(selfCommand("/usr/lib/node_modules/x/cli.js")).toBe("openbkn");
  });

  it("is npx with this version when the command was fetched for one run", () => {
    write("npm/bin/npx-cli.js", "");
    vi.stubEnv("npm_execpath", at("npm/bin/npm-cli.js"));
    const script = "/home/u/.npm/_npx/1a/node_modules/@openbkn/bkn-sdk/dist/cli.js";
    const server = localServer(script);
    const self = `${pkg.name}@${pkg.version}`;
    expect(server.args).toEqual([
      at("npm/bin/npx-cli.js"),
      "-y",
      "--prefer-offline",
      self,
      "app",
      "mcp",
    ]);
    expect(selfCommand(script)).toBe(`npx -y ${self}`);
  });
});

describe("trying the connection", () => {
  const server = (code: string) => {
    write("server.cjs", code);
    return { command: process.execPath, args: [at("server.cjs")] };
  };
  const LINES = `require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);`;

  it("returns its first answers", async () => {
    const answers = await tryServer(
      server(`${LINES} if (id) console.log(JSON.stringify({ id, result: { method } })); });`),
    );
    expect(answers).toEqual({
      initialize: { method: "initialize" },
      "tools/list": { method: "tools/list" },
    });
  });

  it("says why it does not work", async () => {
    await expect(
      tryServer(server('console.error("E404 no such package"); process.exit(1);')),
    ).rejects.toThrow(/does not start.*E404/s);
    await expect(
      tryServer(
        server(`${LINES} console.log(JSON.stringify({ id, error: { message: "no" } })); });`),
      ),
    ).rejects.toThrow("no");
    await expect(
      tryServer(server('console.log("hello"); setInterval(() => {}, 1e3);')),
    ).rejects.toThrow(/something else than MCP: hello/);
    await expect(tryServer(server("setInterval(() => {}, 1e3);"), 200)).rejects.toThrow(
      /did not answer/,
    );
    await expect(tryServer({ command: at("missing"), args: [] })).rejects.toThrow(/ENOENT/);
  });
});
