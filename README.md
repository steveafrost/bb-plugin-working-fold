# Working Fold

Working Fold keeps the current turn to one line while it runs, then leaves one
digest line for the turn when it finishes. Earlier activity rows stay behind
expandable “N earlier steps” folds. Click a line or press Enter or Space to
expand or collapse it.

## Current turn line

The trailing work region at the top level (after the last conversation row or
completed turn row) collapses to one expandable line at its first activity row.

- While the turn is live, the line follows the newest pending action and updates
  as that action or its title changes. It uses BB’s title when useful, such as
  “Running command: npm test”, and otherwise a short fallback (“Running tool…”,
  “Thinking…”, “Waiting for you…”, or “Working…”). Long action titles truncate
  to one line.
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
fetches it only when it can matter: the first visible mount for a thread, a
top-level structural change while the turn is not live, and when the turn stops
being live (even if the row signature is unchanged). Live labels come from DOM
indicator and pending markers; the page caches state by thread and signature and
does not fetch while the DOM is live except for a request already in flight. A
small fallback timer runs only when the server reports a live turn while the DOM
shows no live evidence. DOM-derived digests and the browser digest cache remain
as an offline fallback if that request fails. The working indicator is read only
from this timeline’s container, not other panes. Each pass that changes timeline
height pulses a class on BB’s scroll content so BB’s scroll position keeper
remeasures the bottom anchor with the new height.

Completed turn rows loaded beyond the latest timeline page include their missing
row IDs in a `turnIds=` query parameter. The route resolves them from older
timeline pages up to a cap, caches found digests per thread, and keeps the normal
one-call latest-page path when no older IDs are needed.

The live status and digest also work in flow-windowed top-level lists. If BB’s
windowed list briefly adds a trailing spacer while it mounts a new row, an
existing live fold stays in place and hidden rows do not flash back. Generic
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
unread divider. BB DOM selectors and markers live in `bb-dom.ts` with a contract
version and feature detection; an absent timeline stays idle and quiet, while
unrecognized timeline markup is left untouched and logs one concise diagnostic.
Recheck that adapter after BB upgrades.

    npm test              # fold, working-state, and route tests (Node 24+)
    npm run typecheck
    npm run smoke:browser # headless browser smoke + performance test (needs bb)

    bb plugin install path:$PWD
    bb plugin dev         # rebuild + reload on save

`npm run smoke:browser` builds a local fixture that runs the compiled content
script in a real headless browser through `bb browser-automation`. It checks one
collapsed live line over 200+ rows, live action title updates, unrelated
mutations not scheduling applies, live row additions not refetching, the scroll
content layout pulse, and the live-to-done digest transition, and reports apply
counts and timings. It skips only when `bb` or its browser is absent.
