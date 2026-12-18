// Regression tests for the fold logic, run with `npm test` (Node 24+, which
// strips the types). They use a small stand-in DOM that implements only what
// fold.ts touches, shaped like the timelines BB 0.51 and 0.52 render.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

class FakeElement {
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  style: Record<string, string> = {};
  height = 40;
  parentElement: FakeElement | null = null;
  text = "";

  tagName: string;

  constructor(tagName = "DIV") {
    this.tagName = tagName;
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  get isConnected(): boolean {
    return this === body || (this.parentElement?.isConnected ?? false);
  }

  get classList() {
    return { contains: (name: string) => (this.getAttribute("class") ?? "").split(/\s+/).includes(name) };
  }

  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) {
      if (selector === "[data-timeline-row-id]" && el.hasAttribute("data-timeline-row-id")) return el;
      if (selector === '[data-timeline-row-list="bundle"]' && el.dataset.timelineRowList === "bundle") return el;
      if (selector === "button" && el.tagName === "BUTTON") return el;
    }
    return null;
  }

  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  get dataset(): Record<string, string | undefined> {
    const name = (key: string) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return new Proxy(
      {},
      {
        get: (_, key: string) => this.attrs.get(name(key)),
        set: (_, key: string, value: string) => (this.attrs.set(name(key), String(value)), true),
        deleteProperty: (_, key: string) => (this.attrs.delete(name(key)), true),
      },
    );
  }
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  getBoundingClientRect() {
    return { height: this.height };
  }
  append(...els: FakeElement[]) {
    for (const el of els) el.parentElement = this;
    this.children.push(...els);
  }
  prepend(el: FakeElement) {
    el.parentElement = this;
    this.children.unshift(el);
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (selector.includes(", ")) return selector.split(", ").flatMap((part) => this.querySelectorAll(part));
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
    const matches = (el: FakeElement) => selector.startsWith(".")
      ? el.classList.contains(selector.slice(1))
      : !!m && el.attrs.has(m[1]!) && (m[2] === undefined || el.attrs.get(m[1]!) === m[2]);
    const found: FakeElement[] = [];
    const walk = (el: FakeElement) => {
      for (const child of el.children) {
        if (matches(child)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

class FakeButton extends FakeElement {
  clicks = 0;

  constructor() {
    super("BUTTON");
  }

  click(target: FakeElement = this) {
    click(target);
    this.clicks++;
    this.setAttribute("aria-expanded", String(this.getAttribute("aria-expanded") !== "true"));
  }
}

type Listener = (event: { target: FakeElement; key?: string; preventDefault(): void; stopPropagation(): void }) => void;

interface FakeMutationRecord {
  type: string;
  target: FakeElement;
  attributeName?: string;
  oldValue?: string | null;
  addedNodes?: FakeElement[];
  removedNodes?: FakeElement[];
}

let body: FakeElement;
let frames: Map<number, () => void>;
let nextFrame: number;
let listeners: Map<string, Listener>;
let observed: { attributeFilter?: string[]; attributeOldValue?: boolean } | null;
let onMutation: (records?: FakeMutationRecord[]) => void;
let disconnected: boolean;
let startFold: typeof import("./fold.ts").startFold;
let setFoldConfig: typeof import("./fold.ts").setFoldConfig;
let applyFoldSettings: typeof import("./fold.ts").applyFoldSettings;
let stop: (() => void) | null;

beforeEach(async () => {
  body = new FakeElement();
  frames = new Map();
  nextFrame = 0;
  listeners = new Map();
  observed = null;
  disconnected = false;
  stop = null;
  Object.assign(globalThis, {
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLButtonElement: FakeButton,
    document: {
      body,
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    },
    MutationObserver: class {
      constructor(callback: (records: FakeMutationRecord[]) => void) {
        onMutation = (
          records = [{ type: "attributes", attributeName: "data-timeline-row-id", oldValue: null, target: body }],
        ) => callback(records);
      }
      observe(_: unknown, options: { attributeFilter?: string[]; attributeOldValue?: boolean }) {
        observed = options;
      }
      disconnect() {
        disconnected = true;
      }
    },
    requestAnimationFrame: (fn: () => void) => (frames.set(++nextFrame, fn), nextFrame),
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
  ({ startFold, setFoldConfig, applyFoldSettings } = await import("./fold.ts"));
  setFoldConfig({});
});

afterEach(() => stop?.());

/** Start the fold and run its first pass. */
function start(options?: Parameters<typeof startFold>[1]) {
  stop = startFold(new AbortController().signal, options);
  flush();
}
/** Deliver a mutation to the observer and run the pass it schedules. */
function rerun(records?: FakeMutationRecord[]) {
  onMutation(records);
  flush();
}
function mutation(records: FakeMutationRecord[]): boolean {
  onMutation(records);
  return frames.size > 0;
}
function flush() {
  const pending = [...frames.values()];
  frames.clear();
  for (const fn of pending) fn();
}
function click(target: FakeElement) {
  listeners.get("click")!({ target, preventDefault() {}, stopPropagation() {} });
}

function row(id: string): FakeElement {
  const el = new FakeElement();
  el.setAttribute("data-timeline-row-id", id);
  el.setAttribute("data-timeline-window-key", id);
  return el;
}
const activity = (n: number | string) => row(`thr_1:command:${n}`);
const summary = (n: number | string) => row(`thr_1:turn_1:work-summary:${n}`);
const message = (n: number | string) => row(`thr_1:message:${n}`);
function marker(name: string): FakeElement {
  const el = new FakeElement();
  el.setAttribute(name, "");
  return el;
}
const windowSpacer = () => marker("data-timeline-window-spacer");
const unreadDivider = () => marker("data-scroll-landmark-id");

/** A top-level row list as bb 0.50.1 renders it: list > items > rows. */
function timeline(children: FakeElement[], { windowed = false } = {}) {
  const list = new FakeElement();
  list.setAttribute("data-timeline-row-list", "top-level");
  const items = new FakeElement();
  items.setAttribute("data-timeline-items", "");
  if (windowed) items.setAttribute("data-timeline-virtual-spacer", "");
  items.append(...children);
  list.append(items);
  body.append(list);
  return { list, items };
}

const FOLD_ATTRS = [
  "data-wf-head",
  "data-wf-hidden",
  "data-wf-label",
  "data-wf-owns-a11y",
  "data-wf-thinking-hidden",
  "role",
  "tabindex",
  "aria-expanded",
];
function assertUntouched(rows: FakeElement[]) {
  for (const el of rows) {
    for (const name of FOLD_ATTRS) {
      assert.equal(el.hasAttribute(name), false, `${el.getAttribute("data-timeline-row-id")} has ${name}`);
    }
  }
}
const state = (rows: FakeElement[]) =>
  rows.map((el) => el.getAttribute("data-wf-head") ?? (el.hasAttribute("data-wf-hidden") ? "hidden" : "shown"));

test("ordinary list: folds a contiguous run and keeps the newest row", () => {
  const rows = [message(0), summary(1), activity(2), activity(3), activity(4)];
  timeline(rows);
  start();
  assert.deepEqual(state(rows), ["shown", "collapsed", "hidden", "hidden", "shown"]);
  assert.equal(rows[1]!.getAttribute("data-wf-label"), "3 earlier steps");
  assert.equal(rows[1]!.getAttribute("role"), "button");
  assert.equal(rows[1]!.getAttribute("tabindex"), "0");
  assert.equal(rows[1]!.getAttribute("aria-expanded"), "false");
  assertUntouched([rows[0]!, rows[4]!]);
});

test("ordinary list: rows directly in the row list fold too", () => {
  const list = new FakeElement();
  list.setAttribute("data-timeline-row-list", "top-level");
  const rows = [activity(1), activity(2), activity(3)];
  list.append(...rows);
  body.append(list);
  start();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
});

test("ordinary list: click toggles, and stopping removes every mark", () => {
  const rows = [activity(1), activity(2), activity(3), activity(4)];
  timeline(rows);
  start();
  click(rows[0]!);
  assert.deepEqual(state(rows), ["expanded", "shown", "shown", "shown"]);
  assert.equal(rows[0]!.getAttribute("aria-expanded"), "true");
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Hide 3 earlier steps");
  click(rows[0]!);
  assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden", "shown"]);
  stop!();
  stop = null;
  assert.equal(disconnected, true);
  assertUntouched(rows);
});

test("long windowed list (bb 0.50.1 flow layout): nothing is folded", () => {
  const rows = Array.from({ length: 12 }, (_, i) => activity(i));
  const tail = Array.from({ length: 12 }, (_, i) => activity(100 + i));
  timeline([windowSpacer(), ...rows, windowSpacer(), ...tail], { windowed: true });
  start();
  assertUntouched([...rows, ...tail]);
});

test("long windowed list with every row mounted and no spacer: nothing is folded", () => {
  const rows = Array.from({ length: 24 }, (_, i) => activity(i));
  timeline(rows, { windowed: true });
  start();
  assertUntouched(rows);
});

// Both summary kinds share the same ID, expansion state and nested list.
function bundle(children: FakeElement[], { windowed = false, live = true, motion = false } = {}) {
  const owner = row(`thr_1:t1:work-summary:${children[0]?.dataset.timelineRowId}`);
  const card = new FakeElement();
  const header = new FakeElement();
  header.setAttribute("class", "group/timeline-row");
  const button = new FakeButton();
  const title = new FakeElement("SPAN");
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("class", live ? "group/toggle text-foreground" : "group/toggle text-subtle-foreground");
  if (live && motion) {
    title.setAttribute("class", "shrink-0 whitespace-pre bb-motion-shine");
    title.setAttribute("data-motion", "shine");
  } else if (live) {
    title.setAttribute("class", "animate-shine");
  }
  const segments = new FakeElement("SPAN");
  segments.append(title);
  const summaryContent = new FakeElement("SPAN");
  summaryContent.append(segments);
  const label = new FakeElement("SPAN");
  label.append(summaryContent);
  button.append(label, new FakeElement("SVG"));
  header.append(button);
  const content = new FakeElement();
  const list = new FakeElement();
  list.setAttribute("data-timeline-row-list", "bundle");
  const items = new FakeElement();
  items.setAttribute("data-timeline-items", "");
  items.append(...children);
  list.append(items);
  content.append(list);
  card.append(header, content);
  owner.append(card);
  const outer = [activity(10), activity(11), owner, activity(12), activity(13)];
  timeline(windowed ? [windowSpacer(), ...outer] : outer, { windowed });
  return { owner, outer, title, button, card, content, items, list };
}

test("live bundle in an ordinary list: fold, expand, collapse, and clean up", () => {
  const rows = [row("thr_1:tool:1"), row("thr_1:op:reasoning:2"), row("thr_1:tool:3")];
  const { outer } = bundle(rows);
  start();
  assertUntouched(outer);
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "2 earlier steps");
  click(rows[0]!);
  assert.deepEqual(state(rows), ["expanded", "shown", "shown"]);
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Hide 2 earlier steps");
  click(rows[0]!);
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  stop!();
  stop = null;
  assertUntouched(rows);
});

test("live bundle in a flow-windowed list: only its inner rows fold", () => {
  const rows = [activity(1), activity(2), activity(3)];
  const { outer } = bundle(rows, { windowed: true });
  start();
  assertUntouched(outer);
  for (const row of outer) assert.deepEqual(row.style, {});
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  click(rows[0]!);
  assert.deepEqual(state(rows), ["expanded", "shown", "shown"]);
  assertUntouched(outer);
});

test("user-expanded step-summary stays untouched even with shimmer in its body", () => {
  const rows = [activity(1), activity(2), activity(3)];
  const nestedShimmer = new FakeElement("SPAN");
  nestedShimmer.setAttribute("class", "animate-shine");
  rows[0]!.append(nestedShimmer);
  const { outer } = bundle(rows, { live: false });
  start();
  assertUntouched([...outer, ...rows]);
});

test("same summary ID becomes a closed step: restore the previously folded children", () => {
  const rows = [activity(1), activity(2), activity(3)];
  const { outer, title, button } = bundle(rows);
  start();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  assert.ok(observed?.attributeFilter?.includes("class"));
  title.removeAttribute("class");
  button.setAttribute("class", "text-subtle-foreground");
  rerun();
  assertUntouched([...outer, ...rows]);
});

test("a window spacer between mounted rows never joins them into one run", () => {
  // Unmarked container: even if bb drops the windowing attribute, a spacer
  // stands for unmounted rows, so the rows around it are not neighbours.
  const rows = [activity(1), activity(2), activity(3)];
  timeline([rows[0]!, rows[1]!, windowSpacer(), rows[2]!]);
  start();
  assertUntouched(rows);
});

test("the unread divider ends a run", () => {
  const before = [activity(1), activity(2)];
  const after = [activity(3), activity(4)];
  timeline([...before, unreadDivider(), ...after]);
  start();
  assertUntouched([...before, ...after]);
});

test("runs on each side of a divider fold separately", () => {
  const before = [activity(1), activity(2), activity(3)];
  const after = [activity(4), activity(5), activity(6), activity(7)];
  timeline([...before, unreadDivider(), ...after]);
  start();
  assert.deepEqual(state(before), ["collapsed", "hidden", "shown"]);
  assert.equal(before[0]!.getAttribute("data-wf-label"), "2 earlier steps");
  assert.deepEqual(state(after), ["collapsed", "hidden", "hidden", "shown"]);
  assert.equal(after[0]!.getAttribute("data-wf-label"), "3 earlier steps");
});

test("transition: a folded list that becomes windowed is fully restored", () => {
  const rows = [activity(1), activity(2), activity(3), activity(4)];
  const { items } = timeline(rows);
  start();
  click(rows[0]!);
  click(rows[0]!);
  assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden", "shown"]);

  // bb turns windowing on in place once the timeline is long enough; the
  // observer (which watches this attribute) schedules another pass.
  assert.ok(observed?.attributeFilter?.includes("data-timeline-virtual-spacer"));
  items.setAttribute("data-timeline-virtual-spacer", "");
  rerun();
  assertUntouched(rows);

  // And back: folding resumes when the list is no longer windowed.
  items.removeAttribute("data-timeline-virtual-spacer");
  rerun();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden", "shown"]);
});

test("transition: a former head that becomes a folded member is no longer a button", () => {
  const rows = [activity(2), activity(3), activity(4)];
  const { items } = timeline(rows);
  start();
  assert.equal(rows[0]!.getAttribute("role"), "button");

  const earlier = activity(1);
  items.prepend(earlier);
  rerun();
  assert.deepEqual(state([earlier, ...rows]), ["collapsed", "hidden", "hidden", "shown"]);
  assert.equal(earlier.getAttribute("role"), "button");
  assertUntouched([rows[2]!]);
  for (const name of ["role", "tabindex", "aria-expanded", "data-wf-owns-a11y", "data-wf-head", "data-wf-label"]) {
    assert.equal(rows[0]!.hasAttribute(name), false, name);
  }

  click(earlier);
  assert.deepEqual(state([earlier, ...rows]), ["expanded", "shown", "shown", "shown"]);
  assert.equal(rows[0]!.hasAttribute("role"), false);
  assert.equal(rows[0]!.hasAttribute("tabindex"), false);
});

test("transition: a run that shrinks below the minimum is restored", () => {
  const rows = [activity(1), activity(2), activity(3)];
  const { items } = timeline(rows);
  start();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  items.children.splice(1, 0, unreadDivider());
  rerun();
  assertUntouched(rows);
});

test("a role bb set on a row is left alone", () => {
  const rows = [activity(1), activity(2), activity(3)];
  rows[0]!.setAttribute("role", "group");
  const { items } = timeline(rows);
  start();
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "collapsed");
  items.setAttribute("data-timeline-virtual-spacer", "");
  rerun();
  assert.equal(rows[0]!.getAttribute("role"), "group");
  assert.equal(rows[0]!.hasAttribute("data-wf-head"), false);
});

test("legacy windowed list (bb before 0.50, absolute rows) still folds and closes the gap", () => {
  const rows = [activity(1), activity(2), activity(3), activity(4)];
  rows.forEach((el, i) => {
    el.style.position = "absolute";
    el.style.top = `${i * 48}px`;
  });
  timeline(rows, { windowed: true });
  start();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden", "shown"]);
  assert.equal(rows[3]!.style.translate, "0 -96px");
});

const THOUGHT_HIDDEN = "data-wf-thinking-hidden";
const thought = (n: number) => row(`thr_1:op:reasoning:kind:reasoning|turn:${n}`);
const fileEdit = (n: number) => row(`thr_1:file-edit:item${n}:foo.ts:file-change:1`);

function configure(values: Record<string, unknown> = {}) {
  setFoldConfig(values);
  flush();
}

const liveSettings = { minRun: 2, keepLast: 1, hideThinking: true };

test("BB 0.52 folds two tools inside the live bundle, not the bundle with adjacent rows", () => {
  const first = row("thr_1:tool:call_1");
  const latest = row("thr_1:tool:call_2");
  const { owner, title } = bundle([first, latest], { motion: true });
  // BB suppresses the animation with CSS for reduced motion and offscreen rows.
  title.setAttribute("data-motion-offscreen", "");
  configure(liveSettings);
  start();
  assertUntouched([owner, latest]);
  assert.equal(first.getAttribute("data-wf-label"), "1 earlier step");
  click(first);
  assert.equal(first.getAttribute("data-wf-head"), "expanded");
});

test("BB 0.52 follows in-place motion changes and restores a completed step", () => {
  const first = row("thr_1:op:reasoning:kind:reasoning|turn:t1|parent:root|item:r1");
  const tools = [row("thr_1:file-read:call_1"), row("thr_1:search:call_2"), activity("call_3")];
  const { owner, title, button } = bundle([first, ...tools], { motion: true, windowed: true });
  title.removeAttribute("class");
  title.setAttribute("data-motion", "pulse");
  configure(liveSettings);
  start();
  assertUntouched([owner, first, ...tools]);
  assert.ok(observed?.attributeFilter?.includes("data-motion"));
  title.setAttribute("data-motion", "shine");
  onMutation();
  onMutation();
  assert.equal(frames.size, 1);
  flush();
  assertUntouched([owner]);
  assert.equal(first.hasAttribute(THOUGHT_HIDDEN), true);
  assert.deepEqual(state(tools), ["collapsed", "hidden", "shown"]);
  assert.equal(tools[0]!.getAttribute("data-wf-label"), "2 earlier steps");
  title.removeAttribute("data-motion");
  rerun();
  assertUntouched([first, ...tools]);
  title.setAttribute("class", "bb-motion-shine");
  rerun();
  assert.equal(first.hasAttribute(THOUGHT_HIDDEN), true);
  button.setAttribute("class", "group/toggle text-subtle-foreground");
  rerun();
  assertUntouched([owner, first, ...tools]);
});

test("BB 0.52 ignores shine in a nested header or body, even in zero mode", () => {
  const rows = [thought(1), activity(2), activity(3)];
  const { button, content, title } = bundle(rows);
  title.removeAttribute("class");
  const nested = new FakeButton();
  const shine = new FakeElement("SPAN");
  shine.setAttribute("data-motion", "shine");
  nested.append(shine);
  const bodyShine = new FakeElement("SPAN");
  bodyShine.setAttribute("class", "bb-motion-shine");
  content.append(bodyShine);
  button.children[0]!.append(nested);
  configure({ ...liveSettings, keepLast: 0 });
  start();
  assert.equal(button.clicks, 0);
  assertUntouched(rows);
});

test("BB 0.52 restores inner rows at 20 windowed items and respects a manual reopen", () => {
  const first = row("thr_1:op:reasoning:kind:reasoning|turn:t1|parent:root|item:r1");
  const change = (i: number) => row(`thr_1:file-edit:call_${i}:src/foo.ts:file-change:0`);
  const rows = Array.from({ length: 18 }, (_, i) => change(i));
  const { button, items, title } = bundle([first, ...rows], { motion: true });
  configure(liveSettings);
  start();
  const before = [first.hasAttribute(THOUGHT_HIDDEN), rows[0]!.getAttribute("data-wf-label")];
  const latest = change(18);
  items.append(latest);
  items.setAttribute("data-timeline-virtual-spacer", "");
  rerun();
  assert.equal(button.clicks, 1);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.deepEqual(before, [true, "17 earlier steps"]);
  assertUntouched([first, ...rows, latest]);
  button.click(title);
  rerun();
  assert.equal(button.clicks, 2);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assertUntouched([first, ...rows, latest]);
});

test("settings normalize integers, clamp both bounds, and fall back to defaults", () => {
  const rows = Array.from({ length: 20 }, (_, i) => activity(i));
  timeline(rows);
  start();
  setFoldConfig({ minRun: 200, keepLast: "100" });
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "19 earlier steps");
  assert.equal(frames.size, 1);
  flush();
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "10 earlier steps");
  configure({ minRun: -5, keepLast: -9 });
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "20 steps");
  configure({ minRun: "2.9", keepLast: 2.9 });
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "18 earlier steps");
  configure({ minRun: false, keepLast: Infinity });
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "19 earlier steps");
  configure();
  assert.equal(frames.size, 0);
});

