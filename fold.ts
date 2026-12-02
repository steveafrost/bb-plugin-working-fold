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

const TOP_LEVEL_LIST = '[data-timeline-row-list="top-level"]';
const BUNDLE_LIST = '[data-timeline-row-list="bundle"]';
const ROW_ID = "data-timeline-row-id";
const ROW = `[${ROW_ID}]`;
const ITEMS = "data-timeline-items";
const WINDOWED = "data-timeline-virtual-spacer";
const WINDOW_SPACER = "data-timeline-window-spacer";
const WORK_SUMMARY = /^[^:]+:[^:]+:work-summary:/;
const SINGLE_ACTIVITY =
  /^[^:]+:(?:tool|command|file-read|search|file-change|web-search|web-fetch|extension|plan-steps|image-view|op:reasoning):/;

const HEAD = "data-wf-head";
const HIDDEN = "data-wf-hidden";
const LABEL = "data-wf-label";

export interface FoldOptions {
  /** Fold only runs at least this long (rows). */
  minRun: number;
  /** Rows at the end of each run that stay visible. */
  keepLast: number;
}

const DEFAULTS: FoldOptions = { minRun: 3, keepLast: 1 };

// BB 0.51 uses the same work-summary ID and bundle list for both kinds.
// Its own header button distinguishes a closed step (summary tone) from the
// latest live bundle (shimmer). Inspect only this row's header, not its body.
function summaryHeader(row: HTMLElement): Element | null {
  const header = row.children[0]?.children[0];
  if (!header?.classList.contains("group/timeline-row")) return null;
  const button = header.children[0];
  return button?.tagName === "BUTTON" && button.hasAttribute("aria-expanded") ? button : null;
}

function isLiveBundle(row: HTMLElement): boolean {
  return WORK_SUMMARY.test(row.dataset.timelineRowId ?? "") &&
    !!summaryHeader(row)?.querySelector(".animate-shine");
}

function isActivityRow(row: HTMLElement): boolean {
  const id = row.dataset.timelineRowId ?? "";
  if (!WORK_SUMMARY.test(id)) return SINGLE_ACTIVITY.test(id);
  return !summaryHeader(row)?.classList.contains("text-subtle-foreground") && !isLiveBundle(row);
}

function isRow(el: Element): el is HTMLElement {
  return el instanceof HTMLElement && el.hasAttribute(ROW_ID);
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

function collectRuns(list: Element): HTMLElement[][] {
  const runs: HTMLElement[][] = [];
  const containers = [list, ...[...list.children].filter((el) => el.hasAttribute(ITEMS))];
  for (const container of containers) {
    if (isFlowWindowed(container)) continue;
    let current: HTMLElement[] = [];
    for (const child of container.children) {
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

export function startFold(signal: AbortSignal, options: Partial<FoldOptions> = {}): () => void {
  const opts = { ...DEFAULTS, ...options };
  const expanded = new Set<string>();
  let marked = new Set<HTMLElement>();
  let frame: number | null = null;

  // Only a head row is a button; drop what we added when a row stops being one.
  const releaseA11y = (el: HTMLElement) => {
    if (el.dataset.wfOwnsA11y !== "1") return;
    el.removeAttribute("role");
    el.removeAttribute("tabindex");
    el.removeAttribute("aria-expanded");
    delete el.dataset.wfOwnsA11y;
  };

  const clear = (el: HTMLElement) => {
    el.removeAttribute(HEAD);
    el.removeAttribute(HIDDEN);
    el.removeAttribute(LABEL);
    releaseA11y(el);
  };

  const apply = () => {
    frame = null;
    const next = new Set<HTMLElement>();
    const lists = [...document.querySelectorAll(TOP_LEVEL_LIST)];
    for (const list of document.querySelectorAll(BUNDLE_LIST)) {
      const owner = list.closest(ROW);
      // BB observes and reconciles the outer windowed row's height. Only the
      // inner rows change; the outer row and its spacer stay under BB control.
      if (owner instanceof HTMLElement && isLiveBundle(owner)) lists.push(list);
    }
    for (const list of lists) {
      for (const run of collectRuns(list)) {
        if (run.length < opts.minRun) continue;
        const folded = run.slice(0, run.length - opts.keepLast);
        const head = folded[0];
        if (!head) continue;
        const key = head.dataset.timelineRowId ?? "";
        const open = expanded.has(key);
        const n = folded.length;
        const noun = n === 1 ? "step" : "steps";

        head.setAttribute(HEAD, open ? "expanded" : "collapsed");
        head.setAttribute(LABEL, open ? `Hide ${n} earlier ${noun}` : `${n} earlier ${noun}`);
        if (!head.hasAttribute("role")) {
          head.setAttribute("role", "button");
          head.setAttribute("tabindex", "0");
          head.dataset.wfOwnsA11y = "1";
        }
        if (head.dataset.wfOwnsA11y === "1") head.setAttribute("aria-expanded", String(open));
        head.removeAttribute(HIDDEN);
        next.add(head);

        for (const row of folded.slice(1)) {
          if (open) row.removeAttribute(HIDDEN);
          else row.setAttribute(HIDDEN, "");
          row.removeAttribute(HEAD);
          row.removeAttribute(LABEL);
          releaseA11y(row);
          next.add(row);
        }
      }
    }
    for (const el of marked) if (!next.has(el)) clear(el);
    marked = next;
    compensateVirtualGaps();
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
    for (const items of document.querySelectorAll<HTMLElement>("[data-timeline-items]")) {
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
    for (const el of shifted) if (!nextShifted.has(el)) el.style.translate = "";
    for (const el of containers) if (!nextContainers.has(el)) el.style.marginBottom = "";
    shifted.clear();
    for (const el of nextShifted) shifted.add(el);
    containers.clear();
    for (const el of nextContainers) containers.add(el);
  };

  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(apply);
  };

  const toggleFrom = (event: Event): boolean => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute(HEAD)) return false;
    const key = target.dataset.timelineRowId ?? "";
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    event.preventDefault();
    event.stopPropagation();
    apply();
    return true;
  };

  // Only clicks on the head row itself (its ::before label, or anywhere while
  // collapsed since its children are hidden) toggle; clicks inside an expanded
  // head's own content keep bb's behavior.
  const onClick = (event: MouseEvent) => {
    toggleFrom(event);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") toggleFrom(event);
  };

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [ROW_ID, WINDOWED, "style", "class"],
  });
  document.addEventListener("click", onClick, { capture: true, signal });
  document.addEventListener("keydown", onKeyDown, { capture: true, signal });
  schedule();

  return () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
    document.removeEventListener("click", onClick, { capture: true });
    document.removeEventListener("keydown", onKeyDown, { capture: true });
    for (const el of marked) clear(el);
    marked.clear();
    for (const el of shifted) el.style.translate = "";
    for (const el of containers) el.style.marginBottom = "";
  };
}
