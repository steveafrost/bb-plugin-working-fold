# Working Fold

bb plugin that folds earlier tool groups of a running turn into one expandable
"N earlier steps" row, keeping the newest group live. Click (or Enter/Space)
toggles it; expanded state lasts for the window session.

It is a content script keyed on bb's `data-timeline-row-id` shapes
(`<thread>:<turn>:work-summary:…`, `<thread>:tool:…`), not CSS classes, but it
still depends on bb internals and may need updating after bb releases.

Long timelines that bb windows in normal flow (bb 0.50 and later, about 20 or
more top-level rows) are left unfolded, because hiding rows there breaks bb's
scroll model. Runs never continue across a window spacer or the unread divider.

    npm test           # fold regression tests (Node 24+)
    npm run typecheck

    bb plugin install path:$PWD
    bb plugin dev     # rebuild + reload on save