test("keepLast larger than a short run never folds it", () => {
  const rows = [activity(1), activity(2), activity(3)];
  timeline(rows);
  setFoldConfig({ keepLast: 5 });
  start();
  assertUntouched(rows);
});

test("abort cancels a pending settings pass and releases all plugin state", () => {
  const rows = [thought(1), activity(2), activity(3), activity(4)];
  timeline(rows);
  const controller = new AbortController();
  configure({ hideThinking: true });
  stop = startFold(controller.signal);
  flush();
  assert.equal(rows[0]!.hasAttribute(THOUGHT_HIDDEN), true);
  assert.equal(rows[1]!.getAttribute("data-wf-head"), "collapsed");
  setFoldConfig({ keepLast: 0 });
  assert.equal(frames.size, 1);
  controller.abort();
  assertUntouched(rows);
  assert.equal(disconnected, true);
  assert.equal(listeners.size, 0);
  assert.equal(frames.size, 0);
  setFoldConfig({ keepLast: 1 });
  assert.equal(frames.size, 0);
  startFold(controller.signal)();
  assert.equal(frames.size, 0);
});

test("native collapse clicks once and respects a manual reopen after the body remounts", () => {
  const rows = [activity(1), activity(2), activity(3)];
  const { button, title, card, content, outer } = bundle(rows, { windowed: true });
  setFoldConfig({ keepLast: 0 });
  start();
  assert.equal(button.clicks, 1);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.ok(observed?.attributeFilter?.includes("aria-expanded"));
  card.children.pop();
  content.parentElement = null;
  rerun();
  button.click(title);
  card.append(content);
  rerun();
  rerun();
  assert.equal(button.clicks, 2);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assertUntouched([...outer, ...rows]);
});

