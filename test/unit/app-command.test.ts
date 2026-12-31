// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };

const signIn = vi.hoisted(() => vi.fn());
vi.mock("../../src/commands/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/commands/auth.js")>()),
  signIn,
}));
const tryServer = vi.hoisted(() => vi.fn());
vi.mock("../../src/utils/agent-clients.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/utils/agent-clients.js")>()),
  tryServer,
}));

import { appCommand } from "../../src/commands/app.js";
import { readAppConnection } from "../../src/config/app-connection.js";
import { attachToken } from "../../src/resources/auth.js";
import { formatError } from "../../src/utils/errors.js";

const BASE = "https://apps.example.com";
const NAME = "openbkn-my-work";
let home: string;
let platform: {
  version: string;
  token: string;
  digest: string;
  apps: { id: string; suggested: boolean }[];
};
let requests: { url: URL; headers: Headers; body: string }[];

/** A platform with these apps. It chooses as the service does: the named ones, or the suggested. */
async function answer(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (url.pathname.endsWith("/health")) return json({ ServerVersion: platform.version });
  const headers = new Headers(init?.headers);
  requests.push({ url, headers, body: String(init?.body ?? "") });
  if (headers.get("authorization") !== `Bearer ${platform.token}`) return json({}, 401);
  if (url.pathname.endsWith("/mcp"))
    return json({
      jsonrpc: "2.0",
      id: JSON.parse(String(init?.body)).id,
      result: { content: [{ type: "text", text: "tasks" }] },
    });
  const named = url.searchParams.get("apps")?.split(",");
  const apps = platform.apps.map((app) => ({
    ...app,
    name: `App ${app.id}`,
    description: "",
    kn: { id: "kn", name: "KN" },
    workspace_id: "ws",
    current_version: 1,
    cards: [{ event_type: "late", name: "Late order", when: "An order is late." }],
    open_tasks: 2,
    chosen: named ? named.includes(app.id) : app.suggested,
  }));
  const chosen = apps.filter((app) => app.chosen).map((app) => app.id);
  return json({
    apps,
    skill: chosen.length
      ? {
          name: NAME,
          text: `---\nname: ${NAME}\n---\n${chosen.join(" ")}\nnpx -y ${pkg.name} app list\n`,
          digest: platform.digest,
        }
      : null,
    mcp_path: `/api/workshop/v1/mcp?${chosen.map((id) => `app=${id}`).join("&")}`,
  });
}

async function run(...argv: string[]): Promise<string> {
  let out = "";
  const write = vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    out += text;
    return true;
  });
  try {
    await new Command("openbkn")
      .exitOverride()
      .option("--json")
      .option("--compact")
      .option("--full")
      .option("--base-url <url>")
      .option("--token <token>")
      .option("--user <user>")
      .option("-k, --insecure")
      .addCommand(appCommand())
      .parseAsync(["node", "openbkn", ...argv]);
  } finally {
    write.mockRestore();
  }
  return out;
}

