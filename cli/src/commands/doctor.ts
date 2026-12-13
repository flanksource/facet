/**
 * `facet doctor` — environment preflight.
 *
 * Catches the common classes of failure that send users into minified stack
 * traces: wrong-arch native bindings, missing pnpm, missing Chromium,
 * CLI↔declared-facet version drift, and private-registry
 * auth leakage into .facet/.
 */

import { $ } from '../utils/shell.js';
import { existsSync, readFileSync, appendFileSync } from 'fs';
import { spawnSync } from 'node:child_process';
import { join } from 'path';
import chalk from 'chalk';
import semver from 'semver';
import { Logger } from '../utils/logger.js';
import { resolvePackageManager } from '../utils/package-manager.js';
import { resolveChromePath } from '../browser/chrome.js';
import { inspectBrowserInstances } from '../browser/pool.js';
import { inspectLocalServers } from '../server/local-server.js';
import { VERSION } from '../version-generated.js';
import { assetPath } from '../utils/assets.js';
import { loadSharp } from '../utils/sharp.js';
import {
  checkActiveRuntime, fixGlobalModuleStore, checkNativeBindings, checkOxcNode, checkTailwindBin,
  inspectRuntimes, renderRuntimeInventory, type RuntimeInspection,
} from './doctor-runtime.js';

type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CheckResult {
  id: string;
  name: string;
  status: CheckStatus;
  message: string;
  hint?: string;
}

interface DoctorOptions {
  consumerRoot: string;
  verbose: boolean;
  json: boolean;
  fix?: boolean;
  skipModules?: boolean;
}


type CheckFn = (consumerRoot: string) => CheckResult | Promise<CheckResult>;

// Ordered registry — same sequence as the human-readable output below.
const CHECK_REGISTRY: ReadonlyArray<readonly [string, CheckFn]> = [
  ['node-version', () => checkNodeVersion()],
  ['architecture', () => checkArchitecture()],
  ['pnpm', (root) => checkPnpm(root)],
  ['native-bindings', () => checkNativeBindings()],
  ['chromium', () => checkChromium()],
  ['browser-pool', () => checkBrowserPool()],
  ['local-server', () => checkLocalServers()],
  ['git', () => checkGit()],
  ['tar', () => checkTar()],
  ['oxc-node', () => checkOxcNode()],
  ['tailwindcss', () => checkTailwindBin()],
  ['sharp', () => checkSharp()],
  ['facet-version', (root) => checkFacetVersionAlignment(root)],
  ['npmrc-leakage', (root) => checkNpmrcLeakage(root)],
];

async function runAllChecks(consumerRoot: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const [, fn] of CHECK_REGISTRY) {
    results.push(await fn(consumerRoot));
  }
  return results;
}

async function runCheckById(id: string, consumerRoot: string): Promise<CheckResult | undefined> {
  const entry = CHECK_REGISTRY.find(([k]) => k === id);
  return entry ? await entry[1](consumerRoot) : undefined;
}

export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreflightError';
  }
}

/**
 * Verify the external tools a command needs are present before doing any work,
 * aggregating every problem into one actionable error instead of failing deep
 * in the render pipeline. A required check that is not `pass` (missing tool,
 * wrong arch, ...) blocks. `run` is injectable for testing.
 */
export async function preflight(
  requiredIds: string[],
  consumerRoot: string,
  run: (id: string, root: string) => Promise<CheckResult | undefined> = runCheckById,
): Promise<void> {
  const failures: CheckResult[] = [];
  for (const id of requiredIds) {
    const result = await run(id, consumerRoot);
    if (!result) {
      failures.push({
        id,
        name: id,
        status: 'fail',
        message: 'Required check is not registered',
        hint: 'Update CHECK_REGISTRY to include this preflight check.',
      });
    } else if (result.status !== 'pass') {
      failures.push(result);
    }
  }
  if (failures.length === 0) return;

  const lines = failures.map(f => {
    const hint = f.hint ? `\n      ${f.hint}` : '';
    return `  ✗ ${f.name}: ${f.message}${hint}`;
  });
  const noun = failures.length === 1 ? 'dependency is' : 'dependencies are';
  throw new PreflightError(
    `${failures.length} required ${noun} missing or misconfigured:\n\n` +
    `${lines.join('\n')}\n\n` +
    'Run `facet doctor` for a full environment report.',
  );
}

