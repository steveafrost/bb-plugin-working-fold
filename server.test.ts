import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi, PluginHttpHandler, PluginHttpRouteOptions } from "@get-bb/plugin-sdk";
import workingFold from "./server.ts";
import { buildWorkingStateFromTimeline } from "./working-state.ts";

function fakeContext(threadId: string | undefined, turnIds?: string) {
  const url = new URL("http://localhost/api/v1/plugins/working-fold/http/state");
  if (threadId !== undefined) url.searchParams.set("threadId", threadId);
  if (turnIds !== undefined) url.searchParams.set("turnIds", turnIds);
  return {
    req: {
      query: (name: string) => url.searchParams.get(name) ?? undefined,
    },
    json: (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  };
}

type RegisteredRoute = {
  method: string;
  path: string;
  handler: PluginHttpHandler;
  options?: PluginHttpRouteOptions;
};

type TimelineArgs = {
  threadId: string;
  includeNestedRows?: boolean;
  segmentLimit?: number | string;
  beforeAnchorSeq?: number | string;
  beforeAnchorId?: string;
};

function register(timeline: (args: TimelineArgs) => Promise<unknown>) {
  const routes: RegisteredRoute[] = [];
  const timelineCalls: unknown[] = [];
  const warnings: string[] = [];
  const bb = {
    settings: { define() {} },
    http: {
      route(method: string, path: string, handler: PluginHttpHandler, options?: PluginHttpRouteOptions) {
        routes.push({ method, path, handler, options });
      },
    },
    sdk: {
      threads: {
        timeline: async (args: TimelineArgs) => {
          timelineCalls.push(args);
          return timeline(args);
        },
      },
    },
    log: {
      warn(message: string) {
        warnings.push(message);
      },
    },
  } as unknown as BbPluginApi;
  workingFold(bb);
  assert.equal(routes.length, 1);
  return { route: routes[0]!, timelineCalls, warnings };
}

const fixture = {
  rows: [
    {
      kind: "turn",
      id: "thr_route:t1:turn",
      status: "completed",
      children: [
        {
          kind: "system",
          id: "thr_route:op:reasoning:r1",
          systemKind: "operation",
          operationKind: "reasoning",
          status: "completed",
        },
        { kind: "work", id: "thr_route:tool:t1", workKind: "tool", status: "completed" },
      ],
    },
    { kind: "work", id: "thr_route:tool:t2", workKind: "tool", status: "pending" },
  ],
  activeThinking: null,
};

test("server registers GET /state with local auth and returns timeline working state", async () => {
  const { route, timelineCalls } = register(async () => fixture);
  assert.equal(route!.method, "GET");
  assert.equal(route!.path, "/state");
  assert.deepEqual(route!.options, { auth: "local" });

  const response = await route!.handler(fakeContext("thr_route") as never);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), buildWorkingStateFromTimeline(fixture));
  assert.deepEqual(timelineCalls, [
    { threadId: "thr_route", includeNestedRows: true, segmentLimit: 100 },
  ]);
});

test("server rejects a missing threadId and reports timeline failures", async () => {
  const { route, timelineCalls, warnings } = register(async () => {
    throw new Error("timeline exploded");
  });
  const missing = await route!.handler(fakeContext(undefined) as never);
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { error: "threadId query parameter is required" });
  assert.equal(timelineCalls.length, 0);

  const blank = await route!.handler(fakeContext("   ") as never);
  assert.equal(blank.status, 400);
  assert.equal(timelineCalls.length, 0);

  const failed = await route!.handler(fakeContext("thr_bad") as never);
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: "working-fold state unavailable" });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /thr_bad.*timeline exploded/);
});


function completedTurn(id: string, tools = 1) {
  return {
    kind: "turn",
    id,
    status: "completed",
    children: Array.from({ length: tools }, (_, index) => ({
      kind: "work",
      id: `${id}:tool:${index}`,
      workKind: "tool",
      status: "completed",
    })),
  };
}

function timelinePage(
  rows: unknown[],
  olderCursor: { anchorSeq: number | string; anchorId: string } | null,
) {
  return {
    rows,
    activeThinking: null,
    timelinePage: {
      historySnapshot: "snapshot",
      olderCursor,
      olderRowsSourceSeqEnd: null,
      returnedSegmentCount: rows.length,
    },
  };
}

