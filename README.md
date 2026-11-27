# Diff Speed — a faster drop-in for makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/cashbags/makefun-diff-speed-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/cashbags/makefun-diff-speed-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A clean-room, dependency-free Myers line diff that answers exactly as
makefun-diff 1.0.0 on every input — same edit script, same patch bytes —
but with far less work per step: lines interned once to integer ids, the
search state kept in flat `Int32Array` V rows instead of one linked path
object per step, and the script recovered by backtracking the stored rows.
Practice set: 4/4 cases byte-identical to the reference, ~0.8 s wall for
the full 4-case run vs ~1.6 s for the house baseline on the same machine
(measured with the kit scorer; see DESIGN.md for the figures).

Build more with make.fun: https://make.fun/r/qrg7fvky
