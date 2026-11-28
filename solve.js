// solve.js — a fast, exact drop-in for makefun-diff 1.0.0.
//
// One case is { old, new }, two texts. The answer is makefun-diff's patch of
// the two texts, as one string. The rule, in short: cut both texts into lines
// on '\n' (a last line without '\n' is a line too, and '\r' is part of a
// line), keep the common prefix, then the common suffix, and between them run
// Myers' greedy search, preferring a deletion when a deletion and an
// insertion reach the same point, never stepping past either text's end. The
// first path that reaches both ends is the script; the patch is rendered from
// it with three lines of context around each change run.
//
// This file is an independent implementation of that rule. It is faster than
// the reference because it never allocates per search step: lines are
// interned to integers once, and the search keeps only one integer per
// diagonal per depth in a single flat typed array that is allocated once and
// reused across cases.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/**
 * One flat snapshot store for the search, allocated once at load and reused
 * across cases. Level d occupies V[d*d .. d*d+2d]. It is sized for a search
 * depth of 8192, far above the few thousand these cases need; the search
 * grows it if a case ever needs more. Reusing one store avoids allocating
 * thousands of small arrays per case, and the pages are only faulted in as
 * the search touches them.
 */
let VBUF = new Int32Array((8192 + 1) * (8192 + 1));

/** Split a text into its lines, each keeping its '\n' except a last bare line. */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = new Array(parts.length);
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  else lines.length = last;
  return lines;
}

/**
 * Intern the lines of both texts to small integers, through one shared table
 * so equal lines get equal ids. Returns the line strings and the id arrays.
 * The table key is the whole line, newline included, so a bare last line can
 * never collide with a terminated one.
 */
function intern(oldText, newText) {
  const aStr = tokenize(oldText);
  const bStr = tokenize(newText);
  const table = new Map();
  let next = 0;
  const aId = new Int32Array(aStr.length);
  const bId = new Int32Array(bStr.length);
  for (let i = 0; i < aStr.length; i++) {
    const s = aStr[i];
    let id = table.get(s);
    if (id === undefined) { id = next++; table.set(s, id); }
    aId[i] = id;
  }
  for (let i = 0; i < bStr.length; i++) {
    const s = bStr[i];
    let id = table.get(s);
    if (id === undefined) { id = next++; table.set(s, id); }
    bId[i] = id;
  }
  return { aStr, bStr, aId, bId };
}

/**
 * Myers' greedy search over the middle of two id arrays, with the reference's
 * tie-break (a deletion wins when deletion and insertion reach the same
 * point) and its bounds (no step past either text's end, no edge pruning).
 *
 * One integer is kept per diagonal per depth in a single flat typed array: level
 * d occupies V[d*d .. d*d+2d], at index k+d, holding U = x+1 where x is the
 * furthest old lines consumed on diagonal k (0 means that diagonal is dead at
 * that depth). The array is allocated once and reused across calls, so the
 * search allocates nothing in its hot loop. The search returns the middle's
 * edit runs, in order, as [kind, count] pairs.
 */