test("native collapse obeys minRun and does not count hidden Thoughts", () => {
  const rows = [activity(1), thought(2), activity(3)];
  const { button } = bundle(rows);
  setFoldConfig({ keepLast: 0, hideThinking: true });
  start();
  assert.equal(button.clicks, 0);
  configure({ keepLast: 0, hideThinking: true, minRun: 2 });
  assert.equal(button.clicks, 1);
});

test("a native bundle that starts closed stays open after an explicit open", () => {
  const { button, title } = bundle([activity(1), activity(2), activity(3)]);
  button.setAttribute("aria-expanded", "false");
  setFoldConfig({ keepLast: 0 });
  start();
  assert.equal(button.clicks, 0);
  button.click(title);
  rerun();
  assert.equal(button.clicks, 1);
  assert.equal(button.getAttribute("aria-expanded"), "true");
});

test("zero mode leaves closed step summaries alone", () => {
  const rows = [activity(1), thought(2), activity(3), activity(4)];
  const { outer, button } = bundle(rows, { live: false });
  setFoldConfig({ keepLast: 0, hideThinking: true });
  start();
  assert.equal(button.clicks, 0);
  assertUntouched([...outer, ...rows]);
});

test("switching keepLast from 1 to 0 to 1 to 0 resets native collapse tracking", () => {
  const rows = [activity(1), activity(2), activity(3)];
  const { button } = bundle(rows);
  start();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  configure({ keepLast: 0 });
  assert.equal(button.clicks, 1);
  assertUntouched(rows);
  button.click();
  rerun();
  assert.equal(button.clicks, 2);
  configure({ keepLast: 1 });
  assert.deepEqual(state(rows), ["collapsed", "hidden", "shown"]);
  configure({ keepLast: 0 });
  assert.equal(button.clicks, 3);
  assertUntouched(rows);
});

test("a replacement outer bundle with the same ID keeps native collapse history", () => {
  const { button } = bundle([activity(1), activity(2), activity(3)]);
  setFoldConfig({ keepLast: 0 });
  start();
  assert.equal(button.clicks, 1);
  body.children.pop()!.parentElement = null;
  const replacement = bundle([activity(1), activity(2), activity(3)]);
  rerun();
  assert.equal(replacement.button.clicks, 0);
});

test("zero mode folds all non-windowed activity rows and omits 'earlier'", () => {
  const rows = [activity(1), activity(2), activity(3)];
  timeline(rows);
  setFoldConfig({ keepLast: 0 });
  start();
  assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden"]);
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "3 steps");
  click(rows[0]!);
  assert.deepEqual(state(rows), ["expanded", "shown", "shown"]);
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Hide 3 steps");
});

test("hidden bundle Thoughts do not split runs, add to counts, or become fold heads", () => {
  const thoughts = [thought(1), thought(3), thought(5)];
  const tools = [activity(2), activity(4), activity(6)];
  const rows = [thoughts[0]!, tools[0]!, thoughts[1]!, tools[1]!, thoughts[2]!, tools[2]!];
  bundle(rows, { windowed: true });
  start();
  assert.equal(thoughts[0]!.getAttribute("data-wf-head"), "collapsed");
  configure({ hideThinking: "true" });
  for (const el of thoughts) {
    assert.equal(el.hasAttribute(THOUGHT_HIDDEN), true);
    assert.equal(el.hasAttribute("data-wf-head"), false);
    assert.equal(el.hasAttribute("data-wf-hidden"), false);
  }
  assert.deepEqual(state(tools), ["collapsed", "hidden", "shown"]);
  assert.equal(tools[0]!.getAttribute("data-wf-label"), "2 earlier steps");
  configure({ hideThinking: "false" });
  assert.equal(thoughts[0]!.getAttribute("data-wf-label"), "5 earlier steps");
  assert.ok(thoughts.every((el) => !el.hasAttribute(THOUGHT_HIDDEN)));
  configure({ hideThinking: true });
  stop!();
  assertUntouched(rows);
  setFoldConfig({});
  assert.equal(frames.size, 0);
});

test("a windowing transition restores top-level Thoughts and leaves spacers alone", () => {
  const rows = [thought(1), activity(2), activity(3), activity(4)];
  const { items } = timeline(rows);
  setFoldConfig({ hideThinking: true });
  start();
  assert.equal(rows[0]!.hasAttribute(THOUGHT_HIDDEN), true);
  const spacer = windowSpacer();
  items.prepend(spacer);
  items.setAttribute("data-timeline-virtual-spacer", "");
  rerun();
  assertUntouched([...rows, spacer]);
  assert.deepEqual(spacer.style, {});
});

for (const live of [true, false]) {
  test(`Thought-first BB 0.51 ${live ? "live bundle" : "step summary"} stays visible`, () => {
    const first = thought(1);
    const { owner, button } = bundle([first, activity(2), activity(3), activity(4)], { live });
    assert.equal(owner.dataset.timelineRowId, "thr_1:t1:work-summary:thr_1:op:reasoning:kind:reasoning|turn:1");
    if (!live) button.setAttribute("aria-expanded", "false");
    configure({ hideThinking: true });
    start();
    assertUntouched([owner]);
    assert.equal(first.hasAttribute(THOUGHT_HIDDEN), live);
  });
}

test("hideThinking applies to ordinary top-level Thoughts but not expanded completed turns", () => {
  const topThought = thought(1);
  const completed = row("thr_1:t2:completed-turn");
  const completedList = new FakeElement();
  completedList.setAttribute("data-timeline-row-list", "nested");
  const completedThought = thought(2);
  completedList.append(completedThought);
  completed.append(completedList);
  timeline([topThought, completed]);
  configure({ hideThinking: true });
  start();
  assert.equal(topThought.hasAttribute(THOUGHT_HIDDEN), true);
  assertUntouched([completedThought]);
});

for (const keepLast of [0, 1]) {
  test(`windowed live bundle with keepLast ${keepLast} collapses once and respects reopen`, () => {
    const rows = Array.from({ length: 20 }, (_, i) => i % 2 ? thought(i) : fileEdit(i + 1));
    const { button, title, items } = bundle(rows);
    items.setAttribute("data-timeline-virtual-spacer", "");
    items.prepend(windowSpacer());
    configure({ keepLast, hideThinking: true });
    start();
    assert.equal(button.clicks, 1);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assertUntouched(rows);
    button.click(title);
    rerun();
    title.removeAttribute("class");
    rerun();
    title.setAttribute("class", "animate-shine");
    rerun();
    assert.equal(button.clicks, 2);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assertUntouched(rows);
  });
}

test("a live bundle switches from an inner fold to native collapse at the window threshold", () => {
  const rows = Array.from({ length: 19 }, (_, i) => activity(i));
  const { button, items } = bundle(rows);
  start();
  assert.equal(state(rows)[0], "collapsed");
  const newest = activity(19);
  items.append(newest);
  items.prepend(windowSpacer());
  items.setAttribute("data-timeline-virtual-spacer", "");
  rerun();
  assert.equal(button.clicks, 1);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assertUntouched([...rows, newest]);
});

test("an expanded inner fold prevents native collapse at the window threshold", () => {
  const rows = Array.from({ length: 19 }, (_, i) => activity(i));
  const { button, items } = bundle(rows);
  start();
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "18 earlier steps");
  click(rows[0]!);
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "expanded");

  const newest = activity(19);
  items.append(newest);
  items.prepend(windowSpacer());
  items.setAttribute("data-timeline-virtual-spacer", "");
  rerun();
  assert.equal(button.clicks, 0);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assertUntouched([...rows, newest]);
});

for (const keepLast of [0, 1]) {
  test(`a manual open during a shimmer pause prevents native collapse with keepLast ${keepLast}`, () => {
    const { button, title, items } = bundle([activity(0), activity(1)]);
    configure({ keepLast });
    button.setAttribute("aria-expanded", "false");
    title.removeAttribute("class");
    start();
    button.click(title);
    rerun();
    assert.equal(button.clicks, 1);

    items.append(activity(2));
    title.setAttribute("class", "animate-shine");
    rerun();
    assert.equal(button.clicks, 1);
    assert.equal(button.getAttribute("aria-expanded"), "true");

    items.append(...Array.from({ length: 17 }, (_, i) => activity(i + 3)));
    items.prepend(windowSpacer());
    items.setAttribute("data-timeline-virtual-spacer", "");
    rerun();
    assert.equal(button.clicks, 1);
    assert.equal(button.getAttribute("aria-expanded"), "true");
  });
}

