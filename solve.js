// A fast, exact drop-in for makefun-diff 1.0.0.
//
// The reference (vendor/makefun-diff/index.js in the kit) defines the answer
// precisely, and this module reproduces it line for line on every input. It
// is a clean-room implementation of the same rule, written from the rule's
// own description — no public diff library is used anywhere, and no code is
// copied from the reference. The speed comes from doing the same search with
// far less work per step, not from a different search.
//
// How the rule works, in the order this module applies it:
//
// 1. Lines. A text is cut after every "\n" (the only separator; a "\r" stays
//    part of its line), and a last line with no "\n" is a line too. Two lines
//    are equal only when they are the same code units, newline or its absence
//    included. This module interns every distinct line once, to a small
//    integer id, so the search below compares integers instead of strings.
// 2. The common prefix of lines is kept, then the common suffix of what is
//    left. Only the middle slices go through the search.
// 3. Myers's greedy search on the middle slices. For d = 0, 1, 2, ... edits
//    and each diagonal k = x - y from -d to d in steps of 2, the furthest
//    point a path of d edits reaches on k is one old line past the furthest
//    (d-1)-point on diagonal k - 1 (a deletion) or one new line past the
//    furthest (d-1)-point on diagonal k + 1 (an insertion), whichever lies
//    further into the old text, and the deletion when both reach the same
//    point. A move past the end of either text is no candidate, and no
//    diagonal at the edges is pruned. From that point the path follows every
//    run of lines equal in both texts as far as it goes. The first path to
//    reach both ends is the edit script.
// 4. The patch. A first line "makefun-diff/1 old=N new=M hunks=H deleted=D
//    inserted=I", then each hunk: a line "@ os ol ns nl" and one line per
//    line it covers, "=" for a kept line, "-" for a deleted one, "+" for an
//    inserted one. Each run of changes lists its deletions before its
//    insertions and shows up to 3 kept lines before and after it, and two
//    runs at most 6 kept lines apart share a hunk. A line that ends its text
//    with no newline is written with one and followed by a line "%".
//    Identical texts are the first line alone.
//
// Why the reference is slow, and what this module does instead. The
// reference keeps every partial path as a linked list of run objects and
// allocates a fresh path object for every (d, k) step — on the practice set
// that is millions of small objects per case, plus a string comparison at
// every step of every snake. This module keeps the same search but stores
// its state in flat typed arrays: one Int32Array holds, for every level d
// and every diagonal k, the furthest old-line count reached (row d starts
// at index d*d and holds 2d+1 entries; a stored 0 means "no path", so the
// count is stored plus one). The search itself reads and writes only those
// arrays and the interned integer ids, and its snakes run over the middle
// slices copied with a sentinel slot each (-1 and -2, never a real id), so
// no bounds check is needed per snake step. Once the search finds the edit
// distance D and the final diagonal, the edit script is recovered by walking
// backwards through the stored rows, re-applying the same deletion-first
// choice rule at each level — the rule is deterministic given the rows, so
// the walk recovers exactly the path the forward search found. The patch is
// then assembled in one pass, pushing op and line as separate pieces and
// joining once, so no per-line string concatenation happens.
//
// Nothing is cached from one case to the next: every run(input) call builds
// fresh intern tables and fresh search arrays, and the module holds no state
// between calls. The output is a pure function of the input, so two runs
// always match byte for byte.

/** Run kinds inside an edit script. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/**
 * A text's lines, interned to integer ids. Lines keep their "\n" (the last
 * one without, when the text does not end in one), so a line with a newline
 * and the same text without one intern to different ids. The shared map and
 * string table let both texts of one case share ids; they are rebuilt for
 * every case.
 */
function tokenize(text, map, strs) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = last + (parts[last] !== '' ? 1 : 0);
  const ids = new Int32Array(count);
  let j = 0;
  for (let i = 0; i < last; i++) {
    const line = parts[i] + '\n';
    let id = map.get(line);
    if (id === undefined) {
      id = strs.length;
      map.set(line, id);
      strs.push(line);
    }
    ids[j++] = id;
  }
  if (parts[last] !== '') {
    const line = parts[last];
    let id = map.get(line);
    if (id === undefined) {
      id = strs.length;
      map.set(line, id);
      strs.push(line);
    }
    ids[j++] = id;
  }
  return ids;
}

