import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { bknCommand } from "../../src/commands/bkn.js";
import { writeVersionCheckCache } from "../../src/config/store.js";
import { replaceChanges } from "../../src/utils/push-replace.js";
import { packDirectoryToTar } from "../../src/utils/tar.js";

const BASE = "https://push-replace.example.com";
const dirs: string[] = [];

const definition = (type: string, id: string, body = "") =>
  `---\ntype: ${type}\nid: ${id}\nname: ${id} name\n---\n\n## ${id}\n${body}`;
const members = (...ids: string[]) =>
  `\n### Object Types\n\n| ID | Name | Description |\n|----|------|-------------|\n${ids
    .map((id) => `| ${id} | | |\n`)
    .join("")}`;
const network = (extra = "") =>
  `---\ntype: knowledge_network\nid: kn1\nname: Test Network\n${extra}---\n`;

function bknDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "bkn-push-replace-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const onPlatform = () =>
  bknDir({
    "network.bkn": network("capabilities:\n  skills:\n    - id: s1\n      name: Report\n"),
    "object_types/a.bkn": definition("object_type", "a"),
    "object_types/b.bkn": definition("object_type", "b"),
    "object_types/old.bkn": definition("object_type", "old"),
    "action_types/act.bkn": definition("action_type", "act"),
    "concept_groups/g.bkn": definition("concept_group", "g", members("a", "old")),
  });
const localPackage = () =>
  bknDir({
    "network.bkn": network(),
    "object_types/a.bkn": definition("object_type", "a"),
    "object_types/b.bkn": definition("object_type", "b"),
    "concept_groups/g.bkn": definition("concept_group", "g", members("b")),
  });

/** A platform holding `stored`, or answering its download with `stored` itself. */
function server(stored: string | Response) {
  const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (pathname === "/api/bkn-backend/v1/bkns/kn1") {
      return typeof stored === "string"
        ? new Response(new Uint8Array(packDirectoryToTar(stored)))
        : stored;
    }
    if (pathname === "/api/bkn-backend/v1/bkns" && init?.method === "POST") {
      return Response.json({ kn_id: "kn1" });
    }
    if (pathname.endsWith("/object-types")) return Response.json({ entries: [] });
    throw new Error(`unexpected request ${pathname}`);
  });
  vi.stubGlobal("fetch", fetch);
  return () =>
    fetch.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([url]) => new URL(String(url)).searchParams);
}

let stderr = "";

function push(dir: string, ...extra: string[]) {
  const root = new Command("openbkn")
    .exitOverride()
    .option("--base-url <url>")
    .option("--token <token>")
    .option("--json")
    .option("--no-retry");
  root.addCommand(bknCommand());
  return root.parseAsync(
    ["--base-url", BASE, "--token", "t", "--json", "--no-retry", "bkn", "push", dir, ...extra],
    { from: "user" },
  );
}

beforeEach(() => {
  writeVersionCheckCache(BASE, { serverVersion: pkg.version, checkedAt: new Date().toISOString() });
  stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation((part) => {
    stderr += String(part);
    return true;
  });
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("push --import-mode replace", () => {
  it("lists what would go and uploads nothing without --yes", async () => {
    const uploads = server(onPlatform());
    await expect(push(localPackage(), "--import-mode", "replace")).rejects.toThrow(
      "Nothing was pushed",
    );
    expect(uploads()).toEqual([]);
    expect(stderr.trim().split("\n")).toEqual([
      "replace: delete object type 'old' (old name)",
      "replace: delete action type 'act' (act name)",
      "replace: concept group 'g' loses: a",
      "replace: concept group 'g' gains: b",
      "replace: unbind skill 'Report'",
    ]);
  });

  it("uploads with --yes, and discards draft changes only when asked", async () => {
    const uploads = server(onPlatform());
    await push(localPackage(), "--import-mode", "replace", "--yes");
    await push(localPackage(), "--import-mode", "replace", "--yes", "--overwrite-changes");
    expect(uploads().map((query) => query.get("import_mode"))).toEqual(["replace", "replace"]);
    expect(uploads().map((query) => query.get("overwrite_changes"))).toEqual([null, "true"]);
  });

  it("needs no --yes when nothing is lost or the network is new", async () => {
    const same = server(localPackage());
    await push(localPackage(), "--import-mode", "replace");
    expect(same()).toHaveLength(1);
    const missing = server(Response.json({ error_code: "NotFound" }, { status: 404 }));
    await push(localPackage(), "--import-mode", "replace");
    expect(missing()).toHaveLength(1);
  });

  it("does not take a proxy's 404 page for a new network", async () => {
    const uploads = server(new Response("<html>not found</html>", { status: 404 }));
    await expect(push(localPackage(), "--import-mode", "replace", "--yes")).rejects.toThrow("404");
    expect(uploads()).toEqual([]);
  });

  it("does not download the network in the default mode", async () => {
    const uploads = server(new Response("must not be read", { status: 500 }));
    await push(localPackage());
    expect(uploads()).toHaveLength(1);
    await expect(push(localPackage(), "--overwrite-changes")).rejects.toThrow(
      "--overwrite-changes needs --import-mode replace",
    );
  });
});

describe("replaceChanges", () => {
  it("counts value types only where the platform reads them", () => {
    const spec3 = 'bkn_spec: "3.0"\n';
    const valueType = { "value_types/v.bkn": definition("value_type", "v") };
    const platform = bknDir({ "network.bkn": network(spec3), ...valueType });
    const deleted = (extra: string) =>
      replaceChanges(platform, bknDir({ "network.bkn": network(extra), ...valueType })).deleted;
    expect(deleted(spec3)).toEqual([]);
    expect(deleted("")).toEqual([{ kind: "value type", id: "v", name: "v name" }]);
  });

  it("matches a capability by id or by name, and loses all of them when detached", () => {
    const entry = (text: string) =>
      bknDir({ "network.bkn": network(`capabilities:\n  functions:\n    - {${text}}\n`) });
    const platform = entry("box_id: b1, tool_id: t1, box_name: Box, tool_name: Tool");
    const byName = entry("box_name: Box, tool_name: Tool");
    expect(replaceChanges(platform, byName).capabilities).toEqual([]);
    expect(replaceChanges(platform, entry("box_id: b1, tool_id: t1")).capabilities).toEqual([]);
    const lost = [{ type: "function", name: "Tool" }];
    expect(replaceChanges(platform, entry("box_id: b1, tool_id: t2")).capabilities).toEqual(lost);
    expect(replaceChanges(platform, byName, { bindingPolicy: "detach" }).capabilities).toEqual(
      lost,
    );
  });
});