test("an explicit open before windowing prevents native fallback collapse", () => {
  const { button, items } = bundle([activity(1), activity(2), activity(3)]);
  button.setAttribute("aria-expanded", "false");
  start();
  button.click();
  items.setAttribute("data-timeline-virtual-spacer", "");
  items.prepend(windowSpacer());
  rerun();
  assert.equal(button.clicks, 1);
  assert.equal(button.getAttribute("aria-expanded"), "true");
});

test("windowed bundle spacers imply at least 20 rows, but not 20 non-Thoughts", () => {
  const rows = [thought(1), thought(2)];
  const { button, items } = bundle(rows);
  items.setAttribute("data-timeline-virtual-spacer", "");
  items.prepend(windowSpacer());
  configure({ keepLast: 0, hideThinking: true, minRun: 1 });
  start();
  assert.equal(button.clicks, 0);
  assertUntouched(rows);
  configure({ keepLast: 0, minRun: 20 });
  assert.equal(button.clicks, 1);
});

for (const keepLast of [0, 1]) {
  test(`file-edit approval breaks activity runs with keepLast ${keepLast}`, () => {
    const before = [row("thr_1:tool:1"), row("thr_1:tool:2")];
    const approval = row("thr_1:file-edit:item1:0");
    const after = [fileEdit(1), activity(3), row("thr_1:file-change:4")];
    timeline([...before, approval, ...after]);
    configure({ keepLast });
    start();
    assertUntouched([...before, approval]);
    assert.equal(after[0]!.getAttribute("data-wf-label"), keepLast === 0 ? "3 steps" : "2 earlier steps");
    assert.deepEqual(state(after), ["collapsed", "hidden", keepLast === 0 ? "hidden" : "shown"]);
  });
}

test("BB 0.51 file-edit IDs count in top-level runs and live bundles", () => {
  const top = [fileEdit(1), activity(2), fileEdit(3)];
  const inner = [fileEdit(4), fileEdit(5), activity(6)];
  timeline(top);
  const { button } = bundle(inner);
  start();
  assert.deepEqual(state(top), ["collapsed", "hidden", "shown"]);
  assert.deepEqual(state(inner), ["collapsed", "hidden", "shown"]);
  configure({ keepLast: 0 });
  assert.equal(button.clicks, 1);
});

test("missing or pending settings preserve fold config and native reopen history", () => {
  const rows = [thought(1), fileEdit(1), activity(2), activity(3)];
  const { button } = bundle(rows);
  applyFoldSettings(false, { keepLast: 0, hideThinking: true });
  start();
  assert.equal(button.clicks, 1);
  button.click();
  applyFoldSettings(false, undefined);
  applyFoldSettings(true, { keepLast: 1, hideThinking: false });
  assert.equal(frames.size, 0);
  rerun();
  assert.equal(button.clicks, 2);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(rows[0]!.hasAttribute(THOUGHT_HIDDEN), true);
  assert.deepEqual(state(rows), ["shown", "shown", "shown", "shown"]);
});

test("saved settings reload from typed and string values without losing zero or true", async () => {
  const { parseFoldConfig } = await import("./config.ts");
  const expected = { keepLast: 0, minRun: 8, hideThinking: true };
  for (const saved of [expected, { keepLast: "0", minRun: "8", hideThinking: "true" }]) {
    const loaded = parseFoldConfig(JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(loaded, expected);
    assert.deepEqual(parseFoldConfig(JSON.parse(JSON.stringify(loaded))), expected);
  }
});

// --- Current turn line, digest, and completed turn rows ---------------------

function titledRow(
  id: string,
  text: string,
  marker: "none" | "shine" | "animate" = "none",
): FakeElement {
  const el = row(id);
  const span = new FakeElement("SPAN");
  span.text = text;
  if (marker === "shine") {
    span.setAttribute("data-motion", "shine");
    span.setAttribute("class", "bb-motion-shine");
  } else if (marker === "animate") {
    span.setAttribute("class", "animate-shine");
  }
  el.append(span);
  return el;
}

function liveSummary(id: string, titleText: string) {
  const owner = row(id);
  const card = new FakeElement();
  const header = new FakeElement();
  header.setAttribute("class", "group/timeline-row");
  const button = new FakeButton();
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("class", "group/toggle text-foreground");
  const title = new FakeElement("SPAN");
  title.text = titleText;
  title.setAttribute("class", "shrink-0 whitespace-pre bb-motion-shine");
  title.setAttribute("data-motion", "shine");
  const label = new FakeElement("SPAN");
  label.append(title);
  button.append(label, new FakeElement("SVG"));
  header.append(button);
  const content = new FakeElement();
  card.append(header, content);
  owner.append(card);
  return { owner, button, title, content, card, header };
}

function completedTurn(id: string, titleText: string) {
  const el = row(id);
  const card = new FakeElement();
  const header = new FakeElement();
  header.setAttribute("class", "group/timeline-row");
  const button = new FakeButton();
  button.setAttribute("aria-expanded", "false");
  const label = new FakeElement("SPAN");
  const title = new FakeElement("SPAN");
  title.text = titleText;
  label.append(title);
  button.append(label, new FakeElement("SVG"));
  header.append(button);
  const content = new FakeElement();
  card.append(header, content);
  el.append(card);
  return { el, button, label, title, content };
}

test("live current region shows one updating status line and cleans up", () => {
  const message = titledRow("thr_cur_live:assistant:1", "Let me check.");
  const reasoning = titledRow(
    "thr_cur_live:op:reasoning:kind:reasoning|turn:t1|item:r1",
    "Inspecting the timeline",
    "shine",
  );
  const tool = titledRow("thr_cur_live:tool:call_1", "Running tool: bash", "shine");
  const { items } = timeline([message, reasoning]);
  start();
  assert.equal(reasoning.getAttribute("data-wf-head"), "collapsed");
  assert.equal(reasoning.getAttribute("data-wf-label"), "Inspecting the timeline");
  assert.equal(reasoning.getAttribute("role"), "button");
  assert.equal(reasoning.getAttribute("tabindex"), "0");
  assert.equal(reasoning.getAttribute("aria-expanded"), "false");
  assertUntouched([message]);

  items.append(tool);
  rerun();
  assert.equal(reasoning.getAttribute("data-wf-label"), "Running tool: bash");
  assert.equal(tool.hasAttribute("data-wf-hidden"), true);
  assert.equal(tool.hasAttribute("data-wf-head"), false);

  tool.children[0]!.text = "Ran tool: bash";
  tool.children[0]!.removeAttribute("data-motion");
  tool.children[0]!.removeAttribute("class");
  rerun();
  assert.equal(reasoning.getAttribute("data-wf-label"), "Inspecting the timeline");

  reasoning.children[0]!.text = "Thought for 2s";
  reasoning.children[0]!.removeAttribute("data-motion");
  reasoning.children[0]!.removeAttribute("class");
  rerun();
  assert.equal(reasoning.getAttribute("data-wf-label"), "Ran 1 tool. Reasoned.");
  assert.equal(tool.hasAttribute("data-wf-hidden"), true);

  click(reasoning);
  assert.equal(reasoning.getAttribute("data-wf-head"), "expanded");
  assert.equal(reasoning.getAttribute("aria-expanded"), "true");
  assert.equal(tool.hasAttribute("data-wf-hidden"), false);
  click(reasoning);
  assert.equal(tool.hasAttribute("data-wf-hidden"), true);

  stop!();
  stop = null;
  assertUntouched([message, reasoning, tool]);
});

test("digest counts exploration, commands, edits, research, plans, images, and reasoning", () => {
  const rows = [
    titledRow("thr_cur_digest:search:s_list", "Searched in src"),
    titledRow("thr_cur_digest:file-read:f1", "Read src/a.ts"),
    titledRow("thr_cur_digest:file-read:f2", "Read src/b.ts"),
    titledRow("thr_cur_digest:search:s_query", "Searched for foo"),
    titledRow("thr_cur_digest:command:c1", "Ran ls -la"),
    titledRow("thr_cur_digest:tool:t1", "Ran tool: bash"),
    titledRow("thr_cur_digest:tool:t2", "Ran tool: grep"),
    titledRow("thr_cur_digest:file-edit:call1:src/a.ts:file-change:1", "Edited src/a.ts"),
    titledRow("thr_cur_digest:file-change:2", "Edited src/b.ts"),
    titledRow("thr_cur_digest:web-search:w1", "Ran web search: docs"),
    titledRow("thr_cur_digest:web-fetch:wf1", "Fetched: https://example.com"),
    titledRow("thr_cur_digest:delegation:d1", "Ran subagent"),
    titledRow("thr_cur_digest:plan-steps:p1", "Updated plan"),
    titledRow("thr_cur_digest:image-generation:ig1", "Generated image"),
    titledRow("thr_cur_digest:image-view:iv1", "Viewed image"),
    titledRow("thr_cur_digest:extension:e1", "Ran plugin step"),
    titledRow("thr_cur_digest:op:reasoning:item:r1", "Thought for 2s"),
  ];
  timeline(rows);
  start();
  assert.equal(
    rows[0]!.getAttribute("data-wf-label"),
    "Explored 1 list, 2 files, 1 search. Ran 1 command, 2 tools. Edited 2 files. " +
      "Researched 1 search query, 1 web page. Ran 1 subagent. Updated plan 1 time. " +
      "Ran 1 plugin step. Generated 1 image. Viewed 1 image. Reasoned.",
  );
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "collapsed");
  for (const row of rows.slice(1)) assert.equal(row.hasAttribute("data-wf-hidden"), true);
  stop!();
  stop = null;
  assertUntouched(rows);
});

test("digest parses a work-summary title sentence", () => {
  const summary = titledRow(
    "thr_cur_summary:t1:work-summary:thr_cur_summary:tool:c1",
    "Explored 1 list, 2 files. Ran 10 tools. Reasoned.",
  );
  timeline([summary]);
  start();
  assert.equal(
    summary.getAttribute("data-wf-label"),
    "Explored 1 list, 2 files. Ran 10 tools. Reasoned.",
  );
  stop!();
  stop = null;
  assertUntouched([summary]);
});

