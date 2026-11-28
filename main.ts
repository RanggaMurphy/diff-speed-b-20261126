// The runner for this entry. The grader starts it as `node /bot/main.ts`
// under Node 22. It takes the cases out of the input folder, gets an answer
// for each one by itself from the solver, and puts the answers, case order
// kept, into the output folder. When the two environment variables are set
// they name the folders; otherwise the container paths are used.

import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';

// Ask V8 to leave incremental marking off while the solver loads, so the
// solver's whole run happens with it off, exactly as the house entry runs.
v8.setFlagsFromString('--no-incremental-marking');

// The solver lives next to this file. It is plain JavaScript, so its shape
// is written out here for the type checker.
const solver = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inFolder = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outFolder = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Each case is an id plus its input; the answers keep that same order.
const workload = JSON.parse(
  fs.readFileSync(path.join(inFolder, 'cases.json'), 'utf8'),
) as { id: string; input: unknown }[];

const results: unknown[] = [];
for (const item of workload) {
  results.push(solver.run(item.input));
}

fs.writeFileSync(path.join(outFolder, 'answers.json'), JSON.stringify(results));
