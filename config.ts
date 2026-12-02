export const FOLD_DEFAULTS = { minRun: 3, keepLast: 1, hideThinking: false };
export const FOLD_LIMITS = { minRun: [1, 20], keepLast: [0, 10] } as const;

export type FoldOptions = typeof FOLD_DEFAULTS;

function boundedInteger(value: unknown, key: keyof typeof FOLD_LIMITS): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return FOLD_DEFAULTS[key];
  const [min, max] = FOLD_LIMITS[key];
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function parseFoldConfig(values: Record<string, unknown> | undefined): FoldOptions {
  return {
    minRun: boundedInteger(values?.minRun, "minRun"),
    keepLast: boundedInteger(values?.keepLast, "keepLast"),
    hideThinking: values?.hideThinking === true || values?.hideThinking === "true",
  };
}
