import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as tls from "../../src/api/tls.js";
import { callBatch } from "../../src/commands/call-batch.js";
import { callCommand } from "../../src/commands/call.js";
import { DryRunSignal } from "../../src/utils/dry-run.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext({
  baseUrl: "https://demo.example.com",
  token: "test",
  insecure: false,
});
async function batch(text: string) {
  const output = new PassThrough();
  const failed = await callBatch(ctx, 1000, Readable.from([text]), output);
  const results = output
    .read()
    .toString()
    .trim()
    .split("\n")
    .map((s: string) => JSON.parse(s));
  return { failed, results };
}

describe("call --batch", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("streams results before EOF and preserves the request and response bytes", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const fetch = vi.fn(async (_url: string, init: RequestInit) => new Response(String(init.body)));
    vi.stubGlobal("fetch", fetch);
    const done = callBatch(ctx, 1000, input, output);
    const body = '{"id":9007199254740993}\n';
    const first = new Promise<string>((resolve) =>
      output.once("data", (b) => resolve(b.toString())),
    );
    input.write(`${JSON.stringify({ url: "/api/test", method: "POST", data: body })}\r\n`);
    expect(JSON.parse(await first)).toEqual({ status: 200, body });
    input.end();
    expect(await done).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("forwards long deadlines beyond the default transport timeout", async () => {
    const transport = vi.spyOn(tls, "tlsFetch").mockResolvedValue(new Response("ok"));
    try {
      const input = Readable.from(['{"url":"/api/slow"}\n']);
      expect(await callBatch(ctx, 600_000, input, new PassThrough())).toBe(false);
      expect(transport.mock.calls[0]?.[3]).toBe(600_000);
    } finally {
      transport.mockRestore();
    }
  });
  it("rejects invalid requests without echoing input or sending credentials off-platform", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { failed, results } = await batch(
      'secret\n{"url":"https://other.test/api/x"}\n{"url":"/api/x","form":["file=@secret"]}\n\n',
    );
    expect(failed).toBe(true);
    expect(results).toHaveLength(3);
    expect(JSON.stringify(results)).not.toContain("secret");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reports errors in order and continues on the same input", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("bad", { status: 400 }))
      .mockRejectedValueOnce(new DOMException("aborted", "AbortError"))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    const { failed, results } = await batch('{"url":"/api/x"}\n'.repeat(3));
    expect(failed).toBe(true);
    expect(results).toEqual([
      { status: 400, body: "bad" },
      { status: 0, error: "Request timed out" },
      { status: 204, body: "" },
    ]);
  });
  it("preserves the redacted dry-run preview", async () => {
    const preview = {
      dryRun: true,
      method: "GET",
      url: "https://demo.example.com/api/test",
      headers: {},
    } as const;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DryRunSignal(preview)));
    expect(await batch('{"url":"/api/test"}')).toEqual({
      failed: false,
      results: [{ status: 0, preview }],
    });
  });
  it.each(["0", "-2", "2.5", "2147484", "NaN"])("rejects invalid timeout %s", async (value) => {
    await expect(
      callCommand().parseAsync(["--timeout", value, "/api/test"], { from: "user" }),
    ).rejects.toThrow("--timeout");
  });
  it("rejects ambiguous batch flags before reading stdin", async () => {
    await expect(
      callCommand().parseAsync(["--batch", "-d", "payload"], { from: "user" }),
    ).rejects.toThrow("--batch");
  });
});
