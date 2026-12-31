// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { afterEach, describe, expect, it, vi } from "vitest";
import { admin } from "../../src/resources/admin.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});

afterEach(() => vi.unstubAllGlobals());

describe("automatic data permission administration", () => {
  it("sends the complete configuration and expected revisions without rewriting identity keys", async () => {
    const configuration = {
      objects: [
        {
          object_type_ref: "sales/customer",
          model_version: "sha256:model",
          namespace: { source: "local" as const },
          dimensions: {
            department: {
              property: "dept_code",
              identity: "department_code" as const,
              type: "string" as const,
            },
          },
        },
      ],
      templates: [
        {
          id: "department-rule",
          name: "Department rule",
          local_only: true,
          base_operations: ["delete" as const],
          base_effect: "deny" as const,
          rows: {
            namespace: { source: "local" as const },
            groups: [[{ dimension: "department", scope: "direct_departments" as const }]],
          },
        },
      ],
      bindings: [
        {
          id: "department-binding",
          template_id: "department-rule",
          object_type_refs: ["sales/customer"],
          subject: { type: "department" as const, id: "sales", descendants: true },
        },
      ],
    };
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            draft_revision: 4,
            published_revision: 2,
            configuration,
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const resource = admin(ctx);
    await resource.dataPermissionSaveDraft({ expected_draft_revision: 3, configuration });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/safe/v1/admin/data-permission/draft");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ expected_draft_revision: 3, configuration });
    const release = [{ object_type_ref: "sales/customer", rows: true, columns: false }];
    await resource.dataPermissionPublish({
      expected_draft_revision: 4,
      expected_published_revision: 2,
      releases: release,
    });
    const [publishUrl, publishInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(new URL(publishUrl).pathname).toBe("/api/safe/v1/admin/data-permission/publish");
    expect(JSON.parse(String(publishInit.body))).toEqual({
      expected_draft_revision: 4,
      expected_published_revision: 2,
      releases: release,
    });
  });

  it("preserves the object reference in model and preview requests", async () => {
    const fetchMock = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);
    const resource = admin(ctx);
    await resource.dataPermissionGetModel("sales/customer");
    const [modelUrl, modelInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(modelUrl).pathname).toBe("/api/safe/v1/admin/data-permission/model");
    expect(new URL(modelUrl).searchParams.get("object_type_ref")).toBe("sales/customer");
    expect(modelInit.method).toBe("GET");

    const preview = { draft_revision: 4, user_id: "user1", object_type_ref: "sales/customer" };
    await resource.dataPermissionPreview(preview);
    const [previewUrl, previewInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(new URL(previewUrl).pathname).toBe("/api/safe/v1/admin/data-permission/preview");
    expect(previewInit.method).toBe("POST");
    expect(JSON.parse(String(previewInit.body))).toEqual(preview);
  });
  it("validates a draft without writing the configuration", async () => {
    const input = {
      expected_draft_revision: 4,
      configuration: { objects: [], templates: [], bindings: [] },
    };
    const fetchMock = vi.fn(async () => Response.json({ valid: true }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await admin(ctx).dataPermissionValidateDraft(input)).toEqual({ valid: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/safe/v1/admin/data-permission/validate");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it("preserves directory paging and optional source filters", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ providers: [], departments: [], total: 0 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await admin(ctx).dataPermissionGetDirectory({
      provider_id: "provider",
      system_key: "erp",
      offset: 0,
      limit: 20,
      include_positions: true,
    });
    const [rawUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const url = new URL(rawUrl);
    expect(url.pathname).toBe("/api/safe/v1/admin/data-permission/directory");
    expect(init.method).toBe("GET");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      provider_id: "provider",
      system_key: "erp",
      offset: "0",
      limit: "20",
      include_positions: "true",
    });
  });

  it("validates the exact directed path and preserves the version", async () => {
    const input = {
      object_type_ref: "sales/customer",
      property: "region_id",
      type: "integer" as const,
      path: {
        start_object_type_id: "department",
        start_property: "department_id",
        start_type: "string" as const,
        edges: [{ relation_type_id: "department_region", direction: "reverse" as const }],
      },
    };
    const fetchMock = vi.fn(async () => Response.json({ version: "sha256:path" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await admin(ctx).dataPermissionValidateRelation(input)).toEqual({
      version: "sha256:path",
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/safe/v1/admin/data-permission/relation-model");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(input);
  });
});
