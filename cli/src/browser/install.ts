import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sharedRuntimeCacheRoot } from '../runtime/workspace.js';
import { withFileLock } from '../utils/file-lease.js';

const run = promisify(execFile);
const installLockTimeoutMs = 120_000;
const endpoints = {
  channels: 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json',
  versions: 'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json',
};
const channels = ['stable', 'beta', 'dev', 'canary'] as const;

type Download = { platform: string; url: string };
type Release = { version: string; downloads: { chrome?: Download[] } };
export type FetchJson = (url: string) => Promise<unknown>;

export interface InstalledChrome {
  version: string;
  platform: string;
  executable: string;
  url: string;
  installedAt: string;
}

/** The Chrome for Testing platform name for this machine. */
export function chromeForTestingPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const name = ({ 'darwin-arm64': 'mac-arm64', 'darwin-x64': 'mac-x64', 'linux-x64': 'linux64', 'linux-arm64': 'linux-arm64', 'win32-x64': 'win64', 'win32-ia32': 'win32' } as Record<string, string>)[`${platform}-${arch}`];
  if (!name) throw new Error(`Chrome for Testing has no build for ${platform}-${arch}`);
  return name;
}

/** The Chrome executable inside an unpacked Chrome for Testing archive. */
export function chromeExecutable(platform: string): string {
  if (platform.startsWith('mac-')) return join(`chrome-${platform}`, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
  if (platform.startsWith('win')) return join(`chrome-${platform}`, 'chrome.exe');
  return join(`chrome-${platform}`, 'chrome');
}

export const chromeRoot = (cache = sharedRuntimeCacheRoot()) => join(cache, 'chrome');

async function fetchJsonFromWeb(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} failed with ${response.status} ${response.statusText}`);
  return response.json();
}

/**
 * Resolves `latest` (the Stable channel), a channel name, or an exact version to that release's Chrome
 * download for `platform`, from the Chrome for Testing version lists.
 */
export async function resolveChromeRelease(options: { version: string; platform: string; fetchJson?: FetchJson }): Promise<{ version: string; url: string }> {
  const { platform, fetchJson = fetchJsonFromWeb } = options;
  const requested = options.version.toLowerCase();
  const channel = requested === 'latest' ? 'stable' : channels.find(name => name === requested);
  let release: Release | undefined;
  if (channel) {
    const document = await fetchJson(endpoints.channels) as { channels: Record<string, Release> };
    release = Object.entries(document.channels).find(([name]) => name.toLowerCase() === channel)?.[1];
    if (!release) throw new Error(`Chrome for Testing lists no ${channel} channel at ${endpoints.channels}`);
  } else {
    if (!/^\d+(?:\.\d+){3}$/.test(options.version)) throw new Error(`Chrome version must be latest, ${channels.join(', ')} or an exact version such as 159.0.8154.59, not ${options.version}`);
    const document = await fetchJson(endpoints.versions) as { versions: Release[] };
    release = document.versions.find(candidate => candidate.version === options.version);
    if (!release) throw new Error(`Chrome for Testing has no version ${options.version}; see ${endpoints.versions}`);
  }
  const download = release.downloads.chrome?.find(candidate => candidate.platform === platform);
  if (!download) throw new Error(`Chrome for Testing ${release.version} has no chrome download for ${platform}`);
  return { version: release.version, url: download.url };
}

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/** Chrome for Testing builds installed with `facet install chrome`, newest first. */
export function listInstalledChrome(cache = sharedRuntimeCacheRoot()): InstalledChrome[] {
  const root = chromeRoot(cache);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter(entry => /^\d+(?:\.\d+){3}$/.test(entry)).flatMap(version => {
    const manifest = join(root, version, 'chrome.json');
    if (!existsSync(manifest)) return [];
    const installed = JSON.parse(readFileSync(manifest, 'utf8')) as InstalledChrome;
    return existsSync(installed.executable) ? [installed] : [];
  }).sort((a, b) => compareVersions(b.version, a.version));
}

async function unpack(archive: string, destination: string): Promise<void> {
  // ditto keeps the app bundle's symlinks, permissions and extended attributes intact.
  if (process.platform === 'darwin') await run('ditto', ['-x', '-k', archive, destination]);
  else await run('unzip', ['-q', archive, '-d', destination]);
}

/**
 * Downloads and unpacks Chrome for Testing into `<cache>/chrome/<version>`. Renders prefer the newest
 * installed build over the system Chrome; an existing install of the same version is kept.
 */
export async function installChrome(options: { version: string; cache?: string; fetchJson?: FetchJson; report?: (line: string) => void }): Promise<InstalledChrome> {
  const { cache = sharedRuntimeCacheRoot(), report } = options;
  const platform = chromeForTestingPlatform();
  const release = await resolveChromeRelease({ version: options.version, platform, fetchJson: options.fetchJson });
  const destination = join(chromeRoot(cache), release.version);
  const existing = listInstalledChrome(cache).find(installed => installed.version === release.version);
  if (existing) { report?.(`Chrome for Testing ${release.version} is already installed`); return existing; }
  const staging = join(chromeRoot(cache), `.staging-${randomUUID()}`);
  mkdirSync(staging, { recursive: true });
  try {
    report?.(`Downloading Chrome for Testing ${release.version} (${platform}) from ${release.url}`);
    const response = await fetch(release.url);
    if (!response.ok) throw new Error(`GET ${release.url} failed with ${response.status} ${response.statusText}`);
    const archive = join(staging, 'chrome.zip');
    writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    report?.('Unpacking');
    await unpack(archive, staging);
    rmSync(archive);
    const executable = join(destination, chromeExecutable(platform));
    const staged = join(staging, chromeExecutable(platform));
    if (!existsSync(staged)) throw new Error(`The Chrome for Testing archive ${release.url} has no ${chromeExecutable(platform)}`);
    const { stdout } = await run(staged, ['--version']);
    if (!stdout.includes(release.version)) throw new Error(`${staged} reports ${stdout.trim()}, expected Chrome for Testing ${release.version}`);
    const manifest: InstalledChrome = { version: release.version, platform, executable, url: release.url, installedAt: new Date().toISOString() };
    writeFileSync(join(staging, 'chrome.json'), JSON.stringify(manifest, null, 2));
    const { published, installed } = await publishStagedInstall({ cache, version: release.version, staging });
    report?.(published ? `Installed ${installed.executable}` : `Chrome for Testing ${release.version} was installed by another process; keeping it`);
    return installed;
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

/**
 * Moves an unpacked `staging` directory (with its `chrome.json`) to `<cache>/chrome/<version>` while holding
 * that version's lock. A complete install another `facet install chrome` published first is kept; only an
 * incomplete one is replaced.
 */
export async function publishStagedInstall(options: { cache: string; version: string; staging: string }): Promise<{ published: boolean; installed: InstalledChrome }> {
  const { cache, version, staging } = options;
  const destination = join(chromeRoot(cache), version);
  return withFileLock(join(chromeRoot(cache), `.install-${version}.lock`), () => {
    const existing = listInstalledChrome(cache).find(candidate => candidate.version === version);
    if (existing) return { published: false, installed: existing };
    rmSync(destination, { recursive: true, force: true });
    renameSync(staging, destination);
    return { published: true, installed: JSON.parse(readFileSync(join(destination, 'chrome.json'), 'utf8')) as InstalledChrome };
  }, { timeoutMs: installLockTimeoutMs });
}
