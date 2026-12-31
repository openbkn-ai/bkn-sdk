// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * What `openbkn app connect` set up: whose apps, on which platform. The
 * clients' own configuration only says "start `openbkn app mcp`"; everything
 * else is read from here each time, so connecting again needs no new entry in
 * them. No secrets: the login stays where `auth login` saved it.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./store.js";

export interface AppConnection {
  baseUrl: string;
  userId: string;
  /** Skip TLS verification, as asked for with `-k`. */
  insecure?: boolean;
  /** The language asked for; the platform's own without it. */
  language?: string;
  /** The connected apps. */
  apps: string[];
  /** The person named the apps, so newly suggested ones are not added. */
  named: boolean;
  /** The apps suggested when connecting: any other one since is news. */
  suggested: string[];
  /** The skill's digest; empty when the platform could not tell. */
  digest: string;
  mcpPath: string;
  /**
   * The platform's answers to `initialize` and `tools/list`, given in its
   * place while it cannot be reached or the login has expired. Without them a
   * client drops the connection, and nobody learns why.
   */
  offline: Record<string, unknown>;
}

const file = () => join(configDir(), "app-connection.json");

export function readAppConnection(): AppConnection | undefined {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as AppConnection;
  } catch {
    return undefined;
  }
}

/** Replaces the record in one step: a client may be reading it. */
export function writeAppConnection(connection: AppConnection): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const next = `${file()}.${process.pid}`;
  writeFileSync(next, `${JSON.stringify(connection, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, file());
}

export function deleteAppConnection(): void {
  rmSync(file(), { force: true });
}
