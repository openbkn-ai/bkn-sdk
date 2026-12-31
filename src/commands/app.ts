// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * `openbkn app …` — the Workshop apps a person uses, brought into the person's
 * own Agent: one skill that says which questions are about them, and one
 * connection. There is no command that confirms a card: this runs as the user,
 * so an Agent could confirm for them.
 */
import { Command } from "commander";
import pkg from "../../package.json" with { type: "json" };
import { serveAppMcp } from "../api/app-mcp.js";
import { VersionCompatibilityError } from "../api/version-check.js";
import type { AgentEntry } from "../api/workshop.js";
import {
  type AppConnection,
  deleteAppConnection,
  readAppConnection,
  writeAppConnection,
} from "../config/app-connection.js";
import { savedContext } from "../config/resolve.js";
import { activeUserId, findUserId, readToken, usersOfPlatform } from "../config/store.js";
import { group, groupChildren, guide } from "../help/grouped-help.js";
import { workshop } from "../resources/workshop.js";
import type { ClientOptions, RequestContext } from "../types.js";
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
} from "../utils/agent-clients.js";
import { trimTrailingSlashes } from "../utils/base-url.js";
import { isDryRun } from "../utils/dry-run.js";
import { HttpError, InputError, formatError } from "../utils/errors.js";
import { type OutputOptions, printJson } from "../utils/output.js";
import { clientFrom, oneOf, outputOptions, platformOf, retryOptionsFrom } from "./_shared.js";
import { signIn } from "./auth.js";

/** The platform takes at most this many apps at once. */
const MAX_APPS = 50;
/** The first platform version with these commands. */
const SINCE = "0.3.1";

const collect = (value: string, before: string[] = []) => [
  ...before,
  ...value.split(",").flatMap((one) => one.trim() || []),
];

/** Connecting again signs in when needed, and remembers the address and how to reach it. */
const connectAgain = () => `run \`${selfCommand()} app connect\``;

function signInHint(baseUrl: string): string {
  if (readAppConnection()?.baseUrl === baseUrl) return connectAgain();
  const user = activeUserId(baseUrl);
  const insecure = user && readToken(baseUrl, user)?.tlsInsecure ? " -k" : "";
  return `run \`${selfCommand()} auth login ${baseUrl}${insecure}\``;
}

/** Turns what a person new to the command line meets into what to run next. */
async function explained<T>(baseUrl: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof VersionCompatibilityError && error.platformVersion) {
      throw new VersionCompatibilityError(
        upgradeText(error.platformVersion),
        error.platformVersion,
      );
    }
    if (error instanceof HttpError && error.status === 401) {
      const hint = `The login has expired: ${signInHint(baseUrl)}, then try again.`;
      throw new HttpError(error.status, error.statusText, error.body, hint);
    }
    throw error;
  }
}

/** The command for a platform version: its release, or its newest candidate until there is one. */
const npxFor = (version: string) => `npx -y "${pkg.name}@${version}-0 - ${version}"`;

function upgradeText(platformVersion: string): string {
  const own = `this command is for ${pkg.version}`;
  if (platformVersion.localeCompare(SINCE, undefined, { numeric: true }) < 0)
    return `The platform runs ${platformVersion}. Workshop apps can be connected from ${SINCE} on.`;
  return `The platform runs ${platformVersion}, ${own}. Use \`${npxFor(platformVersion)} app\` with the same arguments; to update what is connected: \`${npxFor(platformVersion)} app connect\`.`;
}

/** The user a connection reads as: the one who connected, or who has signed in since in their place. */
function contextOf(
  connection: AppConnection,
  opts: Pick<ClientOptions, "retry" | "onRetry"> = {},
): RequestContext {
  const { baseUrl, userId, insecure } = connection;
  const user = readToken(baseUrl, userId) ? userId : activeUserId(baseUrl);
  const ctx = user ? savedContext(baseUrl, user, { insecure, ...opts }) : undefined;
  if (!ctx) throw new InputError(`Nobody is signed in to ${baseUrl}: ${connectAgain()}.`);
  return ctx;
}

/**
 * Whose apps `list` and `cards` read: the connected ones, unless this call
 * names a platform or a user.
 */
