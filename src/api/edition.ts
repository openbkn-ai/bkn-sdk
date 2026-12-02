// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * Edition awareness. A platform below the edition a feature needs does not
 * serve it: the route is absent (a bare 404, or an HTML 404/502/503 from the
 * gateway when the whole service is not deployed), the MCP tool is not
 * registered, or the platform refuses with a stable error code. The table of
 * what needs which edition is `python/bkn_osdk/edition_routes.json`, shared with
 * the Python SDK so the two cannot drift; this module turns a failure into a
 * message that names the feature, the edition it needs and the platform's own,
 * read once per invocation from `GET /api/safe/v1/capabilities`.
 *
 * The rule that keeps this honest: an error is only rewritten when the
 * platform's edition was read and ranks below the minimum. If it cannot be
 * read, the original error stands.
 */
import table from "../../python/bkn_osdk/edition_routes.json";
import type { RequestContext } from "../types.js";
import { isDryRun } from "../utils/dry-run.js";
import { HttpError, ToolError, serverErrorCode } from "../utils/errors.js";
import { buildHeaders } from "./headers.js";
import { tlsFetch } from "./tls.js";

export type Edition = "community" | "professional" | "enterprise" | "industry";
/** The editions a feature can require: Community has nothing to require. */
export type RequiredEdition = "professional" | "enterprise";

const RANK: Record<Edition, number> = { community: 0, professional: 1, enterprise: 2, industry: 3 };

interface FeatureEntry {
  min: RequiredEdition;
  plural: boolean;
}
interface RouteEntry {
  pattern: string;
  feature: string;
  methods?: string[];
  statuses?: number[];
  codes?: string[];
  undeployed?: boolean;
}
interface CodeEntry {
  feature: string;
  status: number;
  orHigher?: boolean;
}
interface EditionTable {
  features: Record<string, FeatureEntry>;
  routes: RouteEntry[];
  tools: Record<string, string>;
  codes: Record<string, CodeEntry>;
}

const TABLE = table as EditionTable;
const ROUTES = TABLE.routes.map((entry) => ({ ...entry, re: new RegExp(entry.pattern) }));

/** What a request needs from the platform's edition. */
export interface EditionRequirement {
  feature: string;
  required: RequiredEdition;
  plural: boolean;
  orHigher: boolean;
}

function requirement(feature: string, orHigher = false): EditionRequirement | undefined {
  const entry = Object.hasOwn(TABLE.features, feature) ? TABLE.features[feature] : undefined;
  return entry ? { feature, required: entry.min, plural: entry.plural, orHigher } : undefined;
}

function isEdition(value: unknown): value is Edition {
  return typeof value === "string" && Object.hasOwn(RANK, value);
}

/** True when `current` ranks below `required`. */
function below(current: Edition, required: RequiredEdition): boolean {
  return RANK[current] < RANK[required];
}

function titleCase(edition: string): string {
  return edition.charAt(0).toUpperCase() + edition.slice(1);
}

/** "Eval requires the Enterprise edition; this platform is Professional." */
export function editionMessage(
  need: Pick<EditionRequirement, "feature" | "required" | "plural" | "orHigher">,
  current: Edition,
): string {
  const verb = need.plural ? "require" : "requires";
  const or = need.orHigher ? " or higher" : "";
  return `${need.feature} ${verb} the ${titleCase(need.required)} edition${or}; this platform is ${titleCase(current)}.`;
}

/**
 * The feature a request path belongs to when it is not part of Community, or
 * undefined for Community routes. `method` is only needed for the routes that
 * share a path with a Community read (role writes): without it those do not match.
 */
export function professionalFeature(pathname: string, method?: string): string | undefined {
  return routeRequirement(pathname, method)?.feature;
}

