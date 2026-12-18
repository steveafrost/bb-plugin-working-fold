// Adapter for BB's internal timeline DOM contract. Everything that knows the
// shape of BB's timeline markup lives here, so a BB upgrade needs one place
// to review. Unsupported markup is left untouched.

export const BB_TIMELINE_CONTRACT = "bb-timeline-0.51-0.52-v1";

export const BB_DOM = {
  topLevelListSelector: '[data-timeline-row-list="top-level"]',
  bundleListSelector: '[data-timeline-row-list="bundle"]',
  topLevelListValue: "top-level",
  bundleListValue: "bundle",
  rowListSelector: "[data-timeline-row-list]",
  rowSelector: "[data-timeline-row-id]",
  itemsSelector: "[data-timeline-items]",
  windowedSelector: "[data-timeline-virtual-spacer]",
  windowSpacerSelector: "[data-timeline-window-spacer]",
  scrollLandmarkSelector: "[data-scroll-landmark-id]",
  shineSelector: '[data-motion="shine"], .bb-motion-shine, .animate-shine',
  rowListAttribute: "data-timeline-row-list",
  rowIdAttribute: "data-timeline-row-id",
  itemsAttribute: "data-timeline-items",
  windowedAttribute: "data-timeline-virtual-spacer",
  windowSpacerAttribute: "data-timeline-window-spacer",
  scrollLandmarkAttribute: "data-scroll-landmark-id",
  shineDataMotion: "shine",
  shineDataMotionAttribute: "data-motion",
  shineClasses: ["bb-motion-shine", "animate-shine"],
  headerRowClass: "group/timeline-row",
  subtleTextClass: "text-subtle-foreground",
  liveButtonClass: "text-foreground",
  expandedAttribute: "aria-expanded",
  scrollContentAttribute: "data-scroll-attached",
  layoutSyncClass: "working-fold-layout-sync",
} as const;

export const BB_MUTATION_ATTRIBUTE_FILTER = [
  "data-timeline-row-id",
  "data-timeline-virtual-spacer",
  "data-timeline-window-spacer",
  "style",
  "class",
  "data-motion",
  "aria-expanded",
] as const;

export const BB_ROW_ID = {
  workSummary: /^[^:]+:[^:]+:work-summary:/,
  singleActivity:
    /^[^:]+:(?:(?:tool|command|file-read|search|file-change|web-search|web-fetch|extension|plan-steps|image-view):|file-edit:.+:file-change:\d+$)/,
  reasoning: /^([^:]+):op:reasoning:(.*)$/,
  interactive: /^([^:]+):(question|approval|form|workflow):(.*)$/,
  turn: /^([^:]+):([^:]+):(?:completed-)?turn(?::\d+)?$/,
  summary: /^([^:]+):([^:]+):work-summary:(.*)$/,
  fileEditActivity: /^[^:]+:file-edit:.+:file-change:\d+$/,
  workActivityKind:
    /^[^:]+:(?:tool|command|file-read|search|file-change|web-search|web-fetch|extension|plan-steps|image-view|image-generation|delegation):/,
  minimumShape: /^[^:]+:/,
} as const;

export function rowIdOf(row: Element): string {
  return row.getAttribute(BB_DOM.rowIdAttribute) ?? "";
}

export function isRowElement(el: Element): boolean {
  return el.hasAttribute(BB_DOM.rowIdAttribute);
}

export function isWorkSummaryRow(row: Element): boolean {
  return BB_ROW_ID.workSummary.test(rowIdOf(row));
}

export function isReasoningRow(row: Element): boolean {
  return BB_ROW_ID.reasoning.test(rowIdOf(row));
}

export function isInteractiveRow(row: Element): boolean {
  return BB_ROW_ID.interactive.test(rowIdOf(row));
}

export function isTurnRow(row: Element): boolean {
  return BB_ROW_ID.turn.test(rowIdOf(row));
}

export function isRegionActivityRow(row: Element): boolean {
  const id = rowIdOf(row);
  if (
    BB_ROW_ID.workSummary.test(id) ||
    BB_ROW_ID.reasoning.test(id) ||
    BB_ROW_ID.workActivityKind.test(id)
  ) {
    return true;
  }
  return BB_ROW_ID.fileEditActivity.test(id);
}

export function isShineMarker(el: Element): boolean {
  if (el.getAttribute(BB_DOM.shineDataMotionAttribute) === BB_DOM.shineDataMotion) return true;
  return BB_DOM.shineClasses.some((name) => el.classList.contains(name));
}

