// Pure computation for Working Fold's current-turn line and completed-turn
// digests. It imports no BB runtime, so it can run in the server route and in
// tests with plain timeline rows.

export interface WorkingStateTrailing {
  rowIds: string[];
  live: boolean;
  label: string;
  digest: string;
}

export interface WorkingStateResponse {
  turns: Record<string, string>;
  trailing: WorkingStateTrailing;
}

type UnknownRecord = Record<string, unknown>;

interface DigestCounts {
  files: Set<string>;
  lists: number;
  searches: number;
  explorationOrder: ("files" | "searches" | "lists")[];
  commands: number;
  tools: number;
  created: Set<string>;
  deleted: Set<string>;
  edited: Set<string>;
  renamed: Set<string>;
  webSearches: number;
  webFetches: number;
  delegations: number;
  planUpdates: number;
  extensions: number;
  imageGenerations: number;
  imageViews: number;
  reasoned: boolean;
}

function recordOf(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function stringOf(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function rowField(row: UnknownRecord, key: string): unknown {
  return row[key];
}

function isReasoningRow(row: UnknownRecord): boolean {
  return (
    rowField(row, "kind") === "system" &&
    rowField(row, "systemKind") === "operation" &&
    rowField(row, "operationKind") === "reasoning"
  );
}

function isInteractiveWorkRow(row: UnknownRecord): boolean {
  if (rowField(row, "kind") !== "work") return false;
  const workKind = rowField(row, "workKind");
  return (
    workKind === "question" ||
    workKind === "approval" ||
    workKind === "form" ||
    workKind === "workflow"
  );
}

function isAskUserToolName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return /(?:^|[:_\s-])ask[\s_-]?user(?:[\s_-]?question)?$/iu.test(value.trim());
}

function isPendingInteractiveRow(row: UnknownRecord): boolean {
  if (isInteractiveWorkRow(row)) {
    if (rowField(row, "status") !== "pending") return false;
    const lifecycle = rowField(row, "lifecycle");
    if (typeof lifecycle !== "string") return true;
    return (
      lifecycle === "pending" ||
      lifecycle === "resolving" ||
      lifecycle === "waiting" ||
      lifecycle === "active"
    );
  }
  if (rowField(row, "kind") === "work" && rowField(row, "workKind") === "tool") {
    return (
      rowField(row, "status") === "pending" &&
      isAskUserToolName(rowField(row, "toolName"))
    );
  }
  return false;
}

function isPendingWorkRow(row: UnknownRecord): boolean {
  if (rowField(row, "kind") !== "work") return false;
  if (rowField(row, "status") !== "pending") return false;
  if (isInteractiveWorkRow(row) || isPendingInteractiveRow(row)) return false;
  return true;
}

function isPendingReasoningRow(row: UnknownRecord): boolean {
  return isReasoningRow(row) && rowField(row, "status") === "pending";
}

function isTrailingRegionRow(row: UnknownRecord): boolean {
  return rowField(row, "kind") === "work" || isReasoningRow(row);
}

function emptyCounts(): DigestCounts {
  return {
    files: new Set(),
    lists: 0,
    searches: 0,
    explorationOrder: [],
    commands: 0,
    tools: 0,
    created: new Set(),
    deleted: new Set(),
    edited: new Set(),
    renamed: new Set(),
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

function noteKind(counts: DigestCounts, kind: "files" | "searches" | "lists"): void {
  if (!counts.explorationOrder.includes(kind)) counts.explorationOrder.push(kind);
}

function countIntent(
  intent: UnknownRecord,
  counts: DigestCounts,
): void {
  switch (rowField(intent, "type")) {
    case "read": {
      const path = rowField(intent, "path");
      const name = rowField(intent, "name");
      const identity = path ?? name;
      if (typeof identity === "string" && identity.length > 0) {
        counts.files.add(identity);
        noteKind(counts, "files");
      }
      return;
    }
    case "list_files":
      counts.lists += 1;
      noteKind(counts, "lists");
      return;
    case "search":
      counts.searches += 1;
      noteKind(counts, "searches");
      return;
    default:
      return;
  }
}

function hasKnownActivityIntent(row: UnknownRecord): boolean {
  for (const intent of arrayOf(rowField(row, "activityIntents"))) {
    const rec = recordOf(intent);
    if (!rec) continue;
    const type = rowField(rec, "type");
    if (type === "read" || type === "list_files" || type === "search") return true;
  }
  return false;
}

function isPatchMetadataLine(line: string): boolean {
  const trimmed = line.trimEnd();
  return (
    trimmed.startsWith("diff --git ") ||
    trimmed.startsWith("index ") ||
    trimmed.startsWith("new file mode ") ||
    trimmed.startsWith("deleted file mode ") ||
    trimmed.startsWith("similarity index ") ||
    trimmed.startsWith("rename from ") ||
    trimmed.startsWith("rename to ") ||
    trimmed.startsWith("--- ") ||
    trimmed.startsWith("+++ ") ||
    trimmed.startsWith("@@") ||
    trimmed === "\\ No newline at end of file"
  );
}

function hasSubstantiveDiff(change: UnknownRecord): boolean {
  const diff = stringOf(rowField(change, "diff"));
  if (!diff) {
    const stats = recordOf(rowField(change, "diffStats"));
    if (!stats) return false;
    return numberOf(rowField(stats, "added")) + numberOf(rowField(stats, "removed")) > 0;
  }
  let start = 0;
  while (start < diff.length) {
    const end = diff.indexOf("\n", start);
    const line = diff.slice(start, end === -1 ? undefined : end);
    if (
      (line.startsWith("+") || line.startsWith("-")) &&
      !isPatchMetadataLine(line)
    ) {
      return true;
    }
    if (end === -1) break;
    start = end + 1;
  }
  return false;
}

function fileChangeAction(row: UnknownRecord): "created" | "deleted" | "edited" | "renamed" {
  const change = recordOf(rowField(row, "change"));
  if (!change) return "edited";
  if (stringOf(rowField(change, "movePath"))) {
    return hasSubstantiveDiff(change) ? "edited" : "renamed";
  }
  const kind = stringOf(rowField(change, "kind"))
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, "");
  if (kind.includes("add") || kind.includes("create")) return "created";
  if (kind.includes("delete") || kind.includes("remove")) return "deleted";
  return "edited";
}

function fileChangeIdentity(row: UnknownRecord): string {
  const change = recordOf(rowField(row, "change"));
  if (!change) return "";
  const movePath = rowField(change, "movePath");
  const path = rowField(change, "path");
  const identity = movePath ?? path;
  return typeof identity === "string" ? identity : "";
}

function countExplorationRow(row: UnknownRecord, counts: DigestCounts): void {
  switch (rowField(row, "workKind")) {
    case "command":
      if (hasKnownActivityIntent(row)) {
        for (const intent of arrayOf(rowField(row, "activityIntents"))) {
          const rec = recordOf(intent);
          if (rec) countIntent(rec, counts);
        }
      } else {
        counts.commands += 1;
      }
      return;
    case "file-read": {
      const path = rowField(row, "path");
      const identity = typeof path === "string" ? path : "fileRead";
      if (identity.length > 0) {
        counts.files.add(identity);
        noteKind(counts, "files");
      }
      return;
    }
    case "search":
      if (rowField(row, "mode") === "content") {
        counts.searches += 1;
        noteKind(counts, "searches");
      } else {
        counts.lists += 1;
        noteKind(counts, "lists");
      }
      return;
    default:
      return;
  }
}

function countRow(row: UnknownRecord, counts: DigestCounts): void {
  if (isReasoningRow(row)) {
    const status = rowField(row, "status");
    if (status === "completed" || status === undefined) counts.reasoned = true;
    return;
  }
  if (rowField(row, "kind") !== "work") return;
  if (isInteractiveWorkRow(row)) return;
  const workKind = rowField(row, "workKind");
  switch (workKind) {
    case "command":
    case "file-read":
    case "search":
      countExplorationRow(row, counts);
      return;
    case "tool":
      counts.tools += 1;
      return;
    case "file-change": {
      const action = fileChangeAction(row);
      const identity = fileChangeIdentity(row);
      counts[action].add(identity);
      return;
    }
    case "web-search": {
      const queries = arrayOf(rowField(row, "queries"));
      counts.webSearches += Math.max(1, queries.length);
      return;
    }
    case "web-fetch":
      counts.webFetches += 1;
      return;
    case "delegation":
      if (rowField(row, "toolArgs") === undefined) counts.delegations += 1;
      else counts.tools += 1;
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
    default:
      return;
  }
}

function plural(n: number, singular: string, pluralForm?: string): string {
  return `${n} ${n === 1 ? singular : (pluralForm ?? `${singular}s`)}`;
}

function formatDigest(counts: DigestCounts): string {
  const clauses: string[] = [];
  const explorationParts: string[] = [];
  for (const kind of counts.explorationOrder) {
    if (kind === "files") {
      if (counts.files.size > 0) explorationParts.push(plural(counts.files.size, "file"));
    } else if (kind === "lists") {
      if (counts.lists > 0) explorationParts.push(plural(counts.lists, "list"));
    } else if (counts.searches > 0) {
      explorationParts.push(plural(counts.searches, "search", "searches"));
    }
  }
  if (explorationParts.length > 0) clauses.push(`Explored ${explorationParts.join(", ")}`);

  if (counts.commands > 0 || counts.tools > 0) {
    const parts: string[] = [];
    if (counts.commands > 0) parts.push(plural(counts.commands, "command"));
    if (counts.tools > 0) parts.push(plural(counts.tools, "tool"));
    clauses.push(`Ran ${parts.join(", ")}`);
  }

  const fileActions: [number, string][] = [
    [counts.created.size, "Created"],
    [counts.deleted.size, "Deleted"],
    [counts.edited.size, "Edited"],
    [counts.renamed.size, "Renamed"],
  ];
  const nonzero = fileActions.filter(([n]) => n > 0);
  if (nonzero.length === 1) {
    const [n, verb] = nonzero[0]!;
    clauses.push(`${verb} ${plural(n, "file")}`);
  } else if (nonzero.length > 1) {
    const total = nonzero.reduce((sum, [n]) => sum + n, 0);
    clauses.push(`Edited ${plural(total, "file")}`);
  }

  if (counts.webSearches > 0 || counts.webFetches > 0) {
    const parts: string[] = [];
    if (counts.webSearches > 0) {
      parts.push(plural(counts.webSearches, "search query", "search queries"));
    }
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

export function buildRowsDigest(rows: readonly unknown[]): string {
  const counts = emptyCounts();
  for (const value of rows) {
    const row = recordOf(value);
    if (row) countRow(row, counts);
  }
  return formatDigest(counts);
}

function collectCompletedTurns(
  rows: readonly unknown[],
  turns: Record<string, string>,
): void {
  for (const value of rows) {
    const row = recordOf(value);
    if (!row) continue;
    if (rowField(row, "kind") === "turn") {
      const children = arrayOf(rowField(row, "children"));
      if (rowField(row, "status") === "completed" && children.length > 0) {
        const digest = buildRowsDigest(children);
        const id = stringOf(rowField(row, "id"));
        if (id && digest) turns[id] = digest;
      }
      if (children.length > 0) collectCompletedTurns(children, turns);
    }
  }
}

export function buildTurnDigests(rows: readonly unknown[]): Record<string, string> {
  const turns: Record<string, string> = {};
  collectCompletedTurns(rows, turns);
  return turns;
}

export function buildTurnDigestsFromTimeline(timeline: unknown): Record<string, string> {
  const rec = recordOf(timeline);
  if (!rec) return {};
  return buildTurnDigests(arrayOf(rowField(rec, "rows")));
}

export function mergeTurnDigests(
  current: Readonly<Record<string, string>>,
  older: Readonly<Record<string, string>>,
): Record<string, string> {
  const merged: Record<string, string> = { ...current };
  for (const [id, digest] of Object.entries(older)) {
    if (merged[id] === undefined && typeof digest === "string" && digest.length > 0) {
      merged[id] = digest;
    }
  }
  return merged;
}

export function buildTrailingRegion(rows: readonly unknown[]): {
  rowIds: string[];
  rows: UnknownRecord[];
  digest: string;
  live: boolean;
  label: string;
} {
  const records = rows.map(recordOf).map((row) => row ?? {});
  let end = records.length;
  // An assistant message can stream after the work it answers. Look behind it
  // for the work region, but keep a trailing user prompt as a boundary.
  while (
    end > 0 &&
    rowField(records[end - 1]!, "kind") === "conversation" &&
    rowField(records[end - 1]!, "role") === "assistant"
  ) {
    end -= 1;
  }
  let start = end;
  while (start > 0 && isTrailingRegionRow(records[start - 1]!)) start -= 1;
  const region = records.slice(start, end);
  const rowIds: string[] = [];
  for (const row of region) {
    const id = stringOf(rowField(row, "id"));
    if (id) rowIds.push(id);
  }
  const digest = buildRowsDigest(region);
  let live = false;
  let label = digest;
  if (region.some(isPendingInteractiveRow)) {
    live = true;
    label = "Waiting for you…";
  } else if (region.some(isPendingReasoningRow)) {
    live = true;
    label = "Thinking…";
  } else if (region.some(isPendingWorkRow)) {
    live = true;
    label = "Calling tools…";
  }
  return {
    rowIds,
    rows: region,
    digest,
    live,
    label,
  };
}

function activeThinkingPresent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

export interface BuildWorkingStateExtras {
  activeWorkflows?: readonly unknown[];
  activeBackgroundCommands?: readonly unknown[];
}

export function buildWorkingState(
  rows: readonly unknown[],
  activeThinking: unknown = null,
  extras: BuildWorkingStateExtras = {},
): WorkingStateResponse {
  const turns: Record<string, string> = {};
  collectCompletedTurns(rows, turns);

  const region = buildTrailingRegion(rows);
  const regionRows = region.rows;
  const pendingInteractive = regionRows.some(isPendingInteractiveRow);
  const pendingWork = regionRows.some(isPendingWorkRow);
  const pendingReasoning = regionRows.some(isPendingReasoningRow);
  const thinking = activeThinkingPresent(activeThinking) || pendingReasoning;

  let live = false;
  let label = "";
  if (pendingInteractive) {
    live = true;
    label = "Waiting for you…";
  } else if (thinking) {
    live = true;
    label = "Thinking…";
  } else if (pendingWork) {
    live = true;
    label = "Calling tools…";
  } else if (
    arrayOf(extras.activeWorkflows).length > 0 ||
    arrayOf(extras.activeBackgroundCommands).length > 0
  ) {
    live = true;
    label = "Working…";
  } else {
    label = region.digest;
  }

  return {
    turns,
    trailing: {
      rowIds: region.rowIds,
      live,
      label,
      digest: region.digest,
    },
  };
}

export function buildWorkingStateFromTimeline(timeline: unknown): WorkingStateResponse {
  const rec = recordOf(timeline);
  if (!rec) return buildWorkingState([], null);
  return buildWorkingState(
    arrayOf(rowField(rec, "rows")),
    rowField(rec, "activeThinking") ?? null,
    {
      activeWorkflows: arrayOf(rowField(rec, "activeWorkflows")),
      activeBackgroundCommands: arrayOf(rowField(rec, "activeBackgroundCommands")),
    },
  );
}