function routeRequirement(
  pathname: string,
  method: string | undefined,
  status = 404,
  body = "",
  gateway = false,
): EditionRequirement | undefined {
  const code = body ? serverErrorCode(body) : undefined;
  for (const entry of ROUTES) {
    if (!entry.re.test(pathname)) continue;
    if (entry.methods && !(method && entry.methods.includes(method.toUpperCase()))) continue;
    if (gateway) {
      // A proxy page: only a service the lower editions do not deploy at all can
      // be explained by the edition. A 504 or 408 means the service is routed.
      if (!entry.undeployed || ![404, 502, 503].includes(status)) continue;
    } else {
      if (!(entry.statuses ?? [404]).includes(status)) continue;
      if (entry.codes && !(code && entry.codes.includes(code))) continue;
    }
    return requirement(entry.feature);
  }
  return undefined;
}

const editions = new Map<string, Promise<Edition | undefined>>();

/**
 * The platform edition, read once per invocation and base URL. `undefined` when
 * it cannot be read (older platform, network error): callers then keep the
 * original error rather than guess.
 */
export function platformEdition(ctx: RequestContext): Promise<Edition | undefined> {
  const key = ctx.baseUrl;
  let hit = editions.get(key);
  if (!hit) {
    hit = readEdition(ctx);
    editions.set(key, hit);
  }
  return hit;
}

/** Forget cached editions (tests). */
export function resetEditionCache(): void {
  editions.clear();
}

