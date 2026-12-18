// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import Ajv from "ajv";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { createClient } from "../../src/client.js";
import { bknCommand } from "../../src/commands/bkn.js";
import { availabilityOf } from "../../src/commands/probe.js";
import {
  type ObjectMetricDefinitionV1,
  getObjectMetricAuthoringSchema,
  getObjectMetricExample,
} from "../../src/index.js";

afterEach(() => vi.restoreAllMocks());

describe("public Object Metric V1 authoring", () => {
  const schema = getObjectMetricAuthoringSchema();
  const validate = new Ajv({ strict: false, allErrors: true }).compile(schema);

  it.each(["atomic", "derived", "composite"] as const)("ships a complete %s example", (kind) => {
    const definition: ObjectMetricDefinitionV1 = getObjectMetricExample(kind);
    expect(definition.metric_type).toBe(kind);
    expect(validate(definition), JSON.stringify(validate.errors)).toBe(true);
  });

  it("rejects malformed definitions and mismatched specification kinds", () => {
    const atomic = getObjectMetricExample("atomic");
    expect(validate({ ...atomic, metric_type: "composite" })).toBe(false);
    expect(validate({ ...atomic, calculation_scope: "object_instance" })).toBe(false);
    const broken = structuredClone(atomic);
    delete (broken.lifecycle as Partial<ObjectMetricDefinitionV1["lifecycle"]>)
      .unit_registry_version;
    expect(validate(broken)).toBe(false);
  });

  it("leaves deployment-specific registry values to the remote validator", () => {
    const definition = getObjectMetricExample("atomic");
    expect(definition.specification.kind).toBe("atomic");
    const futureDefinition = {
      ...definition,
      specification: {
        kind: "atomic",
        measure: { aggregation: "new_registered_aggregation" },
      },
    };
    expect(validate(futureDefinition), JSON.stringify(validate.errors)).toBe(true);
  });

  it("prints schema and example without contacting a deployment", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const cli = new Command();
    cli.addCommand(bknCommand());
    await cli.parseAsync(["bkn", "object-metric", "schema"], { from: "user" });
    expect(JSON.parse(String(stdout.mock.calls.at(-1)?.[0]))).toEqual(schema);
    const other = new Command();
    other.addCommand(bknCommand());
    await other.parseAsync(["bkn", "object-metric", "example", "derived"], { from: "user" });
    expect(JSON.parse(String(stdout.mock.calls.at(-1)?.[0]))).toEqual(
      getObjectMetricExample("derived"),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(availabilityOf("bkn object-metric schema", undefined)).toEqual({ available: true });
    const community = {
      baseUrl: "https://metric.example",
      checkedAt: "2026-12-18",
      services: {
        "bkn-backend": { available: true },
        "object-metrics": { available: false, reason: "HTTP 404" },
      },
      mcpTools: [],
    };
    expect(availabilityOf("bkn object-metric schema", community)).toEqual({ available: true });
    expect(availabilityOf("bkn object-metric create", community)).toMatchObject({
      available: false,
      reason: "object-metrics: HTTP 404",
    });
  });

  it("forwards draft selectors and optimistic concurrency fields", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) =>
        Response.json(String(url).endsWith("/health") ? { ServerVersion: pkg.version } : {}),
      );
    const client = createClient({
      baseUrl: "https://metric.example",
      token: "fixture",
    });
    await client.kn.objectMetricGet("kn", "metric", {
      knVersion: "draft",
      draftRevision: 6n,
      version: 1,
    });
    await client.kn.objectMetricUpdate("kn", "metric", getObjectMetricExample("atomic"), {
      version: 1,
      ifMatch: "rev-1",
    });
    await client.kn.objectMetricDeleteDraft("kn", "metric", {
      version: 1,
      expectedDraftRevision: 6n,
    });
    const calls = fetch.mock.calls.filter(([url]) => String(url).includes("object-metrics"));
    expect(new URL(String(calls[0]?.[0])).searchParams.get("kn_version")).toBe("draft");
    expect(new URL(String(calls[0]?.[0])).searchParams.get("draft_revision")).toBe("6");
    expect(new Headers(calls[1]?.[1]?.headers).get("If-Match")).toBe("rev-1");
    expect(new URL(String(calls[2]?.[0])).searchParams.get("expected_draft_revision")).toBe("6");
  });
});
