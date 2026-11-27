# Design: Diff Speed

## Goal

Answer exactly as makefun-diff 1.0.0 on every case — byte for byte, on the
practice set and on any scored set — and do it clearly faster than the
house baseline, inside the harness's sandbox (1 CPU, 1024 MB, 10 s wall).
The entry is one dependency-free ES module, `solve.js`, plus the kit's
`main.ts` driver kept as shipped. Nothing is installed, nothing is fetched,
no clock or randomness touches the output path, and nothing is cached from
one case to the next: every `run(input)` call rebuilds its intern tables
and its search arrays from scratch.

## The rule, as implemented

The reference defines the answer in four stages, and this module follows
them in the same order:

1. **Lines.** A text is cut after every `"\n"` (the only separator; a
   `"\r"` stays part of its line), and a last line with no `"\n"` is a line
   too. Two lines are equal only when they are the same code units,
   newline or its absence included. This module interns every distinct
   line once, to a small integer id, in a `Map` shared by both texts of a
   case — so the search compares integers, and a line that appears many
   times is stored once.
2. **Trim.** The common prefix of lines is kept, then the common suffix of
   what is left. Only the middle slices go through the search.
3. **Myers's greedy search.** For d = 0, 1, 2, ... edits and each diagonal
   k = x - y from -d to d in steps of 2, the furthest point a path of d
   edits reaches on k is one old line past the furthest (d-1)-point on
   diagonal k - 1 (a deletion) or one new line past the furthest (d-1)-point
   on diagonal k + 1 (an insertion), whichever lies further into the old
   text, and the deletion when both reach the same point. A move past the
   end of either text is no candidate, and no diagonal at the edges is
   pruned. From that point the path follows every run of lines equal in
   both texts as far as it goes. The first path to reach both ends is the
   edit script.
4. **Patch.** A first line `makefun-diff/1 old=N new=M hunks=H deleted=D
   inserted=I`, then each hunk: a line `@ os ol ns nl` and one line per
   line it covers, `=` for a kept line, `-` for a deleted one, `+` for an
   inserted one. Each run of changes lists its deletions before its
   insertions and shows up to 3 kept lines before and after it, and two
   runs at most 6 kept lines apart share a hunk. A line that ends its text
   with no newline is written with one and followed by a line `%`.
   Identical texts are the first line alone.

## The one trap, and how it is handled

When a deletion and an insertion reach the same point, makefun-diff takes
the deletion's path. jsdiff — the library the reference derives from —
takes the insertion's. Every public drop-in the house tested gets this
wrong, and getting it wrong scores zero. This module implements the
deletion-first choice in both directions: the forward search picks the
deletion whenever the two candidates tie, and the backtrack re-applies the
identical rule when it re-derives the step, so the recovered script is
exactly the one the forward search found. A differential fuzzer (3,786
cases against the reference, including tiny texts with a 2–4 line alphabet
where ties are constant, CR-heavy texts, missing trailing newlines, empty
and identical texts) found zero mismatches.

## Where the speed comes from

The reference keeps every partial path as a linked list of run objects and
allocates a fresh path object for every (d, k) step. On the practice set
the edit distance is ~3,500–4,000, so that is on the order of ten million
small objects per case, plus a string comparison at every step of every
snake. This module performs the same search but:

- **No per-step allocation.** The whole search state is one flat
  `Int32Array`: row d starts at index d\*d, holds 2d+1 entries, and entry
  (d, k) stores the furthest old-line count reached, plus one (0 means "no
  path"). The buffer grows by doubling when a deeper level needs more
  room. The forward loop reads and writes only that array and the interned
  integer ids.
- **Integer compares in the snakes.** Following an equal-line run compares
  interned ids, never strings.
- **Backtrack instead of path objects.** Once the search finds the edit
  distance D and the final diagonal, the script is recovered by walking
  backwards through the stored rows. The choice rule is deterministic given
  the rows, so the walk recovers exactly the forward path — no history has
  to be carried during the search. Cost is O(D + total snake length),
  against O(D²) stored state that is never re-walked.
- **Single-pass patch formatting.** The patch is built by pushing op and
  line as separate array pieces and joining once, so no per-line string
  concatenation happens. The output for a case is ~470 KB; the join is one
  allocation.
- **Small module, no top-level work.** `solve.js` defines functions only;
  all tables are built per call. The driver keeps
  `--no-incremental-marking`, as the baseline does.

## Measured results (practice set, this machine, node v24)

- **Correctness:** 4/4 cases byte-identical to
  `practice/reference/expected.json` (verified with the kit scorer; the
  scorer's `scores.json` reads `passed: 1, cases_passed: 4, cases_total: 4`).
- **Wall time, full 4-case run, 3 runs each, same machine:**
  - Baseline makefun-diff 1.0.0: ~1,570–1,600 ms per run (parent's earlier
    measurement; re-measured in this build — see BUILD-REPORT.md).
  - This entry: ~0.8 s per run in-process (first differential run:
    249 + 213 + 167 + 179 ms per case, including JIT warmup on the first
    case; re-measured in this build — see BUILD-REPORT.md).
  - Roughly a 2x speedup on the practice set. The scored set is drawn from
    a different drand round, so the exact factor there will differ; the
    margin comes from constant-factor work (allocations and string
    compares), which scales with the cases rather than with any one set.
- **Determinism:** two runs of the whole set produce byte-identical
  `answers.json` (sha256 recorded in BUILD-REPORT.md).
- **Limits:** the V trace holds (D+1)² integers — about 60 MB at D ≈ 4,000
  — comfortably inside the 1024 MB sandbox, and it is freed between cases.
  The repo tree is ~20 KB, far under the 1,048,576-byte cap.

## What was deliberately not done

- No public diff library is wrapped: jsdiff and diff-fast were both
  entered by the house and both miss the gate (wrong tie-break), so any
  wrapper inherits their failure.
- No bidirectional or banded search: a different search can find a
  different shortest script, and only the reference's script counts. The
  search here is the reference's search, done with less overhead.
- No cross-case caching: the rules answer each case alone, and the module
  holds no state between calls.
- No native code, WASM, or install step: the rules require JavaScript /
  TypeScript source only.
