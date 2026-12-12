#!/usr/bin/env node
// Packs the built Fill-PDF playground island (cli/assets/playground-form/, the ES
// module output of vite.playground.config.ts) and the page-runtime static files
// into cli/assets/playground-assets.tgz. The archive is registered in
// cli/src/utils/assets.ts, copied into the npm package and embedded in the SEA
// binary; `facet` unpacks it once into the shared cache, keyed by its hash, and
// serves the files from disk. Run after the vite build by the root
// `build:playground` script. Also publishes the document runtime as
// dist/page-runtime.js for the unpkg-hosted HTML runtime link.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');

const root = path.join(__dirname, '..', '..');
const formDir = path.join(root, 'cli', 'assets', 'playground-form');
const archive = path.join(root, 'cli', 'assets', 'playground-assets.tgz');
const runtimeFiles = ['bootstrap.html', 'sw.js', 'boot.js', 'page-agent.js', 'export-compiler.js', 'devtools-hook.js', 'editing.js', 'document.js', 'document-bundle.js'];

for (const file of ['playground-form.js', 'playground-form.css']) {
  if (!fs.existsSync(path.join(formDir, file))) {
    throw new Error(`pack-playground-assets: ${path.join(formDir, file)} not found; run pnpm run build:playground from the repository root`);
  }
}

fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const staging = fs.mkdtempSync(path.join(root, '.tmp', 'playground-assets-'));
try {
  fs.cpSync(formDir, path.join(staging, 'playground-form'), { recursive: true });
  const runtimeDir = path.join(staging, 'page-runtime');
  fs.mkdirSync(runtimeDir);
  for (const file of runtimeFiles) {
    let source;
    try { source = require.resolve(`@flanksource/page-runtime/static/${file}`, { paths: [root] }); }
    catch (cause) { throw new Error(`Missing page-runtime asset ${file}; build @flanksource/page-runtime before building the playground (local checkout: pnpm --dir node_modules/@flanksource/page-runtime run build --dev)`, { cause }); }
    fs.copyFileSync(source, path.join(runtimeDir, file));
  }
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.copyFileSync(path.join(runtimeDir, 'document.js'), path.join(root, 'dist', 'page-runtime.js'));

  const tar = path.join(staging, 'playground-assets.tar');
  execFileSync('tar', ['-cf', tar, '-C', staging, 'playground-form', 'page-runtime'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  fs.writeFileSync(archive, gzipSync(fs.readFileSync(tar), { level: 9 }));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
console.log(`pack-playground-assets: wrote ${archive} (${fs.statSync(archive).size} bytes)`);
