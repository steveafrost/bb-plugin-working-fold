import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { FOLD_DEFAULTS, FOLD_LIMITS } from "./config.ts";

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
}
