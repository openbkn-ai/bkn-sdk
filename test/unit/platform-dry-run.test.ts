// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import { describe, expect, it, vi } from "vitest";
import { platformInfo } from "../../src/api/platform.js";
import { DryRunSignal, enableDryRun } from "../../src/utils/dry-run.js";

describe("platform info under --dry-run", () => {
  it("previews the first request and sends nothing, rather than reporting an unreachable platform", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    enableDryRun();
    const error = await platformInfo({
      baseUrl: "https://demo.example.com",
      token: "secret",
      insecure: false,
    }).catch((reason) => reason);
    expect(error).toBeInstanceOf(DryRunSignal);
    expect((error as DryRunSignal).request.url).toBe(
      "https://demo.example.com/api/bkn-backend/v1/health",
    );
    expect(JSON.stringify((error as DryRunSignal).request)).not.toContain("secret");
    expect(fetch).not.toHaveBeenCalled();
  });
});