export async function runDoctor(options: DoctorOptions): Promise<number> {
  const logger = new Logger(options.verbose);
  let results = await runAllChecks(options.consumerRoot);
  results.push(await checkActiveRuntime());

  if (options.fix) {
    const globalIndex = results.findIndex(result => result.id === 'global-modules');
    if (options.skipModules && globalIndex >= 0 && results[globalIndex].status === 'fail') {
      results[globalIndex] = await fixGlobalModuleStore();
    }
    const fixLogger = options.json ? { info: (message: string) => console.error(message), warn: (message: string) => logger.warn(message) } : logger;
    results = await applyFixes(results, options.consumerRoot, fixLogger);
  }

  const { runtimes, warnings } = await inspectRuntimes();
  if (warnings.length) results.push({
    id: 'runtime-inventory', name: 'Runtime inventory', status: 'warn',
    message: `${warnings.length} issue(s) while inspecting runtimes`,
    hint: warnings.join('\n  '),
  });

  if (options.json) {
    process.stdout.write(JSON.stringify({ results, runtimes }, null, 2) + '\n');
  } else {
    renderHuman(results, runtimes, logger);
  }

  return results.some(r => r.status === 'fail') ? 1 : 0;
}




type FixLogger = Pick<Logger, 'info' | 'warn'>;

async function applyFixes(results: CheckResult[], consumerRoot: string, logger: FixLogger): Promise<CheckResult[]> {
  const fixed = [...results];
  for (let i = 0; i < fixed.length; i++) {
    const r = fixed[i];
    if (r.status !== 'fail') continue;
    const after = await tryFix(r.id, consumerRoot, logger);
    if (after) fixed[i] = after;
  }
  return fixed;
}