function readerOf(c: Command): { baseUrl: string; connection?: AppConnection; entry: ReaderFn } {
  const g = c.optsWithGlobals();
  const connection = readAppConnection();
  const chosen =
    [g.baseUrl, g.token, g.user].some(Boolean) ||
    ["BKN_BASE_URL", "BKN_TOKEN", "BKN_USER"].some((name) => process.env[name]);
  if (connection && !chosen) {
    const entry: ReaderFn = (options) =>
      workshop(contextOf(connection, retryOptionsFrom(g))).agentEntry({
        language: connection.language,
        ...options,
      });
    return { baseUrl: connection.baseUrl, connection, entry };
  }
  const entry: ReaderFn = (options) => clientFrom(c).workshop.agentEntry(options);
  return { baseUrl: platformOf(g) ?? "", entry };
}
type ReaderFn = (options?: { apps?: string[]; language?: string }) => Promise<AgentEntry>;

/** What changed since connecting; empty when nothing did. */
function newsOf(connection: AppConnection, entry: AgentEntry): string {
  const changed =
    connection.digest && entry.skill?.digest && entry.skill.digest !== connection.digest;
  const added =
    !connection.named &&
    entry.apps.some(
      (app) =>
        app.suggested &&
        !connection.suggested.includes(app.id) &&
        !connection.apps.includes(app.id),
    );
  if (!changed && !added && entry.skill) return "";
  return `The user's apps on OpenBKN have changed since they were connected. Tell the user, and offer to run \`${selfCommand()} app connect\`, which updates them.`;
}

async function connect(url: string | undefined, opts: ConnectOptions, c: Command): Promise<void> {
  const g = c.optsWithGlobals();
  if (g.token) {
    throw new InputError(
      "A connection uses the login saved on this computer. Save the token first: openbkn auth login <url> --token <token>.",
    );
  }
  const before = readAppConnection();
  const given = url ?? before?.baseUrl ?? platformOf(g);
  if (!given) throw new InputError("Give the platform's address: openbkn app connect https://…");
  const baseUrl = trimTrailingSlashes(/^https?:\/\//i.test(given) ? given : `https://${given}`);
  const same = before?.baseUrl === baseUrl ? before : undefined;
  const insecure: boolean | undefined = g.insecure ?? same?.insecure;
  const language = opts.lang ?? same?.language;

  const known = g.user
    ? findUserId(baseUrl, g.user)
    : same && readToken(baseUrl, same.userId)
      ? same.userId
      : activeUserId(baseUrl);
  if (g.user && !known) throw new InputError(`No saved user '${g.user}' on ${baseUrl}.`);
  let userId = known ?? undefined;
  const retry = retryOptionsFrom(g);
  const read = (apps?: string[]) => {
    const ctx = userId ? savedContext(baseUrl, userId, { insecure, ...retry }) : undefined;
    if (!ctx) throw new HttpError(401, "Unauthorized", "");
    return workshop(ctx).agentEntry({ apps, language });
  };

  const { entry, apps } = await explained(baseUrl, async () => {
    const wanted = opts.app ?? (same?.named ? same.apps : undefined);
    let entry: AgentEntry;
    try {
      entry = await read(wanted);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 401)) throw error;
      process.stderr.write(`Sign in to ${baseUrl} in the browser.\n`);
      userId = (await signIn(baseUrl, {}, { ...g, insecure })).userId;
      entry = await read(wanted);
    }
    let apps = entry.apps.filter((app) => app.chosen);
    if (!wanted && same) {
      // Updating keeps what is connected and adds what is suggested by now.
      const all = entry.apps.filter((app) => app.chosen || same.apps.includes(app.id));
      if (all.length > apps.length) {
        entry = await read(all.slice(0, MAX_APPS).map((app) => app.id));
        apps = entry.apps.filter((app) => app.chosen);
      }
    }
    return { entry, apps };
  });

  const unseen = opts.app?.filter((id) => !apps.some((app) => app.id === id)) ?? [];
  if (unseen.length > 0) {
    throw new InputError(
      `You have no app ${unseen.join(", ")}. See \`${selfCommand()} app list\`.`,
    );
  }
  if (!entry.skill || !userId) {
    throw new InputError(
      `No app to connect: none has open tasks, or is published with a description. Pick one from \`${selfCommand()} app list\` and add --app <app-id>.`,
    );
  }

  const clients = agentClients();
  checkFree(clients);
  const connection: AppConnection = {
    baseUrl,
    userId,
    ...(insecure ? { insecure } : {}),
    ...(language ? { language } : {}),
    apps: apps.map((app) => app.id),
    named: Boolean(opts.app ?? same?.named),
    suggested: entry.apps.filter((app) => app.suggested).map((app) => app.id),
    digest: entry.skill.digest,
    mcpPath: entry.mcp_path,
    offline: {},
  };
  const server = localServer();
  writeAppConnection(connection);
  try {
    connection.offline = await tryServer(server);
  } catch (error) {
    if (before) writeAppConnection(before);
    else deleteAppConnection();
    throw error;
  }
  writeAppConnection(connection);

  // The skill may be read long after this version is no longer the newest.
  const text = entry.skill.text.replaceAll(`${pkg.name} `, `${pkg.name}@${pkg.version} `);
  const skill = addSkill(text, clients);
  const failed: { client: string; reason: string }[] = [];
  const changed: string[] = [];
  for (const client of clients) {
    try {
      if (client.connect(server)) changed.push(client.name);
    } catch (error) {
      failed.push({ client: client.name, reason: formatError(error) });
    }
  }
  const connected = clients.filter((client) => !failed.some((one) => one.client === client.name));
  report(
    {
      platform: baseUrl,
      user: usersOfPlatform(baseUrl).find((user) => user.userId === userId)?.username ?? userId,
      apps: apps.map(({ id, name }) => ({ id, name })),
      skill,
      connected: connected.map((client) => client.name),
      failed,
      connection: { mcpServers: { [ENTRY_NAME]: server } },
      next: connected.map((client) =>
        changed.includes(client.name) ? client.next : `${client.name}: start a new conversation.`,
      ),
    },
    outputOptions(c),
  );
}

