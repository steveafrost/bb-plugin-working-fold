// Folds runs of consecutive tool-activity rows in the bb timeline into one
// expandable row, keeping the newest row of each run visible.
//
// bb renders each top-level timeline row with `data-timeline-row-id`. While a
// turn is running, its tool groups have ids like
//   <thread>:<turn>:work-summary:<first child id>
// and ungrouped single activities look like `<thread>:tool:<item>`,
// `<thread>:command:<item>`, etc. Messages, user prompts, errors and finished
// turns use other id shapes and break a run.
//
// Rows sit either directly in the row list or in its `[data-timeline-items]`
// child. Since bb 0.50 a long timeline is windowed in normal flow: that
// container carries `data-timeline-virtual-spacer`, only some rows are mounted,
// and `[data-timeline-window-spacer]` elements stand in for the rest. bb keeps
// its own height for every row there, so hiding rows leaves its scroll model
// wrong and neighbours in the DOM are not neighbours in the timeline. Such
// lists are left unfolded. Any other non-row child (a spacer, the unread
// divider) ends a run.

import { FOLD_DEFAULTS, parseFoldConfig, type FoldOptions } from "./config.ts";
import {
  BB_DOM,
  BB_MUTATION_ATTRIBUTE_FILTER,
  BB_ROW_ID,
  BB_TIMELINE_CONTRACT,
  detectTimelineContract,
  isActivityRow,
  isInteractiveRow,
  isLiveBundle,
  isReasoningRow,
  isRegionActivityRow,
  isShineMarker,
  isThinkingRow,
  isTimelineLayoutMutation,
  isTimelineRelevantMutation,
  isTurnRow,
  isWorkSummaryRow,
  parseRowId,
  rowHasShine,
  rowIdOf,
  summaryHeader,
  timelineScopeForList,
} from "./bb-dom.ts";
import type { WorkingStateResponse, WorkingStateTrailing } from "./working-state.ts";

export interface WorkingStateFetchResponse {
  ok?: boolean;
  status?: number;
  json(): Promise<unknown>;
}

export type WorkingStateFetcher = (
  url: string,
  init: { signal: AbortSignal; credentials: "same-origin" },
) => Promise<WorkingStateFetchResponse>;

export interface StartFoldOptions {
  fetchState?: WorkingStateFetcher;
  pollIntervalMs?: number;
}

interface ServerWorkingState extends WorkingStateResponse {
  signature: string;
}

interface ThreadRuntime {
  controller: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null;
  requestedSignature: string | null;
  currentSignature: string | null;
  currentTurnIds: string[];
  domLive: boolean;
  server: ServerWorkingState | null;
  cache: Map<string, ServerWorkingState>;
  turnDigests: Map<string, string>;
  turnAttempts: Set<string>;
  lastFetchFailed: boolean;
  disposed: boolean;
}

const bootGlobalFetch = typeof globalThis.fetch === "function" ? globalThis.fetch : undefined;

function defaultStateFetcher(
  url: string,
  init: { signal: AbortSignal; credentials: "same-origin" },
): Promise<WorkingStateFetchResponse> {
  if (typeof fetch !== "function") return Promise.reject(new Error("fetch unavailable"));
  if (
    typeof window === "undefined" &&
    fetch === bootGlobalFetch &&
    /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(fetch))
  ) {
    return Promise.reject(new Error("fetch unavailable outside the browser"));
  }
  return fetch(url, init);
}

function parseWorkingStateResponse(value: unknown): WorkingStateResponse | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const turns: Record<string, string> = {};
  const rawTurns = rec.turns;
  if (rawTurns && typeof rawTurns === "object" && !Array.isArray(rawTurns)) {
    for (const [key, digest] of Object.entries(rawTurns as Record<string, unknown>)) {
      if (typeof digest === "string" && digest.length > 0) turns[key] = digest;
    }
  }
  const rawTrailing = rec.trailing;
  const trailingRec =
    rawTrailing && typeof rawTrailing === "object" && !Array.isArray(rawTrailing)
      ? (rawTrailing as Record<string, unknown>)
      : {};
  const rawRowIds = trailingRec.rowIds;
  const rowIds = Array.isArray(rawRowIds)
    ? rawRowIds.filter((id): id is string => typeof id === "string")
    : [];
  const trailing: WorkingStateTrailing = {
    rowIds,
    live: trailingRec.live === true,
    label: typeof trailingRec.label === "string" ? trailingRec.label : "",
    digest: typeof trailingRec.digest === "string" ? trailingRec.digest : "",
  };
  return { turns, trailing };
}

const TOP_LEVEL_LIST = BB_DOM.topLevelListSelector;
const BUNDLE_LIST = BB_DOM.bundleListSelector;
const ROW_ID = BB_DOM.rowIdAttribute;
const ROW = BB_DOM.rowSelector;
const ITEMS = BB_DOM.itemsAttribute;
const WINDOWED = BB_DOM.windowedAttribute;
const WINDOW_SPACER = BB_DOM.windowSpacerAttribute;
const ALL_ROW_LISTS = `${BB_DOM.topLevelListSelector}, ${BB_DOM.bundleListSelector}`;
const ROW_LIST = BB_DOM.rowListAttribute;
const SCROLL_LANDMARK = BB_DOM.scrollLandmarkAttribute;
const EXPANDED = BB_DOM.expandedAttribute;
const BB_WINDOW_THRESHOLD = 20;
const MAX_HANDLED_BUNDLES = 500;
const WORK_SUMMARY = BB_ROW_ID.workSummary;
const SINGLE_ACTIVITY = BB_ROW_ID.singleActivity;

const HEAD = "data-wf-head";
const HIDDEN = "data-wf-hidden";
const LABEL = "data-wf-label";

const THINKING_HIDDEN = "data-wf-thinking-hidden";
const LAYOUT_ATTRIBUTES = new Set([HEAD, HIDDEN, LABEL, THINKING_HIDDEN, "data-wf-working-hidden"]);
const MAX_LIVE_ACTION_LENGTH = 72;
const GENERIC_WORK_ACTION = /^(?:Running|Working|Calling(?:\s+(?:tools?|a tool))?|In progress|Busy)(?:\s*[.…]*)?$/iu;
const WORK_ACTION_FALLBACKS: Record<string, string> = {
  command: "Running command…",
  tool: "Running tool…",
  "file-read": "Reading files…",
  search: "Searching…",
  "file-change": "Editing files…",
  "file-edit": "Editing files…",
  "web-search": "Searching the web…",
  "web-fetch": "Fetching page…",
  delegation: "Running subagent…",
  "plan-steps": "Updating plan…",
  extension: "Running plugin step…",
  "image-generation": "Generating image…",
  "image-view": "Viewing image…",
  workflow: "Running workflow…",
  background: "Running in background…",
  "background-command": "Running in background…",
};

let config = FOLD_DEFAULTS;
const configListeners = new Set<(next: FoldOptions) => void>();

export function applyFoldSettings(isLoading: boolean, values: Record<string, unknown> | undefined): void {
  if (!isLoading && values) setFoldConfig(values);
}

export function setFoldConfig(values: Record<string, unknown>): void {
  const next = parseFoldConfig(values);
  if (next.keepLast === config.keepLast && next.minRun === config.minRun && next.hideThinking === config.hideThinking) return;
  config = next;
  for (const listener of configListeners) listener(next);
}

function isRow(el: Element): el is HTMLElement {
  return el instanceof HTMLElement && el.hasAttribute(ROW_ID);
}