const skill = () => readFileSync(join(home, ".agents/skills", NAME, "SKILL.md"), "utf8");
const connected = () =>
  JSON.parse(readFileSync(join(home, ".workbuddy/mcp.json"), "utf8")).mcpServers;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bkn-app-command-"));
  mkdirSync(join(home, ".workbuddy"));
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, home);
  vi.stubEnv("BKN_CONFIG_DIR", join(home, "bkn"));
  for (const name of [
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "BKN_PROFILE",
    "BKN_BASE_URL",
    "BKN_TOKEN",
    "BKN_USER",
  ])
    vi.stubEnv(name, undefined);
  platform = {
    version: pkg.version,
    token: "good",
    digest: "d1",
    apps: [
      { id: "a1", suggested: true },
      { id: "a2", suggested: false },
    ],
  };
  requests = [];
  vi.stubGlobal("fetch", vi.fn(answer));
  tryServer.mockReset().mockResolvedValue({ initialize: {}, "tools/list": { tools: [] } });
  signIn.mockReset().mockImplementation(async (url: string) => {
    platform.token = "new";
    return attachToken(url, "new", { username: "lin" });
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

const signedIn = () => attachToken(BASE, "good", { username: "lin" });

describe("openbkn app connect", () => {
  it("signs in when needed, then writes the skill, the connection and its record", async () => {
    const out = await run("app", "connect", "apps.example.com/", "--lang", "en-US");
    expect(signIn).toHaveBeenCalledOnce();
    expect(signIn.mock.calls[0]?.[0]).toBe(BASE);
    expect(requests.at(-1)?.headers.get("accept-language")).toBe("en-US");
    expect(skill()).toContain("\na1\n");
    // It may be read after a newer version is out, for another platform.
    expect(skill()).toContain(`npx -y ${pkg.name}@${pkg.version} app list`);
    expect(connected()[NAME].args.slice(-2)).toEqual(["app", "mcp"]);
    expect(JSON.stringify(connected())).not.toContain("new");
    expect(readAppConnection()).toMatchObject({
      baseUrl: BASE,
      language: "en-US",
      apps: ["a1"],
      named: false,
      suggested: ["a1"],
      digest: "d1",
      mcpPath: "/api/workshop/v1/mcp?app=a1",
      offline: { "tools/list": { tools: [] } },
    });
    expect(out).toContain("Connected as lin");
    expect(out).toContain("Trust on openbkn-my-work");
  });

  it("run again keeps what is connected, adds what is suggested by now, and says less", async () => {
    signedIn();
    await run("app", "connect", BASE);
    platform.apps = [
      { id: "a1", suggested: false },
      { id: "a2", suggested: true },
      { id: "a3", suggested: false },
    ];
    platform.digest = "d2";
    const out = await run("app", "connect");
    expect(readAppConnection()).toMatchObject({ apps: ["a1", "a2"], named: false, digest: "d2" });
    expect(skill()).toContain("\na1 a2\n");
    expect(out).not.toContain("Trust");
    expect(out).toContain("WorkBuddy: start a new conversation.");
    expect(signIn).not.toHaveBeenCalled();
  });

  it("with --app connects these apps, now and when run again", async () => {
    signedIn();
    await run("app", "connect", BASE, "--app", "a2");
    platform.apps.push({ id: "a3", suggested: true });
    await run("app", "connect");
    expect(readAppConnection()).toMatchObject({ apps: ["a2"], named: true });
    await run("app", "connect", "--app", "a1,a3", "--app", "a2");
    expect(readAppConnection()?.apps).toEqual(["a1", "a2", "a3"]);
  });

  it("writes nothing for an app the person does not have, or without any app", async () => {
    signedIn();
    await expect(run("app", "connect", BASE, "--app", "a1", "--app", "zz")).rejects.toThrow(
      "You have no app zz.",
    );
    platform.apps = [{ id: "a2", suggested: false }];
    await expect(run("app", "connect", BASE)).rejects.toThrow(/No app to connect/);
    expect(existsSync(join(home, ".agents"))).toBe(false);
    expect(readAppConnection()).toBeUndefined();
  });

  it("leaves everything as it was when the connection does not work", async () => {
    signedIn();
    tryServer.mockRejectedValueOnce(new Error("The connection does not start."));
    await expect(run("app", "connect", BASE)).rejects.toThrow(/does not start/);
    expect(readAppConnection()).toBeUndefined();
    await run("app", "connect", BASE);
    tryServer.mockRejectedValueOnce(new Error("The connection does not start."));
    await expect(run("app", "connect", "--app", "a2")).rejects.toThrow(/does not start/);
    expect(readAppConnection()?.apps).toEqual(["a1"]);
    expect(skill()).toContain("\na1\n");
  });

  it("tells how to add the connection by hand where it could not be added", async () => {
    signedIn();
    writeFileSync(join(home, ".workbuddy/mcp.json"), "[broken");
    await expect(run("app", "connect", BASE)).rejects.toThrow(/not valid JSON/);
    rmSync(join(home, ".workbuddy"), { recursive: true });
    const out = await run("app", "connect", BASE);
    expect(out).toContain("added to no client");
    expect(out).toContain('To add it by hand: {"mcpServers":{"openbkn-my-work":');
  });

  it("names the version to use for another platform version", async () => {
    signedIn();
    platform.version = "0.9.0";
    await expect(run("app", "connect", BASE)).rejects.toThrow(
      `npx -y "${pkg.name}@0.9.0-0 - 0.9.0" app connect`,
    );
    platform.version = "0.3.0";
    await expect(run("app", "connect", BASE)).rejects.toThrow("can be connected from 0.3.1 on");
  });

  it("refuses a login that is not saved on this computer", async () => {
    await expect(run("--token", "t", "app", "connect", BASE)).rejects.toThrow(/Save the token/);
    await expect(run("app", "connect")).rejects.toThrow(/Give the platform's address/);
  });
});

describe("openbkn app list", () => {
  it("shows what each app handles, and how to connect", async () => {
    signedIn();
    const { entries, note } = JSON.parse(await run("--json", "app", "list"));
    expect(entries.map((app: { id: string }) => app.id)).toEqual(["a1", "a2"]);
    expect(entries[0]).toMatchObject({ open_tasks: 2, connected: false, suggested: true });
    expect(entries[0]).not.toHaveProperty("chosen");
    expect(note).toBe(`Not connected to an Agent. To connect: openbkn app connect ${BASE}`);
    const table = await run("app", "list");
    expect(table).toContain("Late order");
    expect(table).toContain(note);
  });

  it("marks the connected apps, and says when they have changed", async () => {
    signedIn();
    await run("app", "connect", BASE);
    let found = JSON.parse(await run("--json", "app", "list"));
    expect(found.entries.map((app: { connected: boolean }) => app.connected)).toEqual([
      true,
      false,
    ]);
    expect(found.note).toBe("");
    platform.apps.push({ id: "a3", suggested: true });
    found = JSON.parse(await run("--json", "app", "list"));
    expect(found.note).toContain("have changed");
  });

  it("does not call a digest the platform could not tell a change", async () => {
    signedIn();
    await run("app", "connect", BASE);
    platform.digest = "";
    expect(JSON.parse(await run("--json", "app", "list")).note).toBe("");
    platform.digest = "d2";
    expect(JSON.parse(await run("--json", "app", "list")).note).toContain("have changed");
  });

  it("says how to sign in again, with what the platform needs", async () => {
    attachToken(BASE, "old", { username: "lin" });
    const failure = async () => formatError(await run("app", "list").catch((error) => error));
    expect(await failure()).toContain(`run \`openbkn auth login ${BASE}\`, then`);
    platform.token = "old";
    await run("app", "connect", BASE);
    platform.token = "changed";
    expect(await failure()).toContain("run `openbkn app connect`, then");
  });
});

describe("openbkn app cards", () => {
  it("lists what one app handles", async () => {
    signedIn();
    expect(JSON.parse(await run("--json", "app", "cards", "a2"))).toEqual({
      entries: [{ event_type: "late", name: "Late order", when: "An order is late." }],
    });
    await expect(run("app", "cards", "zz")).rejects.toThrow("You have no app zz.");
  });
});

describe("openbkn app disconnect", () => {
  it("takes out what connect added, and keeps the login", async () => {
    signedIn();
    writeFileSync(join(home, ".workbuddy/mcp.json"), '{"mcpServers":{"other":{"url":"o"}}}');
    await run("app", "connect", BASE);
    const out = await run("app", "disconnect");
    expect(connected()).toEqual({ other: { url: "o" } });
    expect(existsSync(join(home, ".agents/skills", NAME))).toBe(false);
    expect(existsSync(join(home, ".workbuddy/skills", NAME))).toBe(false);
    expect(readAppConnection()).toBeUndefined();
    expect(out).toContain("The login on this computer stays");
    expect(await run("--json", "app", "list")).toContain("Not connected");
  });
});

describe("openbkn app mcp", () => {
  /** What the relay writes for one call of list_tasks. */
  async function listTasks(): Promise<{ content: { text: string }[]; isError?: boolean }> {
    const input = new PassThrough();
    vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
    const running = run("app", "mcp");
    // The notice is asked for at the start; a client lists its tools before it calls one.
    await new Promise((resolve) => setTimeout(resolve, 20));
    input.end(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_tasks","arguments":{}}}\n',
    );
    return JSON.parse(await running).result;
  }

  it("speaks for the connected person and apps, and mentions a change", async () => {
    signedIn();
    await run("app", "connect", BASE);
    vi.stubEnv("BKN_TOKEN", "someone-else");
    expect(await listTasks()).toEqual({ content: [{ type: "text", text: "tasks" }] });
    expect(requests.at(-1)?.url.search).toBe("?app=a1");
    platform.digest = "d2";
    expect((await listTasks()).content[1]?.text).toContain("openbkn app connect");
  });

  it("says what to do when the login has expired, or nothing is connected", async () => {
    signedIn();
    await run("app", "connect", BASE);
    platform.token = "changed";
    const expired = await listTasks();
    expect(expired.isError).toBe(true);
    expect(expired.content[0]?.text).toContain("run `openbkn app connect`");
    await run("app", "disconnect");
    expect((await listTasks()).content[0]?.text).toContain("No apps are connected");
  });
});
