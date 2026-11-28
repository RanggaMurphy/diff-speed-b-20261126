[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/RanggaMurphy/diff-speed-b-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/RanggaMurphy/diff-speed-b-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# Diff two texts faster — entry B

An entry for the make.fun bounty "Diff two texts faster, 27 November 2026"
(`diff-speed-01-run-20261126`): a program that answers `makefun-diff 1.0.0`
exactly, as fast as possible.

## What it does

`solve.js` exports `run(input)`. The input is `{ old, new }`, two texts. The
answer is the `makefun-diff/1` patch of the two texts, as one string. `main.ts`
is the driver: it reads every case from the input directory, answers each one
alone with `run()`, and writes the answers, in the cases' order, to the output
directory.

The patch rule, in short: cut both texts into lines on `\n` only (a last line
without `\n` is a line too, and `\r` is part of a line), keep the common
prefix, then the common suffix, and between them run Myers' greedy search,
preferring a deletion when a deletion and an insertion reach the same point,
never stepping past either text's end. The first path that reaches both ends
is the script; the patch is rendered from it with three lines of context
around each change run.

## How it is fast

The reference spends most of its time in the search itself, so this entry
attacks the search, not the format:

- **Lines are interned to integers once.** Both texts share one table, so
  equal lines get equal ids. The search then compares small integers instead
  of strings, and the common prefix and suffix are found with integer
  equality. (Comparing the raw strings directly was measured and is slower.)
- **Myers' search keeps one integer per diagonal per depth, in a single flat
  typed array.** Level `d` occupies `V[d*d .. d*d+2d]`, holding `x+1` for the
  furthest old lines consumed on that diagonal (`0` means dead). The array is
  allocated once when the module loads and reused across cases, so the hot
  loop allocates nothing. A diagonal that dies is written as `0` explicitly,
  because the store is reused and a skipped cell must not keep a stale value
  from an earlier case.
- **The inner loop is split by shape.** The two edge diagonals have only one
  source each, so they are handled outside the loop; the interior loop reads
  both sources once and compares the `x` each move reaches, which is how the
  deletion-wins-ties rule is applied without a second pass. The snake's bound
  is hoisted out of the character loop.
- **No per-step allocation anywhere else.** The renderer builds the patch
  from the runs with plain string pieces joined once, and the driver answers
  each case alone with no cache between cases, as the rules require.

The entry runs single-threaded with V8's incremental marking off (the same
flag the house baseline runs under), set before `solve.js` is imported.

## Correctness

The answer must be byte-identical to the reference for every input, and this
entry is checked against it three ways:

1. The kit's four practice cases, verified through the kit scorer
   (`passed: 1`, 4 of 4 cases).
2. A fuzzer that compares this entry against the reference on hundreds of
   random cases — empty texts, identical texts, CRLF endings, bare last
   lines, heavily repeated lines, moved blocks, and large texts up to tens of
   thousands of lines — 592 cases, no mismatches.
3. The kit's own check, run on the finished repository.

Two things the fuzzer caught and that are worth knowing: a reused flat
store must have its dead cells cleared explicitly (a stale value from an
earlier case can send the backtrack down a path that does not exist), and a
banded or bit-parallel search must not be used here — it risks a different
script, and a wrong answer scores nothing.

## Running it

```sh
node main.ts
```

With `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` set, those stand in for
`/input` and `/output`. Node 22 is the grading runtime; the entry needs no
dependencies and no network.

## Files

- `solve.js` — the diff itself: interning, the search, the renderer.
- `main.ts` — the driver.
- `package.json` — `{"type": "module"}`.
- `BENCHMARK.md` — measured times, and what was tried and rejected.
- `LICENSE` — MIT, from the kit's init.
