import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { resetEditionCache } from "../../src/api/edition.js";
import { bknCommand, warnUnboundCapabilities } from "../../src/commands/bkn.js";
import { writeVersionCheckCache } from "../../src/config/store.js";
import { DryRunSignal, enableDryRun } from "../../src/utils/dry-run.js";

const BASE = "https://push-edition.example.com";
const dirs: string[] = [];

const NETWORK = "---\ntype: knowledge_network\nid: kn1\nname: Test Network\n---\n";
const OBJECT = (id = "ot", extra = "") =>
  `---\ntype: object_type\nid: ${id}\nname: Object Type ${id}\n${extra}---\n`;

function packageDir(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "bkn-push-edition-"));
  dirs.push(dir);
  writeFileSync(join(dir, "network.bkn"), NETWORK);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

function platform(edition: string | undefined) {
  const fetch = vi.fn(async (url: string | URL) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/safe/v1/capabilities") {
      return edition ? Response.json({ edition }) : new Response("no", { status: 404 });
    }
    if (path === "/api/bkn-backend/v1/bkns") return Response.json({ id: "kn1" });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const paths = (f: ReturnType<typeof platform>) =>
  f.mock.calls.map(([url]) => new URL(String(url)).pathname);

async function push(dir: string): Promise<string> {
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const root = new Command("openbkn")
    .exitOverride()
    .option("--base-url <url>")
    .option("--token <token>")
    .option("--json")
    .option("--no-retry");
  root.addCommand(bknCommand());
  await root.parseAsync(
    ["--base-url", BASE, "--token", "t", "--json", "--no-retry", "bkn", "push", dir],
    { from: "user" },
  );
  return stderr.mock.calls.map(([v]) => String(v)).join("");
}

beforeEach(() => {
  resetEditionCache();
  writeVersionCheckCache(BASE, { serverVersion: pkg.version, checkedAt: new Date().toISOString() });
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("bkn push edition warning", () => {
  const rich = () =>
    packageDir({
      "action_types/a.bkn": "---\ntype: action_type\nid: a\nname: Act\n---\n",
      "object_types/late.bkn": OBJECT("late", "kinds: [event]\n"),
      "object_types/plain.bkn": OBJECT("plain"),
      "object_metrics/m1@1.json": JSON.stringify({
        definition: { id: "m1", version: 1, owner_object_type_id: "plain" },
      }),
    });

  it("warns once before upload on Community, naming what is refused, and still uploads", async () => {
    const f = platform("community");
    const err = await push(rich());
    expect(err.match(/warning: this directory holds/g)).toHaveLength(1);
    expect(err).toContain("1 action type, 1 event class and 1 object metric");
    expect(err).toContain("Professional edition");
    expect(err).toContain("The upload still runs");
    expect(paths(f).at(-1)).toBe("/api/bkn-backend/v1/bkns");
    expect(paths(f).indexOf("/api/safe/v1/capabilities")).toBeLessThan(
      paths(f).indexOf("/api/bkn-backend/v1/bkns"),
    );
  });

  it("recognises an event class declared as a YAML list", async () => {
    platform("community");
    const err = await push(
      packageDir({ "object_types/late.bkn": OBJECT("late", "kinds:\n  - event\n") }),
    );
    expect(err).toContain("1 event class");
  });

  it.each([
    ["CRLF line endings", "kinds: [event]\r\n"],
    ["a CRLF YAML list", "kinds:\r\n  - event\r\n"],
    ["an indented key", "  kinds: [event]\n"],
  ])("recognises an event class written with %s", async (_name, kinds) => {
    platform("community");
    const text = OBJECT("late", kinds);
    const err = await push(
      packageDir({
        "object_types/late.bkn": kinds.includes("\r") ? text.replaceAll(/\r?\n/g, "\r\n") : text,
      }),
    );
    expect(err).toContain("1 event class");
  });

  it.each(["professional", "enterprise", undefined])("stays quiet on %s", async (edition) => {
    const f = platform(edition);
    const err = await push(rich());
    expect(err).not.toContain("this directory holds");
    expect(paths(f).at(-1)).toBe("/api/bkn-backend/v1/bkns");
  });

  it("makes no extra call when the directory has nothing edition-bound", async () => {
    const f = platform("community");
    const err = await push(packageDir({ "object_types/plain.bkn": OBJECT() }));
    expect(err).not.toContain("this directory holds");
    expect(paths(f)).not.toContain("/api/safe/v1/capabilities");
  });

  it("ignores a kinds list without event", async () => {
    const f = platform("community");
    await push(packageDir({ "object_types/x.bkn": OBJECT("x", "kinds: [entity]\n") }));
    expect(paths(f)).not.toContain("/api/safe/v1/capabilities");
  });
});

describe("bkn push --dry-run", () => {
  it("sends no edition read either", async () => {
    const f = platform("community");
    enableDryRun();
    const root = new Command("openbkn")
      .exitOverride()
      .option("--base-url <url>")
      .option("--token <token>");
    root.addCommand(bknCommand());
    const dir = packageDir({
      "action_types/a.bkn": "---\ntype: action_type\nid: a\nname: Act\n---\n",
    });
    let signal: unknown;
    try {
      await root.parseAsync(["--base-url", BASE, "--token", "t", "bkn", "push", dir], {
        from: "user",
      });
    } catch (error) {
      signal = error;
    }
    expect(signal).toBeInstanceOf(DryRunSignal);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("skipped capabilities", () => {
  it("explains edition_restricted", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    warnUnboundCapabilities(
      {
        capabilities: {
          skipped: [
            {
              capability_type: "skill",
              name: "s",
              reason: "edition_restricted",
              detail: "mounting knowledge network resources requires a Professional license",
            },
          ],
        },
      },
      { declared: 1, skipped: [] },
    );
    const text = write.mock.calls.map(([v]) => String(v)).join("");
    expect(text).toContain("edition_restricted (the platform's edition does not include");
    expect(text).toContain("Professional edition");
  });

  it("leaves other reasons as they were", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    warnUnboundCapabilities(
      { capabilities: { skipped: [{ capability_type: "skill", name: "s", reason: "not_found" }] } },
      { declared: 1, skipped: [] },
    );
    expect(write.mock.calls.map(([v]) => String(v)).join("")).toContain("skill s: not_found\n");
  });
});
