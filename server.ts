import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { BB_ROW_ID } from "./bb-dom.ts";
import { FOLD_DEFAULTS, FOLD_LIMITS } from "./config.ts";
import {
  buildTurnDigestsFromTimeline,
  buildWorkingStateFromTimeline,
  mergeTurnDigests,
} from "./working-state.ts";

const SEGMENT_LIMIT = 100;
const MAX_REQUESTED_TURN_IDS = 50;
const MAX_OLDER_PAGES = 5;
const MAX_THREAD_CACHES = 32;
const MAX_CACHED_TURNS = 2000;
const MAX_TURN_ID_LENGTH = 200;

type OlderCursor = { anchorSeq: number | string; anchorId: string };
type CursorRead =
  | { kind: "none" }
  | { kind: "valid"; cursor: OlderCursor }
  | { kind: "invalid" };

function readOlderCursor(timeline: unknown): CursorRead {
  if (!timeline || typeof timeline !== "object") return { kind: "none" };
  const page = (timeline as { timelinePage?: unknown }).timelinePage;
  if (!page || typeof page !== "object") return { kind: "none" };
  if (!("olderCursor" in page)) return { kind: "none" };
  const cursor = (page as { olderCursor?: unknown }).olderCursor;
  if (cursor === null || cursor === undefined) return { kind: "none" };
  if (typeof cursor !== "object") return { kind: "invalid" };
  const anchorId = (cursor as { anchorId?: unknown }).anchorId;
  const anchorSeq = (cursor as { anchorSeq?: unknown }).anchorSeq;
  if (typeof anchorId !== "string" || anchorId.length === 0) {
    return { kind: "invalid" };
  }
  if (typeof anchorSeq === "number") {
    return Number.isFinite(anchorSeq)
      ? { kind: "valid", cursor: { anchorSeq, anchorId } }
      : { kind: "invalid" };
  }
  if (typeof anchorSeq === "string" && anchorSeq.trim().length > 0) {
    return { kind: "valid", cursor: { anchorSeq, anchorId } };
  }
  return { kind: "invalid" };
}

function cursorKey(cursor: OlderCursor): string {
  return `${String(cursor.anchorSeq)}|${cursor.anchorId}`;
}

function cursorSeq(cursor: OlderCursor): number {
  return Number(cursor.anchorSeq);
}

function parseTurnIds(raw: string | undefined): string[] | null {
  if (raw === undefined) return [];
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return [];
  if (parts.length > MAX_REQUESTED_TURN_IDS) return null;
  const out: string[] = [];
  for (const part of parts) {
    if (
      part.length > MAX_TURN_ID_LENGTH ||
      !BB_ROW_ID.turn.test(part)
    ) {
      return null;
    }
    if (!out.includes(part)) out.push(part);
  }
  return out;
}