test("a flow-windowed top-level list collapses its trailing current region", () => {
  const done = titledRow("thr_cur_window:tool:call_0", "Ran tool: ls");
  const pending = titledRow("thr_cur_window:tool:call_1", "Running tool: bash", "shine");
  const spacer = windowSpacer();
  const { items } = timeline([spacer, done, pending], { windowed: true });
  start();
  assert.equal(done.getAttribute("data-wf-head"), "collapsed");
  assert.equal(done.getAttribute("data-wf-label"), "Running tool: bash");
  assert.equal(pending.hasAttribute("data-wf-hidden"), true);
  assert.equal(spacer.hasAttribute("data-wf-hidden"), false);
  assert.deepEqual(spacer.style, {});
  stop!();
  stop = null;
  assertUntouched([done, pending]);
});

test("a work run before a trailing assistant row still gets the single line", () => {
  const read = titledRow("thr_after_msg:file-read:f1", "Read a.ts");
  const tool = titledRow("thr_after_msg:tool:t1", "Ran tool: bash");
  const message = titledRow("thr_after_msg:assistant:1", "Done. Changed the code.");
  timeline([read, tool, message]);
  start();
  assert.equal(read.getAttribute("data-wf-head"), "collapsed");
  assert.equal(read.getAttribute("data-wf-label"), "Explored 1 file. Ran 1 tool.");
  assert.equal(tool.hasAttribute("data-wf-hidden"), true);
  assertUntouched([message]);
  stop!();
  stop = null;
  assertUntouched([read, tool, message]);
});

test("a transient trailing spacer keeps an existing live fold in place", () => {
  const rows = [
    titledRow("thr_spacer_live:tool:t1", "Running tool: bash", "shine"),
    titledRow("thr_spacer_live:tool:t2", "Running tool: cat", "shine"),
    titledRow("thr_spacer_live:tool:t3", "Running tool: grep", "shine"),
  ];
  const { items } = timeline(rows, { windowed: true });
  start();
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "collapsed");
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Running tool: grep");
  assert.equal(rows[1]!.hasAttribute("data-wf-hidden"), true);

  const spacer = windowSpacer();
  items.append(spacer);
  assert.equal(
    mutation([{ type: "childList", target: items, addedNodes: [spacer], removedNodes: [] }]),
    true,
  );
  flush();
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "collapsed");
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Running tool: grep");
  assert.equal(rows[1]!.hasAttribute("data-wf-hidden"), true);
  assert.equal(rows[2]!.hasAttribute("data-wf-hidden"), true);

  rows[2]!.children[0]!.text = "Running tool: sed";
  assert.equal(
    mutation([{ type: "characterData", target: rows[2]!.children[0]! }]),
    true,
  );
  flush();
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Running tool: grep");
  assert.equal(rows[1]!.hasAttribute("data-wf-hidden"), true);

  items.children = items.children.filter((child) => child !== spacer);
  const next = titledRow("thr_spacer_live:tool:t4", "Running tool: head", "shine");
  items.append(next);
  rerun();
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "collapsed");
  assert.equal(rows[0]!.getAttribute("data-wf-label"), "Running tool: head");
  assert.equal(rows[1]!.hasAttribute("data-wf-hidden"), true);
  assert.equal(next.hasAttribute("data-wf-hidden"), true);
  stop!();
  stop = null;
  assertUntouched(rows);
});

test("a flow-windowed list with a trailing spacer leaves its mounted rows alone", () => {
  const first = titledRow("thr_cur_scrolled:tool:call_0", "Ran tool: ls");
  const second = titledRow("thr_cur_scrolled:tool:call_1", "Running tool: bash", "shine");
  timeline([first, second, windowSpacer()], { windowed: true });
  start();
  assertUntouched([first, second]);
  stop!();
  stop = null;
});

test("interactive rows stay visible inside the current region", () => {
  const command = titledRow("thr_cur_int:command:c1", "Running command: make", "shine");
  const question = titledRow("thr_cur_int:question:q1", "Waiting for answer: Continue?", "shine");
  const read = titledRow("thr_cur_int:file-read:f1", "Read a.ts");
  timeline([command, question, read]);
  start();
  assert.equal(command.getAttribute("data-wf-head"), "collapsed");
  assert.equal(command.getAttribute("data-wf-label"), "Waiting for you…");
  assert.equal(question.hasAttribute("data-wf-hidden"), false);
  assert.equal(question.hasAttribute("data-wf-head"), false);
  assert.equal(read.hasAttribute("data-wf-hidden"), true);

  click(command);
  assert.equal(read.hasAttribute("data-wf-hidden"), false);
  assert.equal(question.hasAttribute("data-wf-hidden"), false);
  click(command);
  assert.equal(read.hasAttribute("data-wf-hidden"), true);

  question.children[0]!.text = "Answered: Continue?";
  question.children[0]!.removeAttribute("data-motion");
  question.children[0]!.removeAttribute("class");
  rerun();
  assert.equal(command.getAttribute("data-wf-label"), "Running command: make");

  command.children[0]!.text = "Ran command: make";
  command.children[0]!.removeAttribute("data-motion");
  command.children[0]!.removeAttribute("class");
  rerun();
  assert.equal(command.getAttribute("data-wf-label"), "Explored 1 file. Ran 1 command.");
  assert.equal(question.hasAttribute("data-wf-hidden"), false);
  stop!();
  stop = null;
  assertUntouched([command, question, read]);
});