function scrollContentFor(el: Element): HTMLElement | null {
  let current = el.parentElement;
  while (current) {
    if (current.hasAttribute(BB_DOM.scrollContentAttribute) && current instanceof HTMLElement) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

// Toggle a class on the scroll content so BB's ScrollPositionKeeper captures
// the current bottom-anchor reading before this pass changes timeline height.
function toggleLayoutSyncClass(root: HTMLElement): void {
  const name = BB_DOM.layoutSyncClass;
  const tokens = (root.getAttribute("class") ?? "").split(/\s+/u).filter(Boolean);
  const index = tokens.indexOf(name);
  if (index >= 0) tokens.splice(index, 1);
  else tokens.push(name);
  root.setAttribute("class", tokens.join(" "));
}

/** A windowed container whose rows are in normal flow (bb 0.50 and later). */
function isFlowWindowed(container: Element): boolean {
  if (!container.hasAttribute(WINDOWED)) return false;
  for (const child of container.children) {
    if (child.hasAttribute(WINDOW_SPACER)) return true;
    // bb before 0.50 positioned windowed rows absolutely; that layout is
    // handled by compensateVirtualGaps below.
    if (isRow(child) && child.style.position !== "absolute") return true;
  }
  return false;
}

function rowContainers(list: Element): Element[] {
  return [list, ...[...list.children].filter((el) => el.hasAttribute(ITEMS))];
}

// A trailing window spacer means newer rows are not mounted yet. It appears
// briefly while BB's windowed list catches up with a new live row.
function listHasTrailingSpacer(list: Element): boolean {
  let trailing = false;
  for (const container of rowContainers(list)) {
    for (const child of Array.from(container.children)) {
      if (child.hasAttribute(ITEMS)) continue;
      if (isRow(child)) trailing = false;
      else if (child.hasAttribute(WINDOW_SPACER)) trailing = true;
      else if (child.hasAttribute(SCROLL_LANDMARK)) trailing = false;
    }
  }
  return trailing;
}

function countBundleActivity(containers: Element[], hideThinking: boolean, flowWindowed: boolean): number {
  let count = 0;
  let hasSpacer = false;
  for (const container of containers) {
    for (const child of container.children) {
      if (child.hasAttribute(WINDOW_SPACER)) hasSpacer = true;
      if (isRow(child) && isActivityRow(child) && !(hideThinking && isThinkingRow(child))) count++;
    }
  }
  // With Thoughts excluded, only mounted activity is evidence for minRun.
  return flowWindowed && !hideThinking && (count > 0 || hasSpacer)
    ? Math.max(count, BB_WINDOW_THRESHOLD)
    : count;
}

function collectRuns(
  containers: Element[],
  hideThinking: boolean,
  hiddenThoughts: Set<HTMLElement>,
  excluded?: Set<HTMLElement>,
): HTMLElement[][] {
  const runs: HTMLElement[][] = [];
  for (const container of containers) {
    if (isFlowWindowed(container)) continue;
    // BB 0.51 ignores zero-height measurements when it builds spacer heights.
    // Leave windowed top-level Thoughts visible (including legacy absolute rows).
    const canHideThinking = hideThinking && !container.hasAttribute(WINDOWED);
    let current: HTMLElement[] = [];
    for (const child of container.children) {
      if (isRow(child) && excluded?.has(child)) {
        if (current.length > 0) runs.push(current);
        current = [];
        continue;
      }
      if (canHideThinking && isRow(child) && isThinkingRow(child)) {
        hiddenThoughts.add(child);
        continue;
      }
      if (isRow(child) && isActivityRow(child)) {
        current.push(child);
        continue;
      }
      if (current.length > 0) runs.push(current);
      current = [];
    }
    if (current.length > 0) runs.push(current);
  }
  return runs;
}


// --- Current turn status line and digest -------------------------------------

const REASONING_ID = BB_ROW_ID.reasoning;
const INTERACTIVE_ID = BB_ROW_ID.interactive;
const TURN_ROW_ID = BB_ROW_ID.turn;
const SUMMARY_ID = BB_ROW_ID.summary;

const PENDING_WORK_TEXT =
  /^(?:Running|Reading|Searching|Fetching|Editing|Creating|Deleting|Renaming|Viewing|Generating|Exploring|Listing|Updating plan|Running web search|Running tool|Running workflow|Running in background|Running background|Compiling|Building|Testing)\b/i;
const PENDING_REASONING_TEXT =
  /^(?:Thinking|Reasoning|Planning|Analyzing|Inspecting|Reviewing|Checking|Considering)\b|[.…]\s*$/i;
const PENDING_INTERACTIVE_TEXT =
  /^(?:Waiting|Delivering|Pending|Question|Approval|Form|Choose|Select|Respond|Needs|Action|Permission)\b/i;
const GENERIC_THINKING_TEXT = /^(?:Thought(?:\s+for\b.*)?|Working(?:\s*[.…]*)?)$/i;
const ACTIVE_SUMMARY_TEXT =
  /^(?:Running|Exploring|Reading|Searching|Editing|Researching|Updating|Viewing|Generating)\b/i;

const DIGEST_STORAGE_KEY = "working-fold:turn-digests:v1";
const MAX_DIGEST_ENTRIES = 500;
const digestCache = new Map<string, string>();
const parsedStorages = new WeakSet<Storage>();

function safeStorage(name: "localStorage" | "sessionStorage"): Storage | null {
  try {
    if (typeof window !== "undefined") {
      const storage = (window as unknown as Record<string, unknown>)[name];
      if (storage && typeof (storage as Storage).getItem === "function") return storage as Storage;
    }
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    if (!descriptor || !("value" in descriptor)) return null;
    const storage = descriptor.value;
    return storage && typeof (storage as Storage).getItem === "function" ? (storage as Storage) : null;
  } catch {
    return null;
  }
}

function mergeStoredDigests(): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    const storage = safeStorage(name);
    if (!storage || parsedStorages.has(storage)) continue;
    parsedStorages.add(storage);
    try {
      const raw = storage.getItem(DIGEST_STORAGE_KEY);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string" && value.length > 0 && !digestCache.has(key)) {
          digestCache.set(key, value);
        }
      }
    } catch {
      // Ignore unavailable or malformed storage.
    }
  }
}

function loadDigest(key: string): string | undefined {
  const memory = digestCache.get(key);
  if (memory !== undefined) return memory;
  mergeStoredDigests();
  return digestCache.get(key);
}

function persistDigests(): void {
  let text: string;
  try {
    text = JSON.stringify(Object.fromEntries(digestCache));
  } catch {
    return;
  }
  for (const name of ["localStorage", "sessionStorage"] as const) {
    const storage = safeStorage(name);
    if (!storage) continue;
    try {
      storage.setItem(DIGEST_STORAGE_KEY, text);
      parsedStorages.add(storage);
    } catch {
      // Storage can be full or blocked; keep the in-memory cache.
    }
  }
}

function saveDigest(key: string, digest: string): void {
  if (!key || !digest) return;
  if (digestCache.get(key) === digest) return;
  mergeStoredDigests();
  digestCache.delete(key);
  digestCache.set(key, digest);
  while (digestCache.size > MAX_DIGEST_ENTRIES) {
    const oldest = digestCache.keys().next().value;
    if (oldest === undefined) break;
    digestCache.delete(oldest);
  }
  persistDigests();
}

function forgetDigest(key: string): void {
  if (!digestCache.has(key)) return;
  digestCache.delete(key);
  persistDigests();
}

function textOf(el: Element): string {
  const candidate = el as unknown as { textContent?: unknown; text?: unknown };
  const content = candidate.textContent;
  if (typeof content === "string") return content;
  if (typeof candidate.text === "string" && el.children.length === 0) return candidate.text;
  let out = "";
  for (const child of Array.from(el.children)) out += textOf(child);
  return out;
}

function normalizeTitleText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function stripTitleDecorations(text: string): string {
  let out = normalizeTitleText(text);
  for (;;) {
    const next = out
      .replace(/\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)(?:\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h))*$/iu, "")
      .replace(/\s+(?:error|interrupted)$/iu, "")
      .trim();
    if (next === out) return out;
    out = next;
  }
}

function findHeaderButton(row: HTMLElement): HTMLElement | null {
  const direct = summaryHeader(row);
  if (direct) return direct;
  let found: HTMLElement | null = null;
  const walk = (el: Element, depth: number): void => {
    if (found || depth > 6) return;
    for (const child of Array.from(el.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute(ROW_ID) && child !== row) continue;
      if (child.hasAttribute(ITEMS)) continue;
      if (child.tagName === "BUTTON" && child.hasAttribute(EXPANDED)) {
        found = child;
        return;
      }
      walk(child, depth + 1);
      if (found) return;
    }
  };
  walk(row, 0);
  return found;
}

function findTitleAttribute(el: Element): string | null {
  const title = el.getAttribute("title");
  if (title && title.trim().length > 0) return title;
  for (const child of Array.from(el.children)) {
    if (child.hasAttribute(ROW_ID) || child.hasAttribute(ITEMS)) continue;
    const found = findTitleAttribute(child);
    if (found) return found;
  }
  return null;
}

function headerText(row: HTMLElement): string {
  const button = findHeaderButton(row);
  if (button) {
    const text = normalizeTitleText(textOf(button));
    if (text.length > 0) return text;
    if (button.getAttribute("aria-label")) return normalizeTitleText(button.getAttribute("aria-label")!);
  }
  let out = "";
  const walk = (el: Element): void => {
    if (el.children.length === 0) {
      out += textOf(el);
      return;
    }
    for (const child of Array.from(el.children)) {
      if (child.hasAttribute(ROW_ID) || child.hasAttribute(ITEMS)) continue;
      walk(child);
    }
  };
  walk(row);
  if (out.trim().length === 0) {
    const attr = findTitleAttribute(button ?? row);
    if (attr) out = attr;
  }
  return normalizeTitleText(out);
}

function rowTitleText(row: HTMLElement): string {
  return stripTitleDecorations(headerText(row));
}

function nearestRowAncestor(el: Element): HTMLElement | null {
  let parent = el.parentElement;
  while (parent) {
    if (parent.hasAttribute(ROW_ID)) return parent;
    parent = parent.parentElement;
  }
  return null;
}

function directChildRows(owner: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const walk = (el: Element): void => {
    for (const child of Array.from(el.children)) {
      if (isRow(child)) {
        if (nearestRowAncestor(child) === owner) out.push(child);
        continue;
      }
      if (child.hasAttribute(ITEMS) || child.hasAttribute(ROW_LIST)) {
        walk(child);
        continue;
      }
      walk(child);
    }
  };
  walk(owner);
  return out;
}