export function containsShine(el: Element, root: Element): boolean {
  for (const child of Array.from(el.children)) {
    if (child.hasAttribute(BB_DOM.rowIdAttribute) && child !== root) continue;
    if (child.hasAttribute(BB_DOM.itemsAttribute)) continue;
    if (isShineMarker(child)) return true;
    if (containsShine(child, root)) return true;
  }
  return false;
}

export function rowHasShine(row: Element): boolean {
  if (isWorkSummaryRow(row)) return isLiveBundle(row);
  return containsShine(row, row);
}

export function summaryHeader(row: Element): HTMLButtonElement | null {
  const header = row.children[0]?.children[0];
  if (!header?.classList.contains(BB_DOM.headerRowClass)) return null;
  const button = header.children[0];
  return button instanceof HTMLButtonElement &&
    button.hasAttribute(BB_DOM.expandedAttribute)
    ? button
    : null;
}

export function isLiveBundle(row: Element): boolean {
  if (!isWorkSummaryRow(row)) return false;
  const button = summaryHeader(row);
  if (!button || button.classList.contains(BB_DOM.subtleTextClass)) return false;
  // BB 0.52 marks the live title even when CSS suppresses motion. BB 0.51
  // uses animate-shine. Ignore markers owned by nested controls or rows.
  const shine = button.querySelector(BB_DOM.shineSelector);
  return shine?.closest("button") === button && shine.closest(BB_DOM.rowSelector) === row;
}

export function isThinkingRow(row: Element): boolean {
  const id = rowIdOf(row);
  return !BB_ROW_ID.workSummary.test(id) && BB_ROW_ID.reasoning.test(id);
}

export function parseRowId(id: string): { thread: string; kind: string; rest: string } | null {
  const match = /^([^:]+):([^:]+):(.*)$/.exec(id);
  if (!match) return null;
  return { thread: match[1]!, kind: match[2]!, rest: match[3]! };
}

export function isActivityRow(row: Element): boolean {
  const id = rowIdOf(row);
  if (!BB_ROW_ID.workSummary.test(id)) {
    return BB_ROW_ID.singleActivity.test(id) || isThinkingRow(row);
  }
  return (
    !summaryHeader(row)?.classList.contains(BB_DOM.subtleTextClass) &&
    !isLiveBundle(row)
  );
}

export type TimelineContractStatus =
  | { supported: true; reason: "supported" }
  | { supported: false; reason: "absent" | "unrecognized" };

export function detectTimelineContract(root: ParentNode): TimelineContractStatus {
  const lists = root.querySelectorAll(BB_DOM.topLevelListSelector);
  const rows = root.querySelectorAll(BB_DOM.rowSelector);
  for (const row of Array.from(rows)) {
    if (!BB_ROW_ID.minimumShape.test(rowIdOf(row))) {
      return { supported: false, reason: "unrecognized" };
    }
  }
  const timelineShaped = root.querySelectorAll(
    `${BB_DOM.rowListSelector}, ${BB_DOM.rowSelector}, ${BB_DOM.itemsSelector}, ` +
      `${BB_DOM.windowedSelector}, ${BB_DOM.windowSpacerSelector}, ${BB_DOM.scrollLandmarkSelector}`,
  );
  if (lists.length === 0) {
    return {
      supported: false,
      reason: timelineShaped.length > 0 ? "unrecognized" : "absent",
    };
  }
  for (const list of Array.from(lists)) {
    if (!hasRecognizedListChildren(list)) {
      return { supported: false, reason: "unrecognized" };
    }
  }
  return { supported: true, reason: "supported" };
}

function hasRecognizedListChildren(list: Element): boolean {
  for (const child of Array.from(list.children)) {
    if (child.hasAttribute(BB_DOM.itemsAttribute)) {
      for (const item of Array.from(child.children)) {
        if (isRowElement(item)) continue;
        if (
          item.hasAttribute(BB_DOM.windowSpacerAttribute) ||
          item.hasAttribute(BB_DOM.scrollLandmarkAttribute)
        ) {
          continue;
        }
        return false;
      }
      continue;
    }
    if (isRowElement(child)) continue;
    if (
      child.hasAttribute(BB_DOM.windowSpacerAttribute) ||
      child.hasAttribute(BB_DOM.scrollLandmarkAttribute)
    ) {
      continue;
    }
    return false;
  }
  return true;
}

function isElementLike(value: unknown): value is Element {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as Element).hasAttribute === "function" &&
    typeof (value as Element).querySelectorAll === "function"
  );
}

