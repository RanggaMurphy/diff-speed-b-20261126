// Driver for this entry. The harness runs `node /bot/main.ts` (Node 22).
// It reads every case from the input directory, answers each one on its own
// with run() from solve.js, and writes the answers, in the cases' order, to
// the output directory. Outside a container, MAKEFUN_INPUT_DIR and
// MAKEFUN_OUTPUT_DIR stand in for /input and /output.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking is switched off before solve.js is loaded, so all
// of its work runs without it — the same flag the house baseline runs under.
setFlagsFromString('--no-incremental-marking');

/** solve.js, loaded by its URL; a .js module carries no types, so the contract is stated here. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(inputDir, 'cases.json'), 'utf8')) as {
  id: string;
  input: unknown;
}[];

const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));

writeFileSync(join(outputDir, 'answers.json'), JSON.stringify(answers));