function nestedRowsForLiveBundle(row: HTMLElement): HTMLElement[] {
  if (!isLiveBundle(row)) return [];
  const out: HTMLElement[] = [];
  const visit = (owner: HTMLElement): void => {
    for (const child of directChildRows(owner)) {
      out.push(child);
      if (WORK_SUMMARY.test(rowIdOf(child)) && isLiveBundle(child)) visit(child);
    }
  };
  visit(row);
  return out;
}

function timelineContainerForList(list: Element): Element {
  return timelineScopeForList(list, document) ?? document.body;
}

function markerIsInsideRowList(marker: Element, scope: Element): boolean {
  let current: Element | null = marker;
  while (current && current !== scope) {
    if (current.hasAttribute(ROW_ID) || current.hasAttribute(ROW_LIST)) return true;
    current = current.parentElement;
  }
  return false;
}

function workingIndicatorRoot(marker: HTMLElement, scope: Element): HTMLElement | null {
  let current: HTMLElement | null = marker;
  while (current && current.parentElement && current.parentElement !== scope) {
    current = current.parentElement;
  }
  return current && current.parentElement === scope ? current : null;
}

function workingIndicatorInfo(list: Element): { text: string; live: boolean; element: HTMLElement } | null {
  try {
    const scope = timelineContainerForList(list);
    const markers = scope.querySelectorAll(BB_DOM.shineSelector);
    for (const marker of Array.from(markers)) {
      if (!(marker instanceof HTMLElement)) continue;
      if (markerIsInsideRowList(marker, scope)) continue;
      const text = normalizeTitleText(textOf(marker));
      if (text.length === 0 || text.length > 100) continue;
      if (!/[A-Za-z\p{L}]/u.test(text)) continue;
      return {
        text,
        live: true,
        element: workingIndicatorRoot(marker, scope) ?? marker,
      };
    }
  } catch {
    // Ignore environments without the selector surface.
  }
  return null;
}

type PendingKind = "interactive" | "reasoning" | "work";

function structuralPendingKind(row: HTMLElement): PendingKind | null {
  const id = rowIdOf(row);
  if (isInteractiveRow(row)) {
    if (rowHasShine(row)) return "interactive";
    return PENDING_INTERACTIVE_TEXT.test(rowTitleText(row)) ? "interactive" : null;
  }
  if (REASONING_ID.test(id)) {
    return rowHasShine(row) ? "reasoning" : null;
  }
  if (WORK_SUMMARY.test(id)) {
    if (!isLiveBundle(row)) return null;
    return ACTIVE_SUMMARY_TEXT.test(rowTitleText(row)) ? "work" : null;
  }
  if (isRegionActivityRow(row)) {
    return rowHasShine(row) ? "work" : null;
  }
  return null;
}

function isPendingRow(row: HTMLElement): PendingKind | null {
  const kind = structuralPendingKind(row);
  if (kind !== null) return kind;
  const id = rowIdOf(row);
  if (REASONING_ID.test(id)) {
    const text = rowTitleText(row);
    if (text.length > 0 && !/^Thought\b/iu.test(text)) return "reasoning";
    return PENDING_REASONING_TEXT.test(text) ? "reasoning" : null;
  }
  if (isRegionActivityRow(row)) {
    return PENDING_WORK_TEXT.test(rowTitleText(row)) ? "work" : null;
  }
  return null;
}

interface DigestCounts {
  files: number;
  searches: number;
  lists: number;
  explorationOrder: ("files" | "searches" | "lists")[];
  commands: number;
  tools: number;
  edited: number;
  created: number;
  deleted: number;
  renamed: number;
  webSearches: number;
  webFetches: number;
  delegations: number;
  planUpdates: number;
  extensions: number;
  imageGenerations: number;
  imageViews: number;
  reasoned: boolean;
}

function emptyDigestCounts(): DigestCounts {
  return {
    files: 0,
    searches: 0,
    lists: 0,
    explorationOrder: [],
    commands: 0,
    tools: 0,
    edited: 0,
    created: 0,
    deleted: 0,
    renamed: 0,
    webSearches: 0,
    webFetches: 0,
    delegations: 0,
    planUpdates: 0,
    extensions: 0,
    imageGenerations: 0,
    imageViews: 0,
    reasoned: false,
  };
}

