import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRowsDigest,
  buildTurnDigests,
  buildTurnDigestsFromTimeline,
  buildWorkingState,
  buildWorkingStateFromTimeline,
  mergeTurnDigests,
} from "./working-state.ts";

test("completed turn digest uses raw timeline fields, dedupes files, and counts categories", () => {
  const rows = [
    {
      kind: "turn",
      id: "thr_raw:t1:turn",
      status: "completed",
      children: [
        {
          kind: "system",
          id: "thr_raw:op:reasoning:r1",
          systemKind: "operation",
          operationKind: "reasoning",
          status: "completed",
          title: "Thought for 2s",
        },
        {
          kind: "work",
          id: "thr_raw:command:c1",
          workKind: "command",
          status: "completed",
          activityIntents: [
            { type: "read", path: "src/a.ts" },
            { type: "read", path: "src/a.ts" },
            { type: "list_files", path: "src" },
            { type: "search", query: "foo" },
            { type: "unknown", command: "other" },
          ],
        },
        { kind: "work", id: "thr_raw:command:c2", workKind: "command", status: "completed" },
        { kind: "work", id: "thr_raw:file-read:f1", workKind: "file-read", status: "completed", path: "src/a.ts" },
        { kind: "work", id: "thr_raw:file-read:f2", workKind: "file-read", status: "completed", path: "src/b.ts" },
        { kind: "work", id: "thr_raw:search:s1", workKind: "search", status: "completed", mode: "content", query: "foo" },
        { kind: "work", id: "thr_raw:search:s2", workKind: "search", status: "completed", mode: "path", query: "bar" },
        { kind: "work", id: "thr_raw:tool:t1", workKind: "tool", status: "completed", toolName: "bash" },
        { kind: "work", id: "thr_raw:web-search:w1", workKind: "web-search", status: "completed", queries: ["a", "b"] },
        { kind: "work", id: "thr_raw:web-fetch:wf1", workKind: "web-fetch", status: "completed" },
        { kind: "work", id: "thr_raw:delegation:d1", workKind: "delegation", status: "completed" },
        { kind: "work", id: "thr_raw:delegation:d2", workKind: "delegation", status: "completed", toolArgs: {} },
        { kind: "work", id: "thr_raw:plan-steps:p1", workKind: "plan-steps", status: "completed" },
        { kind: "work", id: "thr_raw:extension:e1", workKind: "extension", status: "completed" },
        { kind: "work", id: "thr_raw:image-generation:i1", workKind: "image-generation", status: "completed" },
        { kind: "work", id: "thr_raw:image-view:i2", workKind: "image-view", status: "completed" },
        {
          kind: "work",
          id: "thr_raw:command:c3",
          workKind: "command",
          status: "completed",
          activityIntents: [{ type: "read", path: "src/a.ts" }],
        },
      ],
    },
  ];
  const state = buildWorkingState(rows);
  assert.deepEqual(state.turns, {
    "thr_raw:t1:turn":
      "Explored 2 files, 2 lists, 2 searches. Ran 1 command, 2 tools. " +
      "Researched 2 search queries, 1 web page. Ran 1 subagent. Updated plan 1 time. " +
      "Ran 1 plugin step. Generated 1 image. Viewed 1 image. Reasoned.",
  });
  assert.deepEqual(state.trailing, { rowIds: [], live: false, label: "", digest: "" });
});

test("file-change rows classify create, delete, edit, and pure rename changes", () => {
  assert.equal(
    buildRowsDigest([
      { kind: "work", workKind: "file-change", status: "completed", change: { kind: "add", path: "a.ts" } },
    ]),
    "Created 1 file.",
  );
  assert.equal(
    buildRowsDigest([
      { kind: "work", workKind: "file-change", status: "completed", change: { kind: "delete", path: "b.ts" } },
    ]),
    "Deleted 1 file.",
  );
  assert.equal(
    buildRowsDigest([
      {
        kind: "work",
        workKind: "file-change",
        status: "completed",
        change: { kind: "update", path: "c.ts", diff: "@@ -1 +1 @@\n-old\n+new\n" },
      },
    ]),
    "Edited 1 file.",
  );
  assert.equal(
    buildRowsDigest([
      {
        kind: "work",
        workKind: "file-change",
        status: "completed",
        change: {
          kind: "rename",
          path: "old.ts",
          movePath: "new.ts",
          diff: "diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n",
        },
      },
    ]),
    "Renamed 1 file.",
  );
});

test("trailing region stops at conversation and turn rows, includes interactive rows in rowIds", () => {
  const rows = [
    { kind: "work", id: "thr_boundary:old:tool", workKind: "tool", status: "completed" },
    { kind: "conversation", id: "thr_boundary:message:1" },
    { kind: "work", id: "thr_boundary:command:c1", workKind: "command", status: "pending", activityIntents: [] },
    {
      kind: "system",
      id: "thr_boundary:op:reasoning:r1",
      systemKind: "operation",
      operationKind: "reasoning",
      status: "completed",
    },
    { kind: "work", id: "thr_boundary:question:q1", workKind: "question", status: "pending" },
    { kind: "work", id: "thr_boundary:tool:t1", workKind: "tool", status: "pending", toolName: "ask_user" },
  ];
  const state = buildWorkingState(rows);
  assert.deepEqual(state.trailing.rowIds, [
    "thr_boundary:command:c1",
    "thr_boundary:op:reasoning:r1",
    "thr_boundary:question:q1",
    "thr_boundary:tool:t1",
  ]);
  assert.equal(state.trailing.live, true);
  assert.equal(state.trailing.label, "Waiting for you…");
  assert.equal(state.trailing.digest, "Ran 1 command, 1 tool. Reasoned.");
});