test("server pages older timelines for requested turn ids and merges found turns", async () => {
  const latest = timelinePage([completedTurn("thr_old:t3:turn", 1)], {
    anchorSeq: 60,
    anchorId: "cursor-60",
  });
  const page2 = timelinePage([completedTurn("thr_old:t2:turn", 2)], {
    anchorSeq: 40,
    anchorId: "cursor-40",
  });
  const page3 = timelinePage([completedTurn("thr_old:t1:turn", 3)], null);
  const { route, timelineCalls, warnings } = register(async (args) => {
    if (args.beforeAnchorId === undefined) return latest;
    if (args.beforeAnchorId === "cursor-60") return page2;
    if (args.beforeAnchorId === "cursor-40") return page3;
    throw new Error("unexpected cursor");
  });
  const response = await route!.handler(
    fakeContext("thr_old", "thr_old:t1:turn,thr_old:t2:turn") as never,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.turns, {
    "thr_old:t3:turn": "Ran 1 tool.",
    "thr_old:t2:turn": "Ran 2 tools.",
    "thr_old:t1:turn": "Ran 3 tools.",
  });
  assert.deepEqual(body.trailing, buildWorkingStateFromTimeline(latest).trailing);
  assert.deepEqual(timelineCalls, [
    { threadId: "thr_old", includeNestedRows: true, segmentLimit: 100 },
    {
      threadId: "thr_old",
      includeNestedRows: true,
      segmentLimit: 100,
      beforeAnchorSeq: 60,
      beforeAnchorId: "cursor-60",
    },
    {
      threadId: "thr_old",
      includeNestedRows: true,
      segmentLimit: 100,
      beforeAnchorSeq: 40,
      beforeAnchorId: "cursor-40",
    },
  ]);
  assert.equal(warnings.length, 0);
});

test("server keeps latest turn digests when older pages contain the same id", async () => {
  const latest = timelinePage(
    [
      completedTurn("thr_merge:latest:turn", 1),
      completedTurn("thr_merge:shared:turn", 2),
    ],
    { anchorSeq: 20, anchorId: "cursor-20" },
  );
  const page2 = timelinePage(
    [
      completedTurn("thr_merge:shared:turn", 4),
      completedTurn("thr_merge:old:turn", 3),
    ],
    null,
  );
  const { route } = register(async (args) =>
    args.beforeAnchorId === undefined ? latest : page2,
  );
  const response = await route!.handler(
    fakeContext("thr_merge", "thr_merge:old:turn") as never,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.turns, {
    "thr_merge:latest:turn": "Ran 1 tool.",
    "thr_merge:shared:turn": "Ran 2 tools.",
    "thr_merge:old:turn": "Ran 3 tools.",
  });
});

test("server caps older timeline pages", async () => {
  const { route, timelineCalls, warnings } = register(async (args) => {
    const index =
      args.beforeAnchorId === undefined
        ? 0
        : Number(args.beforeAnchorId.slice(1)) + 1;
    return timelinePage([], {
      anchorSeq: 1000 - index * 10,
      anchorId: `c${index}`,
    });
  });
  const response = await route!.handler(
    fakeContext("thr_cap", "thr_cap:missing:turn") as never,
  );
  assert.equal(response.status, 200);
  assert.equal(timelineCalls.length, 6);
  assert.deepEqual((await response.json()).turns, {});
  assert.equal(warnings.length, 0);
});

test("server stops paging when olderCursor is null", async () => {
  const latest = timelinePage([], { anchorSeq: 50, anchorId: "c1" });
  const page2 = timelinePage([completedTurn("thr_stop:t1:turn", 1)], null);
  const { route, timelineCalls, warnings } = register(async (args) =>
    args.beforeAnchorId === undefined ? latest : page2,
  );
  const response = await route!.handler(
    fakeContext("thr_stop", "thr_stop:missing:turn") as never,
  );
  assert.equal(response.status, 200);
  assert.equal(timelineCalls.length, 2);
  assert.deepEqual((await response.json()).turns, {
    "thr_stop:t1:turn": "Ran 1 tool.",
  });
  assert.equal(warnings.length, 0);
});

test("server stops on repeated older cursors", async () => {
  const cursor = { anchorSeq: 50, anchorId: "same" };
  const latest = timelinePage([], cursor);
  const page2 = timelinePage([completedTurn("thr_repeat:t1:turn", 1)], cursor);
  const { route, timelineCalls, warnings } = register(async (args) =>
    args.beforeAnchorId === undefined ? latest : page2,
  );
  const response = await route!.handler(
    fakeContext("thr_repeat", "thr_repeat:missing:turn") as never,
  );
  assert.equal(response.status, 200);
  assert.equal(timelineCalls.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /thr_repeat.*repeated olderCursor/);
});