function plural(n: number, singular: string, pluralForm?: string): string {
  return `${n} ${n === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

function noteExplorationKind(counts: DigestCounts, kind: "files" | "searches" | "lists"): void {
  if (!counts.explorationOrder.includes(kind)) counts.explorationOrder.push(kind);
}

function addExploration(counts: DigestCounts, kind: "files" | "searches" | "lists", n: number): void {
  if (n <= 0) return;
  counts[kind] += n;
  noteExplorationKind(counts, kind);
}

function parseSummaryTitle(text: string, counts: DigestCounts): void {
  const fragments = normalizeTitleText(text).split(
    /\.\s+|,\s+(?=(?:ran|running|edited|editing|created|creating|deleted|deleting|renamed|renaming|researched|researching|updated|updating|generated|generating|viewed|viewing|reasoned|explored|exploring)\b)/iu,
  );
  for (const fragment of fragments) {
    const part = fragment.trim();
    if (part.length === 0) continue;
    const explored = /^(?:Explored|Exploring)\s+(.+)$/iu.exec(part);
    if (explored) {
      const detail = explored[1] ?? "";
      for (const match of detail.matchAll(/(\d[\d,]*)\s+(files?|search(?:es)?|lists?)\b/giu)) {
        const n = Number(match[1]!.replace(/,/gu, ""));
        if (!Number.isFinite(n) || n <= 0) continue;
        const word = match[2]!.toLowerCase();
        if (word.startsWith("file")) addExploration(counts, "files", n);
        else if (word.startsWith("list")) addExploration(counts, "lists", n);
        else addExploration(counts, "searches", n);
      }
      continue;
    }
    const ran = /^(?:Ran|Running)\s+(.+)$/iu.exec(part);
    if (ran) {
      const detail = ran[1] ?? "";
      let matched = false;
      for (const match of detail.matchAll(
        /(\d[\d,]*)\s+(commands?|tools?|subagents?|plugin steps?|workflows?|background commands?|background agents?)/giu,
      )) {
        const n = Number(match[1]!.replace(/,/gu, ""));
        if (!Number.isFinite(n) || n <= 0) continue;
        matched = true;
        const word = match[2]!.toLowerCase();
        if (word.startsWith("command")) counts.commands += n;
        else if (word.startsWith("subagent")) counts.delegations += n;
        else if (word.startsWith("plugin step")) counts.extensions += n;
        else if (word.startsWith("background agent")) counts.delegations += n;
        else if (word.startsWith("workflow")) counts.tools += n;
        else counts.tools += n;
      }
      if (matched) continue;
    }
    const file = /^(Edited|Editing|Created|Creating|Deleted|Deleting|Renamed|Renaming)\s+(\d+)\s+files?\b/iu.exec(part);
    if (file) {
      const n = Number(file[2]);
      const verb = file[1]!.toLowerCase();
      if (!Number.isFinite(n) || n <= 0) continue;
      if (verb.startsWith("creat")) counts.created += n;
      else if (verb.startsWith("delet")) counts.deleted += n;
      else if (verb.startsWith("renam")) counts.renamed += n;
      else counts.edited += n;
      continue;
    }
    const researched = /^(?:Researched|Researching)\s+(.+)$/iu.exec(part);
    if (researched) {
      const detail = researched[1] ?? "";
      for (const match of detail.matchAll(/(\d+)\s+(search quer(?:y|ies)|searches?|web pages?)/giu)) {
        const n = Number(match[1]);
        if (!Number.isFinite(n) || n <= 0) continue;
        const word = match[2]!.toLowerCase();
        if (word.startsWith("web page")) counts.webFetches += n;
        else counts.webSearches += n;
      }
      continue;
    }
    const generated = /^(?:Generated|Generating)\s+(\d+)\s+images?\b/iu.exec(part);
    if (generated) {
      counts.imageGenerations += Number(generated[1]) || 0;
      continue;
    }
    const viewed = /^(?:Viewed|Viewing)\s+(\d+)\s+images?\b/iu.exec(part);
    if (viewed) {
      counts.imageViews += Number(viewed[1]) || 0;
      continue;
    }
    const plan = /^(?:Updated|Updating)\s+plan(?:\s+(\d+)\s+times?)?\b/iu.exec(part);
    if (plan) {
      counts.planUpdates += plan[1] ? Number(plan[1]) || 0 : 1;
      continue;
    }
    if (/^(?:Reasoned|Reasoning)\b/iu.test(part)) {
      counts.reasoned = true;
    }
  }
}

function explorationKindFromTitle(text: string): "files" | "searches" | "lists" | null {
  const lower = text.toLowerCase();
  if (lower.length === 0) return null;
  if (/^(?:listed|listing|list)\b/u.test(lower) || /\b(?:list|listed|listing) (?:files|directory|dir)\b/u.test(lower)) {
    return "lists";
  }
  if (/^(?:searched|searching|search)\s+in\b/u.test(lower) || /\blisted\b/u.test(lower)) return "lists";
  if (/\b(?:searched|searching|search)\b/u.test(lower)) return "searches";
  if (/^(?:read|reading)\b/u.test(lower) || /\b(?:file|path)\b/u.test(lower)) return "files";
  return null;
}

function fileChangeAction(text: string): { action: "edited" | "created" | "deleted" | "renamed"; identity: string } | null {
  const match = /^(Edited|Editing|Edit|Changed|Changing|Created|Creating|Create|Deleted|Deleting|Delete|Renamed|Renaming|Rename)\b\s*(.*)$/iu.exec(
    text,
  );
  if (!match) return null;
  const verb = match[1]!.toLowerCase();
  const rest = (match[2] ?? "").trim();
  if (verb.startsWith("creat")) return { action: "created", identity: rest };
  if (verb.startsWith("delet")) return { action: "deleted", identity: rest };
  if (verb.startsWith("renam")) return { action: "renamed", identity: rest };
  return { action: "edited", identity: rest };
}

function countRawActivity(id: string, text: string, counts: DigestCounts): void {
  if (REASONING_ID.test(id)) {
    counts.reasoned = true;
    return;
  }
  const parsed = parseRowId(id);
  if (!parsed) return;
  const { kind } = parsed;
  switch (kind) {
    case "file-read":
      addExploration(counts, "files", 1);
      return;
    case "search": {
      const kindFromTitle = explorationKindFromTitle(text);
      addExploration(counts, kindFromTitle === "lists" ? "lists" : "searches", 1);
      return;
    }
    case "command": {
      if (/^(?:Explored|Exploring)\b/iu.test(text)) {
        parseSummaryTitle(text, counts);
        return;
      }
      const exploration = explorationKindFromTitle(text);
      if (exploration !== null && /^(?:read|reading|list|listed|listing|search|searched|searching|explor)/iu.test(text)) {
        addExploration(counts, exploration, 1);
        return;
      }
      counts.commands += 1;
      return;
    }
    case "tool":
      if (/^(?:Explored|Exploring)\s+\d/iu.test(text)) {
        parseSummaryTitle(text, counts);
        return;
      }
      counts.tools += 1;
      return;
    case "file-change":
    case "file-edit": {
      const action = fileChangeAction(text);
      if (action === null) counts.edited += 1;
      else counts[action.action] += 1;
      return;
    }
    case "web-search":
      counts.webSearches += 1;
      return;
    case "web-fetch":
      counts.webFetches += 1;
      return;
    case "delegation":
      counts.delegations += 1;
      return;
    case "plan-steps":
      counts.planUpdates += 1;
      return;
    case "extension":
      counts.extensions += 1;
      return;
    case "image-generation":
      counts.imageGenerations += 1;
      return;
    case "image-view":
      counts.imageViews += 1;
      return;
    case "op":
      if (parsed.rest.startsWith("reasoning:")) counts.reasoned = true;
      return;
    default:
      return;
  }
}

function countRegionRow(row: HTMLElement, counts: DigestCounts): void {
  if (isInteractiveRow(row)) return;
  const id = rowIdOf(row);
  if (WORK_SUMMARY.test(id)) {
    if (isLiveBundle(row)) {
      const children = directChildRows(row).filter((child) => isRegionActivityRow(child) || isInteractiveRow(child));
      if (children.length > 0) {
        for (const child of children) countRegionRow(child, counts);
        return;
      }
    }
    const text = rowTitleText(row);
    if (text.length > 0) {
      parseSummaryTitle(text, counts);
      return;
    }
    const parsed = SUMMARY_ID.exec(id);
    const suffix = parsed?.[3] ?? "";
    if (suffix.includes(":")) countRawActivity(suffix, "", counts);
    return;
  }
  countRawActivity(id, rowTitleText(row), counts);
}

function formatDigest(counts: DigestCounts): string {
  const clauses: string[] = [];
  const explorationParts: string[] = [];
  for (const kind of counts.explorationOrder) {
    const n = counts[kind];
    if (n <= 0) continue;
    if (kind === "files") explorationParts.push(plural(n, "file"));
    else if (kind === "lists") explorationParts.push(plural(n, "list"));
    else explorationParts.push(plural(n, "search", "searches"));
  }
  if (explorationParts.length > 0) clauses.push(`Explored ${explorationParts.join(", ")}`);

  if (counts.commands > 0 || counts.tools > 0) {
    const parts: string[] = [];
    if (counts.commands > 0) parts.push(plural(counts.commands, "command"));
    if (counts.tools > 0) parts.push(plural(counts.tools, "tool"));
    clauses.push(`Ran ${parts.join(", ")}`);
  }

  const fileActions: [string, number, string][] = [
    ["created", counts.created, "Created"],
    ["deleted", counts.deleted, "Deleted"],
    ["edited", counts.edited, "Edited"],
    ["renamed", counts.renamed, "Renamed"],
  ];
  const nonzeroFiles = fileActions.filter(([, n]) => n > 0);
  if (nonzeroFiles.length === 1) {
    const [, n, verb] = nonzeroFiles[0]!;
    clauses.push(`${verb} ${plural(n, "file")}`);
  } else if (nonzeroFiles.length > 1) {
    const total = nonzeroFiles.reduce((sum, [, n]) => sum + n, 0);
    clauses.push(`Edited ${plural(total, "file")}`);
  }

  if (counts.webSearches > 0 || counts.webFetches > 0) {
    const parts: string[] = [];
    if (counts.webSearches > 0) parts.push(plural(counts.webSearches, "search query", "search queries"));
    if (counts.webFetches > 0) parts.push(plural(counts.webFetches, "web page"));
    clauses.push(`Researched ${parts.join(", ")}`);
  }
  if (counts.delegations > 0) clauses.push(`Ran ${plural(counts.delegations, "subagent")}`);
  if (counts.planUpdates > 0) clauses.push(`Updated plan ${plural(counts.planUpdates, "time")}`);
  if (counts.extensions > 0) clauses.push(`Ran ${plural(counts.extensions, "plugin step")}`);
  if (counts.imageGenerations > 0) clauses.push(`Generated ${plural(counts.imageGenerations, "image")}`);
  if (counts.imageViews > 0) clauses.push(`Viewed ${plural(counts.imageViews, "image")}`);
  if (counts.reasoned) clauses.push("Reasoned");
  return clauses.length > 0 ? `${clauses.join(". ")}.` : "";
}

function regionDigest(rows: HTMLElement[]): string {
  const counts = emptyDigestCounts();
  for (const row of rows) {
    if (isRegionActivityRow(row) || isInteractiveRow(row)) countRegionRow(row, counts);
  }
  return formatDigest(counts);
}

function shortThinkingStatus(candidates: string[]): string | null {
  for (const raw of candidates) {
    const text = normalizeTitleText(raw).replace(/\.\.\.$/u, "…");
    if (text.length === 0 || text.length > 90) continue;
    if (GENERIC_THINKING_TEXT.test(text)) {
      if (/^Thinking/iu.test(text)) return "Thinking…";
      continue;
    }
    if (/^(?:Working(?:\s*[.…]*)?)$/iu.test(text)) continue;
    if (/^(?:Thought(?:\s+for\b.*)?)$/iu.test(text)) continue;
    return text;
  }
  return null;
}

// The live line names the newest pending action when BB's title has useful
// detail (for example "Running command: make"), and otherwise uses a short
// label for that action's kind. Old titles such as "Ran tool: bash" do not
// win over a live marker.
function liveWorkActionLabel(row: HTMLElement): string {
  const title = normalizeTitleText(rowTitleText(row)).replace(/\.\.\.$/u, "…");
  if (
    title.length > 0 &&
    !GENERIC_WORK_ACTION.test(title) &&
    !/^Ran\b/iu.test(title) &&
    !/^Thought\b/iu.test(title)
  ) {
    if (title.length <= MAX_LIVE_ACTION_LENGTH) return title;
    return `${title.slice(0, MAX_LIVE_ACTION_LENGTH - 1).trimEnd()}…`;
  }
  const parsed = parseRowId(rowIdOf(row));
  return (parsed && WORK_ACTION_FALLBACKS[parsed.kind]) || "Calling tools…";
}

interface RegionAnalysis {
  topRows: HTMLElement[];
  activityRows: HTMLElement[];
  interactiveRows: HTMLElement[];
  allActivityRows: HTMLElement[];
  head: HTMLElement | null;
  nestedByOwner: Map<HTMLElement, HTMLElement[]>;
}

function analyzeTrailingRegion(topRows: HTMLElement[]): RegionAnalysis | null {
  const activityRows = topRows.filter((row) => isRegionActivityRow(row));
  if (activityRows.length === 0) return null;
  const interactiveRows = topRows.filter((row) => isInteractiveRow(row));
  const head = activityRows[0] ?? null;
  if (!head) return null;
  const nestedByOwner = new Map<HTMLElement, HTMLElement[]>();
  const allActivityRows: HTMLElement[] = [];
  for (const row of topRows) {
    if (isInteractiveRow(row)) continue;
    if (!isRegionActivityRow(row)) continue;
    allActivityRows.push(row);
    if (WORK_SUMMARY.test(rowIdOf(row)) && isLiveBundle(row)) {
      const nested = nestedRowsForLiveBundle(row);
      if (nested.length > 0) nestedByOwner.set(row, nested);
      for (const child of nested) {
        if (isRegionActivityRow(child)) allActivityRows.push(child);
      }
    }
  }
  return { topRows, activityRows, interactiveRows, allActivityRows, head, nestedByOwner };
}

function regionTurnStem(rows: HTMLElement[]): { thread: string; turn: string } | null {
  for (const row of rows) {
    const id = rowIdOf(row);
    const summary = SUMMARY_ID.exec(id);
    if (summary && summary[2] !== "thread") return { thread: summary[1]!, turn: summary[2]! };
  }
  for (const row of rows) {
    const id = rowIdOf(row);
    const turn = TURN_ROW_ID.exec(id);
    if (turn) return { thread: turn[1]!, turn: turn[2]! };
  }
  return null;
}

function regionThreadId(rows: HTMLElement[]): string | null {
  for (const row of rows) {
    const id = rowIdOf(row);
    const colon = id.indexOf(":");
    if (colon > 0) return id.slice(0, colon);
  }
  return null;
}

function qualifiesLiveBundleInRegion(row: HTMLElement, hasPrecedingActivity: boolean): boolean {
  if (!WORK_SUMMARY.test(rowIdOf(row)) || !isLiveBundle(row)) return false;
  if (rowTitleText(row).length > 0) return true;
  if (!hasPrecedingActivity) return true;
  return directChildRows(row).some(
    (child) => isPendingRow(child) !== null || rowHasShine(child) || rowTitleText(child).length > 0,
  );
}

interface RegionOutcome {
  live: boolean;
  label: string;
  shouldHandle: boolean;
  threadId: string | null;
  cacheKey: string | null;
  digest: string;
  allRows: Set<HTMLElement>;
  indicator: HTMLElement | null;
}

function analyzeRegionStatus(
  analysis: RegionAnalysis,
  observedLiveThreads: Set<string>,
  list: Element,
  serverStateAvailable = false,
): RegionOutcome {
  const { topRows, interactiveRows, head } = analysis;
  if (!head) {
    return { live: false, label: "", shouldHandle: false, threadId: null, cacheKey: null, digest: "", allRows: new Set(), indicator: null };
  }
  const threadId = regionThreadId(topRows);
  const stem = regionTurnStem(topRows);
  const pendingKey = threadId ? `${threadId}:*` : null;
  const cacheKey = stem ? `${stem.thread}:${stem.turn}` : pendingKey;

  const indicator = workingIndicatorInfo(list);
  let pendingInteractive = false;
  let pendingReasoning = false;
  let pendingWork = false;
  let lastPending: PendingKind | null = null;
  let latestPendingRow: HTMLElement | null = null;
  let pendingReasoningRow: HTMLElement | null = null;
  let pendingReasoningText = "";
  let sawQualifyingLiveBundle = false;
  let hasPrecedingActivity = false;

  const notePending = (row: HTMLElement, kind: PendingKind | null): void => {
    if (kind === null) return;
    if (kind === "interactive") pendingInteractive = true;
    else if (kind === "reasoning") {
      pendingReasoning = true;
      pendingReasoningRow = row;
    } else {
      pendingWork = true;
    }
    lastPending = kind;
    latestPendingRow = row;
  };

  // Text-only pending fallback is bounded to the newest candidates. Title
  // parsing stays off the normal live path, which uses DOM markers.
  const textCandidates: HTMLElement[] = [];
  const noteTextCandidate = (row: HTMLElement): void => {
    textCandidates.push(row);
    if (textCandidates.length > 4) textCandidates.shift();
  };

  const visit = (row: HTMLElement, topLevel: boolean): void => {
    if (isInteractiveRow(row)) {
      notePending(row, structuralPendingKind(row));
      return;
    }
    if (!isRegionActivityRow(row)) return;
    if (topLevel && WORK_SUMMARY.test(rowIdOf(row)) && isLiveBundle(row)) {
      const qualifies = qualifiesLiveBundleInRegion(row, hasPrecedingActivity);
      if (qualifies) sawQualifyingLiveBundle = true;
      notePending(row, structuralPendingKind(row));
      if (qualifies) {
        for (const child of directChildRows(row)) visit(child, false);
      }
    } else {
      const kind = structuralPendingKind(row);
      if (kind !== null) notePending(row, kind);
      else if (!WORK_SUMMARY.test(rowIdOf(row))) noteTextCandidate(row);
    }
    if (topLevel) hasPrecedingActivity = true;
  };

  for (const row of topRows) {
    if (isInteractiveRow(row)) visit(row, true);
    else if (isRegionActivityRow(row)) visit(row, true);
  }

  if (
    !pendingInteractive &&
    !pendingReasoning &&
    !pendingWork &&
    !sawQualifyingLiveBundle &&
    indicator === null
  ) {
    for (let i = textCandidates.length - 1; i >= 0; i--) {
      const row = textCandidates[i]!;
      const id = rowIdOf(row);
      if (REASONING_ID.test(id)) {
        const text = rowTitleText(row);
        if (text.length > 0 && !/^Thought\b/iu.test(text)) {
          notePending(row, "reasoning");
          pendingReasoningText = text;
          break;
        }
        if (PENDING_REASONING_TEXT.test(text)) {
          notePending(row, "reasoning");
          pendingReasoningText = text;
          break;
        }
      } else if (PENDING_WORK_TEXT.test(rowTitleText(row))) {
        notePending(row, "work");
        break;
      }
    }
  }

  const live =
    pendingInteractive ||
    pendingReasoning ||
    pendingWork ||
    sawQualifyingLiveBundle ||
    indicator !== null;

  let label = "";
  if (live) {
    if (pendingInteractive) {
      label = "Waiting for you…";
    } else if (lastPending === "work") {
      label = latestPendingRow ? liveWorkActionLabel(latestPendingRow) : "Calling tools…";
    } else if (lastPending === "reasoning" || pendingReasoning) {
      const thinkingText =
        pendingReasoningText || (pendingReasoningRow ? rowTitleText(pendingReasoningRow) : "");
      label = shortThinkingStatus([thinkingText, indicator?.text ?? ""]) ?? "Thinking…";
    } else if (indicator !== null) {
      label = shortThinkingStatus([indicator.text]) ?? "Working…";
    } else {
      label = "Working…";
    }
  }

  // Live status uses DOM markers only. A server state response supplies its
  // own digest, so the DOM digest and title scan are needed only as a
  // fallback when the region is not live and the server state is unavailable.
  let digest = "";
  let shouldHandle = live;
  if (!live && !serverStateAvailable) {
    digest = regionDigest(topRows);
    const titleText = topRows.some((row) => rowTitleText(row).length > 0);
    const hasInteractive = interactiveRows.length > 0;
    const seenLive = threadId !== null && observedLiveThreads.has(threadId);
    const cached = cacheKey !== null && loadDigest(cacheKey) !== undefined;
    shouldHandle = titleText || hasInteractive || seenLive || cached;
    if (shouldHandle) label = digest || "Worked.";
  } else if (!live) {
    shouldHandle = false;
    label = "";
  }

  const allRows = new Set<HTMLElement>();
  for (const row of topRows) {
    allRows.add(row);
    const nested = analysis.nestedByOwner.get(row);
    if (nested) for (const child of nested) allRows.add(child);
  }

  return {
    live,
    label,
    shouldHandle: shouldHandle && label.length > 0,
    threadId,
    cacheKey,
    digest,
    allRows,
    indicator: indicator?.element ?? null,
  };
}

export function startFold(
  signal: AbortSignal,
  optionsOrFetcher: StartFoldOptions | WorkingStateFetcher = {},
): () => void {
  if (signal.aborted) return () => {};
  const options: StartFoldOptions =
    typeof optionsOrFetcher === "function" ? { fetchState: optionsOrFetcher } : optionsOrFetcher;
  let opts = config;
  const expanded = new Set<string>();
  // BB can remount a row or pause its shimmer without changing its ID.
  const handledBundles = new Set<string>();
  const rememberBundle = (id: string) => {
    handledBundles.delete(id);
    handledBundles.add(id);
    if (handledBundles.size > MAX_HANDLED_BUNDLES) handledBundles.delete(handledBundles.values().next().value!);
  };
  let marked = new Set<HTMLElement>();
  let hiddenThoughts = new Set<HTMLElement>();
  let hiddenIndicators = new Set<HTMLElement>();
  const observedLiveThreads = new Set<string>();
  const turnDigestState = new Map<HTMLElement, { button: HTMLElement | null; original: HTMLElement | null }>();
  let frame: number | null = null;
  let disposed = false;
  let gapsDirty = false;
  const foldedRegionLists = new Set<Element>();
  let layoutDirty = false;
  let contractReady = false;
  let contractDiagnosticLogged = false;
  const stateFetcher = options.fetchState ?? defaultStateFetcher;
  const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? 1000);
  const threadRuntimes = new Map<string, ThreadRuntime>();

  const setAttr = (el: HTMLElement, name: string, value: string): boolean => {
    if (el.getAttribute(name) === value) return false;
    el.setAttribute(name, value);
    if (name === HEAD || name === HIDDEN) gapsDirty = true;
    if (LAYOUT_ATTRIBUTES.has(name)) layoutDirty = true;
    return true;
  };
  const removeAttr = (el: HTMLElement, name: string): boolean => {
    if (!el.hasAttribute(name)) return false;
    el.removeAttribute(name);
    if (name === HEAD || name === HIDDEN) gapsDirty = true;
    if (LAYOUT_ATTRIBUTES.has(name)) layoutDirty = true;
    return true;
  };

  // Only a head row is a button; drop what we added when a row stops being one.
  const releaseA11y = (el: HTMLElement) => {
    if (el.dataset.wfOwnsA11y !== "1") return;
    removeAttr(el, "role");
    removeAttr(el, "tabindex");
    removeAttr(el, EXPANDED);
    delete el.dataset.wfOwnsA11y;
  };

  const clear = (el: HTMLElement) => {
    removeAttr(el, HEAD);
    removeAttr(el, HIDDEN);
    removeAttr(el, LABEL);
    releaseA11y(el);
  };

  const releaseTurnDigest = (row: HTMLElement) => {
    const state = turnDigestState.get(row);
    if (!state && !row.hasAttribute("data-wf-turn-digest")) return;
    removeAttr(row, "data-wf-turn-digest");
    removeAttr(row, "data-wf-turn-label");
    removeAttr(row, LABEL);
    if (state?.button) {
      removeAttr(state.button, "data-wf-turn-label");
      removeAttr(state.button, LABEL);
    }
    if (state?.original) removeAttr(state.original, "data-wf-turn-original");
    turnDigestState.delete(row);
  };

  const applyTurnDigest = (row: HTMLElement, text: string) => {
    const button = findHeaderButton(row);
    const original = button
      ? ((button.children[0] as HTMLElement | undefined) ?? null)
      : ((row.children[0] as HTMLElement | undefined) ?? null);
    const previous = turnDigestState.get(row);
    if (previous && previous.button === button && previous.original === original) {
      setAttr(row, LABEL, text);
      if (button) {
        setAttr(button, "data-wf-turn-label", text);
        setAttr(button, LABEL, text);
      } else {
        setAttr(row, "data-wf-turn-label", text);
      }
      return;
    }
    if (previous) releaseTurnDigest(row);
    setAttr(row, "data-wf-turn-digest", "1");
    setAttr(row, LABEL, text);
    if (button) {
      setAttr(button, "data-wf-turn-label", text);
      setAttr(button, LABEL, text);
      if (original) setAttr(original, "data-wf-turn-original", "");
      turnDigestState.set(row, { button, original });
    } else {
      setAttr(row, "data-wf-turn-label", text);
      if (original) setAttr(original, "data-wf-turn-original", "");
      turnDigestState.set(row, { button: null, original });
    }
  };

  function clearRuntimeTimer(runtime: ThreadRuntime) {
    if (runtime.timer !== null) {
      clearTimeout(runtime.timer);
      runtime.timer = null;
    }
  }

  function abortThreadRequest(runtime: ThreadRuntime) {
    const controller = runtime.controller;
    if (!controller) return;
    runtime.controller = null;
    controller.abort();
  }

  function dropThreadRuntime(threadId: string) {
    const runtime = threadRuntimes.get(threadId);
    if (!runtime) return;
    runtime.disposed = true;
    clearRuntimeTimer(runtime);
    abortThreadRequest(runtime);
    threadRuntimes.delete(threadId);
  }

  const MAX_SERVER_CACHE_ENTRIES = 8;

  function stateForSignature(runtime: ThreadRuntime, signature: string): ServerWorkingState | null {
    return (
      runtime.cache.get(signature) ??
      (runtime.server?.signature === signature ? runtime.server : null)
    );
  }

  function missingTurnIds(runtime: ThreadRuntime): string[] {
    return runtime.currentTurnIds.filter(
      (id) => !runtime.turnDigests.has(id) && !runtime.turnAttempts.has(id),
    );
  }

  function startThreadFetch(threadId: string, runtime: ThreadRuntime, signature: string) {
    if (disposed || runtime.disposed) return;
    if (runtime.controller) {
      if (runtime.requestedSignature === signature) return;
      abortThreadRequest(runtime);
    }
    clearRuntimeTimer(runtime);
    const controller = new AbortController();
    runtime.controller = controller;
    runtime.requestedSignature = signature;
    const turnIds = missingTurnIds(runtime);
    const currentRuntime = () =>
      !disposed && !runtime.disposed && threadRuntimes.get(threadId) === runtime;
    const stateUrl =
      `/api/v1/plugins/working-fold/http/state?threadId=${encodeURIComponent(threadId)}` +
      (turnIds.length > 0 ? `&turnIds=${encodeURIComponent(turnIds.join(","))}` : "");
    void (async () => {
      try {
        const response = await stateFetcher(stateUrl, {
          signal: controller.signal,
          credentials: "same-origin",
        });
        if (controller.signal.aborted || !currentRuntime()) return;
        if (!response || response.ok === false) throw new Error("working-fold state request failed");
        const data = await response.json();
        if (controller.signal.aborted || !currentRuntime()) return;
        const parsed = parseWorkingStateResponse(data);
        if (!parsed) throw new Error("invalid working-fold state response");
        const state: ServerWorkingState = { ...parsed, signature };
        runtime.cache.set(signature, state);
        while (runtime.cache.size > MAX_SERVER_CACHE_ENTRIES) {
          const oldest = runtime.cache.keys().next().value;
          if (oldest === undefined) break;
          runtime.cache.delete(oldest);
        }
        if (runtime.currentSignature === signature) runtime.server = state;
        for (const [id, digest] of Object.entries(parsed.turns)) {
          runtime.turnDigests.set(id, digest);
          runtime.turnAttempts.delete(id);
        }
        for (const id of turnIds) {
          if (parsed.turns[id] === undefined) runtime.turnAttempts.add(id);
        }
        runtime.lastFetchFailed = false;
      } catch {
        if (controller.signal.aborted || !currentRuntime()) return;
        runtime.lastFetchFailed = true;
      } finally {
        if (runtime.controller === controller) runtime.controller = null;
        if (!controller.signal.aborted && currentRuntime()) schedule();
      }
    })();
  }

  // Only a server that still reports a live trailing turn while the DOM has
  // no live evidence needs a timer. Normal live updates come from the DOM.
  function ensureThreadTimer(threadId: string, runtime: ThreadRuntime, delay = pollIntervalMs) {
    if (disposed || runtime.disposed || runtime.timer !== null) return;
    if (runtime.domLive || runtime.controller) return;
    const signature = runtime.currentSignature;
    if (!signature) return;
    if (!stateForSignature(runtime, signature)?.trailing.live) return;
    runtime.timer = setTimeout(() => {
      runtime.timer = null;
      if (disposed || runtime.disposed || threadRuntimes.get(threadId) !== runtime) return;
      if (runtime.domLive || runtime.controller) return;
      const current = runtime.currentSignature;
      if (!current) return;
      if (!stateForSignature(runtime, current)?.trailing.live) return;
      startThreadFetch(threadId, runtime, current);
    }, Math.max(0, delay));
  }

  function syncFetches(
    visible: Map<string, { signature: string; domLive: boolean; turnIds: string[] }>,
  ) {
    for (const threadId of Array.from(threadRuntimes.keys())) {
      if (!visible.has(threadId)) dropThreadRuntime(threadId);
    }
    for (const [threadId, info] of visible) {
      let runtime = threadRuntimes.get(threadId);
      if (!runtime) {
        runtime = {
          controller: null,
          timer: null,
          requestedSignature: null,
          currentSignature: null,
          currentTurnIds: [],
          domLive: false,
          server: null,
          cache: new Map(),
          turnDigests: new Map(),
          turnAttempts: new Set(),
          lastFetchFailed: false,
          disposed: false,
        };
        threadRuntimes.set(threadId, runtime);
      }
      const previousDomLive = runtime.domLive;
      runtime.currentSignature = info.signature;
      runtime.currentTurnIds = info.turnIds;
      runtime.domLive = info.domLive;

      const initial = runtime.requestedSignature === null && runtime.controller === null;
      const signatureChanged = runtime.requestedSignature !== info.signature;
      const liveToNotLive = previousDomLive && !info.domLive;
      const needsFetch = initial || (!info.domLive && (signatureChanged || liveToNotLive));

      if (needsFetch) {
        clearRuntimeTimer(runtime);
        if (runtime.controller) {
          if (runtime.requestedSignature === info.signature && !liveToNotLive) {
            // Coalesce an in-flight request for the same structure.
            continue;
          }
          abortThreadRequest(runtime);
        }
        startThreadFetch(threadId, runtime, info.signature);
        continue;
      }

      // Do not start or restart a fetch while the DOM is live. An in-flight
      // request may finish and is applied only when its signature matches.
      if (!info.domLive && !runtime.controller) {
        ensureThreadTimer(threadId, runtime);
      } else {
        clearRuntimeTimer(runtime);
      }
    }
  }

  const localTurnDigest = (match: RegExpExecArray): string | undefined => {
    const exact = `${match[1]!}:${match[2]!}`;
    const exactDigest = loadDigest(exact);
    if (exactDigest !== undefined) return exactDigest;
    const pending = loadDigest(`${match[1]!}:*`);
    if (pending === undefined) return undefined;
    saveDigest(exact, pending);
    forgetDigest(`${match[1]!}:*`);
    return pending;
  };

  const apply = () => {
    frame = null;
    if (!contractReady) {
      const contract = detectTimelineContract(document);
      if (!contract.supported) {
        if (contract.reason !== "absent" && !contractDiagnosticLogged) {
          contractDiagnosticLogged = true;
          if (typeof console !== "undefined" && typeof console.warn === "function") {
            console.warn(
              `working-fold: unsupported BB timeline DOM (${contract.reason}; expected ${BB_TIMELINE_CONTRACT}). Folding is disabled.`,
            );
          }
        }
        return;
      }
      contractReady = true;
    }
    // While BB's windowed list is catching up, its trailing spacer makes the
    // mounted tail incomplete. Keep an existing live fold instead of clearing
    // it and flashing every hidden row back into the timeline.
    for (const list of Array.from(document.querySelectorAll(TOP_LEVEL_LIST))) {
      if (foldedRegionLists.has(list) && listHasTrailingSpacer(list)) return;
    }
    const next = new Set<HTMLElement>();
    const nextThoughts = new Set<HTMLElement>();
    const nextHiddenIndicators = new Set<HTMLElement>();
    const nativeToggles: HTMLButtonElement[] = [];
    const regionAllRows = new Set<HTMLElement>();
    const regionTopRowsByList = new Map<Element, Set<HTMLElement>>();
    const nextTurnRows = new Set<HTMLElement>();
    const visibleThreads = new Map<string, { signature: string; domLive: boolean; turnIds: string[] }>();
    const scrollRoots = new Set<HTMLElement>();

    // The live or just-finished turn is the trailing work region at the top
    // level: rows after the last conversation/completed turn row, including
    // interactive rows and the contents of live bundles.
    for (const list of Array.from(document.querySelectorAll(TOP_LEVEL_LIST))) {
      const scrollRoot = scrollContentFor(list);
      if (scrollRoot) scrollRoots.add(scrollRoot);
      const containers = rowContainers(list);
      const topRows: HTMLElement[] = [];
      let current: HTMLElement[] = [];
      let lastRun: HTMLElement[] = [];
      const finishRun = () => {
        if (current.length > 0) lastRun = current;
        current = [];
      };
      // A spacer after the last mounted row means newer rows are unmounted.
      // The mounted tail is then not the timeline's tail, so do not treat it
      // as the live current region just because the user scrolled up.
      let trailingSpacer = false;
      for (const container of containers) {
        for (const child of Array.from(container.children)) {
          if (child.hasAttribute(ITEMS)) continue;
          if (isRow(child)) {
            trailingSpacer = false;
            topRows.push(child);
            if (isRegionActivityRow(child) || isInteractiveRow(child)) current.push(child);
            else finishRun();
          } else {
            if (child.hasAttribute(WINDOW_SPACER)) trailingSpacer = true;
            else if (child.hasAttribute(SCROLL_LANDMARK)) trailingSpacer = false;
            finishRun();
          }
        }
      }
      finishRun();

      const threadId = regionThreadId(topRows);
      const signature = topRows.map((row) => rowIdOf(row)).join("\u001f");
      const runtime = threadId ? threadRuntimes.get(threadId) : undefined;
      const serverState = runtime && signature ? stateForSignature(runtime, signature) : null;
      const visibleTurnIds: string[] = [];
      for (const row of topRows) {
        if (isTurnRow(row)) visibleTurnIds.push(rowIdOf(row));
      }

      for (const row of topRows) {
        if (!isTurnRow(row)) continue;
        const match = TURN_ROW_ID.exec(rowIdOf(row));
        let digest: string | undefined;
        if (match) {
          if (serverState) {
            digest = serverState.turns[rowIdOf(row)] ?? runtime?.turnDigests.get(rowIdOf(row));
            if (digest === undefined && runtime?.lastFetchFailed) digest = localTurnDigest(match);
          } else {
            digest = runtime?.turnDigests.get(rowIdOf(row)) ?? localTurnDigest(match);
          }
        }
        if (digest !== undefined) {
          if (match) saveDigest(`${match[1]!}:${match[2]!}`, digest);
          applyTurnDigest(row, digest);
          nextTurnRows.add(row);
        } else if (turnDigestState.has(row)) {
          releaseTurnDigest(row);
        }
      }

      const analysis = lastRun.length > 0 && !trailingSpacer ? analyzeTrailingRegion(lastRun) : null;
      const matchingServer =
        serverState && threadId && serverState.signature === signature ? serverState : null;
      let domLive = false;
      if (analysis) {
        let outcome = analyzeRegionStatus(analysis, observedLiveThreads, list, matchingServer !== null);
        domLive = outcome.live;
        if (matchingServer) {
          const trailing = matchingServer.trailing;
          const usable =
            trailing.live || trailing.digest.length > 0 || trailing.label.length > 0;
          if (outcome.live || trailing.live) {
            // The DOM working indicator proves the thread is active even when
            // the last raw row is complete (for example while child threads
            // run). Keep that live line instead of showing an interim digest.
            // Prefer the DOM label because it names the latest action; the
            // server label is a generic fallback when the DOM has no live row.
            const liveLabel = outcome.live
              ? outcome.label || trailing.label || "Working…"
              : trailing.label || outcome.label || "Working…";
            outcome = {
              ...outcome,
              live: true,
              label: liveLabel,
              digest: trailing.digest || outcome.digest,
              shouldHandle: true,
            };
          } else if (usable) {
            outcome = {
              ...outcome,
              live: false,
              label: trailing.label || trailing.digest,
              digest: trailing.digest || outcome.digest,
              shouldHandle: true,
            };
          } else {
            outcome = { ...outcome, live: false, label: "", shouldHandle: false };
          }
        }
        if (outcome.shouldHandle && analysis.head) {
          foldedRegionLists.add(list);
          regionTopRowsByList.set(list, new Set(lastRun));
          for (const row of outcome.allRows) regionAllRows.add(row);
          if (outcome.live && outcome.indicator) nextHiddenIndicators.add(outcome.indicator);
          if (outcome.live && outcome.threadId) observedLiveThreads.add(outcome.threadId);
          if (!outcome.live && outcome.cacheKey && outcome.digest.length > 0) {
            saveDigest(outcome.cacheKey, outcome.digest);
          }

          const head = analysis.head;
          const open = expanded.has(rowIdOf(head));
          for (const row of outcome.allRows) {
            if (!isRegionActivityRow(row)) continue;
            next.add(row);
            if (row === head) {
              setAttr(row, HEAD, open ? "expanded" : "collapsed");
              setAttr(row, LABEL, outcome.label);
              if (!row.hasAttribute("role") && !row.hasAttribute("tabindex") && !row.hasAttribute(EXPANDED)) {
                setAttr(row, "role", "button");
                setAttr(row, "tabindex", "0");
                row.dataset.wfOwnsA11y = "1";
              }
              if (row.dataset.wfOwnsA11y === "1" && row.getAttribute(EXPANDED) !== String(open)) {
                setAttr(row, EXPANDED, String(open));
              }
              removeAttr(row, HIDDEN);
            } else {
              removeAttr(row, HEAD);
              removeAttr(row, LABEL);
              releaseA11y(row);
              if (open) removeAttr(row, HIDDEN);
              else setAttr(row, HIDDEN, "");
            }
          }
        } else {
          foldedRegionLists.delete(list);
        }
      } else {
        foldedRegionLists.delete(list);
      }
      if (threadId && signature) {
        visibleThreads.set(threadId, { signature, domLive, turnIds: visibleTurnIds });
      }
    }

    // BB reconciles the outer windowed row's height when its inner list changes.
    for (const list of Array.from(document.querySelectorAll(`${TOP_LEVEL_LIST}, ${BUNDLE_LIST}`))) {
      const inBundle = list.getAttribute(ROW_LIST) === BB_DOM.bundleListValue;
      const owner = inBundle ? list.closest(ROW) : null;
      if (inBundle) {
        if (owner instanceof HTMLElement && regionAllRows.has(owner)) continue;
        if (!(owner instanceof HTMLElement && isLiveBundle(owner))) continue;
      }
      const containers = rowContainers(list);
      const flowWindowed = inBundle && containers.some(isFlowWindowed);
      const hideThinking = opts.hideThinking && !list.hasAttribute(WINDOWED);
      if (owner instanceof HTMLElement && (opts.keepLast === 0 || flowWindowed)) {
        const id = rowIdOf(owner);
        const button = summaryHeader(owner);
        if (!handledBundles.has(id) && button?.getAttribute(EXPANDED) === "true" &&
            countBundleActivity(containers, opts.hideThinking, flowWindowed) >= opts.minRun) {
          rememberBundle(id);
          nativeToggles.push(button);
        }
        if (!flowWindowed && hideThinking) collectRuns(containers, true, nextThoughts);
        continue;
      }
      const excluded = inBundle ? undefined : regionTopRowsByList.get(list);
      for (const run of collectRuns(containers, hideThinking, nextThoughts, excluded)) {
        if (run.length < opts.minRun || run.length <= opts.keepLast) continue;
        const folded = run.slice(0, run.length - opts.keepLast);
        const head = folded[0];
        if (!head) continue;
        const key = rowIdOf(head);
        const open = expanded.has(key);
        const n = folded.length;
        const noun = n === 1 ? "step" : "steps";
        const label = `${n}${opts.keepLast > 0 ? " earlier" : ""} ${noun}`;

        setAttr(head, HEAD, open ? "expanded" : "collapsed");
        setAttr(head, LABEL, open ? `Hide ${label}` : label);
        if (!head.hasAttribute("role") && !head.hasAttribute("tabindex") && !head.hasAttribute(EXPANDED)) {
          setAttr(head, "role", "button");
          setAttr(head, "tabindex", "0");
          head.dataset.wfOwnsA11y = "1";
        }
        if (head.dataset.wfOwnsA11y === "1" && head.getAttribute(EXPANDED) !== String(open)) {
          setAttr(head, EXPANDED, String(open));
        }
        removeAttr(head, HIDDEN);
        next.add(head);

        for (const row of folded.slice(1)) {
          if (open) removeAttr(row, HIDDEN);
          else setAttr(row, HIDDEN, "");
          removeAttr(row, HEAD);
          removeAttr(row, LABEL);
          releaseA11y(row);
          next.add(row);
        }
      }
    }
    for (const row of Array.from(turnDigestState.keys())) {
      if (!nextTurnRows.has(row)) releaseTurnDigest(row);
    }
    for (const el of marked) if (!next.has(el)) clear(el);
    marked = next;
    for (const el of hiddenThoughts) if (!nextThoughts.has(el)) removeAttr(el, THINKING_HIDDEN);
    for (const el of nextThoughts) if (!el.hasAttribute(THINKING_HIDDEN)) setAttr(el, THINKING_HIDDEN, "");
    hiddenThoughts = nextThoughts;
    for (const el of hiddenIndicators) if (!nextHiddenIndicators.has(el)) removeAttr(el, "data-wf-working-hidden");
    for (const el of nextHiddenIndicators) if (!el.hasAttribute("data-wf-working-hidden")) setAttr(el, "data-wf-working-hidden", "");
    hiddenIndicators = nextHiddenIndicators;
    let detachedLayout = false;
    for (const el of shifted) {
      if (!el.isConnected) {
        detachedLayout = true;
        break;
      }
    }
    if (!detachedLayout) {
      for (const el of containers) {
        if (!el.isConnected) {
          detachedLayout = true;
          break;
        }
      }
    }
    if (gapsDirty || detachedLayout) {
      gapsDirty = false;
      compensateVirtualGaps();
    }
    for (const button of nativeToggles) {
      if (button.isConnected && button.getAttribute(EXPANDED) === "true") button.click();
    }
    if (layoutDirty) {
      layoutDirty = false;
      for (const root of scrollRoots) toggleLayoutSyncClass(root);
    }
    syncFetches(visibleThreads);
  };

  // bb virtualizes long timelines: rows are position:absolute at measured
  // offsets with a fixed gap after each. Hidden rows shrink to ~0px, but each
  // still contributes its gap, so shift the rows below a fold up by the
  // leftover space and shrink the container to match.
  const shifted = new Set<HTMLElement>();
  const containers = new Set<HTMLElement>();
  const setIfChanged = (el: HTMLElement, prop: "translate" | "marginBottom", value: string) => {
    if (el.style[prop] !== value) el.style[prop] = value;
  };
  const compensateVirtualGaps = () => {
    const nextShifted = new Set<HTMLElement>();
    const nextContainers = new Set<HTMLElement>();
    for (const items of document.querySelectorAll<HTMLElement>(`[${ITEMS}]`)) {
      const rows = [...items.children].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && el.style.position === "absolute",
      );
      if (rows.length === 0 || isFlowWindowed(items)) continue;
      rows.sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top));
      const visible = rows.filter((r) => !r.hasAttribute(HIDDEN));
      let gap = 8;
      for (let i = 1; i < visible.length; i++) {
        const prev = visible[i - 1]!;
        const cur = visible[i]!;
        const d = parseFloat(cur.style.top) - parseFloat(prev.style.top) - prev.getBoundingClientRect().height;
        if (d >= 0 && d < 64) {
          gap = d;
          break;
        }
      }
      let shift = 0;
      for (let i = 0; i < visible.length; i++) {
        const row = visible[i]!;
        const prev = visible[i - 1];
        if (prev?.hasAttribute(HEAD)) {
          const expected = parseFloat(prev.style.top) + prev.getBoundingClientRect().height + gap;
          shift += Math.max(0, parseFloat(row.style.top) - expected);
        }
        if (shift > 0) {
          setIfChanged(row, "translate", `0 ${-shift}px`);
          nextShifted.add(row);
        }
      }
      if (shift > 0) {
        setIfChanged(items, "marginBottom", `${-shift}px`);
        nextContainers.add(items);
      }
    }
    for (const el of shifted) {
      if (!nextShifted.has(el) && el.style.translate) el.style.translate = "";
    }
    for (const el of containers) {
      if (!nextContainers.has(el) && el.style.marginBottom) el.style.marginBottom = "";
    }
    shifted.clear();
    for (const el of nextShifted) shifted.add(el);
    containers.clear();
    for (const el of nextContainers) containers.add(el);
  };

  const schedule = () => {
    if (!disposed && frame === null) frame = requestAnimationFrame(apply);
  };
  const updateConfig = (next: FoldOptions) => {
    if (opts.keepLast !== 0 && next.keepLast === 0) handledBundles.clear();
    opts = next;
    schedule();
  };

  const toggleFrom = (event: Event): boolean => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute(HEAD)) return false;
    const key = rowIdOf(target);
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    const owner = target.closest(BUNDLE_LIST)?.closest(ROW);
    if (owner instanceof HTMLElement && isLiveBundle(owner)) rememberBundle(rowIdOf(owner));
    event.preventDefault();
    event.stopPropagation();
    if (frame !== null) cancelAnimationFrame(frame);
    apply();
    return true;
  };

  // Only clicks on the head row itself (its ::before label, or anywhere while
  // collapsed since its children are hidden) toggle; clicks inside an expanded
  // head's own content keep bb's behavior.
  const onClick = (event: MouseEvent) => {
    if (toggleFrom(event)) return;
    // Record header clicks even when the live shimmer is paused.
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    const owner = button?.closest(ROW);
    if (owner instanceof HTMLElement && WORK_SUMMARY.test(rowIdOf(owner)) &&
        button === summaryHeader(owner)) {
      rememberBundle(rowIdOf(owner));
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") toggleFrom(event);
  };

  const observer = new MutationObserver((records) => {
    if (disposed) return;
    let relevant = false;
    for (const record of Array.isArray(records) ? records : []) {
      if (isTimelineRelevantMutation(record, document)) {
        relevant = true;
        if (isTimelineLayoutMutation(record)) gapsDirty = true;
      }
    }
    if (relevant) schedule();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [...BB_MUTATION_ATTRIBUTE_FILTER],
  });
  document.addEventListener("click", onClick, { capture: true, signal });
  document.addEventListener("keydown", onKeyDown, { capture: true, signal });
  configListeners.add(updateConfig);
  schedule();

  function dispose() {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    configListeners.delete(updateConfig);
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    document.removeEventListener("click", onClick, { capture: true });
    document.removeEventListener("keydown", onKeyDown, { capture: true });
    for (const el of marked) clear(el);
    marked.clear();
    for (const row of Array.from(turnDigestState.keys())) releaseTurnDigest(row);
    for (const el of hiddenThoughts) el.removeAttribute(THINKING_HIDDEN);
    hiddenThoughts.clear();
    for (const el of hiddenIndicators) el.removeAttribute("data-wf-working-hidden");
    hiddenIndicators.clear();
    for (const root of Array.from(document.querySelectorAll(`[${BB_DOM.scrollContentAttribute}]`))) {
      if (root instanceof HTMLElement) {
        const tokens = (root.getAttribute("class") ?? "").split(/\s+/u).filter(Boolean);
        const index = tokens.indexOf(BB_DOM.layoutSyncClass);
        if (index >= 0) {
          tokens.splice(index, 1);
          root.setAttribute("class", tokens.join(" "));
        }
      }
    }
    observedLiveThreads.clear();
    expanded.clear();
    handledBundles.clear();
    foldedRegionLists.clear();
    for (const el of shifted) el.style.translate = "";
    for (const el of containers) el.style.marginBottom = "";
    shifted.clear();
    containers.clear();
    for (const threadId of Array.from(threadRuntimes.keys())) dropThreadRuntime(threadId);
    threadRuntimes.clear();
  }
  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
