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
| `hideThinking` | `false` | Hide Thought rows in non-windowed lists and live bundles. Hidden rows do not count toward folds or split a run. |

At `keepLast: 0`, Working Fold auto-collapses each qualifying live bundle
once while its row stays mounted. If you open it, it stays open with no inner
folds in this mode. Switching to a positive value resets auto-collapse tracking
and restores the usual inner folds. Closed steps are always left alone.

Working Fold does not fold or hide Thoughts in BB 0.50/0.51 flow-windowed
top-level lists. BB derives spacer heights from row measurements and ignores
zero-height measurements. A live bundle’s inner list is not windowed, and BB
remeasures its outer row when its height changes. Runs never cross a window
spacer or the unread divider. These DOM markers are internal to BB; recheck
them after upgrades.

    npm test           # fold regression tests (Node 24+)
    npm run typecheck

    bb plugin install path:$PWD
    bb plugin dev     # rebuild + reload on save
