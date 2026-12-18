// Browser-level smoke and performance test for Working Fold.
// Builds a local fixture that runs the compiled content script in a real
// headless browser through the bb browser-automation CLI. Run with:
//   npm run smoke:browser
// Requires bb and its local browser. Skips (exit 0) only when they are absent.

import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoDir = path.dirname(fileURLToPath(import.meta.url));

function runBb(args, options = {}) {
  return spawnSync("bb", args, {
    cwd: repoDir,
    encoding: "utf8",
    timeout: options.timeout ?? 120000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

class SmokeFailure extends Error {}

function fail(message) {
  throw new SmokeFailure(message);
}

const probe = runBb(["--version"], { timeout: 10000 });
if (probe.error?.code === "ENOENT") {
  console.log("SKIP smoke:browser: bb CLI is not available.");
  process.exit(0);
}

function detectHostId() {
  if (process.env.WF_SMOKE_HOST) return process.env.WF_SMOKE_HOST;
  const status = runBb(["status", "--json"], { timeout: 15000 });
  if (status.status === 0) {
    try {
      const parsed = JSON.parse(status.stdout);
      const hostId =
        parsed?.thread?.environment?.hostId ??
        parsed?.environment?.hostId ??
        parsed?.hostId;
      if (typeof hostId === "string" && hostId.length > 0) return hostId;
    } catch {
      // Fall through.
    }
  }
  return null;
}

const hostId = detectHostId();
if (!hostId) {
  console.error("smoke:browser failed: could not determine the local bb host id");
  process.exit(1);
}

import fs from "node:fs";
const sourceFiles = ["config.ts", "bb-dom.ts", "fold.ts"];

function stripModuleSyntax(output) {
  return output
    .replace(/^import\b[^;]*;\s*/gmu, "")
    .replace(/^export\s+/gmu, "");
}

function compileFixtureScript() {
  return sourceFiles
    .map((name) => {
      const source = fs.readFileSync(path.join(repoDir, name), "utf8");
      const output = ts.transpileModule(source, {
        fileName: name,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          removeComments: true,
        },
      }).outputText;
      return stripModuleSyntax(output)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join("\n");
    })
    .join("\n");
}

const compiledFold = compileFixtureScript();

const fixtureHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Working Fold smoke</title></head>
<body>
<script>window.addEventListener("error", (event) => { window.__WF_ERROR = String(event.message || event.error); }); window.addEventListener("unhandledrejection", (event) => { window.__WF_ERROR = String(event.reason); });</script>
<div id="app"></div>
<pre id="smoke-result">pending</pre>
<script>
${compiledFold}
</script>
<script>

const result = {
  ok: false,
  error: null,
  initial: null,
  unrelatedMutations: null,
  burst: null,
  done: null,
};

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const applyStats = { count: 0, durations: [], totalMs: 0, maxMs: 0 };
const nativeRAF = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) => nativeRAF((timestamp) => {
  const started = performance.now();
  callback(timestamp);
  const duration = performance.now() - started;
  applyStats.count += 1;
  applyStats.durations.push(duration);
  applyStats.totalMs += duration;
  applyStats.maxMs = Math.max(applyStats.maxMs, duration);
});

const fetchCalls = [];
let serverMode = "live";
const digestText = "Explored 3 files. Ran 20 commands.";
window.fetch = async (url) => {
  fetchCalls.push(String(url));
  if (serverMode === "live") {
    return new Response(JSON.stringify({
      turns: {},
      trailing: { rowIds: [], live: true, label: "", digest: "" },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({
    turns: { "thr_smoke:t9:turn": "Ran 1 tool." },
    trailing: { rowIds: [], live: false, label: digestText, digest: digestText },
  }), { status: 200, headers: { "content-type": "application/json" } });
};

function makeRow(id, text) {
  const row = document.createElement("div");
  row.setAttribute("data-timeline-row-id", id);
  const title = document.createElement("span");
  title.textContent = text;
  row.append(title);
  return row;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const app = document.getElementById("app");
  const timelineContainer = document.createElement("div");
  const flowWrap = document.createElement("div");
  const list = document.createElement("div");
  list.setAttribute("data-timeline-row-list", "top-level");
  const items = document.createElement("div");
  items.setAttribute("data-timeline-items", "");
  list.append(items);
  flowWrap.append(list);
  // BB 0.52 wraps the list as column > contents > relative > list, with the
  // Working... indicator beside contents in the column.
  const contents = document.createElement("div");
  contents.append(flowWrap);
  timelineContainer.append(contents);
  const scrollRoot = document.createElement("div");
  scrollRoot.setAttribute("data-scroll-attached", "");
  scrollRoot.append(timelineContainer);
  app.append(scrollRoot);
  const sidebar = document.createElement("div");
  sidebar.setAttribute("class", "sidebar");
  document.body.append(sidebar);
  const indicatorWrap = document.createElement("div");
  const indicator = document.createElement("span");
  indicator.setAttribute("data-motion", "shine");
  indicator.textContent = "Working on the task";
  indicatorWrap.append(indicator);
  timelineContainer.append(indicatorWrap);

  const initialRows = [];
  for (let i = 0; i < 220; i++) {
    const row = makeRow("thr_smoke:command:c_" + i, "Ran command: ls " + i);
    initialRows.push(row);
    items.append(row);
  }

  const controller = new AbortController();
  const stop = startFold(controller.signal, { pollIntervalMs: 100 });
  await wait(120);

  const heads = document.querySelectorAll("[data-wf-head]");
  const head = heads[0];
  const hiddenRows = document.querySelectorAll("[data-wf-hidden]").length;
  assert(heads.length === 1, "expected one collapsed status line, got " + heads.length);
  assert(head.getAttribute("data-wf-head") === "collapsed", "status line is not collapsed");
  assert(head.getAttribute("data-wf-label") === "Working on the task", "unexpected live label: " + head.getAttribute("data-wf-label"));
  assert(indicatorWrap.hasAttribute("data-wf-working-hidden"), "expected BB Working... indicator hidden while live");
  assert(hiddenRows >= 200, "expected long timeline rows hidden, got " + hiddenRows);
  assert(fetchCalls.length === 1, "expected one initial state fetch, got " + fetchCalls.length);
  assert(scrollRoot.classList.contains("working-fold-layout-sync"), "expected a layout sync pulse on scroll content");
  result.initial = {
    statusLines: heads.length,
    label: head.getAttribute("data-wf-label"),
    hiddenRows,
    indicatorHidden: indicatorWrap.hasAttribute("data-wf-working-hidden"),
    fetchCalls: fetchCalls.length,
  };

  const pending = makeRow("thr_smoke:command:pending", "Running command: npm test");
  const pendingTitle = pending.querySelector("span");
  pendingTitle.setAttribute("data-motion", "shine");
  pendingTitle.setAttribute("class", "bb-motion-shine");
  items.append(pending);
  await wait(80);
  assert(head.getAttribute("data-wf-label") === "Running command: npm test", "expected the pending action title, got " + head.getAttribute("data-wf-label"));
  pendingTitle.textContent = "Running command: npm run build";
  await wait(80);
  assert(head.getAttribute("data-wf-label") === "Running command: npm run build", "expected updated action title, got " + head.getAttribute("data-wf-label"));
  result.liveAction = {
    initial: "Running command: npm test",
    updated: head.getAttribute("data-wf-label"),
  };
  pendingTitle.textContent = "Ran command: npm test";
  pendingTitle.removeAttribute("data-motion");
  pendingTitle.removeAttribute("class");
  await wait(80);
  assert(head.getAttribute("data-wf-label") === "Working on the task", "expected live fallback label after action finished, got " + head.getAttribute("data-wf-label"));
  pending.remove();
  await wait(80);

  applyStats.count = 0;
  applyStats.durations = [];
  applyStats.totalMs = 0;
  applyStats.maxMs = 0;
  for (let i = 0; i < 60; i++) {
    const junk = document.createElement("div");
    junk.textContent = "sidebar update " + i;
    sidebar.append(junk);
    sidebar.className = "sidebar state-" + i;
    const button = document.createElement("button");
    button.setAttribute("aria-expanded", String(i % 2 === 0));
    sidebar.append(button);
    initialRows[i % initialRows.length].querySelector("span").textContent = "Ran command: ls " + i;
    await wait(2);
  }
  await wait(80);
  assert(applyStats.count === 0, "unrelated mutations triggered " + applyStats.count + " applies");
  assert(fetchCalls.length === 1, "unrelated mutations triggered a fetch");
  result.unrelatedMutations = {
    mutations: 60 * 4,
    applies: applyStats.count,
    fetchCalls: fetchCalls.length,
  };

  applyStats.count = 0;
  applyStats.durations = [];
  applyStats.totalMs = 0;
  applyStats.maxMs = 0;
  const burstAdditions = 40;
  for (let i = 0; i < burstAdditions; i++) {
    const row = makeRow("thr_smoke:command:extra_" + i, "Ran command: ls " + i);
    items.append(row);
    await wait(18);
  }
  await wait(100);
  assert(applyStats.count > 0, "live row additions caused no applies");
  assert(applyStats.count <= burstAdditions + 2, "live additions caused too many applies: " + applyStats.count);
  assert(fetchCalls.length === 1, "live row additions triggered fetches: " + fetchCalls.length);
  const stillHeads = document.querySelectorAll("[data-wf-head]");
  assert(stillHeads.length === 1, "live updates produced multiple status lines");
  assert(stillHeads[0].getAttribute("data-wf-head") === "collapsed", "status line stopped being collapsed");
  result.burst = {
    additions: burstAdditions,
    applies: applyStats.count,
    totalApplyMs: Number(applyStats.totalMs.toFixed(3)),
    avgApplyMs: Number((applyStats.totalMs / Math.max(1, applyStats.count)).toFixed(3)),
    maxApplyMs: Number(applyStats.maxMs.toFixed(3)),
    fetchCalls: fetchCalls.length,
  };

  serverMode = "done";
  const transitionStarted = performance.now();
  indicator.setAttribute("data-motion", "quiet");
  await wait(120);
  let doneLabel = head.getAttribute("data-wf-label");
  for (let i = 0; i < 20 && doneLabel !== digestText; i++) {
    await wait(50);
    doneLabel = head.getAttribute("data-wf-label");
  }
  const transitionMs = performance.now() - transitionStarted;
  assert(fetchCalls.length === 2, "live-to-done should fetch once, got " + (fetchCalls.length - 1));
  assert(String(fetchCalls[1]).includes("threadId=thr_smoke"), "unexpected state URL: " + fetchCalls[1]);
  assert(doneLabel === digestText, "expected done digest label, got " + doneLabel);
  assert(!indicatorWrap.hasAttribute("data-wf-working-hidden"), "BB Working... indicator stayed hidden after done");
  result.done = {
    label: doneLabel,
    transitionMs: Number(transitionMs.toFixed(1)),
    fetchCalls: fetchCalls.length,
    stateUrl: fetchCalls[1],
  };

  stop();
  document.getElementById("smoke-result").textContent = JSON.stringify(result);
  window.__WF_SMOKE_RESULT__ = { ...result, ok: true };
}

run().catch((error) => {
  result.error = error instanceof Error ? error.message : String(error);
  result.stats = {
    applies: applyStats.count,
    fetchCalls: fetchCalls.length,
  };
  try {
    document.getElementById("smoke-result").textContent = JSON.stringify(result);
  } catch {
    // Ignore serialization errors while reporting the first failure.
  }
  window.__WF_SMOKE_RESULT__ = result;
});
</script>
</body>
</html>`;

let sessionId = null;
let exitCode = 0;

try {
  const fixtureUrl = `data:text/html;base64,${Buffer.from(fixtureHtml, "utf8").toString("base64")}`;

  const opened = runBb([
    "browser-automation",
    "open",
    "--backend",
    "local",
    "--headless",
    "--machine",
    hostId,
    "--json",
  ]);
  if (opened.status !== 0) {
    const details = `${opened.stdout ?? ""}\n${opened.stderr ?? ""}`.trim();
    if (
      opened.error?.code === "ENOENT" ||
      /ENOENT|chrome.*(?:not found|missing|unavailable)|(?:browser|chrome).*(?:unavailable|not installed)/iu.test(details)
    ) {
      console.log(`SKIP smoke:browser: browser is not available (${details || opened.error?.code}).`);
      process.exitCode = 0;
    } else {
      fail(`could not open a browser session: ${details}`);
    }
  } else {
    let openResult;
    try {
      openResult = JSON.parse(opened.stdout);
    } catch {
      fail(`browser open returned invalid JSON: ${opened.stdout}`);
    }
    sessionId = openResult.id;
    if (!sessionId) fail(`browser open returned no session id: ${opened.stdout}`);

    const browserScript = `
const p = await browser.getPage("main");
await p.goto(${JSON.stringify(fixtureUrl)});
let raw = null;
for (let i = 0; i < 150; i++) {
  raw = await p.evaluate(() => JSON.stringify(window.__WF_SMOKE_RESULT__ || null));
  if (raw && raw !== "null") break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}
if (!raw || raw === "null") {
  const details = await p.evaluate(() => JSON.stringify({
    error: window.__WF_ERROR || null,
    body: document.body ? document.body.innerText.slice(0, 1000) : null,
    hasStartFold: typeof startFold,
    result: window.__WF_SMOKE_RESULT__ || null,
  }));
  throw new Error("fixture did not finish: " + details);
}
console.log("WF_RESULT:" + raw);
`;
    const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), "working-fold-smoke-script-"));
    const scriptFile = path.join(scriptDir, "run.mjs");
    fs.writeFileSync(scriptFile, browserScript);
    let ran;
    try {
      ran = runBb([
        "browser-automation",
        "run",
        sessionId,
        "--json",
        "--timeout-ms",
        "25000",
        "--script-file",
        scriptFile,
        "--script-host",
        hostId,
      ]);
    } finally {
      fs.rmSync(scriptDir, { recursive: true, force: true });
    }
    if (ran.status !== 0) {
      fail(`browser run failed: ${(ran.stdout || ran.stderr || "").trim()}`);
    }
    let runJson;
    try {
      runJson = JSON.parse(ran.stdout);
    } catch {
      fail(`browser run returned invalid JSON: ${ran.stdout}`);
    }
    const text = typeof runJson.text === "string" ? runJson.text : "";
    const marker = "WF_RESULT:";
    const markerIndex = text.indexOf(marker);
    if (markerIndex === -1) {
      fail(`fixture result missing from browser output: ${text}`);
    }
    const line = text.slice(markerIndex + marker.length).split(/\r?\n/u)[0];
    let result;
    try {
      result = JSON.parse(line);
    } catch {
      fail(`fixture result was not valid JSON: ${line}`);
    }
    if (!result?.ok) {
      console.error(`smoke:browser fixture failure: ${JSON.stringify(result)}`);
      exitCode = 1;
    } else {
      console.log(`smoke:browser passed against ${hostId}`);
      console.log(
        `  initial: ${result.initial.statusLines} status line, ${result.initial.hiddenRows} hidden rows, ${result.initial.fetchCalls} fetch`,
      );
      console.log(
        `  live action: "${result.liveAction.initial}" -> "${result.liveAction.updated}"`,
      );
      console.log(
        `  unrelated: ${result.unrelatedMutations.mutations} mutations -> ${result.unrelatedMutations.applies} applies, ${result.unrelatedMutations.fetchCalls} fetch`,
      );
      console.log(
        `  live burst: ${result.burst.additions} additions -> ${result.burst.applies} applies, avg ${result.burst.avgApplyMs} ms, max ${result.burst.maxApplyMs} ms, ${result.burst.fetchCalls} fetch`,
      );
      console.log(
        `  done: label "${result.done.label}", ${result.done.fetchCalls} fetches, transition ${result.done.transitionMs} ms`,
      );
    }
  }
} catch (error) {
  console.error(`smoke:browser failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  exitCode = 1;
} finally {
  if (sessionId) {
    runBb(["browser-automation", "close", sessionId, "--json"], { timeout: 30000 });
  }
}
process.exit(exitCode);