function myersRuns(a, b) {
  const N = a.length, M = b.length;
  if (N === 0 && M === 0) return [];
  // Flat snapshot store, reused across calls and grown only if a case needs
  // a deeper search than the preallocated store covers.
  let V = VBUF;
  let cap = V.length;
  // Depth 0: the common-prefix snake from (0, 0).
  let x = 0, y = 0;
  while (x < N && y < M && a[x] === b[y]) { x++; y++; }
  V[0] = x + 1;
  if (x >= N && y >= M) return x > 0 ? [[KEEP, x]] : [];
  let D = -1, kFinal = 0;
  const maxD = N + M;
  for (let d = 1; d <= maxD; d++) {
    if ((d + 1) * (d + 1) > cap) {
      let ncap = cap;
      while (ncap < (d + 1) * (d + 1)) ncap *= 4;
      const nV = new Int32Array(ncap);
      nV.set(V.subarray(0, d * d));
      V = nV; VBUF = nV; cap = ncap;
    }
    const baseP = (d - 1) * (d - 1);
    const baseC = d * d;
    let done = false;
    // Edge k = -d: only an insertion can reach it, from diagonal k+1 (prev index 0).
    // A dead diagonal is written as 0: the store is reused across calls, so
    // a skipped cell must not keep a stale value from an earlier case.
    {
      const k = -d;
      const pv = V[baseP];
      if (pv !== 0 && pv <= M + k + 1) {
        let x = pv - 1;
        const lim = N < M + k ? N : M + k;
        while (x < lim && a[x] === b[x - k]) x++;
        V[baseC] = x + 1;
        if (x >= N && x - k >= M) { D = d; kFinal = k; done = true; }
      } else V[baseC] = 0;
    }
    if (!done) {
      // Interior: both diagonals are in range, so both sources are read once.
      for (let k = -d + 2, i = 2; k <= d - 2; k += 2, i += 2) {
        const pvDel = V[baseP + i - 2];
        const pvIns = V[baseP + i];
        const delOk = pvDel !== 0 && pvDel <= N;
        const insOk = pvIns !== 0 && pvIns <= M + k + 1;
        if (!delOk && !insOk) { V[baseC + i] = 0; continue; } // dead: clear it
        // Deletion wins ties: compare the x each move reaches.
        let u;
        if (delOk && (!insOk || pvDel >= pvIns - 1)) u = pvDel + 1;
        else u = pvIns;
        let x = u - 1;
        const lim = N < M + k ? N : M + k;
        while (x < lim && a[x] === b[x - k]) x++;
        V[baseC + i] = x + 1;
        if (x >= N && x - k >= M) { D = d; kFinal = k; done = true; break; }
      }
    }
    if (!done) {
      // Edge k = d: only a deletion can reach it, from diagonal k-1 (prev index 2d-2).
      const k = d, i = 2 * d;
      const pv = V[baseP + i - 2];
      if (pv !== 0 && pv <= N) {
        let x = pv;
        const lim = N < M + k ? N : M + k;
        while (x < lim && a[x] === b[x - k]) x++;
        V[baseC + i] = x + 1;
        if (x >= N && x - k >= M) { D = d; kFinal = k; done = true; }
      } else V[baseC + i] = 0;
    }
    if (done) break;
  }
  if (D < 0) throw new Error('diff: search ended without reaching both ends');
  // Backtrack from (D, kFinal), rebuilding the runs in reverse.
  const rev = []; // [kind, count] in reverse order, merged as built
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else rev.push([kind, count]);
  };
  let k = kFinal;
  x = V[D * D + kFinal + D] - 1;
  for (let d = D; d >= 1; d--) {
    const baseP = (d - 1) * (d - 1);
    const i = k + d;
    const delOk = i >= 2 && V[baseP + i - 2] !== 0 && V[baseP + i - 2] <= N;
    const insOk = i <= 2 * d - 2 && V[baseP + i] !== 0 && V[baseP + i] <= M + k + 1;
    if (!delOk && !insOk) throw new Error('diff: backtrack lost the path');
    let isDel;
    if (delOk && insOk) isDel = V[baseP + i - 2] >= V[baseP + i] - 1;
    else isDel = delOk;
    let xMove, kPrev;
    if (isDel) { xMove = V[baseP + i - 2]; kPrev = k - 1; }
    else { xMove = V[baseP + i] - 1; kPrev = k + 1; }
    pushRev(KEEP, x - xMove);
    pushRev(isDel ? DEL : INS, 1);
    x = V[baseP + kPrev + d - 1] - 1;
    k = kPrev;
  }
  pushRev(KEEP, x);
  rev.reverse();
  return rev;
}

/** The patch's first word, and the context lines a hunk shows around a change. */
const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

/** One line as the patch writes it: its op, the line, and '%' when it had no newline. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/**
 * Render the patch for the full texts from the runs. The runs cover the whole
 * texts (prefix keep, middle script, suffix keep). Change runs are grouped
 * into hunks when at most 2*CONTEXT kept lines separate them.
 */
function renderPatch(aStr, bStr, runs) {
  const n = aStr.length, m = bStr.length;
  // Change runs: stretches of deletions and insertions between kept lines.
  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) { o += count; p += count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) { c.dels += count; o += count; deleted += count; }
    else { c.ins += count; p += count; inserted += count; }
  }
  // Hunks: change runs at most 2*CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0], last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aStr[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aStr[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bStr[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aStr[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  const { aStr, bStr, aId, bId } = intern(input.old, input.new);
  const n = aStr.length, m = bStr.length;
  let p = 0;
  while (p < n && p < m && aId[p] === bId[p]) p++;
  let s = 0;
  while (s < n - p && s < m - p && aId[n - 1 - s] === bId[m - 1 - s]) s++;
  const mid = myersRuns(aId.subarray(p, n - s), bId.subarray(p, m - s));
  const runs = [];
  if (p > 0) runs.push([KEEP, p]);
  for (const r of mid) runs.push(r);
  if (s > 0) runs.push([KEEP, s]);
  return renderPatch(aStr, bStr, runs);
}
