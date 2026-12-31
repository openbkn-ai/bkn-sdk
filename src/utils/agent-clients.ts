// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Puts one skill and one MCP connection into the Agent clients on this
 * computer, and takes them out again. Only the entry of that name is touched,
 * and only when this command (or a paste of what the platform offers) made it.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import pkg from "../../package.json" with { type: "json" };
import { InputError } from "./errors.js";

/** The name of the skill, which is also what the skill calls the connection. */
export const ENTRY_NAME = "openbkn-my-work";

const WINDOWS = process.platform === "win32";

/** A connection a client starts as a local command. */
export interface LocalServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** A client that is on this computer. */
export interface AgentClient {
  name: string;
  /** Its folder of skills. */
  skills: string;
  /** What it has under our name, as text; undefined when nothing. */
  current(): string | undefined;
  /** Puts the connection in; false when it was there already, so that a client does not ask to trust it again. */
  connect(server: LocalServer): boolean;
  disconnect(): void;
  /** What only the person can do in it. */
  next: string;
}

/** The first program of that name on the PATH, as found there: a link stays right when its target moves. */
function onPath(name: string, accept: (path: string) => boolean = () => true): string | undefined {
  const names = WINDOWS ? [`${name}.exe`, `${name}.cmd`] : [name];
  return (process.env.PATH ?? "")
    .split(delimiter)
    .flatMap((dir) => (dir ? names.map((one) => join(dir, one)) : []))
    .find((path) => existsSync(path) && accept(path));
}

/** Whether this command was fetched for one run and may be gone at the next. */
const fetched = (script: string) => /[\\/](_npx|dlx)[\\/]/.test(script);

/** How to call this command by hand, as it was called now. */
export function selfCommand(script = process.argv[1] ?? ""): string {
  return fetched(script) ? `npx -y ${pkg.name}@${pkg.version}` : "openbkn";
}

/**
 * How a client starts `openbkn app mcp`. A desktop app has no shell's PATH, so
 * every program is named in full; the version is this one, and connecting
 * again is how it changes.
 */