test("completed turn row gets the cached digest and keeps its own toggle", () => {
  const store = new Map<string, string>([
    ["working-fold:turn-digests:v1", JSON.stringify({ "thr_cur_turn:t1": "Ran 1 tool." })],
  ]);
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: fakeStorage });
  try {
  const summary = liveSummary(
    "thr_cur_turn:t1:work-summary:thr_cur_turn:tool:c1",
    "Running 1 tool",
  );
  const { items } = timeline([summary.owner]);
  start();
  assert.equal(summary.owner.getAttribute("data-wf-head"), "collapsed");
  assert.equal(summary.owner.getAttribute("data-wf-label"), "Running 1 tool");

  items.children = [];
  const turn = completedTurn("thr_cur_turn:t1:turn", "Worked for 2m 13s");
  items.append(turn.el);
  rerun();
  assert.equal(turn.el.getAttribute("data-wf-label"), "Ran 1 tool.");
  assert.equal(turn.el.getAttribute("data-wf-turn-digest"), "1");
  assert.equal(turn.button.getAttribute("data-wf-turn-label"), "Ran 1 tool.");
  assert.equal(turn.label.getAttribute("data-wf-turn-original"), "");
  assert.equal(turn.el.hasAttribute("data-wf-head"), false);
  assert.equal(turn.el.hasAttribute("role"), false);
  assert.equal(turn.el.hasAttribute("tabindex"), false);
  assert.equal(turn.el.hasAttribute("aria-expanded"), false);
  assert.equal(turn.button.getAttribute("aria-expanded"), "false");

  let prevented = false;
  let stopped = false;
  listeners.get("click")!({
    target: turn.button,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(stopped, false);
  turn.button.click();
  assert.equal(turn.button.getAttribute("aria-expanded"), "true");

  items.children = [];
  const replacement = completedTurn("thr_cur_turn:t1:turn", "Worked for 2m 13s");
  items.append(replacement.el);
  rerun();
  assert.equal(replacement.el.getAttribute("data-wf-label"), "Ran 1 tool.");
  assert.equal(replacement.button.getAttribute("data-wf-turn-label"), "Ran 1 tool.");

  stop!();
  stop = null;
  for (const el of [turn.el, replacement.el]) {
    assert.equal(el.hasAttribute("data-wf-turn-digest"), false);
    assert.equal(el.hasAttribute("data-wf-turn-label"), false);
    assert.equal(el.hasAttribute("data-wf-label"), false);
  }
  for (const button of [turn.button, replacement.button]) {
    assert.equal(button.hasAttribute("data-wf-turn-label"), false);
    assert.equal(button.hasAttribute("data-wf-label"), false);
    assert.equal(button.hasAttribute("data-wf-head"), false);
  }
  for (const label of [turn.label, replacement.label]) {
    assert.equal(label.hasAttribute("data-wf-turn-original"), false);
  }
  assert.equal(turn.button.getAttribute("aria-expanded"), "true");
  assert.equal(replacement.button.getAttribute("aria-expanded"), "false");
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test("live-to-done completed turn row triggers one fetch and displays the digest", async () => {
  const calls: string[] = [];
  let requests = 0;
  const fetcher = async (url: string) => {
    calls.push(url);
    requests++;
    if (requests === 1) {
      return {
        ok: true,
        json: async () => ({
          turns: {},
          trailing: {
            rowIds: ["thr_cur_fallback:tool:call_1"],
            live: true,
            label: "Calling tools…",
            digest: "Ran 1 tool.",
          },
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        turns: { "thr_cur_fallback:t9:turn": "Ran 1 tool." },
        trailing: { rowIds: [], live: false, label: "", digest: "" },
      }),
    };
  };
  const live = titledRow("thr_cur_fallback:tool:call_1", "Running tool: bash", "shine");
  const { items } = timeline([live]);
  start({ fetchState: fetcher, pollIntervalMs: 1000 });
  await settle();
  assert.equal(calls.length, 1);
  calls.length = 0;

  items.children = [];
  const turn = completedTurn("thr_cur_fallback:t9:turn", "Worked for 3s");
  items.append(turn.el);
  rerun();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(turn.el.getAttribute("data-wf-label"), "Ran 1 tool.");
  assert.equal(turn.button.getAttribute("data-wf-turn-label"), "Ran 1 tool.");
  stop!();
  stop = null;
});

test("the working indicator supplies a short status and falls back to Working", () => {
  const row1 = titledRow("thr_cur_indicator:file-read:f1", "Read a.ts");
  const { list } = timeline([row1]);
  body.children = body.children.filter((child) => child !== list);
  const timelineContainer = new FakeElement();
  const flowWrap = new FakeElement();
  flowWrap.append(list);
  timelineContainer.append(flowWrap);
  body.append(timelineContainer);
  const indicator = new FakeElement("SPAN");
  indicator.setAttribute("data-motion", "shine");
  indicator.text = "Previewing the diff";
  timelineContainer.append(indicator);
  const outside = new FakeElement("SPAN");
  outside.setAttribute("data-motion", "shine");
  outside.text = "Other pane running";
  body.append(outside);
  start();
  assert.equal(row1.getAttribute("data-wf-head"), "collapsed");
  assert.equal(row1.getAttribute("data-wf-label"), "Previewing the diff");
  assert.equal(indicator.hasAttribute("data-wf-working-hidden"), true);
  indicator.text = "Working...";
  rerun();
  assert.equal(row1.getAttribute("data-wf-label"), "Working…");
  indicator.setAttribute("data-motion", "quiet");
  rerun();
  assert.equal(row1.getAttribute("data-wf-head"), "collapsed");
  assert.equal(row1.getAttribute("data-wf-label"), "Explored 1 file.");
  assert.equal(indicator.hasAttribute("data-wf-working-hidden"), false);
  stop!();
  stop = null;
  assertUntouched([row1]);
});

async function indicatorScenario(digestFromServer: string) {
  const row1 = titledRow("thr_cur_ind_override:file-read:f1", "Read a.ts");
  const { list } = timeline([row1]);
  body.children = body.children.filter((child) => child !== list);
  const timelineContainer = new FakeElement();
  const flowWrap = new FakeElement();
  flowWrap.append(list);
  timelineContainer.append(flowWrap);
  body.append(timelineContainer);
  const indicator = new FakeElement("SPAN");
  indicator.setAttribute("data-motion", "shine");
  indicator.text = "Working...";
  timelineContainer.append(indicator);
  start({
    fetchState: async () => ({
      ok: true,
      json: async () => ({
        turns: {},
        trailing: {
          rowIds: ["thr_cur_ind_override:file-read:f1"],
          live: false,
          label: digestFromServer,
          digest: digestFromServer,
        },
      }),
    }),
  });
  await settle();
  assert.equal(row1.getAttribute("data-wf-head"), "collapsed");
  assert.equal(row1.getAttribute("data-wf-label"), "Working…");
  assert.equal(indicator.hasAttribute("data-wf-working-hidden"), true);
  indicator.setAttribute("data-motion", "quiet");
  rerun();
  assert.equal(row1.getAttribute("data-wf-label"), digestFromServer);
  assert.equal(indicator.hasAttribute("data-wf-working-hidden"), false);
  stop!();
  stop = null;
  assertUntouched([row1]);
}

test("the working indicator is found through BB 0.52's extra timeline wrapper", () => {
  const row1 = titledRow("thr_cur_nested_indicator:file-read:f1", "Read a.ts");
  const { list } = timeline([row1]);
  body.children = body.children.filter((child) => child !== list);
  const column = new FakeElement();
  const contents = new FakeElement();
  const relative = new FakeElement();
  relative.append(list);
  contents.append(relative);
  column.append(contents);
  body.append(column);
  const indicator = new FakeElement("SPAN");
  indicator.setAttribute("data-motion", "shine");
  indicator.text = "Working...";
  column.append(indicator);
  const outside = new FakeElement("SPAN");
  outside.setAttribute("data-motion", "shine");
  outside.text = "Other pane running";
  body.append(outside);
  start();
  assert.equal(row1.getAttribute("data-wf-head"), "collapsed");
  assert.equal(row1.getAttribute("data-wf-label"), "Working…");
  assert.equal(indicator.hasAttribute("data-wf-working-hidden"), true);
  assert.equal(outside.hasAttribute("data-wf-working-hidden"), false);
  indicator.setAttribute("data-motion", "quiet");
  rerun();
  assert.equal(row1.getAttribute("data-wf-label"), "Explored 1 file.");
  assert.equal(indicator.hasAttribute("data-wf-working-hidden"), false);
  stop!();
  stop = null;
  assertUntouched([row1]);
});

test("live DOM working indicator beats a non-live server digest and replaces BB's line", async () => {
  await indicatorScenario("Explored 1 file.");
});

test("completed turn digests are written to browser storage", () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: fakeStorage });
  try {
    const summary = titledRow(
      "thr_cur_storage:t1:work-summary:thr_cur_storage:tool:c1",
      "Ran 1 tool.",
    );
    timeline([summary]);
    start();
    const raw = [...store.values()].join("\n");
    assert.ok(raw.includes("thr_cur_storage:t1"));
    assert.ok(raw.includes("Ran 1 tool."));
    stop!();
    stop = null;
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
}

async function wait(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  flush();
}

test("server trailing state supplies the live label and keeps interactive rows visible", async () => {
  const read = titledRow("thr_srv_live:file-read:f1", "Read a.ts");
  const tool = titledRow("thr_srv_live:tool:t1", "Running tool: bash", "shine");
  const question = titledRow("thr_srv_live:question:q1", "Waiting for answer: Continue?");
  const calls: { url: string; init: { signal: AbortSignal; credentials: string } }[] = [];
  const fetcher = async (url: string, init: { signal: AbortSignal; credentials: "same-origin" }) => {
    calls.push({ url, init });
    return {
      ok: true,
      json: async () => ({
        turns: {},
        trailing: {
          rowIds: [
            "thr_srv_live:file-read:f1",
            "thr_srv_live:tool:t1",
            "thr_srv_live:question:q1",
          ],
          live: true,
          label: "Waiting for you…",
          digest: "Explored 1 file. Ran 1 tool.",
        },
      }),
    };
  };
  timeline([read, tool, question]);
  start({ fetchState: fetcher, pollIntervalMs: 1000 });
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "/api/v1/plugins/working-fold/http/state?threadId=thr_srv_live");
  assert.equal(calls[0]!.init.credentials, "same-origin");
  assert.equal(calls[0]!.init.signal.aborted, false);
  assert.equal(read.getAttribute("data-wf-head"), "collapsed");
  assert.equal(read.getAttribute("data-wf-label"), "Waiting for you…");
  assert.equal(tool.hasAttribute("data-wf-hidden"), true);
  assert.equal(question.hasAttribute("data-wf-hidden"), false);
  assert.equal(question.hasAttribute("data-wf-head"), false);
  stop!();
  stop = null;
  assertUntouched([read, tool, question]);
});

test("server trailing digest overrides the DOM fallback when not live", async () => {
  const read = titledRow("thr_srv_digest:file-read:f1", "Read a.ts");
  const tool = titledRow("thr_srv_digest:tool:t1", "Ran tool: bash");
  const fetcher = async () => ({
    ok: true,
    json: async () => ({
      turns: {},
      trailing: {
        rowIds: ["thr_srv_digest:file-read:f1", "thr_srv_digest:tool:t1"],
        live: false,
        label: "Server final digest.",
        digest: "Server final digest.",
      },
    }),
  });
  timeline([read, tool]);
  start({ fetchState: fetcher });
  await settle();
  assert.equal(read.getAttribute("data-wf-head"), "collapsed");
  assert.equal(read.getAttribute("data-wf-label"), "Server final digest.");
  assert.equal(tool.hasAttribute("data-wf-hidden"), true);
  stop!();
  stop = null;
});

test("server turn digests override cache, populate unseen turns, and keep BB labels when absent", async () => {
  const store = new Map<string, string>([
    [
      "working-fold:turn-digests:v1",
      JSON.stringify({
        "thr_srv_turn:t1": "Cached digest.",
        "thr_srv_turn:t3": "Cached but server has none.",
      }),
    ],
  ]);
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: fakeStorage });
  try {
    const turn1 = completedTurn("thr_srv_turn:t1:turn", "Worked for 10s");
    const turn2 = completedTurn("thr_srv_turn:t2:turn", "Worked for 20s");
    const turn3 = completedTurn("thr_srv_turn:t3:turn", "Worked for 30s");
    const fetcher = async () => ({
      ok: true,
      json: async () => ({
        turns: {
          "thr_srv_turn:t1:turn": "Server digest one.",
          "thr_srv_turn:t2:turn": "Server digest two.",
        },
        trailing: { rowIds: [], live: false, label: "", digest: "" },
      }),
    });
    timeline([turn1.el, turn2.el, turn3.el]);
    start({ fetchState: fetcher });
    assert.equal(turn1.el.getAttribute("data-wf-label"), "Cached digest.");
    await settle();
    assert.equal(turn1.el.getAttribute("data-wf-label"), "Server digest one.");
    assert.equal(turn1.button.getAttribute("data-wf-turn-label"), "Server digest one.");
    assert.equal(turn2.el.getAttribute("data-wf-label"), "Server digest two.");
    assert.equal(turn2.label.getAttribute("data-wf-turn-original"), "");
    assert.equal(turn3.el.hasAttribute("data-wf-turn-digest"), false);
    assert.equal(turn3.el.hasAttribute("data-wf-label"), false);
    assert.equal(turn3.button.hasAttribute("data-wf-turn-label"), false);
    assert.equal(turn3.label.hasAttribute("data-wf-turn-original"), false);
    stop!();
    stop = null;
    for (const turn of [turn1, turn2, turn3]) {
      assert.equal(turn.el.hasAttribute("data-wf-turn-digest"), false);
      assert.equal(turn.el.hasAttribute("data-wf-label"), false);
      assert.equal(turn.button.hasAttribute("data-wf-turn-label"), false);
      assert.equal(turn.label.hasAttribute("data-wf-turn-original"), false);
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test("state fetch failure keeps the DOM fallback and stopping aborts a pending fetch", async () => {
  const live = titledRow("thr_srv_offline:tool:t1", "Running tool: bash", "shine");
  timeline([live]);
  start({ fetchState: async () => Promise.reject(new Error("offline")) });
  await settle();
  assert.equal(live.getAttribute("data-wf-head"), "collapsed");
  assert.equal(live.getAttribute("data-wf-label"), "Running tool: bash");
  stop!();
  stop = null;

  body = new FakeElement();
  let aborted = false;
  let pendingSignal = null as AbortSignal | null;
  const pendingFetcher = async (_url: string, init: { signal: AbortSignal }) => {
    pendingSignal = init.signal;
    return await new Promise<never>((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
    });
  };
  const row1 = titledRow("thr_srv_abort:tool:t1", "Running tool: bash", "shine");
  timeline([row1]);
  start({ fetchState: pendingFetcher, pollIntervalMs: 100 });
  assert.ok(pendingSignal);
  stop!();
  stop = null;
  assert.equal(aborted, true);
  assert.equal(pendingSignal!.aborted, true);
});

test("live repeated applies and row additions do not refetch", async () => {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      json: async () => ({
        turns: {},
        trailing: {
          rowIds: ["thr_srv_sig:tool:t1"],
          live: true,
          label: "Server live 1",
          digest: "Ran 1 tool.",
        },
      }),
    };
  };
  const first = titledRow("thr_srv_sig:tool:t1", "Running tool: bash", "shine");
  const { items } = timeline([first]);
  start({ fetchState: fetcher, pollIntervalMs: 10 });
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(first.getAttribute("data-wf-label"), "Running tool: bash");

  for (let i = 0; i < 8; i++) {
    const next = titledRow(`thr_srv_sig:tool:t${i + 2}`, "Running tool: less", "shine");
    items.append(next);
    rerun();
  }
  first.children[0]!.setAttribute("class", "bb-motion-shine");
  rerun();
  await wait(40);
  assert.equal(calls.length, 1);
  assert.equal(first.getAttribute("data-wf-label"), "Running tool: less");
  stop!();
  stop = null;
});

test("non-live structural changes fetch state once per signature", async () => {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      json: async () => ({
        turns: {},
        trailing: {
          rowIds: ["thr_srv_struct:file-read:f1"],
          live: false,
          label: "Server digest.",
          digest: "Server digest.",
        },
      }),
    };
  };
  const first = titledRow("thr_srv_struct:file-read:f1", "Read a.ts");
  const { items } = timeline([first]);
  start({ fetchState: fetcher, pollIntervalMs: 10 });
  await settle();
  assert.equal(calls.length, 1);
  rerun();
  await wait(20);
  assert.equal(calls.length, 1);

  const second = titledRow("thr_srv_struct:tool:t1", "Ran tool: bash");
  items.append(second);
  rerun();
  await settle();
  assert.equal(calls.length, 2);
  rerun();
  await wait(20);
  assert.equal(calls.length, 2);
  stop!();
  stop = null;
});

