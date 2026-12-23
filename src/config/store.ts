// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Local config + token store under `~/.bkn/` (override: `BKN_CONFIG_DIR`).
 *
 * Multi-user by design, aligned with the
 * legacy layout — reimplemented slim, no legacy-migration paths:
 *
 *   <root>/state.json                      (or profiles/<BKN_PROFILE>/state.json)
 *   <root>/platforms/<base64url(baseUrl)>/version-check.json
 *   <root>/platforms/<base64url(baseUrl)>/users/<userId>/token.json
 *   <root>/platforms/<base64url(baseUrl)>/users/<userId>/config.json
 *
 * Active platform + per-platform active user live in state.json, so several
 * accounts on one platform coexist and `--user` can switch between them.
 * Pure functions — nothing runs at import time.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { decodeJwt } from "../auth/jwt.js";

export interface TokenConfig {
  baseUrl: string;
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresAt?: string;
  /** Login name persisted at login time (fallback when JWT lacks claims). */
  username?: string;
  /** Human-readable name from userinfo. */
  displayName?: string;
  /**
   * Skip TLS verification for this platform (saved by `auth login -k`), so a
   * self-signed platform needn't repeat `-k` on every command. The opt-out is
   * applied per request via an undici dispatcher (see api/tls.ts) and is scoped
   * to this platform's requests — it never touches the global TLS setting or a
   * library consumer's unrelated traffic.
   */
  tlsInsecure?: boolean;
}

/** Per-platform, per-user non-auth settings. */
export interface PlatformConfig {
  /**
   * The last conversation the managed lifecycle opened for this identity, so
   * consecutive commands file their evidence under one thread instead of a new
   * one each time.
   *
   * Only the conversation. An interaction is one turn and carries a short
   * lease, so reusing one across commands would both expire and file separate
   * turns as the same one — each command opens its own inside this conversation.
   */
  conversationId?: string;
  /** When it was opened, so `openbkn context conversation` can report its age. */
  conversationOpenedAt?: string;
}

/** Non-sensitive, platform-scoped CLI version-check cache. */
export interface VersionCheckCache {
  serverVersion: string;
  checkedAt: string;
}

interface StoreState {
  currentPlatform?: string;
  /** baseUrl → active userId. */
  activeUsers?: Record<string, string>;
}

const PROFILE_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A userId becomes a path segment under the store — it must not escape it. */
const USER_ID_RE = /^[A-Za-z0-9._@-]{1,128}$/;
const IS_WIN = process.platform === "win32";

export function configDir(): string {
  return process.env.BKN_CONFIG_DIR ?? join(homedir(), ".bkn");
}

function profileName(): string | null {
  const raw = process.env.BKN_PROFILE?.trim();
  if (!raw) return null;
  if (!PROFILE_RE.test(raw)) {
    throw new Error(`BKN_PROFILE='${raw}' is invalid. Use 1-64 chars from [A-Za-z0-9_-].`);
  }
  return raw;
}

function statePath(): string {
  const profile = profileName();
  return profile
    ? join(configDir(), "profiles", profile, "state.json")
    : join(configDir(), "state.json");
}

function encodeKey(baseUrl: string): string {
  return Buffer.from(baseUrl, "utf8").toString("base64url");
}

function platformDir(baseUrl: string): string {
  return join(configDir(), "platforms", encodeKey(baseUrl));
}

function userDir(baseUrl: string, userId: string): string {
  return join(platformDir(baseUrl), "users", userId);
}

/**
 * userId from the token's JWT `sub` (id_token first), else "default".
 *
 * The `sub` is attacker-supplied — the JWT is never signature-checked — and it
 * becomes a path segment under `userDir`. An unconstrained one escapes the
 * store: `sub: "../../<other-platform>/users/default"` overwrites another
 * platform's saved token, so the victim's later commands there authenticate as
 * whoever issued this token. Constrain it the way BKN_PROFILE is constrained.
 */
export function userIdFromToken(token: TokenConfig): string {
  const sub = decodeJwt(token.idToken ?? "")?.sub ?? decodeJwt(token.accessToken)?.sub;
  if (sub === undefined) return "default";
  if (typeof sub !== "string" || !USER_ID_RE.test(sub) || sub === "." || sub === "..") {
    throw new Error(
      `Token subject '${String(sub)}' is not a usable user id (expected 1-128 chars from [A-Za-z0-9._@-]). Refusing to store this token.`,
    );
  }
  return sub;
}