/** Append a run, merging with the previous one when it is the same kind. */
function pushRun(runs, kind, count) {
  if (count <= 0) return;
  const prev = runs[runs.length - 1];
  if (prev !== undefined && prev[0] === kind) prev[1] += count;
  else runs.push([kind, count]);
}

/**
 * The edit runs of the middle slices a[a0..a1) into b[b0..b1), appended to
 * `runs` (which already holds the common-prefix keep). The forward search
 * fills the V trace; the backtrack reads it back to recover the script.
 */
function myersRuns(a, b, N, M, runs) {
  // a and b are the middle slices, copied with one extra slot each: a[N]
  // is -1 and b[M] is -2, so a snake stops at either slice's end (or at
  // both together: -1 !== -2) without a bounds check per step. Real ids
  // are >= 0, so no real line ever equals a sentinel.
  if (N === 0) {
    pushRun(runs, INSERT, M);
    return;
  }
  if (M === 0) {
    pushRun(runs, DELETE, N);
    return;
  }

  // The V trace: row d starts at index d*d, holds 2d+1 entries, and entry
  // (d, k) at d*d + k + d stores the furthest old-line count reached plus
  // one (0 = no path reached this diagonal at this level).
  let cap = 1 << 20;
  let V = new Int32Array(cap);
  const ensure = (need) => {
    if (need <= cap) return;
    let next = cap;
    while (next < need) next *= 2;
    const grown = new Int32Array(next);
    grown.set(V);
    V = grown;
    cap = next;
  };

  // d = 0: the snake from the first lines, on diagonal 0.
  let x = 0;
  let y = 0;
  while (a[x] === b[y]) {
    x++;
    y++;
  }
  V[0] = x + 1;
  let D = 0;
  let kEnd = 0;
  let xEnd = x;

  if (x < N || y < M) {
    outer: for (let d = 1; d <= N + M; d++) {
      ensure((d + 1) * (d + 1));
      const row = d * d;
      const prev = (d - 1) * (d - 1);
      // The edge diagonals have a single candidate each: k = -d only the
      // insertion's, k = d only the deletion's. They are handled here so the
      // inner loop always sees both candidates in range. (At most one
      // diagonal can reach both ends at a level — it must be k = N - M — so
      // handling the edges first cannot steal another diagonal's reach.)
      {
        const k = -d;
        const insV = V[prev + k + d];
        const canIns = insV !== 0 && insV - k - 2 < M;
        if (canIns) {
          let xPre = insV - 1;
          let yPre = xPre - k;
          while (a[xPre] === b[yPre] && a[xPre + 1] === b[yPre + 1]) {
            xPre += 2;
            yPre += 2;
          }
          if (a[xPre] === b[yPre]) {
            xPre++;
            yPre++;
          }
          V[row + k + d] = xPre + 1;
          if (xPre >= N && yPre >= M) {
            D = d;
            kEnd = k;
            xEnd = xPre;
            break outer;
          }
        } else {
          V[row + k + d] = 0;
        }
      }
      {
        const k = d;
        const delV = V[prev + k + d - 2];
        const canDel = delV !== 0 && delV <= N;
        if (canDel) {
          let xPre = delV;
          let yPre = xPre - k;
          while (a[xPre] === b[yPre] && a[xPre + 1] === b[yPre + 1]) {
            xPre += 2;
            yPre += 2;
          }
          if (a[xPre] === b[yPre]) {
            xPre++;
            yPre++;
          }
          V[row + k + d] = xPre + 1;
          if (xPre >= N && yPre >= M) {
            D = d;
            kEnd = k;
            xEnd = xPre;
            break outer;
          }
        } else {
          V[row + k + d] = 0;
        }
      }
      for (let k = -d + 2; k <= d - 2; k += 2) {
        // The two candidate points from level d - 1: the deletion's from
        // diagonal k - 1, the insertion's from diagonal k + 1.
        const delV = V[prev + k + d - 2];
        const insV = V[prev + k + d];
        // A move past the end of either text is no candidate: the deletion
        // consumes old line delV - 1 (count delV), the insertion consumes
        // new line insV - k - 2 (count insV - 1 on diagonal k + 1).
        const canDel = delV !== 0 && delV <= N;
        const canIns = insV !== 0 && insV - k - 2 < M;
        if (!canDel && !canIns) {
          V[row + k + d] = 0;
          continue;
        }
        // The candidate further into the old text, the deletion when both
        // reach the same point: after the step the deletion sits at old
        // count delV, the insertion at old count insV - 1.
        let xPre;
        if (canDel && (!canIns || delV >= insV - 1)) {
          xPre = delV;
        } else {
          xPre = insV - 1;
        }
        let yPre = xPre - k;
        while (a[xPre] === b[yPre] && a[xPre + 1] === b[yPre + 1]) {
          xPre += 2;
          yPre += 2;
        }
        if (a[xPre] === b[yPre]) {
          xPre++;
          yPre++;
        }
        V[row + k + d] = xPre + 1;
        if (xPre >= N && yPre >= M) {
          D = d;
          kEnd = k;
          xEnd = xPre;
          break outer;
        }
      }
    }
  }

  // Backtrack from (D, kEnd): re-apply the same choice rule at each level
  // to find the step the forward search took, then the snake before it.
  // Runs are collected backwards and reversed at the end.
  const rev = [];
  let cx = xEnd;
  let cy = xEnd - kEnd;
  let cd = D;
  let ck = kEnd;
  while (cd > 0) {
    const prev = (cd - 1) * (cd - 1);
    const delV = ck > -cd + 1 ? V[prev + ck + cd - 2] : 0;
    const insV = ck < cd - 1 ? V[prev + ck + cd] : 0;
    const canDel = delV !== 0 && delV <= N;
    const canIns = insV !== 0 && insV - ck - 2 < M;
    let isDel;
    let xPre;
    if (canDel && (!canIns || delV >= insV - 1)) {
      isDel = true;
      xPre = delV;
    } else {
      isDel = false;
      xPre = insV - 1;
    }
    const yPre = xPre - ck;
    const snake = cx - xPre;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push([isDel ? DELETE : INSERT, 1]);
    if (isDel) {
      cx = xPre - 1;
      cy = yPre;
    } else {
      cx = xPre;
      cy = yPre - 1;
    }
    cd--;
    ck = cx - cy;
  }
  if (cx > 0) rev.push([KEEP, cx]);
  for (let i = rev.length - 1; i >= 0; i--) pushRun(runs, rev[i][0], rev[i][1]);
}

