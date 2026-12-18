# Working Fold

Working Fold keeps the current turn to one line while it runs, then leaves one
digest line for the turn when it finishes. Earlier activity rows stay behind
expandable “N earlier steps” folds. Click a line or press Enter or Space to
expand or collapse it.

## Current turn line

The trailing work region at the top level (after the last conversation row or
completed turn row) collapses to one expandable line at its first activity row.

- While the turn is live, the line follows the current activity: “Thinking…”, a
  short thinking status line from BB, “Calling tools…”, “Waiting for you…”, or
  “Working…”. It updates in place as rows change.
- Rows that ask for input (`question`, `approval`, `form`, `workflow`) stay
  visible inside the region and are never hidden.
- When the turn is no longer live, the line shows a short digest of the whole
  region from BB’s timeline data: exploration, commands and tools, file edits,
  web research, delegations, plan updates, images and reasoning. For example:
  “Explored 1 list, 1 file. Ran 10 tools. Reasoned.”
- BB later replaces the region with its completed `turn` row (“Worked for
  …”). Working Fold puts the digest sentence on that row’s own label and keeps
  BB’s click and keyboard handling. Digests come from BB’s timeline, so loaded
  completed turns keep their label on reload even when this page never watched
  them run. A completed turn with no timeline digest keeps BB’s normal label.

The plugin serves the computed state at `GET
/api/v1/plugins/working-fold/http/state?threadId=<id>` (local BB auth). The page
fetches it for the visible thread when the top-level row IDs change and polls
about once a second while the turn looks live. DOM-derived digests and the
browser digest cache remain as an offline fallback if that request fails. The
working indicator is read only from this timeline’s container, not other panes.

The live status and digest also work in flow-windowed top-level lists. Generic
“N earlier steps” folding still leaves flow-windowed runs untouched.

## Settings

Change these under **Settings → Installed plugins → Working Fold**. Changes
take effect without a reload.

| Key | Default | Behavior |
| --- | --- | --- |
| `keepLast` | `1` | Keep the last 0–10 activity rows visible in generic folds. At 0, fold whole non-windowed runs behind “N steps” and use BB’s native toggle for live bundles. |
| `minRun` | `3` | Require 1–20 activity rows in a generic run, or in a live bundle before native collapse. |
| `hideThinking` | `false` | Hide Thought rows only in non-windowed top-level lists and non-windowed live bundles. Hidden rows do not count toward folds or split a run. |

At `keepLast: 0`, Working Fold uses BB’s native toggle to collapse each
qualifying live bundle once per row ID. BB 0.51 and 0.52 can window a bundle
at 20 items. For windowed live bundles, Working Fold uses the native toggle
even when `keepLast` is positive. With `hideThinking` on, only mounted
non-Thought activity counts toward `minRun` in a windowed bundle.

If you reopen a bundle, Working Fold does not collapse it again. A pause and
resume does not reset this choice. Switching to `keepLast: 0` resets native
collapse history and applies that mode again.

Working Fold leaves flow-windowed generic runs untouched. BB derives spacer
heights from row measurements and ignores zero-height measurements.
`hideThinking` also leaves Thoughts untouched inside step summaries and
expanded completed turns. Generic runs never cross a window spacer or the
unread divider. These DOM markers are internal to BB; recheck them after
upgrades.

    npm test           # fold, working-state, and route tests (Node 24+)
    npm run typecheck

    bb plugin install path:$PWD
    bb plugin dev     # rebuild + reload on save