// ---- state ----------------------------------------------------------------

function readState(): StoreState {
  return readJson<StoreState>(statePath()) ?? {};
}

function writeState(state: StoreState): void {
  writeJson(statePath(), state);
}

export function activePlatform(): string | undefined {
  return readState().currentPlatform;
}

export function setActivePlatform(baseUrl: string): void {
  writeState({ ...readState(), currentPlatform: baseUrl });
}

export function activeUserId(baseUrl: string): string | undefined {
  return readState().activeUsers?.[baseUrl];
}

export function setActiveUser(baseUrl: string, userId: string): void {
  const state = readState();
  writeState({ ...state, activeUsers: { ...state.activeUsers, [baseUrl]: userId } });
}

// ---- tokens (user-scoped) --------------------------------------------------

/** Read the active user's token for a platform (or a specific userId). */
export function readToken(
  baseUrl: string,
  userId = activeUserId(baseUrl),
): TokenConfig | undefined {
  if (!userId) return undefined;
  return readJson<TokenConfig>(join(userDir(baseUrl, userId), "token.json")) ?? undefined;
}

/** Persist a token under its derived userId and make it the active user. */
export function writeToken(baseUrl: string, token: TokenConfig): string {
  const userId = userIdFromToken(token);
  replaceToken(baseUrl, userId, token);
  setActiveUser(baseUrl, userId);
  return userId;
}

/**
 * Persist a renewed token where the login was read from. The active user stays
 * as it is: switching the default identity as a side effect of a renewal would
 * outlive the command, and undo an `auth switch` made while it ran.
 */
export function replaceToken(baseUrl: string, userId: string, token: TokenConfig): void {
  writeJson(join(userDir(baseUrl, userId), "token.json"), token, 0o600);
}

/** The holder of a login lock shows this often that it is alive … */
const LOCK_BEAT_MS = 1_000;
/** … so a lock silent for this long was left behind by a killed process. */
const LOCK_STALE_MS = 5_000;
/** Longer than one renewal can take, so only a queue of failing ones reaches it. */
const LOCK_WAIT_MS = 45_000;

/**
 * Run `fn` while no other process does the same for this saved login. Throws,
 * without running it, when the lock cannot be had: the store is read-only, or
 * other processes kept it for {@link LOCK_WAIT_MS}.
 */
