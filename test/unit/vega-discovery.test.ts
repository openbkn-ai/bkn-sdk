import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DiscoverResult,
  createDiscoverSchedule,
  deleteDiscoverTasks,
  discoverCatalog,
  discoverResource,
  getDiscoverSchedule,
  listDiscoverSchedules,
  listDiscoverTasks,
  updateDiscoverSchedule,
} from "../../src/api/vega-discovery.js";
import type { RequestContext } from "../../src/types.js";
import { verifiedContext } from "../setup/verified-context.js";

const ctx = verifiedContext<RequestContext>({
  baseUrl: "https://demo.example.com",
  token: "t",
  insecure: false,
});

type CallArgs = [string, RequestInit];
function mockFetch(body: unknown = {}): typeof fetch {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal("fetch", fn);
  return fn as unknown as typeof fetch;
}
function calls(fetchMock: typeof fetch): CallArgs[] {
  return (fetchMock as unknown as { mock: { calls: CallArgs[] } }).mock.calls;
}

const account = { id: "u-1", type: "user" };
const schedule = {
  id: "s-1",
  name: "hourly",
  catalog_id: "c-1",
  cron_expr: "0 * * * *",
  enabled: false,
  strategy: "full_sync",
  creator: account,
  create_time: 10,
  updater: account,
  update_time: 20,
};

afterEach(() => vi.unstubAllGlobals());

describe("DiscoverSchedule APIs", () => {
  it("maps list filters and parses update_time", async () => {
    const f = mockFetch({ entries: [schedule], total_count: 1 });
    await expect(
      listDiscoverSchedules(ctx, {
        catalogId: "c-1",
        enabled: false,
        strategy: "full_sync",
        sort: "next_run",
        direction: "asc",
      }),
    ).resolves.toMatchObject({ entries: [{ update_time: 20 }] });
    const url = new URL(calls(f)[0]?.[0] ?? "");
    expect(url.searchParams.get("catalog_id")).toBe("c-1");
    expect(url.searchParams.get("enabled")).toBe("false");
    expect(url.searchParams.get("strategy")).toBe("full_sync");
    expect(url.searchParams.get("sort")).toBe("next_run");
    expect(url.searchParams.get("limit")).toBe("30");
  });

  it("omits the strategy filter when it is unset", async () => {
    const f = mockFetch({ entries: [], total_count: 0 });
    await listDiscoverSchedules(ctx);
    const url = new URL(calls(f)[0]?.[0] ?? "");
    expect(url.searchParams.has("strategy")).toBe(false);
  });

  it("creates, gets, and strictly updates a schedule with its expected version", async () => {
    const f = mockFetch({ id: "s-1" });
    await createDiscoverSchedule(ctx, {
      name: "hourly",
      catalogId: "c-1",
      cronExpr: "0 * * * *",
      enabled: true,
    });
    expect(JSON.parse(calls(f)[0]?.[1].body as string)).toEqual({
      name: "hourly",
      catalog_id: "c-1",
      cron_expr: "0 * * * *",
      enabled: true,
    });

    mockFetch(schedule);
    await expect(getDiscoverSchedule(ctx, "s/1")).resolves.toMatchObject({ update_time: 20 });

    const updateFetch = mockFetch();
    await updateDiscoverSchedule(ctx, "s-1", {
      name: "daily",
      catalogId: "c-1",
      cronExpr: "0 0 * * *",
      enabled: false,
      startTime: 0,
      endTime: 0,
      strategy: "create_only",
      expectedUpdateTime: 20,
    });
    expect(JSON.parse(calls(updateFetch)[0]?.[1].body as string)).toEqual({
      name: "daily",
      catalog_id: "c-1",
      cron_expr: "0 0 * * *",
      enabled: false,
      start_time: 0,
      end_time: 0,
      strategy: "create_only",
      expected_update_time: 20,
    });
  });
});