async function readEdition(ctx: RequestContext): Promise<Edition | undefined> {
  try {
    const res = await tlsFetch(ctx, `${ctx.baseUrl}/api/safe/v1/capabilities`, {
      headers: buildHeaders(ctx),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return undefined;
    const body = JSON.parse(await res.text()) as { edition?: unknown };
    return isEdition(body.edition) ? body.edition : undefined;
  } catch {
    return undefined;
  }
}

/** The detail an edition error carries beyond the feature. */
interface EditionDetail {
  required?: RequiredEdition;
  current?: Edition;
  plural?: boolean;
  orHigher?: boolean;
}

/**
 * A feature the platform's edition does not include. Still an HttpError that
 * keeps the original status and body, so handlers that read `status` keep
 * working; `required` and `current` name the two editions. The CLI exits 1, not
 * the auth code, whatever the status was.
 */
export class EditionRequiredError extends HttpError {
  readonly feature: string;
  readonly required: RequiredEdition;
  readonly current: Edition;

  constructor(feature: string, original: HttpError, detail: EditionDetail = {}) {
    super(original.status, original.statusText, original.body, original.hint, original.gateway);
    this.name = "EditionRequiredError";
    this.feature = feature;
    this.required = detail.required ?? "professional";
    this.current = detail.current ?? "community";
    this.message = editionMessage(
      {
        feature,
        required: this.required,
        plural: detail.plural ?? true,
        orHigher: detail.orHigher ?? false,
      },
      this.current,
    );
  }
}

/**
 * Return `err` unchanged unless the platform's edition (which must be readable)
 * ranks below what the request needs, in which case return an
 * {@link EditionRequiredError}. Three signals, all checked against the same
 * rule: the platform's own refusal code, a route the edition does not serve
 * (404, or a gateway page when the service is not deployed), and the 501s a
 * missing extension answers with. Never throws.
 */
export async function explainEditionError(
  ctx: RequestContext,
  url: URL | string,
  err: HttpError,
  method?: string,
): Promise<HttpError> {
  if (isDryRun()) return err;
  const gateway = err.gateway || looksHtml(err.body);
  const pathname = typeof url === "string" ? new URL(url).pathname : url.pathname;
  const need = requirementFor(pathname, method, err.status, err.body, gateway);
  if (!need) return err;
  const current = await platformEdition(ctx);
  if (!current || !below(current, need.required)) return err;
  return new EditionRequiredError(need.feature, err, { ...need, current });
}

/** What a refusal needs: the platform's own refusal code first, then the route. */
function requirementFor(
  pathname: string,
  method: string | undefined,
  status: number,
  body: string,
  gateway: boolean,
): EditionRequirement | undefined {
  const code = gateway ? undefined : serverErrorCode(body);
  const byCode = code && Object.hasOwn(TABLE.codes, code) ? TABLE.codes[code] : undefined;
  if (byCode && byCode.status === status) return requirement(byCode.feature, byCode.orHigher);
  return routeRequirement(pathname, method, status, body, gateway);
}

/** @deprecated Kept for callers of the 404-only name; see {@link explainEditionError}. */
export const explainProfessional404 = explainEditionError;

function looksHtml(body: string): boolean {
  return /^\s*(<!doctype html|<html)/i.test(body.slice(0, 200));
}

/** Build the HttpError for a failed raw-fetch response, edition-aware. */
export async function httpErrorFor(
  ctx: RequestContext,
  url: URL | string,
  res: { status: number; statusText: string },
  body: string,
  method?: string,
): Promise<HttpError> {
  return explainEditionError(ctx, url, new HttpError(res.status, res.statusText, body), method);
}

/** The edition a Context Loader MCP tool needs, or undefined for tools every edition has. */
export function professionalToolFeature(toolName: string): string | undefined {
  return toolRequirement(toolName)?.feature;
}

function toolRequirement(toolName: string): EditionRequirement | undefined {
  return Object.hasOwn(TABLE.tools, toolName)
    ? requirement(TABLE.tools[toolName] as string)
    : undefined;
}

/** An MCP tool the platform's edition does not register. Still a ToolError. */
export class EditionRequiredToolError extends ToolError {
  readonly feature: string;
  readonly required: RequiredEdition;
  readonly current: Edition;

  constructor(feature: string, toolName: string, original: ToolError, detail: EditionDetail = {}) {
    const required = detail.required ?? "professional";
    const current = detail.current ?? "community";
    super(
      `${editionMessage({ feature, required, plural: detail.plural ?? true, orHigher: false }, current).slice(0, -1)} (tool ${toolName} is not available).`,
      original.code,
    );
    this.name = "EditionRequiredToolError";
    this.feature = feature;
    this.required = required;
    this.current = current;
    this.cause = original;
  }
}

const TOOL_MISSING = /not found|unknown tool|no such tool|unsupported tool|not registered/i;

/**
 * Return `err` unchanged unless a tool of a higher edition failed as unknown on
 * a platform whose (readable) edition is below it. Never throws.
 */
export async function explainProfessionalToolError(
  ctx: RequestContext,
  toolName: string,
  err: unknown,
): Promise<unknown> {
  if (!(err instanceof ToolError) || isDryRun() || !TOOL_MISSING.test(err.message)) return err;
  const need = toolRequirement(toolName);
  if (!need) return err;
  const current = await platformEdition(ctx);
  if (!current || !below(current, need.required)) return err;
  return new EditionRequiredToolError(need.feature, toolName, err, { ...need, current });
}

/**
 * The hint a raw `call` prints on stderr when a refusal is an edition gap on a
 * platform below it, judged as {@link explainEditionError} judges it (refusal
 * code, route, gateway page); undefined otherwise. The raw status and body are
 * left to the caller untouched.
 */
export async function professionalCallHint(
  ctx: RequestContext,
  pathname: string,
  status: number,
  method?: string,
  body = "",
  contentType = "",
): Promise<string | undefined> {
  if (isDryRun()) return undefined;
  const gateway = /text\/html/i.test(contentType) || looksHtml(body);
  const need = requirementFor(pathname, method, status, body, gateway);
  if (!need) return undefined;
  const current = await platformEdition(ctx);
  if (!current || !below(current, need.required)) return undefined;
  const why =
    status === 404 && !gateway
      ? `HTTP ${status} means the route is not part of it`
      : gateway
        ? `HTTP ${status} came from the gateway: the service is not deployed`
        : `HTTP ${status}`;
  return `${editionMessage(need, current).slice(0, -1)} (${why}).`;
}