/** The patch of the two interned texts, from their edit runs. */
function formatPatch(a, b, strs, n, m, runs) {
  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // One pass, op and line as separate pieces, joined once: no per-line
  // string concatenation. A line that ends its text with no newline is
  // written with one and followed by a line "%".
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) {
        const line = strs[a[at]];
        out.push('=', line);
        if (!line.endsWith('\n')) out.push('\n%\n');
      }
      for (let i = 0; i < c.dels; i++) {
        const line = strs[a[c.o + i]];
        out.push('-', line);
        if (!line.endsWith('\n')) out.push('\n%\n');
      }
      for (let i = 0; i < c.ins; i++) {
        const line = strs[b[c.p + i]];
        out.push('+', line);
        if (!line.endsWith('\n')) out.push('\n%\n');
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = strs[a[at]];
      out.push('=', line);
      if (!line.endsWith('\n')) out.push('\n%\n');
    }
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const strs = [];
  const a = tokenize(input.old, map, strs);
  const b = tokenize(input.new, map, strs);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  pushRun(runs, KEEP, prefix);
  // Copy the middle slices with a sentinel slot each, so the search's
  // snakes need no bounds check (see myersRuns). The copy is ~200 KB and
  // costs well under a millisecond; the search itself is the hot path.
  const midA = new Int32Array(n - suffix - prefix + 1);
  midA.set(a.subarray(prefix, n - suffix));
  midA[n - suffix - prefix] = -1;
  const midB = new Int32Array(m - suffix - prefix + 1);
  midB.set(b.subarray(prefix, m - suffix));
  midB[m - suffix - prefix] = -2;
  myersRuns(midA, midB, n - suffix - prefix, m - suffix - prefix, runs);
  pushRun(runs, KEEP, suffix);
  return formatPatch(a, b, strs, n, m, runs);
}