export default function workingFold(bb: BbPluginApi) {
  bb.settings.define({
    keepLast: {
      type: "number",
      label: "Recent rows to keep",
      description: "Keep 0–10 recent rows visible. At 0, fold the whole run. Live bundles also collapse once when BB shows only part of the list (20 or more rows).",
      default: FOLD_DEFAULTS.keepLast,
      experimental_schema: z.number().int().min(FOLD_LIMITS.keepLast[0]).max(FOLD_LIMITS.keepLast[1]),
    },
    minRun: {
      type: "number",
      label: "Minimum rows to fold",
      description: "Fold a run or collapse a live bundle when it reaches this many activity rows (1–20).",
      default: FOLD_DEFAULTS.minRun,
      experimental_schema: z.number().int().min(FOLD_LIMITS.minRun[0]).max(FOLD_LIMITS.minRun[1]),
    },
    hideThinking: {
      type: "boolean",
      label: "Hide thought rows",
      description: "Hide thoughts in top-level lists and live bundles. They stay visible in summaries, expanded completed turns and lists BB renders only in part.",
      default: FOLD_DEFAULTS.hideThinking,
    },
  });

  const turnDigestCaches = new Map<string, Map<string, string | null>>();

  function cacheForThread(threadId: string): Map<string, string | null> {
    let cache = turnDigestCaches.get(threadId);
    if (!cache) {
      cache = new Map();
      turnDigestCaches.set(threadId, cache);
      while (turnDigestCaches.size > MAX_THREAD_CACHES) {
        const oldest = turnDigestCaches.keys().next().value;
        if (oldest === undefined) break;
        turnDigestCaches.delete(oldest);
      }
    }
    return cache;
  }

  function rememberTurnDigest(cache: Map<string, string | null>, id: string, digest: string | null): void {
    cache.delete(id);
    cache.set(id, digest);
    while (cache.size > MAX_CACHED_TURNS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  bb.http.route("GET", "/state", async (context) => {
    const threadId = context.req.query("threadId")?.trim();
    if (!threadId) {
      return context.json({ error: "threadId query parameter is required" }, 400);
    }
    const requestedTurnIds = parseTurnIds(context.req.query("turnIds"));
    if (requestedTurnIds === null) {
      return context.json({ error: "turnIds query parameter is invalid" }, 400);
    }
    try {
      const timelineApi =
        bb.sdk?.threads ??
        (bb as unknown as { threads?: BbPluginApi["sdk"]["threads"] }).threads;
      if (!timelineApi) throw new Error("thread timeline API is unavailable");
      const timeline = await timelineApi.timeline({
        threadId,
        includeNestedRows: true,
        segmentLimit: SEGMENT_LIMIT,
      });
      const state = buildWorkingStateFromTimeline(timeline);
      const cache = cacheForThread(threadId);

      let pending: string[] = [];
      for (const id of requestedTurnIds) {
        if (id in state.turns) continue;
        if (cache.has(id)) {
          const cached = cache.get(id);
          if (typeof cached === "string" && cached.length > 0) state.turns[id] = cached;
          continue;
        }
        pending.push(id);
      }

      const latestCursor = readOlderCursor(timeline);
      let cursor: OlderCursor | null = null;
      if (latestCursor.kind === "invalid") {
        bb.log?.warn(`working-fold state for ${threadId}: invalid olderCursor`);
      } else if (latestCursor.kind === "valid") {
        cursor = latestCursor.cursor;
      }

      const seenCursors = new Set<string>();
      if (cursor) seenCursors.add(cursorKey(cursor));
      let pagesFetched = 0;

      while (pending.length > 0 && cursor && pagesFetched < MAX_OLDER_PAGES) {
        const requestedCursor = cursor;
        let page: unknown;
        try {
          page = await timelineApi.timeline({
            threadId,
            includeNestedRows: true,
            segmentLimit: SEGMENT_LIMIT,
            beforeAnchorSeq: requestedCursor.anchorSeq,
            beforeAnchorId: requestedCursor.anchorId,
          });
        } catch (error) {
          bb.log?.warn(
            `working-fold older page failed for ${threadId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          break;
        }
        pagesFetched += 1;
        const pageTurns = buildTurnDigestsFromTimeline(page);
        state.turns = mergeTurnDigests(state.turns, pageTurns);
        const nextPending: string[] = [];
        for (const id of pending) {
          const digest = pageTurns[id];
          if (typeof digest === "string" && digest.length > 0) {
            rememberTurnDigest(cache, id, digest);
          } else {
            nextPending.push(id);
          }
        }
        pending = nextPending;
        if (pending.length === 0) break;

        const nextRead = readOlderCursor(page);
        if (nextRead.kind === "none") {
          cursor = null;
          break;
        }
        if (nextRead.kind === "invalid") {
          bb.log?.warn(`working-fold state for ${threadId}: invalid olderCursor`);
          cursor = null;
          break;
        }
        const nextCursor = nextRead.cursor;
        if (seenCursors.has(cursorKey(nextCursor))) {
          bb.log?.warn(`working-fold state for ${threadId}: repeated olderCursor`);
          cursor = null;
          break;
        }
        const currentSeq = cursorSeq(requestedCursor);
        const nextSeq = cursorSeq(nextCursor);
        if (Number.isFinite(currentSeq) && Number.isFinite(nextSeq) && nextSeq >= currentSeq) {
          bb.log?.warn(`working-fold state for ${threadId}: stale olderCursor`);
          cursor = null;
          break;
        }
        seenCursors.add(cursorKey(nextCursor));
        cursor = nextCursor;
      }

      if (pending.length > 0 && !cursor) {
        for (const id of pending) rememberTurnDigest(cache, id, null);
      }
      return context.json(state);
    } catch (error) {
      bb.log?.warn(
        `working-fold state failed for ${threadId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return context.json({ error: "working-fold state unavailable" }, 500);
    }
  }, { auth: "local" });
}
