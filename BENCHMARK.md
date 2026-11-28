# Benchmarks

All times are CPU time for `run()` on the kit's four practice cases
(`g-0001`–`g-0004`), measured with `process.cpuUsage()` on this machine
(Node v24.22.1; the grader runs Node 22, so treat the absolute numbers as
local and the ratios as the point). Each case is answered alone, with no
cache between cases.

## Headline

| Program | CPU per 4-case set | Per case |
| --- | --- | --- |
| House baseline, `makefun-diff 1.0.0` | ~2,395 ms | ~440–485 ms |
| This entry | ~425 ms (median; range 415–500) | ~107–131 ms |

That is about **5.6× faster** than the baseline on the practice set. Per
case, medians over 7 runs:

| Case | Old lines | New lines | CPU |
| --- | --- | --- | --- |
| g-0001 | 27,072 | 27,371 | 131 ms |
| g-0002 | 25,134 | 25,347 | 111 ms |
| g-0003 | 31,524 | 31,817 | 107 ms |
| g-0004 | 21,584 | 21,869 | 127 ms |

The dev leaderboard hides CPU time (every entry shows 0), so there is no
competitor time to compare against; timing only appears in the final heat.

## Where the time goes

Profiled on the practice set, the search (`myersRuns`) is about 72% of
`run()`; interning the lines is about 11%; the garbage collector about 3%;
tokenising about 2%; rendering the patch about 1%. So the search is where
the work went, and the rest was left alone once it measured small.

The search visits roughly 6–8 million cells per case (about `D²/2`, where `D`
is the edit distance, ~3,500–4,000 here). The snake — the part that walks
equal lines — advances only ~22–32 thousand steps per case, under half a
percent of the cells: most cells sit on a diagonal that is not the one the
match lies on, so the snake almost never moves. That is why the cell loop,
not the snake, is the cost, and why the optimisations below are all about
the cell loop and its memory.

## What was tried, in order

1. **Interning lines to integers, Myers with per-depth snapshot arrays.**
   ~750 ms per set, about 2.5× the baseline. The win comes from comparing
   integers in the snake and from never allocating per search step.
2. **Splitting the edge diagonals out of the interior loop, hoisting the
   loads and the snake bound.** ~556–703 ms per set, about 15% faster than
   step 1. The edge diagonals have only one source each, so handling them
   outside the loop removes a branch and a load from every interior cell.
3. **One flat snapshot array instead of one array per depth, allocated fresh
   per case.** Slower — about 936 ms per set. The allocation of a 16 MB array
   and then a 64 MB array, plus copying the old one into the new one, cost
   more than the per-depth allocations it replaced.
4. **The same flat array, allocated once at module load and reused across
   cases.** ~425–475 ms per set, about 18% faster than step 2 and the version
   shipped. The allocation is lazy (a 268 MB typed array costs ~0.1 ms to
   reserve; pages are faulted in only as the search touches them), and
   reusing it removes every allocation from the hot loop. Dead diagonals are
   written as `0` explicitly, because the store is reused and a skipped cell
   must not keep a stale value from an earlier case — the fuzzer caught a
   real bug there.

## What was tried and rejected

- **Comparing the raw strings instead of interning.** Slower (~837–926 ms
  per set vs ~620–736 ms with interning). String equality in the snake costs
  more than the one pass over the table.
- **A banded Myers search.** Not used. Restricting the search to a band
  around the main diagonal would cut the cells visited, but it risks a
  different script when the true path leaves the band, and a wrong answer
  scores nothing. Correctness is not traded for speed here.
- **A bit-parallel Myers.** Not used, for the same reason: it changes the
  tie-breaking and the path, and matching the reference exactly matters more
  than the constant factor.
- **Allocating the flat store fresh per case (step 3 above).** Slower, as
  measured; the store is allocated once instead.

## Reproducing

```sh
node main.ts   # with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR set
```

then run the kit scorer against the output. The practice set scores
`passed: 1`, 4 of 4 cases, byte-identical to the reference.
