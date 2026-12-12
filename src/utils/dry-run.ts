// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

/**
 * `--dry-run` — show the request a command would send, and send nothing.
 *
 * A caller assembling a body (`--args`, `--body`, an MCP tool call) otherwise
 * learns whether they got it right by watching the platform reject it. This
 * stops at the last moment before the wire and prints what would have gone out,
 * so a wrong shape costs a read instead of a round trip and a 400.
 *
 * The switch is process-wide because it belongs to one CLI invocation; the SDK
 * never turns it on.
 */

import { Decimal, parsePreciseJSON } from "./json-bigint.js";

let enabled = false;
let suppressed = 0;

/** Turn on request preview for this process. */
export function enableDryRun(): void {
  enabled = true;
}

export function isDryRun(): boolean {
  return enabled;
}

/**
 * Run something without previewing it: the exchanges a caller is not asking
 * about, such as an MCP handshake, so the preview lands on the request they
 * typed. Token refresh takes the other road — it rotates a stored credential,
 * so under a dry run it does not happen at all.
 */
export async function withoutPreview<T>(fn: () => Promise<T>): Promise<T> {
  suppressed += 1;
  try {
    return await fn();
  } finally {
    suppressed -= 1;
  }
}

export interface PreviewedRequest {
  dryRun: true;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

/** Thrown instead of sending; the CLI entry point prints it and exits cleanly. */
export class DryRunSignal extends Error {
  readonly request: PreviewedRequest;

  constructor(request: PreviewedRequest) {
    super("dry run: request not sent");
    this.name = "DryRunSignal";
    this.request = request;
  }
}

/** Whatever shape a caller passes headers in. */
type HeaderInput = Headers | Record<string, string> | Array<[string, string]> | undefined;
const SECRET_HEADER = /authorization|cookie|token|api[-_]key/i;

/** Header values that identify the caller are replaced, never printed. */
function redact(headers: HeaderInput): Record<string, string> {
  const out: Record<string, string> = {};
  const entries =
    headers instanceof Headers
      ? [...headers.entries()]
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers ?? {});
  for (const [k, v] of entries) {
    const key = String(k);
    out[key] = SECRET_HEADER.test(key) ? "<redacted>" : String(v);
  }
  return out;
}

