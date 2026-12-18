## What you get

Follow the latest activity in a busy BB thread without scrolling past every tool call. While a turn runs, its trailing work region collapses to one updating line that names the newest action, such as “Running command: npm test”, or falls back to “Thinking…”, “Running tool…”, “Waiting for you…”, or “Working…”. Interactive rows that ask for input stay visible. When the turn finishes, the line becomes a short digest such as “Explored 1 list, 1 file. Ran 10 tools. Reasoned.” and that digest moves onto BB’s completed-turn row. Earlier activity stays behind expandable “N earlier steps” rows. Click a line, or press Enter or Space when it has focus, to expand or collapse it.

## Settings

Open **Settings → Installed plugins → Working Fold**. Changes take effect without a reload.

- **Recent rows to keep:** Leave one row visible by default in generic folds. Set this to zero to fold the whole run.
- **Minimum rows to fold:** Require at least three activity rows by default before a generic run folds.
- **Hide thought rows:** Off by default. Turn it on to hide Thought rows in eligible lists. Those rows do not count toward the minimum.

## How it works

The current turn line works in flow-windowed top-level lists too; a transient trailing window spacer keeps an existing live fold instead of exposing hidden rows. The plugin's server route reads BB's timeline for the visible thread and computes the live status, trailing digest, and completed-turn digests from raw timeline rows. This fills completed-turn labels for loaded turns after a reload, even if the page never observed them live. Loaded older turns beyond the latest timeline page send their missing row IDs to the route, which pages older timeline data up to a cap and caches found digests. The page fetches the route only on first mount, non-live structural changes, and live-to-not-live transitions; live labels come from the newest pending row title, indicator, and markers, and state is cached by thread and signature. When visibility changes timeline height, the plugin pulses a class on BB’s scroll content so BB’s scroll position keeper remeasures the bottom anchor instead of leaving the composer offset. A fallback timer runs only when the server reports live while the DOM does not. If the request fails, DOM digests and the browser cache remain as an offline fallback; a turn with no digest keeps BB's label. BB keeps its own click and keyboard handling for completed turns. Working Fold uses BB's own bundle toggle for generic live bundles when you choose zero visible rows or when BB only renders part of a live bundle. It does not auto-collapse that bundle again if you reopen it. The Thought setting leaves completed summaries and windowed lists alone. BB-specific DOM selectors and markers are isolated in `bb-dom.ts`; unsupported markup is untouched and logs one diagnostic.

## Requirements

Requires BB 0.51 or later with Plugin SDK 0.6.216 or later. Working Fold runs inside BB. It needs no external service, separate account, or extra install.