describe("DiscoverTask APIs", () => {
  it("lists tasks with repeated statuses and a resource filter", async () => {
    const f = mockFetch({
      entries: [
        {
          id: "t-1",
          catalog_id: "c-1",
          resource_id: "r-1",
          schedule_id: "",
          strategy: "full_sync",
          trigger_type: "manual",
          queue_priority: 30,
          status: "pending",
          progress: 0,
          creator: account,
          create_time: 10,
        },
      ],
      total_count: 1,
    });
    await expect(
      listDiscoverTasks(ctx, {
        status: ["pending", "running"],
        scheduleId: "s-1",
        resourceId: "r-1",
      }),
    ).resolves.toMatchObject({ entries: [{ resource_id: "r-1", queue_priority: 30 }] });
    const url = new URL(calls(f)[0]?.[0] ?? "");
    expect(url.searchParams.getAll("status")).toEqual(["pending", "running"]);
    expect(url.searchParams.get("schedule_id")).toBe("s-1");
    expect(url.searchParams.get("resource_id")).toBe("r-1");
  });

  it("triggers a task and encodes batch deletion ids separately", async () => {
    const triggerFetch = mockFetch({ id: "t-1" });
    await expect(discoverCatalog(ctx, "c/1", { strategy: "cleanup_only" })).resolves.toEqual({
      id: "t-1",
    });
    expect(new URL(calls(triggerFetch)[0]?.[0] ?? "").pathname).toContain(
      "/catalogs/c%2F1/discover",
    );
    expect(JSON.parse(calls(triggerFetch)[0]?.[1].body as string)).toEqual({
      strategy: "cleanup_only",
    });

    const resourceTriggerFetch = mockFetch({ id: "t-2" });
    await expect(discoverResource(ctx, "r/1")).resolves.toEqual({ id: "t-2" });
    expect(new URL(calls(resourceTriggerFetch)[0]?.[0] ?? "").pathname).toContain(
      "/resources/r%2F1/discover",
    );
    expect(calls(resourceTriggerFetch)[0]?.[1].body).toBeUndefined();

    const deleteFetch = mockFetch();
    await deleteDiscoverTasks(ctx, ["t/1", "t 2"], { ignoreMissing: true });
    const url = new URL(calls(deleteFetch)[0]?.[0] ?? "");
    expect(url.pathname).toContain("/discover-tasks/t%2F1,t%202");
    expect(url.searchParams.get("ignore_missing")).toBe("true");
  });
});

describe("exact count strategy", () => {
  it("forwards count_only for resource, catalog and schedule requests", async () => {
    for (const trigger of [
      () => discoverResource(ctx, "r-1", { strategy: "count_only" }),
      () => discoverCatalog(ctx, "c-1", { strategy: "count_only" }),
      () =>
        createDiscoverSchedule(ctx, {
          name: "count",
          catalogId: "c-1",
          cronExpr: "0 * * * *",
          enabled: true,
          strategy: "count_only",
        }),
    ]) {
      const f = mockFetch({ id: "task-1" });
      await trigger();
      expect(JSON.parse(calls(f)[0]?.[1].body as string).strategy).toBe("count_only");
    }
  });

  it("preserves skipped counts in failed exact count task summaries", async () => {
    mockFetch({
      entries: [
        {
          id: "task-1",
          schedule_id: "",
          catalog_id: "c-1",
          strategy: "count_only",
          trigger_type: "manual",
          status: "failed",
          progress: 100,
          creator: account,
          create_time: 10,
          result: {
            catalog_id: "c-1",
            new_count: 0,
            stale_count: 0,
            unchanged_count: 0,
            updated_count: 0,
            restored_count: 0,
            failed_count: 0,
            skipped_count: 2,
          },
        },
      ],
      total_count: 1,
    });
    await expect(listDiscoverTasks(ctx)).resolves.toMatchObject({
      entries: [{ strategy: "count_only", result: { updated_count: 0, skipped_count: 2 } }],
    });
  });
});

describe("exact count failure contract", () => {
  const legacy = {
    catalog_id: "c1",
    new_count: 0,
    stale_count: 0,
    unchanged_count: 0,
    message: "done",
  };
  const failure = {
    resource_id: "r1",
    resource_name: "Orders",
    code: "source_memory_limit",
    message: "The source database reached its memory limit.",
  };
  it("accepts historical results and preserves typed failure details", () => {
    expect(DiscoverResult.parse(legacy)).not.toHaveProperty("failures");
    expect(DiscoverResult.parse({ ...legacy, failures: [failure] }).failures).toEqual([failure]);
  });
  it("rejects malformed resource failures and tolerates future categories", () => {
    expect(
      DiscoverResult.safeParse({ ...legacy, failures: [{ ...failure, resource_id: 42 }] }).success,
    ).toBe(false);
    expect(
      DiscoverResult.safeParse({
        ...legacy,
        failures: [{ ...failure, code: "future" }],
      }).success,
    ).toBe(true);
  });
});