interface ConnectOptions {
  app?: string[];
  lang?: string;
}

interface ConnectReport {
  platform: string;
  user: string;
  apps: { id: string; name: string }[];
  skill: string[];
  connected: string[];
  failed: { client: string; reason: string }[];
  connection: unknown;
  next: string[];
}

function report(done: ConnectReport, out: OutputOptions): void {
  if (out.json || out.compact) {
    printJson(done, out);
    return;
  }
  const lines = [
    `Connected as ${done.user} on ${done.platform}. Apps (${done.apps.length}): ${done.apps.map((app) => app.name).join(", ")}.`,
    `Skill ${ENTRY_NAME}: ${done.skill.join(", ")}`,
    `Connection ${ENTRY_NAME}: ${done.connected.join(", ") || "added to no client"}`,
    ...done.failed.map((one) => `Not added to ${one.client}: ${one.reason}`),
  ];
  if (done.connected.length === 0 || done.failed.length > 0) {
    lines.push(`To add it by hand: ${JSON.stringify(done.connection)}`);
  }
  if (done.next.length > 0) {
    lines.push("", "Left for the user:", ...done.next.map((step) => `- ${step}`));
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function disconnect(c: Command): void {
  if (isDryRun())
    throw new InputError("disconnect sends no request, so --dry-run has nothing to show.");
  const clients = agentClients();
  const failed: { client: string; reason: string }[] = [];
  const connection = clients
    .filter((client) => {
      try {
        return removeConnection(client);
      } catch (error) {
        failed.push({ client: client.name, reason: formatError(error) });
        return false;
      }
    })
    .map((client) => client.name);
  const skill = removeSkill(clients);
  deleteAppConnection();
  const out = outputOptions(c);
  if (out.json || out.compact) {
    printJson({ skill, connection, failed }, out);
    return;
  }
  const lines = [
    skill.length > 0 ? `Skill taken out: ${skill.join(", ")}` : "There was no skill.",
    connection.length > 0
      ? `Connection taken out: ${connection.join(", ")}`
      : "There was no connection.",
    ...failed.map((one) => `Still in ${one.client}: ${one.reason}`),
    "The login on this computer stays; `openbkn auth logout` removes it.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

/** The relay a client starts; everything it needs is in the record of `connect`. */
async function relay(): Promise<void> {
  // A client waits only so long for a connection to start, and its Agent can call again.
  const retry = false;
  const connected = () => {
    const connection = readAppConnection();
    if (!connection)
      throw new InputError(
        `No apps are connected: run \`${selfCommand()} app connect <platform address>\`.`,
      );
    return connection;
  };
  const notice = async () => {
    const connection = connected();
    try {
      const { apps, language } = connection;
      return newsOf(
        connection,
        await workshop(contextOf(connection, { retry })).agentEntry({ apps, language }),
      );
    } catch (error) {
      if (error instanceof VersionCompatibilityError && error.platformVersion)
        return upgradeText(error.platformVersion);
      throw error;
    }
  };
  await serveAppMcp({
    input: process.stdin,
    write: (text) => process.stdout.write(text),
    target: () => {
      const connection = connected();
      return {
        ctx: contextOf(connection, { retry }),
        path: connection.mcpPath,
        language: connection.language,
      };
    },
    signIn: `The login to OpenBKN has expired. Tell the user to sign in: ${connectAgain()}, which opens the browser. Then try again.`,
    offline: readAppConnection()?.offline ?? {},
    notice: notice(),
  });
}

export function appCommand(): Command {
  const cmd = new Command("app").description(
    "Your Workshop apps (Enterprise), and using them from your own Agent",
  );

  cmd
    .command("list")
    .description(
      "List the apps you can use, what each handles and its open tasks → {entries, note}",
    )
    .action(async (_opts, c: Command) => {
      const { baseUrl, connection, entry } = readerOf(c);
      const found = await explained(baseUrl, () => entry({ apps: connection?.apps }));
      const note = connection
        ? newsOf(connection, found)
        : `Not connected to an Agent. To connect: ${selfCommand()} app connect ${baseUrl}`;
      const entries = found.apps.map(({ chosen, ...app }) => ({
        ...app,
        connected: Boolean(connection) && chosen,
      }));
      const out = outputOptions(c);
      if (out.json || out.compact || out.full) {
        printJson({ entries, note }, out);
        return;
      }
      printJson(
        {
          entries: entries.map((app) => ({
            id: app.id,
            name: app.name,
            handles: app.cards.map((card) => card.name).join(", "),
            open_tasks: app.open_tasks,
            connected: app.connected,
          })),
        },
        out,
      );
      if (note) process.stdout.write(`${note}\n`);
    });

  cmd
    .command("cards <app-id>")
    .description("List an app's cards and when each is for → {entries}")
    .action(async (id: string, _opts, c: Command) => {
      const { baseUrl, entry } = readerOf(c);
      const found = await explained(baseUrl, () => entry({ apps: [id] }));
      const app = found.apps.find((one) => one.id === id);
      if (!app) throw new InputError(`You have no app ${id}. See \`${selfCommand()} app list\`.`);
      printJson({ entries: app.cards }, outputOptions(c));
    });

  cmd
    .command("connect [url]")
    .description("Add your apps to the Agents on this computer; run again to update")
    .option(
      "--app <app-id>",
      "connect this app (repeat for several) instead of the suggested ones",
      collect,
    )
    .option(
      "--lang <language>",
      "language of the skill: zh-CN | en-US (default: the platform's)",
      oneOf("--lang", ["zh-CN", "en-US"] as const),
    )
    .action(connect);

  cmd
    .command("disconnect")
    .description("Take out the skill and the connection that connect added")
    .action((_opts, c: Command) => disconnect(c));

  cmd
    .command("mcp")
    .description("The connection itself: an Agent client starts it, nobody runs it by hand")
    .action(relay);

  groupChildren(cmd, {
    READ: ["list", "cards"],
    RUN: ["mcp"],
    WRITE: ["connect", "disconnect"],
  });

  guide(
    cmd,
    `FROM ONE SENTENCE
  openbkn app connect https://your-platform      sign in if needed, then add the apps
  It connects the apps that have open tasks, or are published with a description. Name
  others with --app <app-id>, from \`openbkn app list\`.

WHAT IT WRITES, ON THIS COMPUTER ONLY
  A skill, ${ENTRY_NAME}, in ~/.agents/skills, linked into Claude Code, WorkBuddy and
  Codex where they are installed; and in each of them a connection of the same name, which
  starts \`openbkn app mcp\`. Neither holds a login or business data. Other skills and
  connections are left alone; \`disconnect\` takes out these two.

WHAT THE PERSON DOES
  Signs in in the browser, and allows the new connection in the client. Only the person
  confirms a card: there is no command for it.

WHEN SOMETHING CHANGED
  Run \`connect\` again after apps were added, renamed or removed, and after the platform
  was upgraded. The Agent is told so with the first list of tasks.`,
  );

  return group(cmd, "TOOLS & SKILLS");
}
