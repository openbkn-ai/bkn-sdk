import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteMyNotifications,
  getMyNotificationSummary,
  listMyNotifications,
  markMyNotificationsRead,
  markMyNotificationsSeen,
  markMyNotificationsUnread,
  purgeAllMyNotifications,
  purgeMyNotifications,
  restoreMyNotifications,
} from "../../src/api/notifications.js";
import { notifications } from "../../src/resources/notifications.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});

const BASE = "/api/notify/v1/me/notifications";

type CallArgs = [string, RequestInit];
function mockFetch(...bodies: unknown[]): typeof fetch {
  const queue = [...bodies];
  const fn = vi.fn(
    async () => new Response(JSON.stringify(queue.shift() ?? { updated: 0 }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fn);
  return fn as unknown as typeof fetch;
}
function calls(f: typeof fetch): CallArgs[] {
  return (f as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
}
function only(f: typeof fetch): { url: URL; init: RequestInit; body: unknown } {
  const all = calls(f);
  expect(all).toHaveLength(1);
  const [url, init] = all[0] as CallArgs;
  return { url: new URL(url), init, body: init.body ? JSON.parse(init.body as string) : undefined };
}
afterEach(() => vi.unstubAllGlobals());

describe("notifications API (/api/notify/v1/me/notifications)", () => {
  it("list GETs the page with only the parameters given", async () => {
    const f = mockFetch({ entries: [], total: 0, next_cursor: null });
    await listMyNotifications(ctx, {
      filter: "trash",
      q: "报废",
      source: "vega-backend",
      limit: 5,
    });
    const { url, init } = only(f);
    expect(url.pathname).toBe(BASE);
    expect(init.method).toBe("GET");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      filter: "trash",
      q: "报废",
      source: "vega-backend",
      limit: "5",
    });
  });

  it("list drops empty search text and cursor rather than sending them", async () => {
    const f = mockFetch({ entries: [], total: 0, next_cursor: null });
    await listMyNotifications(ctx, { q: "", source: "", cursor: "" });
    expect([...only(f).url.searchParams.keys()]).toEqual([]);
  });

  it("summary GETs /summary", async () => {
    const f = mockFetch({ unseen_count: 1, unread_count: 2 });
    expect(await getMyNotificationSummary(ctx)).toEqual({ unseen_count: 1, unread_count: 2 });
    expect(only(f).url.pathname).toBe(`${BASE}/summary`);
  });

  it.each([
    ["read", markMyNotificationsRead],
    ["unread", markMyNotificationsUnread],
    ["delete", deleteMyNotifications],
    ["restore", restoreMyNotifications],
    ["purge", purgeMyNotifications],
  ] as const)("%s POSTs the ids as strings", async (op, fn) => {
    const f = mockFetch({ updated: 2 });
    expect(await fn(ctx, ["1042", "1040"])).toEqual({ updated: 2 });
    const { url, init, body } = only(f);
    expect(url.pathname).toBe(`${BASE}/${op}`);
    expect(init.method).toBe("POST");
    expect(body).toEqual({ ids: ["1042", "1040"] });
  });

  it("seen POSTs until_id", async () => {
    const f = mockFetch();
    await markMyNotificationsSeen(ctx, "1042");
    const { url, body } = only(f);
    expect(url.pathname).toBe(`${BASE}/seen`);
    expect(body).toEqual({ until_id: "1042" });
  });

  it("purge all POSTs {all: true} without ids", async () => {
    const f = mockFetch();
    await purgeAllMyNotifications(ctx);
    expect(only(f).body).toEqual({ all: true });
  });
});

describe("notifications resource", () => {
  it("markAllRead with an id sends all + until_id in one call", async () => {
    const f = mockFetch({ updated: 3 });
    expect(await notifications(ctx).markAllRead("77")).toEqual({ updated: 3 });
    const { url, body } = only(f);
    expect(url.pathname).toBe(`${BASE}/read`);
    expect(body).toEqual({ all: true, until_id: "77" });
  });

  it("markAllRead without an id reads up to the newest unread one", async () => {
    const f = mockFetch({ entries: [{ id: "90" }], total: 4, next_cursor: "c" }, { updated: 4 });
    expect(await notifications(ctx).markAllRead()).toEqual({ updated: 4 });
    const [list, read] = calls(f) as [CallArgs, CallArgs];
    const listUrl = new URL(list[0]);
    expect(listUrl.pathname).toBe(BASE);
    expect(Object.fromEntries(listUrl.searchParams)).toEqual({ filter: "unread", limit: "1" });
    expect(new URL(read[0]).pathname).toBe(`${BASE}/read`);
    expect(JSON.parse(read[1].body as string)).toEqual({ all: true, until_id: "90" });
  });

  it("markAllRead with nothing unread writes nothing", async () => {
    const f = mockFetch({ entries: [], total: 0, next_cursor: null });
    expect(await notifications(ctx).markAllRead()).toEqual({ updated: 0 });
    expect(calls(f)).toHaveLength(1);
  });
});
