# Working Fold

bb plugin that folds earlier tool groups of a running turn into one expandable
"N earlier steps" row, keeping the newest group live. Click (or Enter/Space)
toggles it; expanded state lasts for the window session.

On BB 0.51, the plugin also folds runs of three or more activity rows inside
the latest live bundle and leaves the newest child visible. BB gives live
bundles and closed steps the same row ID and body markup. The plugin checks
the native header for the live shimmer or closed-step tone to distinguish
them. It leaves user-expanded closed steps alone. These DOM markers are
internal to BB; recheck them after upgrades.

The plugin leaves flow-windowed top-level rows and spacers alone. A live
bundle's inner list is not windowed. BB measures its outer row again when
its height changes. Runs never cross a window spacer or the unread divider.

    npm test           # fold regression tests (Node 24+)
    npm run typecheck

    bb plugin install path:$PWD
    bb plugin dev     # rebuild + reload on save