test("server stops on stale and malformed older cursors", async () => {
  const latestStale = timelinePage([], { anchorSeq: 50, anchorId: "c1" });
  const pageStale = timelinePage([], { anchorSeq: 60, anchorId: "c2" });
  const stale = register(async (args) =>
    args.beforeAnchorId === undefined ? latestStale : pageStale,
  );
  const staleResponse = await stale.route!.handler(
    fakeContext("thr_stale", "thr_stale:missing:turn") as never,
  );
  assert.equal(staleResponse.status, 200);
  assert.equal(stale.timelineCalls.length, 2);
  assert.equal(stale.warnings.length, 1);
  assert.match(stale.warnings[0]!, /thr_stale.*stale olderCursor/);

  const latestMalformed = timelinePage([], { anchorSeq: 50, anchorId: "c1" });
  const pageMalformed = timelinePage([], {
    anchorSeq: 30,
    anchorId: "",
  });
  const malformed = register(async (args) =>
    args.beforeAnchorId === undefined ? latestMalformed : pageMalformed,
  );
  const malformedResponse = await malformed.route!.handler(
    fakeContext("thr_bad_cursor", "thr_bad_cursor:missing:turn") as never,
  );
  assert.equal(malformedResponse.status, 200);
  assert.equal(malformed.timelineCalls.length, 2);
  assert.equal(malformed.warnings.length, 1);
  assert.match(malformed.warnings[0]!, /thr_bad_cursor.*invalid olderCursor/);

  const latestInvalid = timelinePage([], { anchorSeq: 50, anchorId: "" });
  const invalid = register(async () => latestInvalid);
  const invalidResponse = await invalid.route!.handler(
    fakeContext("thr_bad_latest", "thr_bad_latest:missing:turn") as never,
  );
  assert.equal(invalidResponse.status, 200);
  assert.equal(invalid.timelineCalls.length, 1);
  assert.equal(invalid.warnings.length, 1);
  assert.match(invalid.warnings[0]!, /thr_bad_latest.*invalid olderCursor/);
});

test("server returns partial latest turns when an older page fails", async () => {
  const latest = timelinePage([completedTurn("thr_err:latest:turn", 1)], {
    anchorSeq: 10,
    anchorId: "c10",
  });
  const { route, timelineCalls, warnings } = register(async (args) => {
    if (args.beforeAnchorId !== undefined) throw new Error("older page exploded");
    return latest;
  });
  const response = await route!.handler(
    fakeContext("thr_err", "thr_err:old:turn") as never,
  );
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).turns, {
    "thr_err:latest:turn": "Ran 1 tool.",
  });
  assert.equal(timelineCalls.length, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /thr_err.*older page exploded/);
});

test("server makes one latest timeline call when requested ids are already present", async () => {
  const latest = timelinePage([completedTurn("thr_have:t1:turn", 1)], {
    anchorSeq: 10,
    anchorId: "c10",
  });
  const { route, timelineCalls, warnings } = register(async () => latest);
  const response = await route!.handler(
    fakeContext("thr_have", "thr_have:t1:turn") as never,
  );
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).turns, {
    "thr_have:t1:turn": "Ran 1 tool.",
  });
  assert.deepEqual(timelineCalls, [
    { threadId: "thr_have", includeNestedRows: true, segmentLimit: 100 },
  ]);
  assert.equal(warnings.length, 0);
});

test("server validates turnIds and ignores empty turnIds", async () => {
  const { route, timelineCalls } = register(async () => fixture);

  for (const bad of [
    "not-a-turn-id",
    "thr_ok:t1:turn,bad",
    "thr_ok:bad:row",
    `${"a".repeat(290)}:${"b".repeat(10)}:turn`,
    Array.from({ length: 51 }, (_, index) => `thr_ok:t${index}:turn`).join(","),
  ]) {
    const response = await route!.handler(fakeContext("thr_ok", bad) as never);
    assert.equal(response.status, 400, bad);
  }
  assert.equal(timelineCalls.length, 0);

  const empty = await route!.handler(fakeContext("thr_ok", "") as never);
  assert.equal(empty.status, 200);
  const commas = await route!.handler(fakeContext("thr_ok", ",,") as never);
  assert.equal(commas.status, 200);
  assert.equal(timelineCalls.length, 2);
});

test("server caches older turn digests and avoids paging again", async () => {
  const latest = timelinePage([], { anchorSeq: 50, anchorId: "c50" });
  const page2 = timelinePage([completedTurn("thr_cache:t1:turn", 1)], null);
  const { route, timelineCalls, warnings } = register(async (args) =>
    args.beforeAnchorId === undefined ? latest : page2,
  );
  const first = await route!.handler(fakeContext("thr_cache", "thr_cache:t1:turn") as never);
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json()).turns, { "thr_cache:t1:turn": "Ran 1 tool." });
  assert.equal(timelineCalls.length, 2);

  const second = await route!.handler(fakeContext("thr_cache", "thr_cache:t1:turn") as never);
  assert.equal(second.status, 200);
  assert.deepEqual((await second.json()).turns, { "thr_cache:t1:turn": "Ran 1 tool." });
  assert.equal(timelineCalls.length, 3);
  assert.equal(warnings.length, 0);
});