function isContractElement(el: Element): boolean {
  return (
    el.hasAttribute(BB_DOM.rowListAttribute) ||
    el.hasAttribute(BB_DOM.rowIdAttribute) ||
    el.hasAttribute(BB_DOM.itemsAttribute) ||
    el.hasAttribute(BB_DOM.windowedAttribute) ||
    el.hasAttribute(BB_DOM.windowSpacerAttribute) ||
    el.hasAttribute(BB_DOM.scrollLandmarkAttribute) ||
    isShineMarker(el)
  );
}

function containsContractElement(node: unknown): boolean {
  if (!isElementLike(node)) return false;
  if (isContractElement(node)) return true;
  for (const child of Array.from(node.children)) {
    if (containsContractElement(child)) return true;
  }
  return false;
}

function isLayoutContractElement(el: Element): boolean {
  return (
    el.hasAttribute(BB_DOM.rowListAttribute) ||
    el.hasAttribute(BB_DOM.rowIdAttribute) ||
    el.hasAttribute(BB_DOM.itemsAttribute) ||
    el.hasAttribute(BB_DOM.windowedAttribute) ||
    el.hasAttribute(BB_DOM.windowSpacerAttribute) ||
    el.hasAttribute(BB_DOM.scrollLandmarkAttribute)
  );
}

function containsLayoutContractElement(node: unknown): boolean {
  if (!isElementLike(node)) return false;
  if (isLayoutContractElement(node)) return true;
  for (const child of Array.from(node.children)) {
    if (containsLayoutContractElement(child)) return true;
  }
  return false;
}

function insideTimelineRow(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (current.hasAttribute(BB_DOM.rowIdAttribute)) return true;
    current = current.parentElement;
  }
  return false;
}

function hasShineDescendant(el: Element): boolean {
  for (const child of Array.from(el.children ?? [])) {
    if (child.hasAttribute(BB_DOM.rowIdAttribute) || child.hasAttribute(BB_DOM.itemsAttribute)) {
      continue;
    }
    if (isShineMarker(child) || hasShineDescendant(child)) return true;
  }
  return false;
}

function elementOfNode(value: unknown): Element | null {
  if (isElementLike(value)) return value;
  if (value && typeof value === "object") {
    const parent = (value as { parentElement?: unknown }).parentElement;
    if (isElementLike(parent)) return parent;
  }
  return null;
}

function rowForElement(el: Element): Element | null {
  let current: Element | null = el;
  while (current) {
    if (current.hasAttribute(BB_DOM.rowIdAttribute)) return current;
    current = current.parentElement;
  }
  return null;
}

function hasShineAncestor(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (isShineMarker(current)) return true;
    current = current.parentElement;
  }
  return false;
}

// A live activity row's own title/status can change while its marker stays
// on. Text changes in completed rows and streaming assistant prose do not
// affect the live label.
function isLiveTextMutationTarget(el: Element, root: ParentNode): boolean {
  const row = rowForElement(el);
  if (row) {
    if (!isRegionActivityRow(row) && !isInteractiveRow(row)) return false;
    return rowHasShine(row);
  }
  if (hasShineAncestor(el)) return true;
  return isIndicatorSite(el, root);
}

function containsElement(ancestor: Element, el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (current === ancestor) return true;
    current = current.parentElement;
  }
  return false;
}

// BB 0.51 wraps a top-level list in two containers beside its Working...
// indicator; BB 0.52 adds one more wrapper (relative -> contents -> column).
// Climb up to three wrapper levels, staying inside the timeline column.
export function timelineScopeForList(list: Element, root: ParentNode = document): Element | null {
  const parent = list.parentElement;
  if (!parent) return null;
  if ((root as Node) === parent) return parent;
  let scope: Element = parent;
  for (let i = 0; i < 2; i++) {
    const next: Element | null = scope.parentElement;
    if (!next || (root as Node) === next) break;
    if (
      typeof document !== "undefined" &&
      (next === document.body || next === document.documentElement)
    ) {
      break;
    }
    scope = next;
  }
  return scope;
}

