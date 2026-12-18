import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { FOLD_DEFAULTS, FOLD_LIMITS } from "./config.ts";
import { buildWorkingStateFromTimeline } from "./working-state.ts";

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
  bb.http.route("GET", "/state", async (context) => {
    const threadId = context.req.query("threadId")?.trim();
    if (!threadId) {
      return context.json({ error: "threadId query parameter is required" }, 400);
    }
    try {
      const timelineApi =
        bb.sdk?.threads ??
        (bb as unknown as { threads?: BbPluginApi["sdk"]["threads"] }).threads;
      if (!timelineApi) throw new Error("thread timeline API is unavailable");
      const timeline = await timelineApi.timeline({
        threadId,
        includeNestedRows: true,
        segmentLimit: 100,
      });
      return context.json(buildWorkingStateFromTimeline(timeline));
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
