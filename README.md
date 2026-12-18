# Working Fold

Working Fold puts earlier activity rows behind an expandable “N earlier
steps” label. Click it or press Enter or Space to toggle it.

## Settings

Change these under **Settings → Installed plugins → Working Fold**. Changes
take effect without a reload.

| Key | Default | Behavior |
| --- | --- | --- |
| `keepLast` | `1` | Keep the last 0–10 activity rows visible. At 0, fold whole non-windowed runs behind “N steps” and use BB’s native toggle for live bundles. |
| `minRun` | `3` | Require 1–20 activity rows in a run, or in a live bundle before native collapse. |
| `hideThinking` | `false` | Hide Thought rows only in non-windowed top-level lists and non-windowed live bundles. Hidden rows do not count toward folds or split a run. |

At `keepLast: 0`, Working Fold uses BB’s native toggle to collapse each
qualifying live bundle once per row ID. BB 0.51 and 0.52 can window a bundle
at 20 items. For windowed live bundles, Working Fold uses the native toggle
even when `keepLast` is positive. With `hideThinking` on, only mounted
non-Thought activity counts toward `minRun` in a windowed bundle.

If you reopen a bundle, Working Fold does not collapse it again. A pause and
resume does not reset this choice. Switching to `keepLast: 0` resets native
collapse history and applies that mode again.

Working Fold leaves flow-windowed rows untouched. BB derives spacer heights
from row measurements and ignores zero-height measurements. `hideThinking`
also leaves Thoughts untouched inside step summaries and expanded completed
turns. Runs never cross a window spacer or the unread divider. These DOM
markers are internal to BB; recheck them after upgrades.

    npm test           # fold regression tests (Node 24+)
    npm run typecheck

    bb plugin install path:$PWD
    bb plugin dev     # rebuild + reload on save