function isIndicatorSite(el: Element, root: ParentNode): boolean {
  if (insideTimelineRow(el)) return false;
  let lists: Element[];
  try {
    lists = Array.from(root.querySelectorAll(BB_DOM.topLevelListSelector));
  } catch {
    return false;
  }
  for (const list of lists) {
    const scope = timelineScopeForList(list, root);
    if (!scope) continue;
    if (
      scope === (root as Node) ||
      (typeof document !== "undefined" && scope === document.body)
    ) {
      continue;
    }
    if (!containsElement(scope, el)) continue;
    let branch: Element = el;
    while (branch.parentElement && branch.parentElement !== scope) {
      branch = branch.parentElement;
    }
    if (branch.parentElement !== scope) continue;
    if (
      branch.hasAttribute(BB_DOM.rowListAttribute) ||
      branch.querySelectorAll(BB_DOM.topLevelListSelector).length > 0
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function isWorkingIndicatorMutation(
  el: Element,
  record: TimelineMutationRecordLike,
  root: ParentNode,
): boolean {
  if (insideTimelineRow(el)) return false;
  if (isShineMarker(el)) return true;
  const oldValue = typeof record.oldValue === "string" ? record.oldValue : "";
  if (
    record.attributeName === BB_DOM.shineDataMotionAttribute &&
    oldValue === BB_DOM.shineDataMotion
  ) {
    return true;
  }
  if (
    record.attributeName === "class" &&
    oldValue
      .split(/\s+/)
      .some((token) => (BB_DOM.shineClasses as readonly string[]).includes(token))
  ) {
    return true;
  }
  return isIndicatorSite(el, root);
}

export interface TimelineMutationRecordLike {
  type?: string;
  target?: unknown;
  addedNodes?: ArrayLike<unknown>;
  removedNodes?: ArrayLike<unknown>;
  attributeName?: string | null;
  oldValue?: string | null;
}

function childNodesOf(list: ArrayLike<unknown> | undefined): unknown[] {
  return list ? Array.from(list) : [];
}

export function isTimelineRelevantMutation(
  record: TimelineMutationRecordLike,
  root: ParentNode = document,
): boolean {
  if (!record) return false;
  if (record.type === "characterData") {
    const target = elementOfNode(record.target);
    return target !== null && isLiveTextMutationTarget(target, root);
  }
  if (record.type === "childList") {
    for (const node of [
      ...childNodesOf(record.addedNodes),
      ...childNodesOf(record.removedNodes),
    ]) {
      if (containsContractElement(node)) return true;
      const element = elementOfNode(node);
      if (element && isLiveTextMutationTarget(element, root)) return true;
    }
    const target = elementOfNode(record.target);
    if (target && isLiveTextMutationTarget(target, root)) return true;
    return false;
  }
  if (record.type === "attributes") {
    const target = record.target;
    if (!isElementLike(target)) return false;
    const name = record.attributeName ?? "";
    if (
      name === BB_DOM.rowListAttribute ||
      name === BB_DOM.rowIdAttribute ||
      name === BB_DOM.itemsAttribute ||
      name === BB_DOM.windowedAttribute ||
      name === BB_DOM.windowSpacerAttribute ||
      name === BB_DOM.scrollLandmarkAttribute
    ) {
      return true;
    }
    if (name === "style") {
      return (
        target.hasAttribute(BB_DOM.itemsAttribute) ||
        target.hasAttribute(BB_DOM.windowSpacerAttribute) ||
        target.hasAttribute(BB_DOM.rowListAttribute) ||
        target.hasAttribute(BB_DOM.windowedAttribute)
      );
    }
    if (
      name === "class" ||
      name === BB_DOM.shineDataMotionAttribute ||
      name === BB_DOM.expandedAttribute
    ) {
      if (insideTimelineRow(target)) return true;
      return isWorkingIndicatorMutation(target, record, root);
    }
  }
  return false;
}

export function isTimelineLayoutMutation(
  record: TimelineMutationRecordLike,
): boolean {
  if (!record) return false;
  if (record.type === "childList") {
    for (const node of [
      ...childNodesOf(record.addedNodes),
      ...childNodesOf(record.removedNodes),
    ]) {
      if (containsLayoutContractElement(node)) return true;
    }
    return false;
  }
  if (record.type === "attributes") {
    const target = record.target;
    if (!isElementLike(target)) return false;
    const name = record.attributeName ?? "";
    if (
      name === BB_DOM.rowListAttribute ||
      name === BB_DOM.rowIdAttribute ||
      name === BB_DOM.itemsAttribute ||
      name === BB_DOM.windowedAttribute ||
      name === BB_DOM.windowSpacerAttribute ||
      name === BB_DOM.scrollLandmarkAttribute
    ) {
      return true;
    }
    if (name === "style") {
      return (
        target.hasAttribute(BB_DOM.itemsAttribute) ||
        target.hasAttribute(BB_DOM.windowSpacerAttribute) ||
        target.hasAttribute(BB_DOM.rowListAttribute) ||
        target.hasAttribute(BB_DOM.windowedAttribute)
      );
    }
  }
  return false;
}