export async function withLoginLock<T>(
  baseUrl: string,
  userId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lock = join(userDir(baseUrl, userId), "renew.lock");
  const giveUpAt = Date.now() + LOCK_WAIT_MS;
  while (!tryLock(lock)) {
    if (Date.now() > giveUpAt) {
      throw new Error("another process is still renewing this login");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const beat = setInterval(() => {
    try {
      utimesSync(lock, new Date(), new Date());
    } catch {
      // The store was removed; there is nothing left to keep.
    }
  }, LOCK_BEAT_MS);
  try {
    return await fn();
  } finally {
    clearInterval(beat);
    rmSync(lock, { force: true });
  }
}

/** Take the lock, or report that another process holds it. */
function tryLock(lock: string): boolean {
  try {
    writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const heldSince = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
  if (heldSince !== undefined && Date.now() - heldSince > LOCK_STALE_MS) {
    rmSync(lock, { force: true });
  }
  return false;
}

export function deleteToken(baseUrl: string, userId = activeUserId(baseUrl)): boolean {
  if (!userId) return false;
  const path = join(userDir(baseUrl, userId), "token.json");
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

// ---- per-platform/user config ---------------------------------------------

export function readPlatformConfig(
  baseUrl: string,
  userId = activeUserId(baseUrl),
): PlatformConfig {
  if (!userId) return {};
  const stored = readJson<Record<string, unknown>>(join(userDir(baseUrl, userId), "config.json"));
  if (!stored) return {};
  return {
    ...(typeof stored.conversationId === "string" ? { conversationId: stored.conversationId } : {}),
    ...(typeof stored.conversationOpenedAt === "string"
      ? { conversationOpenedAt: stored.conversationOpenedAt }
      : {}),
  };
}

function isVersionCheck(value: unknown): value is VersionCheckCache {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.serverVersion === "string" && typeof candidate.checkedAt === "string";
}

/** Read the shared (not identity-scoped) CLI platform-version cache. */
export function readVersionCheckCache(baseUrl: string): VersionCheckCache | undefined {
  const cached = readJson<unknown>(join(platformDir(baseUrl), "version-check.json"));
  return isVersionCheck(cached) ? cached : undefined;
}

/** Persist a successful CLI platform-version check without storing credentials. */
export function writeVersionCheckCache(baseUrl: string, cache: VersionCheckCache): void {
  writeJson(join(platformDir(baseUrl), "version-check.json"), cache);
}

export function writePlatformConfig(baseUrl: string, config: PlatformConfig): void {
  const userId = activeUserId(baseUrl) ?? "default";
  writeJson(join(userDir(baseUrl, userId), "config.json"), config);
}

/**
 * Merge one field into the stored config, leaving the rest alone.
 *
 * `writePlatformConfig` replaces the whole file, which was harmless while it
 * held a single field: the moment a second one exists, setting either would
 * erase the other. Callers changing one setting want this.
 *
 * A field set to `undefined` is removed, so a caller can forget one without
 * rewriting the file itself.
 */
export function updatePlatformConfig(baseUrl: string, patch: PlatformConfig): void {
  const userId = activeUserId(baseUrl) ?? "default";
  const merged = { ...readPlatformConfig(baseUrl, userId), ...patch };
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined) delete (merged as Record<string, unknown>)[k];
  }
  writeJson(join(userDir(baseUrl, userId), "config.json"), merged);
}

// ---- enumeration -----------------------------------------------------------

export interface PlatformUser {
  userId: string;
  username?: string;
  displayName?: string;
}

export interface PlatformEntry {
  baseUrl: string;
  users: PlatformUser[];
  activeUserId?: string;
}

/** Enumerate saved platforms and their users by scanning the store. */
export function listPlatforms(): PlatformEntry[] {
  const root = join(configDir(), "platforms");
  if (!existsSync(root)) return [];
  const state = readState();
  const out: PlatformEntry[] = [];
  for (const key of readdirSync(root)) {
    const baseUrl = decodeKey(key);
    if (!baseUrl) continue;
    const usersRoot = join(root, key, "users");
    if (!existsSync(usersRoot)) continue;
    const users: PlatformUser[] = [];
    for (const userId of readdirSync(usersRoot)) {
      const token = readJson<TokenConfig>(join(usersRoot, userId, "token.json"));
      if (token) users.push({ userId, username: token.username, displayName: token.displayName });
    }
    if (users.length > 0) {
      out.push({ baseUrl, users, activeUserId: state.activeUsers?.[baseUrl] });
    }
  }
  return out;
}

/**
 * Map a `--user` value — a stored user id OR the username saved at login — to a
 * user id, or null when nothing matches. Callers decide what a miss means; the
 * one thing none of them may do is fall back to the active user, since the
 * point of naming a user is to not act as a different one.
 */
export function findUserId(baseUrl: string, userOrName: string): string | null {
  const users = listPlatforms().find((p) => p.baseUrl === baseUrl)?.users ?? [];
  const match =
    users.find((u) => u.userId === userOrName) ??
    users.find((u) => (u.username ?? u.displayName) === userOrName);
  return match?.userId ?? null;
}

/** Saved users for a platform, for building a "did you mean" list. */
export function usersOfPlatform(baseUrl: string): PlatformUser[] {
  return listPlatforms().find((p) => p.baseUrl === baseUrl)?.users ?? [];
}

function decodeKey(key: string): string | null {
  try {
    const b64 = key.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return null;
  }
}

// ---- low-level fs ----------------------------------------------------------

function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function writeJson(path: string, value: unknown, mode = 0o600): void {
  const dir = path.slice(0, path.lastIndexOf("/")) || ".";
  mkdirSync(dir, { recursive: true, ...(IS_WIN ? {} : { mode: 0o700 }) });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, IS_WIN ? {} : { mode });
  if (!IS_WIN) chmodSync(path, mode);
}
