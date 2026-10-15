// Folds runs of consecutive tool-activity rows in the bb timeline into one
// expandable row, keeping the newest row of each run visible.
//
// bb renders each top-level timeline row with `data-timeline-row-id`. While a
// turn is running, its tool groups have ids like
//   <thread>:<turn>:work-summary:<first child id>
// and ungrouped single activities look like `<thread>:tool:<item>`,
// `<thread>:command:<item>`, etc. Messages, user prompts, errors and finished
// turns use other id shapes and break a run.

const ROW_LIST = '[data-timeline-row-list="top-level"]';
const TOP_LEVEL_ROWS =
  ":scope > [data-timeline-row-id], :scope > [data-timeline-items] > [data-timeline-row-id]";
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

function isActivityRow(row: HTMLElement): boolean {
  const id = row.dataset.timelineRowId ?? "";
  return WORK_SUMMARY.test(id) || SINGLE_ACTIVITY.test(id);
}

function collectRuns(list: Element): HTMLElement[][] {
  const runs: HTMLElement[][] = [];
  let current: HTMLElement[] = [];
  for (const row of list.querySelectorAll<HTMLElement>(TOP_LEVEL_ROWS)) {
    if (isActivityRow(row)) {
      current.push(row);
      continue;
    }
    if (current.length > 0) runs.push(current);
    current = [];
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

export function startFold(signal: AbortSignal, options: Partial<FoldOptions> = {}): () => void {
  const opts = { ...DEFAULTS, ...options };
  const expanded = new Set<string>();
  let marked = new Set<HTMLElement>();
  let frame: number | null = null;

  const clear = (el: HTMLElement) => {
    el.removeAttribute(HEAD);
    el.removeAttribute(HIDDEN);
    el.removeAttribute(LABEL);
    if (el.dataset.wfOwnsA11y === "1") {
      el.removeAttribute("role");
      el.removeAttribute("tabindex");
      el.removeAttribute("aria-expanded");
      delete el.dataset.wfOwnsA11y;
    }
  };

  const apply = () => {
    frame = null;
    const next = new Set<HTMLElement>();
    for (const list of document.querySelectorAll(ROW_LIST)) {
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
          next.add(row);
        }
      }
    }
    for (const el of marked) if (!next.has(el)) clear(el);
    marked = next;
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
    attributeFilter: ["data-timeline-row-id"],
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
  };
}