export function localServer(script = process.argv[1] ?? ""): LocalServer {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const self = real(process.execPath);
  const node = onPath("node", (path) => real(path) === self) ?? process.execPath;
  const env: Record<string, string> = {};
  for (const key of ["BKN_CONFIG_DIR", "BKN_PROFILE"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const run = ["app", "mcp"];
  if (!fetched(script)) {
    return {
      command: node,
      args: [real(script), ...run],
      ...(Object.keys(env).length ? { env } : {}),
    };
  }
  const npx = [
    process.env.npm_execpath ? join(dirname(process.env.npm_execpath), "npx-cli.js") : "",
    join(dirname(self), "..", "lib", "node_modules", "npm", "bin", "npx-cli.js"),
    join(dirname(self), "node_modules", "npm", "bin", "npx-cli.js"),
  ].find((path) => path && existsSync(path));
  if (!npx) {
    throw new InputError(
      `Cannot find npx beside ${node}. Install the command instead: npm install -g ${pkg.name}@${pkg.version}, then openbkn app connect.`,
    );
  }
  if (!WINDOWS) env.PATH = [dirname(node), "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter);
  return {
    command: node,
    // Without --prefer-offline each start asks the registry, and hangs while that cannot be reached.
    args: [npx, "-y", "--prefer-offline", `${pkg.name}@${pkg.version}`, ...run],
    ...(Object.keys(env).length ? { env } : {}),
  };
}

/** Whether an entry was made here, or pasted from what the platform offers. */
const isOurs = (entry: string) =>
  /"app"\s*,\s*"mcp"/.test(entry) || entry.includes("/api/workshop/v1/mcp");

function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function readServers(path: string): Record<string, unknown> {
  const text = readText(path);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new InputError(`${path} is not valid JSON. Repair it, then connect again.`);
  }
}

/** Replaces a client's file in one step, keeping who may read it. */
function replaceFile(path: string, text: string): void {
  // A link is followed: replacing it would leave the real file as it was.
  const file = existsSync(path) ? realpathSync(path) : path;
  const next = `${file}.openbkn-${process.pid}`;
  writeFileSync(next, text, { mode: existsSync(file) ? statSync(file).mode & 0o777 : 0o600 });
  renameSync(next, file);
}

const entryIn = (file: string) => {
  const servers = readServers(file).mcpServers as Record<string, unknown> | undefined;
  const entry = servers?.[ENTRY_NAME];
  return entry === undefined ? undefined : JSON.stringify(entry);
};

const startsAs = (entry: string | undefined, { command, args, env = {} }: LocalServer) => {
  const now = JSON.parse(entry ?? "{}") as Partial<LocalServer>;
  return (
    JSON.stringify([now.command, now.args, now.env ?? {}]) === JSON.stringify([command, args, env])
  );
};

/**
 * One argument for a Windows command line. A program there reads backslashes as they are, except
 * before a quote, where each has to be doubled.
 */
export const windowsArgument = (arg: string) =>
  `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

function claudeCode(home: string): AgentClient | undefined {
  const own = process.env.CLAUDE_CONFIG_DIR;
  const folder = own ?? join(home, ".claude");
  if (!existsSync(folder)) return undefined;
  const file = join(own ?? home, ".claude.json");
  // Claude Code rewrites this file while it runs, so only its own command changes it.
  const claude = (...args: string[]) => {
    const program = onPath("claude");
    if (!program) throw new Error("the command `claude` is not on the PATH");
    const quoted = WINDOWS ? args.map(windowsArgument) : args;
    const run = spawnSync(WINDOWS ? `"${program}"` : program, quoted, {
      encoding: "utf8",
      shell: WINDOWS,
      timeout: 30_000,
    });
    if (run.status !== 0)
      throw new Error((run.stderr || run.stdout || run.error?.message || "").trim() || "failed");
  };
  const current = () => entryIn(file);
  const disconnect = () => claude("mcp", "remove", "--scope", "user", ENTRY_NAME);
  return {
    name: "Claude Code",
    skills: join(folder, "skills"),
    current,
    connect(server) {
      if (startsAs(current(), server)) return false;
      const entry = { type: "stdio", ...server };
      if (current() !== undefined) disconnect();
      claude("mcp", "add-json", "--scope", "user", ENTRY_NAME, JSON.stringify(entry));
      return true;
    },
    disconnect,
    next: "Claude Code: start a new session. When it asks, allow the tools of openbkn-my-work for good, those of the card page (read_card, confirm_card) too.",
  };
}

function workBuddy(home: string): AgentClient | undefined {
  const folder = join(home, ".workbuddy");
  if (!existsSync(folder)) return undefined;
  const file = join(folder, "mcp.json");
  const change = (edit: (servers: Record<string, unknown>) => void) => {
    const all = readServers(file);
    const servers = { ...(all.mcpServers as Record<string, unknown> | undefined) };
    edit(servers);
    replaceFile(file, `${JSON.stringify({ ...all, mcpServers: servers }, null, 2)}\n`);
  };
  return {
    name: "WorkBuddy",
    skills: join(folder, "skills"),
    current: () => entryIn(file),
    connect(server) {
      if (startsAs(entryIn(file), server)) return false;
      change((servers) => {
        servers[ENTRY_NAME] = server;
      });
      return true;
    },
    disconnect: () =>
      change((servers) => {
        delete servers[ENTRY_NAME];
      }),
    // It does not notice a changed file, and its editor saves only a changed text.
    next: "WorkBuddy: open its MCP connections, Add MCP, type a space anywhere and press Save (or restart WorkBuddy); then press Trust on openbkn-my-work and start a new conversation.",
  };
}

function codex(home: string): AgentClient | undefined {
  const folder = process.env.CODEX_HOME ?? join(home, ".codex");
  if (!existsSync(folder)) return undefined;
  const file = join(folder, "config.toml");
  // The tables of our entry, each up to the next header.
  const tables = new RegExp(
    `^\\[mcp_servers\\.(?:${ENTRY_NAME}|"${ENTRY_NAME}")(?:\\.[^\\]]+)?\\][^\\n]*\\n?(?:(?!\\[)(?:[^\\n]+\\n?|\\n))*`,
    "gm",
  );
  const rest = () => readText(file).replace(tables, "").trimEnd();
  // A JSON string of these characters is a TOML basic string too.
  const toml = (value: unknown) => JSON.stringify(value);
  return {
    name: "Codex",
    skills: join(folder, "skills"),
    current: () => readText(file).match(tables)?.join("\n"),
    connect({ command, args, env }) {
      const lines = [
        `[mcp_servers.${ENTRY_NAME}]`,
        `command = ${toml(command)}`,
        `args = [${args.map(toml).join(", ")}]`,
        ...(env
          ? [
              `env = { ${Object.entries(env)
                .map(([key, value]) => `${key} = ${toml(value)}`)
                .join(", ")} }`,
            ]
          : []),
      ];
      const before = rest();
      const text = `${before ? `${before}\n\n` : ""}${lines.join("\n")}\n`;
      if (text === readText(file)) return false;
      replaceFile(file, text);
      return true;
    },
    disconnect: () => replaceFile(file, `${rest()}\n`),
    next: "Codex: start a new session.",
  };
}

/** The clients on this computer. */
export function agentClients(home = homedir()): AgentClient[] {
  return [claudeCode(home), workBuddy(home), codex(home)].filter((one) => one !== undefined);
}

/** Whether something is at the path, a link that leads nowhere included. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const skillFiles = (home: string) => join(home, ".agents", "skills", ENTRY_NAME);

/** Whether what is at the path may be replaced or taken out. */
function ownSkill(path: string): boolean {
  if (new RegExp(`^name: ${ENTRY_NAME}$`, "m").test(readText(join(path, "SKILL.md")))) return true;
  // A link whose files are gone still names them.
  return lstatSync(path).isSymbolicLink() && basename(readlinkSync(path)) === ENTRY_NAME;
}

/** Throws when something of someone else has our name. Nothing is written before this. */
export function checkFree(clients: AgentClient[], home = homedir()): void {
  const files = skillFiles(home);
  for (const path of [files, ...clients.map((client) => join(client.skills, ENTRY_NAME))]) {
    if (present(path) && !ownSkill(path))
      throw new InputError(
        `${path} is another skill of that name. Move it away, then connect again.`,
      );
  }
  for (const client of clients) {
    const entry = client.current();
    if (entry !== undefined && !isOurs(entry))
      throw new InputError(
        `${client.name} already has another connection named ${ENTRY_NAME}. Rename it, then connect again.`,
      );
  }
}

/** Writes the skill once and links it into each client; returns where. */
export function addSkill(text: string, clients: AgentClient[], home = homedir()): string[] {
  const files = skillFiles(home);
  rmSync(files, { recursive: true, force: true });
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "SKILL.md"), text);
  const paths = clients.map((client) => join(client.skills, ENTRY_NAME));
  for (const path of paths) {
    mkdirSync(dirname(path), { recursive: true });
    // A client whose folder is a link to the shared one has the skill already.
    if (realpathSync(dirname(path)) === realpathSync(dirname(files))) continue;
    rmSync(path, { recursive: true, force: true });
    try {
      // Links need more rights on Windows: the files are copied there.
      if (WINDOWS) throw new Error("copy");
      symlinkSync(relative(realpathSync(dirname(path)), realpathSync(files)), path, "dir");
    } catch {
      cpSync(files, path, { recursive: true });
    }
  }
  return [files, ...paths];
}

/** Takes the skill out; returns where it was. */
export function removeSkill(clients: AgentClient[], home = homedir()): string[] {
  const files = skillFiles(home);
  return [...clients.map((client) => join(client.skills, ENTRY_NAME)), files].filter((path) => {
    if (!present(path) || !ownSkill(path)) return false;
    rmSync(path, { recursive: true, force: true });
    return true;
  });
}

/** Takes the connection out of a client; false when it had none of ours. */
export function removeConnection(client: AgentClient): boolean {
  const entry = client.current();
  if (entry === undefined || !isOurs(entry)) return false;
  client.disconnect();
  return true;
}

/**
 * Starts the connection as a client will, and returns its answers to
 * `initialize` and `tools/list`. A first start may have to fetch the package.
 */
export function tryServer(
  server: LocalServer,
  timeoutMs = 90_000,
): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const child = spawn(server.command, server.args, {
      env: { ...process.env, ...server.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const answers: Record<string, unknown> = {};
    let errors = "";
    const end = (error?: Error) => {
      clearTimeout(timer);
      child.kill();
      if (error) fail(error);
      else done(answers);
    };
    const timer = setTimeout(
      () =>
        end(new Error(`The connection did not answer in ${timeoutMs / 1000} s. ${errors}`.trim())),
      timeoutMs,
    );
    const send = (message: object) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.stderr.on("data", (chunk) => {
      errors = `${errors}${chunk}`.slice(-2000);
    });
    child.stdin.on("error", () => {});
    child.on("error", (error) => end(error));
    child.on("exit", () => end(new Error(`The connection does not start. ${errors}`.trim())));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        return end(
          new Error(`The connection answers something else than MCP: ${line.slice(0, 200)}`),
        );
      }
      if (message.error) return end(new Error(message.error.message));
      if (message.id === 1) {
        answers.initialize = message.result;
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/list" });
      } else if (message.id === 2) {
        answers["tools/list"] = message.result;
        end();
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "openbkn app connect", version: pkg.version },
      },
    });
  });
}
