// Renders the hero visual from the real office example: the PDF facet writes,
// and pages 1 and 2 rasterized from that PDF (so page counters, headers and
// footers are the resolved print output, not the screen preview).
//
//   pnpm run render:hero        (needs the facet CLI and poppler's pdftoppm on PATH)
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(siteDir, '..');
const outDir = join(siteDir, 'content/public/renders');
const pdf = join(outDir, 'quarterly-review.pdf');

function run(command, args, cwd) {
  console.log(`$ ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.error) throw new Error(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
}

mkdirSync(outDir, { recursive: true });
run('facet', ['pdf', 'examples/office/Report.tsx', '-d', 'examples/office/data.json', '-o', pdf], repoRoot);
run('pdftoppm', ['-png', '-r', '120', '-f', '1', '-l', '2', pdf, join(outDir, 'quarterly-review-page')], repoRoot);