test("live labels cover active thinking, pending work, pending ask_user, and workflows", () => {
  const pendingWork = buildWorkingState([
    { kind: "work", id: "thr_live:command:c1", workKind: "command", status: "pending" },
  ]);
  assert.deepEqual(pendingWork.trailing, {
    rowIds: ["thr_live:command:c1"],
    live: true,
    label: "Calling tools…",
    digest: "Ran 1 command.",
  });

  const pendingReasoning = buildWorkingState([
    {
      kind: "system",
      id: "thr_live:op:reasoning:r1",
      systemKind: "operation",
      operationKind: "reasoning",
      status: "pending",
    },
  ]);
  assert.equal(pendingReasoning.trailing.live, true);
  assert.equal(pendingReasoning.trailing.label, "Thinking…");

  const activeThinking = buildWorkingStateFromTimeline({
    rows: [{ kind: "work", id: "thr_live:file-read:f1", workKind: "file-read", status: "completed", path: "a.ts" }],
    activeThinking: { id: "think_1", text: "Inspecting", startedAt: 1, updatedAt: 2 },
  });
  assert.equal(activeThinking.trailing.live, true);
  assert.equal(activeThinking.trailing.label, "Thinking…");
  assert.equal(activeThinking.trailing.digest, "Explored 1 file.");

  const askUser = buildWorkingState([
    { kind: "work", id: "thr_live:tool:t1", workKind: "tool", status: "pending", toolName: "ask_user_question" },
  ]);
  assert.equal(askUser.trailing.live, true);
  assert.equal(askUser.trailing.label, "Waiting for you…");

  const workflow = buildWorkingState([
    { kind: "work", id: "thr_live:workflow:w1", workKind: "workflow", status: "pending" },
  ]);
  assert.equal(workflow.trailing.live, true);
  assert.equal(workflow.trailing.label, "Waiting for you…");

  const activeWorkflow = buildWorkingStateFromTimeline({
    rows: [],
    activeWorkflows: [{ id: "workflow_1" }],
  });
  assert.deepEqual(activeWorkflow.trailing, {
    rowIds: [],
    live: true,
    label: "Working…",
    digest: "",
  });
});

test("non-live trailing region reports its digest as the label", () => {
  const state = buildWorkingState([
    { kind: "work", id: "thr_done:tool:t1", workKind: "tool", status: "completed" },
    { kind: "work", id: "thr_done:file-read:f1", workKind: "file-read", status: "completed", path: "a.ts" },
  ]);
  assert.deepEqual(state.trailing, {
    rowIds: ["thr_done:tool:t1", "thr_done:file-read:f1"],
    live: false,
    label: "Explored 1 file. Ran 1 tool.",
    digest: "Explored 1 file. Ran 1 tool.",
  });
});


test("trailing region looks behind a streaming assistant message but not a new user prompt", () => {
  const work = [
    { kind: "work", id: "thr_stream:tool:t1", workKind: "tool", status: "completed" },
    { kind: "work", id: "thr_stream:tool:t2", workKind: "tool", status: "completed" },
  ];
  const streaming = buildWorkingState([
    { kind: "conversation", id: "thr_stream:user-seed:1", role: "user" },
    ...work,
    { kind: "conversation", id: "thr_stream:assistant:1", role: "assistant", text: "Done." },
  ]);
  assert.equal(streaming.trailing.live, false);
  assert.equal(streaming.trailing.label, "Ran 2 tools.");
  assert.deepEqual(streaming.trailing.rowIds, ["thr_stream:tool:t1", "thr_stream:tool:t2"]);

  const nextPrompt = buildWorkingState([
    { kind: "conversation", id: "thr_stream:assistant:1", role: "assistant", text: "Done." },
    ...work,
    { kind: "conversation", id: "thr_stream:user-seed:2", role: "user", text: "Next" },
  ]);
  assert.equal(nextPrompt.trailing.label, "");
  assert.equal(nextPrompt.trailing.live, false);
  assert.deepEqual(nextPrompt.trailing.rowIds, []);
});


test("turn digest helpers collect completed turns and merge older pages without overwriting", () => {
  const rows = [
    {
      kind: "turn",
      id: "thr_help:done:turn",
      status: "completed",
      children: [{ kind: "work", id: "thr_help:tool:1", workKind: "tool", status: "completed" }],
    },
    {
      kind: "turn",
      id: "thr_help:running:turn",
      status: "running",
      children: [{ kind: "work", id: "thr_help:tool:2", workKind: "tool", status: "pending" }],
    },
    {
      kind: "turn",
      id: "thr_help:empty:turn",
      status: "completed",
      children: [],
    },
  ];
  assert.deepEqual(buildTurnDigests(rows), {
    "thr_help:done:turn": "Ran 1 tool.",
  });
  assert.deepEqual(
    buildTurnDigestsFromTimeline({ rows }),
    { "thr_help:done:turn": "Ran 1 tool." },
  );
  const latest = { "thr_help:done:turn": "Ran 2 tools." };
  const older = {
    "thr_help:done:turn": "Ran 9 tools.",
    "thr_help:old:turn": "Ran 3 tools.",
  };
  const merged = mergeTurnDigests(latest, older);
  assert.deepEqual(merged, {
    "thr_help:done:turn": "Ran 2 tools.",
    "thr_help:old:turn": "Ran 3 tools.",
  });
  assert.deepEqual(latest, { "thr_help:done:turn": "Ran 2 tools." });
  assert.deepEqual(older, {
    "thr_help:done:turn": "Ran 9 tools.",
    "thr_help:old:turn": "Ran 3 tools.",
  });
});
