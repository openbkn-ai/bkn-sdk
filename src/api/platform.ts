// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * What platform is this? Its version, its edition and what it can do.
 *
 * Two reads, each degrading on its own:
 *
 * - `GET /api/bkn-backend/v1/health` names the platform version. It needs no
 *   credential, so none is sent.
 * - `GET /api/safe/v1/capabilities` names the edition, the licence state and the
 *   capabilities. Any authenticated user may read it.
 *
 * Both go straight through `tlsFetch` rather than the typed `request()`, so the
 * version preflight does not stand in front of them: a command that exists to
 * diagnose a version mismatch must work against a mismatched platform. The
 * capabilities read still renews a stored login's token, before the send when
 * it is about to expire and once after a 401, as every other authenticated
 * request does. Both target the configured base URL only, so no credential
 * reaches a new origin. `--dry-run` still holds, because `tlsFetch` is where
 * the preview happens.
 */
import pkg from "../../package.json" with { type: "json" };
import type { RequestContext } from "../types.js";
import { DryRunSignal } from "../utils/dry-run.js";
import { authFetch } from "./auth-fetch.js";
import { buildHeaders } from "./headers.js";
import { tlsFetch } from "./tls.js";
import { baseVersion, serverVersionOf } from "./version-check.js";

const HEALTH_PATH = "/api/bkn-backend/v1/health";
const CAPABILITIES_PATH = "/api/safe/v1/capabilities";
const TIMEOUT_MS = 5_000;

export interface PlatformInfo {
  baseUrl: string;
  /** This SDK's own version. */
  sdkVersion: string;
  /** The platform's `ServerVersion`; absent when health could not be read. */
  platformVersion?: string;
  /** Whether the base SemVer matches the SDK's, as the preflight judges it. Absent when unknown. */
  compatible?: boolean;
  /** `community | professional | enterprise | industry`; absent when capabilities could not be read. */
  edition?: string;
  licensed?: boolean;
  /** Licence state, e.g. `valid`, `grace`, `fallback_community`, `unlicensed`. */
  state?: string;
  /** What this deployment can do right now. The list to decide on. */
  capabilities?: string[];
  /** The licence's raw feature list. Display only: never decide on it. */
  features?: string[];
  limits?: Record<string, number>;
  /** Paid capabilities compiled into this build, whether or not the licence covers them. */
  extensions?: string[];
  /** Why `platformVersion` is absent. */
  versionError?: string;
  /** Why the edition fields are absent. */
  editionError?: string;
}

type Read = { ok: true; payload: unknown } | { ok: false; reason: string };

async function readJson(ctx: RequestContext, path: string, authenticated: boolean): Promise<Read> {
  try {
    const send = (headers: Record<string, string>) =>
      tlsFetch(ctx, `${ctx.baseUrl}${path}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    // authFetch renews a stored login's token as request() does. The headers are
    // built per send, so a retry after a renewal carries the new token.
    const res =
      authenticated && ctx.token
        ? await authFetch(ctx, () => send(buildHeaders(ctx)))
        : await send({ accept: "application/json" });
    const body = await res.text();
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? " (not signed in, or the token was refused)"
          : res.status === 404
            ? " (not served by this platform)"
            : "";
      return { ok: false, reason: `GET ${path} returned HTTP ${res.status}${hint}` };
    }
    try {
      return { ok: true, payload: JSON.parse(body) };
    } catch {
      return { ok: false, reason: `GET ${path} did not return JSON` };
    }
  } catch (error) {
    // A dry run ends the command; it is not an unreachable platform.
    if (error instanceof DryRunSignal) throw error;
    return {
      ok: false,
      reason: `GET ${path} failed: ${error instanceof Error ? error.message : "request failed"}`,
    };
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Read the platform's version and edition. Never throws for an unreadable part. */
export async function platformInfo(ctx: RequestContext): Promise<PlatformInfo> {
  const info: PlatformInfo = { baseUrl: ctx.baseUrl, sdkVersion: pkg.version };

  const health = await readJson(ctx, HEALTH_PATH, false);
  if (!health.ok) {
    info.versionError = health.reason;
  } else {
    const version = serverVersionOf(health.payload);
    if (!version) {
      info.versionError = `GET ${HEALTH_PATH} did not return a ServerVersion`;
    } else {
      info.platformVersion = version;
      const server = baseVersion(version);
      const sdk = baseVersion(pkg.version);
      if (server && sdk) info.compatible = server === sdk;
      else info.versionError = `'${version}' is not valid SemVer, so compatibility is unknown`;
    }
  }

  const caps = await readJson(ctx, CAPABILITIES_PATH, true);
  if (!caps.ok) {
    info.editionError = caps.reason;
  } else if (!caps.payload || typeof caps.payload !== "object" || Array.isArray(caps.payload)) {
    info.editionError = `GET ${CAPABILITIES_PATH} did not return an object`;
  } else {
    const body = caps.payload as Record<string, unknown>;
    if (typeof body.edition !== "string") {
      info.editionError = `GET ${CAPABILITIES_PATH} did not return an edition`;
    } else {
      info.edition = body.edition;
      if (typeof body.licensed === "boolean") info.licensed = body.licensed;
      if (typeof body.state === "string") info.state = body.state;
      info.capabilities = strings(body.capabilities);
      info.features = strings(body.features);
      info.extensions = strings(body.extensions);
      if (body.limits && typeof body.limits === "object" && !Array.isArray(body.limits)) {
        info.limits = Object.fromEntries(
          Object.entries(body.limits).filter(([, v]) => typeof v === "number"),
        ) as Record<string, number>;
      }
    }
  }
  return info;
}