async function tryFix(id: string, consumerRoot: string, logger: FixLogger): Promise<CheckResult | undefined> {
  switch (id) {
    case 'pnpm': {
      logger.info('[fix] running `corepack enable pnpm`');
      try { await $`corepack enable pnpm`.quiet(); } catch (err) {
        logger.warn(`[fix] corepack enable pnpm failed: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      }
      return await runCheckById('pnpm', consumerRoot);
    }
    case 'chromium': {
      logger.info('[fix] running `npx puppeteer browsers install chrome`');
      try { await $`npx puppeteer browsers install chrome`.quiet(); } catch (err) {
        logger.warn(`[fix] puppeteer install failed: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      }
      return await runCheckById('chromium', consumerRoot);
    }
    case 'npmrc-leakage': {
      const gitignore = join(consumerRoot, '.gitignore');
      if (!existsSync(gitignore)) {
        logger.warn(`[fix] no .gitignore at ${gitignore}; not creating one automatically`);
        return undefined;
      }
      const current = readFileSync(gitignore, 'utf-8');
      const hasEntry = current.split(/\r?\n/).some(line => {
        const t = line.trim();
        return t === '.facet' || t === '.facet/' || t === '/.facet' || t === '/.facet/';
      });
      if (!hasEntry) {
        const sep = current.endsWith('\n') ? '' : '\n';
        appendFileSync(gitignore, `${sep}.facet/\n`);
        logger.info(`[fix] appended \`.facet/\` to ${gitignore}`);
      } else {
        logger.info(`[fix] .gitignore already lists .facet — nothing to append`);
      }
      return await runCheckById('npmrc-leakage', consumerRoot);
    }
    case 'global-modules':
      return undefined;
    default:
      // node-version, architecture, facet-package-path, facet-version: not auto-fixable.
      logger.warn(`[fix] ${id}: manual fix required`);
      return undefined;
  }
}

function renderHuman(results: CheckResult[], runtimes: RuntimeInspection[], logger: Logger): void {
  for (const r of results) {
    const mark = r.status === 'pass'
      ? chalk.green('✓')
      : r.status === 'warn'
        ? chalk.yellow('⚠')
        : chalk.red('✗');
    logger.log(`${mark} ${chalk.bold(r.name)}: ${r.message}`);
    if (r.hint) logger.log(`  ${chalk.gray('→')} ${chalk.gray(r.hint)}`);
  }
  renderRuntimeInventory(runtimes, logger);
  const failed = results.filter(r => r.status === 'fail').length;
  const warned = results.filter(r => r.status === 'warn').length;
  if (failed > 0) {
    logger.error(`${failed} check(s) failed, ${warned} warning(s)`);
  } else if (warned > 0) {
    logger.warn(`All checks passed with ${warned} warning(s)`);
  } else {
    logger.success('All checks passed');
  }
}

function checkNodeVersion(): CheckResult {
  const required = readRootEnginesNode();
  const current = process.versions.node;
  if (!required) {
    return {
      id: 'node-version',
      name: 'Node version',
      status: 'pass',
      message: `${current} (no engines.node declared in facet root; skipping check)`,
    };
  }
  if (semver.satisfies(current, required)) {
    return {
      id: 'node-version',
      name: 'Node version',
      status: 'pass',
      message: `${current} satisfies facet's requirement ${required}`,
    };
  }
  return {
    id: 'node-version',
    name: 'Node version',
    status: 'fail',
    message: `${current} does not satisfy facet's requirement ${required}`,
    hint: `Upgrade Node: \`nvm install ${required}\` or equivalent.`,
  };
}

function readRootEnginesNode(): string | undefined {
  try {
    const raw = readFileSync(assetPath('package.json'), 'utf-8');
    const pkg = JSON.parse(raw);
    return pkg?.engines?.node;
  } catch {
    return undefined;
  }
}

function checkArchitecture(): CheckResult {
  const arch = process.arch;
  const platform = process.platform;
  // Rosetta detection: process.arch reports x64 but the machine reports arm64.
  // best effort — `uname` may be absent on some platforms.
  let hostArch: string = arch;
  try {
    hostArch = (spawnSync('uname', ['-m'], { encoding: 'utf-8' }).stdout ?? '').trim();
  } catch { /* fall through */ }

  const rosetta = platform === 'darwin' && arch === 'x64' && hostArch === 'arm64';
  if (rosetta) {
    return {
      id: 'architecture',
      name: 'Architecture',
      status: 'fail',
      message: `Running under Rosetta: process.arch=${arch}, host=${hostArch}`,
      hint: 'Install an arm64 Node (`nvm install --lts --arch arm64`) and re-run without Rosetta.',
    };
  }
  return {
    id: 'architecture',
    name: 'Architecture',
    status: 'pass',
    message: `${platform}/${arch}`,
  };
}

async function checkPnpm(consumerRoot: string): Promise<CheckResult> {
  try {
    const pm = await resolvePackageManager(consumerRoot);
    return {
      id: 'pnpm',
      name: 'pnpm',
      status: 'pass',
      message: `pnpm ${pm.version}`,
    };
  } catch (err) {
    return {
      id: 'pnpm',
      name: 'pnpm',
      status: 'warn',
      message: err instanceof Error ? err.message : String(err),
      hint: 'Required only to prepare a new custom dependency set. Install: `npm i -g pnpm` or `corepack enable`.',
    };
  }
}


function checkChromium(): CheckResult {
  const chromePath = resolveChromePath();
  if (chromePath && existsSync(chromePath)) {
    return {
      id: 'chromium',
      name: 'Chromium',
      status: 'pass',
      message: chromePath,
    };
  }
  return {
    id: 'chromium',
    name: 'Chromium',
    status: 'fail',
    message: 'No Chromium/Chrome binary resolvable via PUPPETEER_EXECUTABLE_PATH, CHROME_PATH, or system paths',
    hint: 'Run `facet install chrome@latest`, install Google Chrome, or set PUPPETEER_EXECUTABLE_PATH=/path/to/chrome. The facet Docker image ships Chromium.',
  };
}


export async function checkBrowserPool(options: { cache?: string; now?: number } = {}): Promise<CheckResult> {
  const id = 'browser-pool';
  const name = 'Pooled browsers';
  const instances = await inspectBrowserInstances(options);
  if (!instances.length) return { id, name, status: 'pass', message: 'none running; the next render starts one' };
  const lines = instances.map(({ instance, version, pages, expired, problems }) => {
    const state = [
      version ?? 'version unknown',
      `up ${Math.round(instance.ageMs / 60_000)}m${expired ? ' (due for recycling)' : ''}`,
      `${instance.leases} lease(s)`,
      ...pages === undefined ? [] : [`${pages} open page(s)`],
      `DevTools ${new URL(instance.wsEndpoint).host}`,
    ].join(', ');
    return `pid ${instance.pid} ${problems.length ? `✗ ${problems.join('; ')}` : 'ok'} — ${state}`;
  });
  const unhealthy = instances.filter(({ problems }) => problems.length).length;
  const message = `${instances.length} instance(s)${unhealthy ? `, ${unhealthy} unhealthy` : ''}\n    ${lines.join('\n    ')}`;
  return unhealthy
    ? { id, name, status: 'warn', message, hint: 'Run `facet browsers stop --all` to close them; the next render starts a fresh Chrome.' }
    : { id, name, status: 'pass', message };
}

export async function checkLocalServers(options: { cache?: string; now?: number } = {}): Promise<CheckResult> {
  const id = 'local-server';
  const name = 'Local render servers';
  const servers = await inspectLocalServers(options);
  if (!servers.length) return { id, name, status: 'pass', message: 'none running; the next `facet pdf` starts one' };
  const now = options.now ?? Date.now();
  const lines = servers.map(({ record, idleMs, problems }) => {
    const state = [
      `Facet ${record.version}${record.version === VERSION ? '' : ' (not this CLI\'s)'}`,
      `up ${Math.round((now - record.startedAt) / 60_000)}m`,
      ...idleMs === undefined ? [] : [`idle ${Math.round(idleMs / 60_000)}m`],
      record.socket,
    ].join(', ');
    return `pid ${record.pid} ${problems.length ? `✗ ${problems.join('; ')}` : 'ok'} — ${state}`;
  });
  const unhealthy = servers.filter(({ problems }) => problems.length).length;
  const message = `${servers.length} server(s)${unhealthy ? `, ${unhealthy} unhealthy` : ''}\n    ${lines.join('\n    ')}`;
  return unhealthy
    ? { id, name, status: 'warn', message, hint: 'Run `facet server stop`; it clears servers that exited and lists any that still hold a pid.' }
    : { id, name, status: 'pass', message };
}

function checkFacetVersionAlignment(consumerRoot: string): CheckResult {
  const consumerPkg = join(consumerRoot, 'package.json');
  if (!existsSync(consumerPkg)) {
    return { id: 'facet-version', name: 'facet version alignment', status: 'pass', message: 'no consumer package.json' };
  }
  try {
    const pkg = JSON.parse(readFileSync(consumerPkg, 'utf-8'));
    const declared = pkg.dependencies?.['@flanksource/facet'] ?? pkg.devDependencies?.['@flanksource/facet'];
    if (!declared) {
      return {
        id: 'facet-version',
        name: 'facet version alignment',
        status: 'pass',
        message: `no declared dep (CLI ${VERSION})`,
      };
    }
    if (declared.startsWith('file:') || declared.startsWith('link:') || declared.startsWith('portal:') || declared.startsWith('workspace:')) {
      return {
        id: 'facet-version',
        name: 'facet version alignment',
        status: 'pass',
        message: `consumer uses local path "${declared}" (CLI ${VERSION})`,
      };
    }
    const coerced = semver.coerce(declared);
    if (!coerced) {
      return {
        id: 'facet-version',
        name: 'facet version alignment',
        status: 'warn',
        message: `declared range "${declared}" not parseable; can't compare against CLI ${VERSION}`,
      };
    }
    if (semver.major(coerced) !== semver.major(VERSION)) {
      return {
        id: 'facet-version',
        name: 'facet version alignment',
        status: 'warn',
        message: `CLI is ${VERSION} but consumer declares "${declared}" — major mismatch`,
        hint: 'Align the version pin with the CLI you run, or render a local checkout as a linked runtime (facet runtime default <checkout> --link).',
      };
    }
    return {
      id: 'facet-version',
      name: 'facet version alignment',
      status: 'pass',
      message: `declared "${declared}", CLI ${VERSION}`,
    };
  } catch (err) {
    return {
      id: 'facet-version',
      name: 'facet version alignment',
      status: 'warn',
      message: `failed to read consumer package.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function checkNpmrcLeakage(consumerRoot: string): CheckResult {
  const facetNpmrc = join(consumerRoot, '.facet', '.npmrc');
  if (!existsSync(facetNpmrc)) {
    return { id: 'npmrc-leakage', name: '.facet/.npmrc leakage', status: 'pass', message: 'no .facet/.npmrc yet' };
  }
  let raw = '';
  try {
    raw = readFileSync(facetNpmrc, 'utf-8');
  } catch {
    return { id: 'npmrc-leakage', name: '.facet/.npmrc leakage', status: 'warn', message: 'could not read .facet/.npmrc' };
  }
  const hasSecret = /_authToken|_password|_auth|certfile|keyfile/.test(raw);
  if (!hasSecret) {
    return { id: 'npmrc-leakage', name: '.facet/.npmrc leakage', status: 'pass', message: 'no auth tokens detected' };
  }
  const gitignore = join(consumerRoot, '.gitignore');
  let ignored = false;
  try {
    if (existsSync(gitignore)) {
      const g = readFileSync(gitignore, 'utf-8');
      ignored = g.split(/\r?\n/).some(line => {
        const t = line.trim();
        return t === '.facet' || t === '.facet/' || t === '/.facet' || t === '/.facet/';
      });
    }
  } catch { /* noop */ }
  if (!ignored) {
    return {
      id: 'npmrc-leakage',
      name: '.facet/.npmrc leakage',
      status: 'fail',
      message: '.facet/.npmrc has auth tokens but `.facet/` is not gitignored',
      hint: 'Add `.facet/` to .gitignore before committing.',
    };
  }
  return {
    id: 'npmrc-leakage',
    name: '.facet/.npmrc leakage',
    status: 'pass',
    message: 'auth tokens present but .facet/ is gitignored',
  };
}

// Optional/lazy-binary probes. Each WARNs (never FAILs) on missing because
// the binary is only required for a specific facet workflow.

async function probeOptionalBin(name: string, args: string[]): Promise<{ ok: true; output: string } | { ok: false }> {
  try {
    const out = await $`${name} ${args}`.quiet();
    return { ok: true, output: out.stdout.toString().trim() };
  } catch {
    return { ok: false };
  }
}

async function checkGit(): Promise<CheckResult> {
  const probe = await probeOptionalBin('git', ['--version']);
  if (probe.ok) {
    return { id: 'git', name: 'git', status: 'pass', message: probe.output };
  }
  return {
    id: 'git',
    name: 'git',
    status: 'warn',
    message: 'not on PATH',
    hint: 'Required only for `github:` / `https://` template refs. Install: `brew install git` / `apt install git`.',
  };
}

async function checkTar(): Promise<CheckResult> {
  const probe = await probeOptionalBin('tar', ['--version']);
  if (probe.ok) {
    return { id: 'tar', name: 'tar', status: 'pass', message: probe.output.split('\n')[0] };
  }
  return {
    id: 'tar',
    name: 'tar',
    status: 'warn',
    message: 'not on PATH',
    hint: 'Required to extract the installed runtime and remote template archives.',
  };
}


/**
 * Loads sharp the same way `--autocrop` does, so a resolvable-but-broken native
 * binding is reported here rather than mid-render.
 */
async function checkSharp(): Promise<CheckResult> {
  try {
    const sharp = await loadSharp({ rendering: true });
    return {
      id: 'sharp',
      name: 'sharp',
      status: 'pass',
      message: `${sharp.versions.sharp} (libvips ${sharp.versions.vips})`,
    };
  } catch (error) {
    return {
      id: 'sharp',
      name: 'sharp',
      status: 'warn',
      message: error instanceof Error ? error.message.split('\n')[0] : String(error),
      hint: 'Reinstall Facet with its matching platform runtime.',
    };
  }
}
