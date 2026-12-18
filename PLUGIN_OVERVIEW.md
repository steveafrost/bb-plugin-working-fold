## What you get

Follow the latest activity in a busy BB thread without scrolling past every tool call. While a turn runs, its trailing work region collapses to one moving line: “Thinking…”, “Calling tools…”, “Waiting for you…”, or “Working…”. Interactive rows that ask for input stay visible. When the turn finishes, the line becomes a short digest such as “Explored 1 list, 1 file. Ran 10 tools. Reasoned.” and that digest moves onto BB’s completed-turn row. Earlier activity stays behind expandable “N earlier steps” rows. Click a line, or press Enter or Space when it has focus, to expand or collapse it.

## Settings

Open **Settings → Installed plugins → Working Fold**. Changes take effect without a reload.

- **Recent rows to keep:** Leave one row visible by default in generic folds. Set this to zero to fold the whole run.
- **Minimum rows to fold:** Require at least three activity rows by default before a generic run folds.
- **Hide thought rows:** Off by default. Turn it on to hide Thought rows in eligible lists. Those rows do not count toward the minimum.

## How it works

The current turn line works in flow-windowed top-level lists too. The plugin's server route reads BB's timeline for the visible thread and computes the live status, trailing digest, and completed-turn digests from raw timeline rows. This fills completed-turn labels for loaded turns after a reload, even if the page never observed them live. The page fetches that route when the top-level row IDs change and polls while the turn looks live. If the request fails, DOM digests and the browser cache remain as an offline fallback; a turn with no digest keeps BB's label. BB keeps its own click and keyboard handling for completed turns. Working Fold uses BB's own bundle toggle for generic live bundles when you choose zero visible rows or when BB only renders part of a live bundle. It does not auto-collapse that bundle again if you reopen it. The Thought setting leaves completed summaries and windowed lists alone.

## Requirements

Requires BB 0.51 or later with Plugin SDK 0.6.216 or later. Working Fold runs inside BB. It needs no external service, separate account, or extra install.
