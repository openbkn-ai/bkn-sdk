// Copyright (c) 2026 OpenBKN. All rights reserved.
// Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

import * as node from "node:crypto";
import { describe, expect, it } from "vitest";
import * as shim from "../../src/browser-shims/crypto.js";

describe("browser crypto shim", () => {
  // Lengths around the 55/56/64-byte padding boundaries, and multi-byte text.
  const inputs = [
    "",
    "abc",
    "a".repeat(55),
    "a".repeat(56),
    "a".repeat(64),
    "b".repeat(1000),
    "令牌✓",
  ];

  it.each(inputs.map((s) => [s.length, s]))("hashes %i chars exactly as node:crypto", (_, s) => {
    for (const encoding of ["hex", "base64url"] as const) {
      expect(shim.createHash("sha256").update(s).digest(encoding)).toBe(
        node.createHash("sha256").update(s).digest(encoding),
      );
    }
  });

  it("hashes across several updates as one message", () => {
    expect(shim.createHash("sha256").update("bkn-context").update("\0token").digest("hex")).toBe(
      node.createHash("sha256").update("bkn-context\0token").digest("hex"),
    );
  });

  it("refuses an algorithm it does not have", () => {
    expect(() => shim.createHash("md5")).toThrow(/sha256/);
  });

  it("gives random bytes in the encodings the client asks for", () => {
    expect(shim.randomBytes(16).toString("hex")).toMatch(/^[0-9a-f]{32}$/);
    expect(shim.randomBytes(32).toString("base64url")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("makes version-4 UUIDs", () => {
    const id = shim.randomUUID();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(shim.randomUUID()).not.toBe(id);
  });
});
