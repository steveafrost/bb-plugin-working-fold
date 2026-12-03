import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { FOLD_DEFAULTS, FOLD_LIMITS } from "./config.ts";

export default function workingFold(bb: BbPluginApi) {
  bb.settings.define({
    keepLast: {
      type: "number",
      label: "Keep last activity rows",
      description: "Rows to leave visible at the end of a run. Set to 0 to auto-collapse qualifying live bundles once. With a positive value, Working Fold uses BB's native toggle to collapse a qualifying live bundle once when BB windows its list at 20 or more rows.",
      default: FOLD_DEFAULTS.keepLast,
      experimental_schema: z.number().int().min(FOLD_LIMITS.keepLast[0]).max(FOLD_LIMITS.keepLast[1]),
    },
    minRun: {
      type: "number",
      label: "Minimum activity rows",
      description: "Minimum activity rows before a run folds or a live bundle auto-collapses.",
      default: FOLD_DEFAULTS.minRun,
      experimental_schema: z.number().int().min(FOLD_LIMITS.minRun[0]).max(FOLD_LIMITS.minRun[1]),
    },
    hideThinking: {
      type: "boolean",
      label: "Hide Thought rows in non-windowed lists",
      description: "Applies only to top-level lists and live bundles. Thoughts stay visible in step summaries, expanded completed turns, and windowed lists.",
      default: FOLD_DEFAULTS.hideThinking,
    },
  });
}