test("live-to-not-live transition with unchanged signature fetches once", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({
        turns: {},
        trailing: {
          rowIds: ["thr_srv_transition:tool:t1"],
          live: false,
          label: "Ran 1 tool.",
          digest: "Ran 1 tool.",
        },
      }),
    };
  };
  const tool = titledRow("thr_srv_transition:tool:t1", "Running tool: bash", "shine");
  timeline([tool]);
  start({ fetchState: fetcher, pollIntervalMs: 1000 });
  await settle();
  assert.equal(calls, 1);
  assert.equal(tool.getAttribute("data-wf-label"), "Running tool: bash");

  const marker = tool.children[0]!;
  marker.text = "Ran tool: bash";
  marker.removeAttribute("data-motion");
  marker.removeAttribute("class");
  rerun();
  await settle();
  assert.equal(calls, 2);
  assert.equal(tool.getAttribute("data-wf-label"), "Ran 1 tool.");
  stop!();
  stop = null;
});

test("fallback timer polls only while server reports live without DOM evidence", async () => {
  const calls: string[] = [];
  let serverLive = true;
  const fetcher = async (url: string) => {
    calls.push(url);
    const n = calls.length;
    return {
      ok: true,
      json: async () => ({
        turns: {},
        trailing: {
          rowIds: ["thr_srv_fallback:file-read:f1"],
          live: serverLive,
          label: serverLive ? `Server live ${n}` : "Finished digest.",
          digest: "Explored 1 file.",
        },
      }),
    };
  };
  const row1 = titledRow("thr_srv_fallback:file-read:f1", "Read a.ts");
  timeline([row1]);
  start({ fetchState: fetcher, pollIntervalMs: 10 });
  await settle();
  assert.equal(calls.length, 1);
  await wait(35);
  assert.ok(calls.length >= 2, `expected fallback polling, got ${calls.length}`);
  assert.match(row1.getAttribute("data-wf-label") ?? "", /^Server live \d+$/);

  serverLive = false;
  await wait(35);
  const settledCalls = calls.length;
  await wait(35);
  assert.equal(calls.length, settledCalls);
  assert.equal(row1.getAttribute("data-wf-label"), "Finished digest.");
  stop!();
  stop = null;
});

test("stop aborts a pending fetch and clears the fallback timer", async () => {
  let calls = 0;
  let pendingSignal = null as AbortSignal | null;
  const fetcher = async (_url: string, init: { signal: AbortSignal }) => {
    calls++;
    if (calls === 1) {
      return {
        ok: true,
        json: async () => ({
          turns: {},
          trailing: {
            rowIds: ["thr_srv_stop:file-read:f1"],
            live: true,
            label: "Server live.",
            digest: "Explored 1 file.",
          },
        }),
      };
    }
    pendingSignal = init.signal;
    return await new Promise<never>((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  };
  const row1 = titledRow("thr_srv_stop:file-read:f1", "Read a.ts");
  timeline([row1]);
  start({ fetchState: fetcher, pollIntervalMs: 10 });
  await settle();
  await wait(20);
  assert.ok(calls >= 2);
  stop!();
  stop = null;
  assert.equal(pendingSignal?.aborted, true);
  const stoppedCalls = calls;
  await wait(30);
  assert.equal(calls, stoppedCalls);
});


test("observer ignores unrelated DOM and content mutations", () => {
  const row1 = titledRow("thr_filter:tool:t1", "Ran tool: bash");
  timeline([row1]);
  const side = new FakeElement("DIV");
  body.append(side);
  start();

  const extra = new FakeElement("SPAN");
  row1.append(extra);
  assert.equal(
    mutation([{ type: "childList", target: row1, addedNodes: [extra], removedNodes: [] }]),
    false,
  );
  assert.equal(
    mutation([{ type: "attributes", target: side, attributeName: "class", oldValue: null }]),
    false,
  );
  assert.equal(
    mutation([{ type: "attributes", target: row1, attributeName: "style", oldValue: null }]),
    false,
  );
  assert.equal(
    mutation([{ type: "attributes", target: side, attributeName: "aria-expanded", oldValue: null }]),
    false,
  );
  const junk = new FakeElement("DIV");
  side.append(junk);
  assert.equal(
    mutation([{ type: "childList", target: side, addedNodes: [junk], removedNodes: [] }]),
    false,
  );
  const streaming = titledRow("thr_filter:assistant:1", "Writing the answer", "shine");
  row1.parentElement?.append(streaming);
  const textChunk = new FakeElement("SPAN");
  textChunk.text = " more text";
  streaming.append(textChunk);
  assert.equal(
    mutation([{ type: "childList", target: streaming, addedNodes: [textChunk], removedNodes: [] }]),
    false,
  );
  assert.equal(
    mutation([{ type: "characterData", target: textChunk }]),
    false,
  );
  assert.equal(frames.size, 0);
  stop!();
  stop = null;
});

test("observer schedules for timeline list, row, spacer, divider, marker, and control changes", () => {
  const rows = [activity(1), activity(2), activity(3), activity(4)];
  const { items } = timeline(rows);
  start();

  const added = activity(5);
  items.append(added);
  assert.equal(mutation([{ type: "childList", target: items, addedNodes: [added], removedNodes: [] }]), true);
  flush();

  const spacer = windowSpacer();
  items.append(spacer);
  assert.equal(mutation([{ type: "childList", target: items, addedNodes: [spacer], removedNodes: [] }]), true);
  flush();

  const divider = unreadDivider();
  items.append(divider);
  assert.equal(mutation([{ type: "childList", target: items, addedNodes: [divider], removedNodes: [] }]), true);
  flush();

  items.setAttribute("data-timeline-virtual-spacer", "");
  assert.equal(
    mutation([
      { type: "attributes", target: items, attributeName: "data-timeline-virtual-spacer", oldValue: null },
    ]),
    true,
  );
  flush();

  items.style.marginBottom = "-8px";
  assert.equal(
    mutation([{ type: "attributes", target: items, attributeName: "style", oldValue: null }]),
    true,
  );
  flush();

  spacer.style.top = "10px";
  assert.equal(
    mutation([{ type: "attributes", target: spacer, attributeName: "style", oldValue: null }]),
    true,
  );
  flush();

  rows[0]!.setAttribute("class", "changed");
  assert.equal(
    mutation([{ type: "attributes", target: rows[0]!, attributeName: "class", oldValue: null }]),
    true,
  );
  flush();
  assert.equal(
    mutation([{ type: "attributes", target: rows[0]!, attributeName: "aria-expanded", oldValue: null }]),
    true,
  );
  flush();

  const indicator = new FakeElement("SPAN");
  indicator.setAttribute("data-motion", "shine");
  body.append(indicator);
  assert.equal(mutation([{ type: "childList", target: body, addedNodes: [indicator], removedNodes: [] }]), true);
  flush();
  indicator.setAttribute("data-motion", "quiet");
  assert.equal(
    mutation([{ type: "attributes", target: indicator, attributeName: "data-motion", oldValue: "shine" }]),
    true,
  );
  flush();

  const marker = new FakeElement("SPAN");
  marker.setAttribute("class", "bb-motion-shine");
  body.append(marker);
  marker.removeAttribute("class");
  assert.equal(
    mutation([{ type: "attributes", target: marker, attributeName: "class", oldValue: "bb-motion-shine" }]),
    true,
  );
  flush();

  const textMarker = new FakeElement("SPAN");
  textMarker.setAttribute("data-motion", "shine");
  body.append(textMarker);
  assert.equal(
    mutation([
      { type: "childList", target: textMarker, addedNodes: [new FakeElement("SPAN")], removedNodes: [] },
    ]),
    true,
  );
  flush();
  stop!();
  stop = null;
});

test("live status tracks row title and indicator text changes", () => {
  const live = titledRow("thr_live_text:tool:t1", "Running tool: bash", "shine");
  const indicator = new FakeElement("SPAN");
  indicator.setAttribute("data-motion", "shine");
  indicator.text = "Inspecting";
  body.append(indicator);
  timeline([live]);
  start();
  assert.equal(live.getAttribute("data-wf-label"), "Running tool: bash");

  live.children[0]!.text = "Running command: make";
  assert.equal(
    mutation([{ type: "characterData", target: live.children[0]! }]),
    true,
  );
  flush();
  assert.equal(live.getAttribute("data-wf-label"), "Running command: make");

  const oldTitle = live.children[0]!;
  const newTitle = new FakeElement("SPAN");
  newTitle.text = "Running tool: grep";
  newTitle.setAttribute("data-motion", "shine");
  newTitle.parentElement = live;
  live.children = [newTitle];
  assert.equal(
    mutation([{ type: "childList", target: live, addedNodes: [newTitle], removedNodes: [oldTitle] }]),
    true,
  );
  flush();
  assert.equal(live.getAttribute("data-wf-label"), "Running tool: grep");

  // Once work completes, an external indicator supplies the live line and
  // its text changes are tracked too.
  newTitle.text = "Ran tool: grep";
  newTitle.removeAttribute("data-motion");
  newTitle.removeAttribute("class");
  rerun();
  assert.equal(live.getAttribute("data-wf-head"), "collapsed");
  assert.equal(live.getAttribute("data-wf-label"), "Inspecting");

  indicator.text = "Reviewing changes";
  assert.equal(
    mutation([{ type: "characterData", target: indicator }]),
    true,
  );
  flush();
  assert.equal(live.getAttribute("data-wf-label"), "Reviewing changes");
  stop!();
  stop = null;
});

test("visibility changes pulse the scroll content layout sync class", () => {
  const scrollRoot = new FakeElement("DIV");
  scrollRoot.setAttribute("data-scroll-attached", "");
  body.append(scrollRoot);
  const children = [activity(1), activity(2), activity(3)];
  const list = new FakeElement("DIV");
  list.setAttribute("data-timeline-row-list", "top-level");
  const items = new FakeElement("DIV");
  items.setAttribute("data-timeline-items", "");
  items.append(...children);
  list.append(items);
  scrollRoot.append(list);

  start();
  assert.equal(scrollRoot.classList.contains("working-fold-layout-sync"), true);
  assert.equal(
    mutation([{ type: "attributes", target: scrollRoot, attributeName: "class", oldValue: null }]),
    false,
  );

  click(children[0]!);
  assert.equal(scrollRoot.classList.contains("working-fold-layout-sync"), false);
  stop!();
  stop = null;
  assert.equal(scrollRoot.classList.contains("working-fold-layout-sync"), false);
});

test("thread pane removal clears fold marks", () => {
  const rows = [activity(1), activity(2), activity(3), activity(4)];
  const { list } = timeline(rows);
  start();
  assert.equal(rows[0]!.getAttribute("data-wf-head"), "collapsed");

  const pane = new FakeElement();
  pane.append(list);
  body.children = body.children.filter((child) => child !== list);
  assert.equal(
    mutation([{ type: "childList", target: body, addedNodes: [], removedNodes: [pane] }]),
    true,
  );
  flush();
  assertUntouched(rows);
  stop!();
  stop = null;
});

test("perf: live applies read only the latest title, skip digest parsing, gap measurement, and refetch", async () => {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    return {
      ok: true,
      json: async () => ({
        turns: {},
        trailing: { rowIds: [], live: true, label: "", digest: "" },
      }),
    };
  };
  const rows = Array.from({ length: 60 }, (_, i) =>
    titledRow(`thr_perf_live:tool:call_${i}`, "Running tool: bash", "shine"),
  );
  const { items } = timeline(rows);
  const side = new FakeElement("DIV");
  body.append(side);

  const desc = Object.getOwnPropertyDescriptor(FakeElement.prototype, "textContent")!;
  let titleReads = 0;
  Object.defineProperty(FakeElement.prototype, "textContent", {
    configurable: true,
    get(this: FakeElement) {
      titleReads++;
      return desc.get!.call(this);
    },
  });
  const rectDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, "getBoundingClientRect")!;
  let rectCalls = 0;
  Object.defineProperty(FakeElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: FakeElement) {
      rectCalls++;
      return rectDesc.value!.call(this);
    },
  });
  try {
    start({ fetchState: fetcher, pollIntervalMs: 5 });
    await settle();
    assert.equal(calls.length, 1);
    assert.ok(titleReads <= 2, `titleReads=${titleReads}`);
    assert.equal(rectCalls, 0);

    for (let i = 0; i < 200; i++) {
      const junk = new FakeElement("DIV");
      side.append(junk);
      assert.equal(
        mutation([{ type: "childList", target: side, addedNodes: [junk], removedNodes: [] }]),
        false,
      );
    }
    assert.equal(frames.size, 0);

    for (let i = 0; i < 40; i++) {
      const added = titledRow(`thr_perf_live:tool:extra_${i}`, "Running tool: bash", "shine");
      items.append(added);
      assert.equal(
        mutation([{ type: "childList", target: items, addedNodes: [added], removedNodes: [] }]),
        true,
      );
    }
    assert.equal(frames.size, 1);
    const readsBefore = titleReads;
    flush();
    assert.equal(calls.length, 1);
    assert.ok(titleReads - readsBefore <= 1, `new titleReads=${titleReads - readsBefore}`);
    assert.equal(rectCalls, 0);
    await wait(20);
    assert.equal(calls.length, 1);
  } finally {
    Object.defineProperty(FakeElement.prototype, "textContent", desc);
    Object.defineProperty(FakeElement.prototype, "getBoundingClientRect", rectDesc);
  }
  stop!();
  stop = null;
});