/** Field names whose value is a credential wherever it appears. */
const SECRET_FIELDS = new Set([
  "bkn_token",
  "token",
  "access_token",
  "refresh_token",
  "run_token",
  "task_token",
  "password",
  "secret",
  "api_key",
]);
const SECRET_API_QUERY_PARAMETERS = new Set([
  ...Array.from(SECRET_FIELDS, (name) => name.replaceAll("_", "")),
  "clientsecret",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Catalog and API Resource configuration variables use value/sensitive wrappers. */
function redactCatalogVariables(variables: unknown): unknown {
  if (!isRecord(variables)) return "<redacted>";
  return Object.fromEntries(
    Object.entries(variables).map(([name, spec]) => {
      if (
        !/^[A-Za-z][A-Za-z0-9_]*$/.test(name) ||
        !isRecord(spec) ||
        Object.keys(spec).some((key) => key !== "value" && key !== "sensitive") ||
        (Object.hasOwn(spec, "sensitive") && typeof spec.sensitive !== "boolean") ||
        (!Object.hasOwn(spec, "value") && spec.sensitive !== true) ||
        (Object.hasOwn(spec, "value") && (spec.value === null || spec.value === undefined)) ||
        (spec.sensitive === true && Object.hasOwn(spec, "value") && typeof spec.value !== "string")
      ) {
        return [name, "<redacted>"];
      }
      const secret = spec.sensitive === true || SECRET_FIELDS.has(name.toLowerCase());
      return [
        name,
        Object.fromEntries(
          Object.entries(spec).map(([key, value]) => [
            key,
            key === "value" ? (secret ? "<redacted>" : redactBody(value)) : value,
          ]),
        ),
      ];
    }),
  );
}

function redactAPIQueryParameter(parameter: unknown): unknown {
  if (!isRecord(parameter) || typeof parameter.name !== "string") return redactBody(parameter);
  const name = parameter.name
    .trim()
    .toLowerCase()
    .replace(/^x[_-]?/, "")
    .replace(/[-_]/g, "");
  if (!SECRET_API_QUERY_PARAMETERS.has(name)) return redactBody(parameter);
  return Object.fromEntries(
    Object.entries(parameter).map(([key, value]) => [
      key,
      key === "value" || key === "default_value" ? "<redacted>" : redactBody(value),
    ]),
  );
}

function redactAPIRequest(request: Record<string, unknown>): unknown {
  return Object.fromEntries(
    Object.entries(request).map(([key, value]) => {
      if (key === "headers" && value != null) {
        // API Resource authors can pass credentials under any header name.
        const headers = isRecord(value)
          ? Object.fromEntries(Object.keys(value).map((name) => [name, "<redacted>"]))
          : "<redacted>";
        return [key, headers];
      }
      if (key === "parameters" && Array.isArray(value)) {
        return [key, value.map(redactAPIQueryParameter)];
      }
      return [key, redactBody(value)];
    }),
  );
}

/**
 * The same rule as headers, applied to the body: a credential can travel as a
 * field too — `sandbox run --pass-token` puts one in `bkn_token` so the
 * sandbox can call BKN as the caller — and a preview is something a caller
 * pastes into a terminal, an issue, or a log.
 */
function redactBody(body: unknown, configuration?: "connector_config" | "api_definition"): unknown {
  if (body instanceof Decimal) return body;
  if (Array.isArray(body)) return body.map((value) => redactBody(value));
  if (!body || typeof body !== "object") return body;
  const source = body as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(source).map(([key, value]) => {
      if (key === "variables" && configuration) {
        return [key, redactCatalogVariables(value)];
      }
      if (configuration === "api_definition" && key === "request" && isRecord(value)) {
        return [key, redactAPIRequest(value)];
      }
      if (
        configuration === "connector_config" &&
        key === "request" &&
        isRecord(value) &&
        isRecord(value.headers)
      ) {
        const { headers, ...request } = value;
        const redactedHeaders = Object.fromEntries(
          Object.entries(headers).map(([name, entry]) => [
            name,
            SECRET_HEADER.test(name) ? "<redacted>" : redactBody(entry),
          ]),
        );
        return [
          key,
          { ...(redactBody(request) as Record<string, unknown>), headers: redactedHeaders },
        ];
      }
      if (key === "connector_config" || key === "api_definition") {
        return [
          key,
          value === null ? null : isRecord(value) ? redactBody(value, key) : "<redacted>",
        ];
      }
      return [key, SECRET_FIELDS.has(key.toLowerCase()) ? "<redacted>" : redactBody(value)];
    }),
  );
}

/**
 * Stop here when previewing. `body` is parsed back from JSON where possible so
 * the preview shows the structure a caller is checking, not an escaped string.
 */
export function previewRequest(input: {
  method: string;
  url: string | URL;
  headers?: HeaderInput;
  body?: unknown;
}): void {
  if (!enabled || suppressed > 0) return;
  let body = input.body;
  if (typeof body === "string") {
    try {
      body = parsePreciseJSON(body);
    } catch {
      // A multipart or plain-text body stays as it is.
    }
  }
  const path = String(input.url).split("?")[0] ?? "";
  if (isRecord(body) && /\/knowledge-networks\/[^/]+\/evals\//.test(path)) {
    if (isRecord(body.authorization)) body = { ...body, authorization: "<redacted>" };
    if (path.endsWith("/authorization/complete") && isRecord(body)) {
      body = {
        ...body,
        ...(Object.hasOwn(body, "code") ? { code: "<redacted>" } : {}),
        ...(Object.hasOwn(body, "state") ? { state: "<redacted>" } : {}),
      };
    }
  }
  throw new DryRunSignal({
    dryRun: true,
    method: input.method,
    url: String(input.url),
    headers: redact(input.headers),
    ...(body === undefined ? {} : { body: redactBody(body) }),
  });
}
