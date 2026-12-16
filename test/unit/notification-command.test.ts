import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

const n = vi.hoisted(() => ({
  list: vi.fn(async () => ({ entries: [], total: 0, next_cursor: null })),
  summary: vi.fn(async () => ({ unseen_count: 0, unread_count: 0 })),
  markSeen: vi.fn(async () => ({ updated: 0 })),
  markRead: vi.fn(async () => ({ updated: 0 })),
  markAllRead: vi.fn(async () => ({ updated: 0 })),
  markUnread: vi.fn(async () => ({ updated: 0 })),
  delete: vi.fn(async () => ({ updated: 0 })),
  restore: vi.fn(async () => ({ updated: 0 })),
  purge: vi.fn(async () => ({ updated: 0 })),
  purgeAll: vi.fn(async () => ({ updated: 0 })),
}));

vi.mock("../../src/commands/_shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/commands/_shared.js")>();
  return { ...actual, clientFrom: vi.fn(() => ({ notifications: n })) };
});

import { notificationCommand } from "../../src/commands/notification.js";

function run(...argv: string[]): Promise<Command> {
  return new Command("openbkn")
    .exitOverride()
    .option("--json")
    .option("--compact")
    .option("--full")
    .addCommand(notificationCommand())
    .parseAsync(["node", "openbkn", "--json", ...argv]);
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("openbkn notification", () => {
  it("maps list flags to the SDK input", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await run(
      "notification",
      "list",
      "--filter",
      "unread",
      "--q",
      "报废",
      "--source",
      "vega-backend",
      "--limit",
      "20",
      "--cursor",
      "abc",
    );
    expect(n.list).toHaveBeenCalledWith({
      filter: "unread",
      q: "报废",
      source: "vega-backend",
      limit: 20,
      cursor: "abc",
    });
  });

  it("is reachable as `notify`", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await run("notify", "summary");
    expect(n.summary).toHaveBeenCalled();
  });

  it("refuses an unknown filter and a limit over 100 before sending", async () => {
    await expect(run("notification", "list", "--filter", "done")).rejects.toThrow(/--filter/);
    await expect(run("notification", "list", "--limit", "101")).rejects.toThrow(/--limit/);
    expect(n.list).not.toHaveBeenCalled();
  });

  it("read sends ids; read --all reads up to the given or newest unread id", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await run("notification", "read", "12", "10");
    expect(n.markRead).toHaveBeenCalledWith(["12", "10"]);
    await run("notification", "read", "--all");
    expect(n.markAllRead).toHaveBeenLastCalledWith(undefined);
    await run("notification", "read", "--all", "--until-id", "12");
    expect(n.markAllRead).toHaveBeenLastCalledWith("12");
  });

  it("read refuses ids with --all, --until-id without --all, and nothing at all", async () => {
    await expect(run("notification", "read", "12", "--all")).rejects.toThrow(/not both/);
    await expect(run("notification", "read", "--until-id", "12")).rejects.toThrow(
      /goes with --all/,
    );
    await expect(run("notification", "read")).rejects.toThrow(/--all/);
    expect(n.markRead).not.toHaveBeenCalled();
    expect(n.markAllRead).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a positive integer, and more than 100 ids", async () => {
    await expect(run("notification", "delete", "12", "abc")).rejects.toThrow(/'abc'/);
    await expect(run("notification", "seen", "0")).rejects.toThrow(/^<until-id> must/);
    await expect(run("notification", "read", "--all", "--until-id", "x")).rejects.toThrow(
      /^--until-id must/,
    );
    const many = Array.from({ length: 101 }, (_, i) => String(i + 1));
    await expect(run("notification", "restore", ...many)).rejects.toThrow(/At most 100/);
    expect(n.delete).not.toHaveBeenCalled();
    expect(n.markSeen).not.toHaveBeenCalled();
    expect(n.markAllRead).not.toHaveBeenCalled();
    expect(n.restore).not.toHaveBeenCalled();
  });

  it("purge --all needs --yes, and takes no ids", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await expect(run("notification", "purge", "--all")).rejects.toThrow(/--yes/);
    await expect(run("notification", "purge", "3", "--all", "--yes")).rejects.toThrow(/not both/);
    expect(n.purgeAll).not.toHaveBeenCalled();
    await run("notification", "purge", "--all", "--yes");
    expect(n.purgeAll).toHaveBeenCalledOnce();
    await run("notification", "purge", "3");
    expect(n.purge).toHaveBeenCalledWith(["3"]);
  });

  it("the human list view shows state, title and how many times, and the next page", async () => {
    n.list.mockResolvedValueOnce({
      entries: [
        {
          id: "9",
          source: "vega-backend",
          kind: "vega-backend.build_task.failed",
          fallback_title: "构建失败",
          repeat_count: 3,
          created_at: "2026-12-16T01:00:00Z",
          read_at: null,
          closed_at: null,
          deleted_at: null,
        },
      ],
      total: 5,
      next_cursor: "nx",
    } as never);
    const out: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    await new Command("openbkn")
      .exitOverride()
      .option("--json")
      .addCommand(notificationCommand())
      .parseAsync(["node", "openbkn", "notification", "list"]);
    const text = out.join("");
    expect(text).toContain("unread");
    expect(text).toContain("构建失败");
    expect(text).toMatch(/times/);
    expect(text).toContain("1 shown (total 5); next page: --cursor nx");
  });

  it("the last page of a search prints no footer", async () => {
    n.list.mockResolvedValueOnce({
      entries: [{ id: "2", fallback_title: "t", repeat_count: 1, read_at: "x" }],
      total: 51,
      next_cursor: null,
    } as never);
    const out: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((s) => {
      out.push(String(s));
      return true;
    });
    await new Command("openbkn")
      .exitOverride()
      .option("--json")
      .addCommand(notificationCommand())
      .parseAsync(["node", "openbkn", "notification", "list", "--cursor", "c"]);
    expect(out.join("")).not.toMatch(/shown|next page/);
  });
});
