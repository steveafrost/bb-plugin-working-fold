// Regression tests for the fold logic, run with `npm test` (Node 24+, which
// strips the types). They use a small stand-in DOM that implements only what
// fold.ts touches, shaped like the timeline bb 0.51 renders.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

class FakeElement {
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  style: Record<string, string> = {};
  height = 40;
  parentElement: FakeElement | null = null;

  tagName: string;

  constructor(tagName = "DIV") {
    this.tagName = tagName;
  }

  get classList() {
    return { contains: (name: string) => (this.getAttribute("class") ?? "").split(/\s+/).includes(name) };
  }

  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) {
      if (selector === "[data-timeline-row-id]" && el.hasAttribute("data-timeline-row-id")) return el;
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

type Listener = (event: { target: FakeElement; key?: string; preventDefault(): void; stopPropagation(): void }) => void;

let body: FakeElement;
let frames: Array<() => void>;
let listeners: Map<string, Listener>;
let observed: { attributeFilter?: string[] } | null;
let onMutation: () => void;
let disconnected: boolean;
let startFold: typeof import("./fold.ts").startFold;
let stop: (() => void) | null;

beforeEach(async () => {
  body = new FakeElement();
  frames = [];
  listeners = new Map();
  observed = null;
  disconnected = false;
  stop = null;
  Object.assign(globalThis, {
    HTMLElement: FakeElement,
    document: {
      body,
      querySelectorAll: (selector: string) => body.querySelectorAll(selector),
      addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    },
    MutationObserver: class {
      constructor(callback: () => void) {
        onMutation = callback;
      }
      observe(_: unknown, options: { attributeFilter?: string[] }) {
        observed = options;
      }
      disconnect() {
        disconnected = true;
      }
    },
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    cancelAnimationFrame: () => {},
  });
  ({ startFold } = await import("./fold.ts"));
});

afterEach(() => stop?.());

/** Start the fold and run its first pass. */
function start() {
  stop = startFold(new AbortController().signal);
  flush();
}
/** Deliver a mutation to the observer and run the pass it schedules. */
function rerun() {
  onMutation();
  flush();
}
function flush() {
  for (const fn of frames.splice(0)) fn();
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

// In BB 0.51 the parent ID, button expansion, and nested list are the same
// for both summary kinds. Only the host's header presentation differs.
function bundle(children: FakeElement[], { windowed = false, live = true } = {}) {
  const owner = summary(1);
  const card = new FakeElement();
  const header = new FakeElement();
  header.setAttribute("class", "group/timeline-row");
  const button = new FakeElement("BUTTON");
  const title = new FakeElement("SPAN");
  button.setAttribute("aria-expanded", "true");
  (live ? title : button).setAttribute("class", live ? "animate-shine" : "text-subtle-foreground");
  button.append(title);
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
  return { outer, title, button };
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
