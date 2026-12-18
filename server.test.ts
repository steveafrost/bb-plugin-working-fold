import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi, PluginHttpHandler, PluginHttpRouteOptions } from "@get-bb/plugin-sdk";
import workingFold from "./server.ts";
import { buildWorkingStateFromTimeline } from "./working-state.ts";

function fakeContext(threadId: string | undefined) {
  const url = new URL("http://localhost/api/v1/plugins/working-fold/http/state");
  if (threadId !== undefined) url.searchParams.set("threadId", threadId);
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

function register(timeline: (args: { threadId: string; includeNestedRows?: boolean; segmentLimit?: number }) => Promise<unknown>) {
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
        timeline: async (args: { threadId: string; includeNestedRows?: boolean; segmentLimit?: number }) => {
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