test("perf: gap compensation skips measurement when visibility is unchanged", () => {
  const rows = [activity(1), activity(2), activity(3), activity(4)];
  rows.forEach((el, i) => {
    el.style.position = "absolute";
    el.style.top = `${i * 48}px`;
  });
  timeline(rows, { windowed: true });
  let rectCalls = 0;
  const rectDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, "getBoundingClientRect")!;
  Object.defineProperty(FakeElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: FakeElement) {
      rectCalls++;
      return rectDesc.value!.call(this);
    },
  });
  try {
    start();
    assert.ok(rectCalls > 0);
    assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden", "shown"]);
    assert.equal(rows[3]!.style.translate, "0 -96px");
    rectCalls = 0;

    rows[0]!.setAttribute("class", "title-changed");
    rerun([{ type: "attributes", target: rows[0]!, attributeName: "class", oldValue: null }]);
    assert.equal(rectCalls, 0);
    assert.deepEqual(state(rows), ["collapsed", "hidden", "hidden", "shown"]);
    assert.equal(rows[3]!.style.translate, "0 -96px");
  } finally {
    Object.defineProperty(FakeElement.prototype, "getBoundingClientRect", rectDesc);
  }
  stop!();
  stop = null;
});

test("perf: storage is parsed once per storage object and live digests are not persisted", async () => {
  let getItemCalls = 0;
  let setItemCalls = 0;
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (key: string) => {
      getItemCalls++;
      return store.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      setItemCalls++;
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: fakeStorage });
  try {
    const turns = Array.from({ length: 25 }, (_, i) =>
      completedTurn(`thr_perf_store:t${i}:turn`, "Worked for 1s").el,
    );
    const { items } = timeline(turns);
    start({ fetchState: async () => Promise.reject(new Error("offline")) });
    assert.ok(getItemCalls <= 1, `expected one storage read, got ${getItemCalls}`);
    assert.equal(setItemCalls, 0);

    const more = completedTurn("thr_perf_store:t99:turn", "Worked for 1s").el;
    items.append(more);
    rerun();
    assert.ok(getItemCalls <= 1, `expected no repeated storage reads, got ${getItemCalls}`);

    body = new FakeElement();
    const live = titledRow("thr_perf_live_store:tool:t1", "Running tool: bash", "shine");
    timeline([live]);
    start({ fetchState: async () => Promise.reject(new Error("offline")) });
    await settle();
    assert.equal(setItemCalls, 0);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  stop!();
  stop = null;
});

test("client requests missing turn ids, caches them, and does not refetch on repeated applies", async () => {
  const urls: string[] = [];
  const fetcher = async (url: string) => {
    urls.push(url);
    return {
      ok: true,
      json: async () => ({
        turns: { "thr_turn_query:t1:turn": "Ran 1 tool." },
        trailing: { rowIds: [], live: false, label: "", digest: "" },
      }),
    };
  };
  const t1 = completedTurn("thr_turn_query:t1:turn", "Worked for 1s");
  const t2 = completedTurn("thr_turn_query:t2:turn", "Worked for 2s");
  const { items } = timeline([t1.el, t2.el]);
  start({ fetchState: fetcher });
  await settle();
  assert.equal(urls.length, 1);
  const firstQuery = decodeURIComponent(urls[0]!.split("turnIds=")[1] ?? "");
  assert.match(firstQuery, /thr_turn_query:t1:turn/);
  assert.match(firstQuery, /thr_turn_query:t2:turn/);
  assert.equal(t1.el.getAttribute("data-wf-label"), "Ran 1 tool.");

  rerun();
  await settle();
  assert.equal(urls.length, 1);

  const t3 = completedTurn("thr_turn_query:t3:turn", "Worked for 3s");
  items.append(t3.el);
  rerun();
  await settle();
  assert.equal(urls.length, 2);
  const secondQuery = decodeURIComponent(urls[1]!.split("turnIds=")[1] ?? "");
  assert.match(secondQuery, /thr_turn_query:t3:turn/);
  assert.doesNotMatch(secondQuery, /thr_turn_query:t1:turn/);
  assert.doesNotMatch(secondQuery, /thr_turn_query:t2:turn/);
  stop!();
  stop = null;
});

test("unsupported timeline DOM stays untouched and logs one concise diagnostic", () => {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const rows = Array.from({ length: 4 }, (_, i) => {
      const el = new FakeElement();
      el.setAttribute("data-timeline-row-id", `unknown-row-${i}`);
      const title = new FakeElement("SPAN");
      title.text = "Ran tool: bash";
      el.append(title);
      return el;
    });
    const list = new FakeElement();
    list.setAttribute("data-timeline-row-list", "top-level");
    const items = new FakeElement();
    items.setAttribute("data-timeline-items", "");
    items.append(...rows);
    list.append(items);
    body.append(list);
    start();
    assertUntouched(rows);
    rerun();
    rerun();
    assertUntouched(rows);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /working-fold.*unsupported BB timeline DOM/);
    stop!();
    stop = null;

    body = new FakeElement();
    const sidebar = new FakeElement("DIV");
    sidebar.setAttribute("class", "sidebar");
    body.append(sidebar);
    const before = warnings.length;
    start();
    rerun();
    // An absent timeline (home/loading) stays quiet; only unrecognized markup warns.
    assert.equal(warnings.length, before);
    assert.equal(sidebar.hasAttribute("data-wf-head"), false);
    assert.equal(sidebar.hasAttribute("data-wf-hidden"), false);
    stop!();
    stop = null;
  } finally {
    console.warn = originalWarn;
  }
});
