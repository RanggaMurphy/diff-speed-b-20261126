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
  const chunks = text.split('\n');
  const total = chunks.length;
  const out = new Array(total);
  const tail = total - 1;
  for (let j = 0; j < tail; j++) out[j] = chunks[j] + '\n';
  if (chunks[tail] !== '') out[tail] = chunks[tail];
  else out.length = tail;
  return out;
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
function emitLine(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/**
 * Render the patch for the full texts from the runs. The runs cover the whole
 * texts (prefix keep, middle script, suffix keep). Change spans are grouped
 * into blocks when at most 2*CONTEXT kept lines separate them.
 */
function renderPatch(aStr, bStr, runs) {
  const oldCount = aStr.length, newCount = bStr.length;
  // Change spans: stretches of deletions and insertions between kept lines.
  const spans = [];
  let oldPos = 0, newPos = 0, removed = 0, added = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) { oldPos += count; newPos += count; continue; }
    let span = spans[spans.length - 1];
    const adjacent = span !== undefined
      && span.oldAt + span.removed === oldPos
      && span.newAt + span.added === newPos;
    if (!adjacent) {
      span = { oldAt: oldPos, newAt: newPos, removed: 0, added: 0 };
      spans.push(span);
    }
    if (kind === DEL) { span.removed += count; oldPos += count; removed += count; }
    else { span.added += count; newPos += count; added += count; }
  }
  // Blocks: change spans at most 2*CONTEXT kept lines apart share one.
  const blocks = [];
  for (const span of spans) {
    const block = blocks[blocks.length - 1];
    const prevSpan = block !== undefined ? block[block.length - 1] : undefined;
    const near = prevSpan !== undefined
      && span.oldAt - (prevSpan.oldAt + prevSpan.removed) <= 2 * CONTEXT;
    if (near) block.push(span);
    else blocks.push([span]);
  }
  const pieces = [`${FORMAT} old=${oldCount} new=${newCount} hunks=${blocks.length} deleted=${removed} inserted=${added}\n`];
  for (const block of blocks) {
    const head = block[0], tailSpan = block[block.length - 1];
    const oStart = Math.max(0, head.oldAt - CONTEXT);
    const nStart = head.newAt - (head.oldAt - oStart);
    const tailKeep = Math.min(CONTEXT, oldCount - (tailSpan.oldAt + tailSpan.removed));
    const oEnd = tailSpan.oldAt + tailSpan.removed + tailKeep;
    const nEnd = tailSpan.newAt + tailSpan.added + tailKeep;
    pieces.push(`@ ${oStart + 1} ${oEnd - oStart} ${nStart + 1} ${nEnd - nStart}\n`);
    let pos = oStart;
    for (const span of block) {
      for (; pos < span.oldAt; pos++) pieces.push(emitLine('=', aStr[pos]));
      for (let j = 0; j < span.removed; j++) pieces.push(emitLine('-', aStr[span.oldAt + j]));
      for (let j = 0; j < span.added; j++) pieces.push(emitLine('+', bStr[span.newAt + j]));
      pos = span.oldAt + span.removed;
    }
    for (; pos < oEnd; pos++) pieces.push(emitLine('=', aStr[pos]));
  }
  return pieces.join('');
}

/** The answer this entry gives for a single case. */
export const run = (input) => {
  const { aStr, bStr, aId, bId } = intern(input.old, input.new);
  const oldLen = aStr.length, newLen = bStr.length;
  let head = 0;
  while (head < oldLen && head < newLen && aId[head] === bId[head]) head++;
  let tail = 0;
  while (tail < oldLen - head && tail < newLen - head
    && aId[oldLen - 1 - tail] === bId[newLen - 1 - tail]) tail++;
  const core = myersRuns(aId.subarray(head, oldLen - tail), bId.subarray(head, newLen - tail));
  const script = [];
  if (head > 0) script.push([KEEP, head]);
  for (const step of core) script.push(step);
  if (tail > 0) script.push([KEEP, tail]);
  return renderPatch(aStr, bStr, script);
}
