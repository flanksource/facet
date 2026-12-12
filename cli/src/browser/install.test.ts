import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveChromePath } from './chrome.js';
import { chromeExecutable, chromeForTestingPlatform, chromeRoot, listInstalledChrome, resolveChromeRelease, type InstalledChrome } from './install.js';

const platform = 'mac-arm64';
const download = (version: string) => ({ platform, url: `https://storage.example/${version}/${platform}/chrome-${platform}.zip` });
const documents: Record<string, unknown> = {
  'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json': {
    channels: { Stable: { version: '159.0.8154.59', downloads: { chrome: [download('159.0.8154.59')] } }, Beta: { version: '160.0.8195.19', downloads: { chrome: [download('160.0.8195.19')] } } },
  },
  'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json': {
    versions: [{ version: '148.0.7778.97', downloads: { chrome: [download('148.0.7778.97')] } }, { version: '120.0.6099.0', downloads: {} }],
  },
};
const fetchJson = async (url: string) => documents[url];

describe('resolveChromeRelease', () => {
  it.each([
    ['latest', '159.0.8154.59'],
    ['beta', '160.0.8195.19'],
    ['148.0.7778.97', '148.0.7778.97'],
  ])('resolves %s to Chrome for Testing %s for this platform', async (version, expected) => {
    expect(await resolveChromeRelease({ version, platform, fetchJson })).toEqual({ version: expected, url: download(expected).url });
  });

  it.each([
    ['159', 'an exact version such as'],
    ['1.2.3.4', 'has no version 1.2.3.4'],
    ['120.0.6099.0', 'has no chrome download for mac-arm64'],
  ])('rejects %s', async (version, message) => {
    await expect(resolveChromeRelease({ version, platform, fetchJson })).rejects.toThrow(message);
  });
});

describe('installed Chrome for Testing', () => {
  let cache: string;
  beforeEach(() => {
    mkdirSync(resolve('../.tmp'), { recursive: true });
    cache = realpathSync(mkdtempSync(resolve('../.tmp/chrome-install-')));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(cache, { recursive: true, force: true });
  });

  function install(version: string, options: { executable?: boolean } = {}): InstalledChrome {
    const local = chromeForTestingPlatform();
    const executable = join(chromeRoot(cache), version, chromeExecutable(local));
    mkdirSync(dirname(executable), { recursive: true });
    if (options.executable !== false) { writeFileSync(executable, '#!/bin/sh\n'); chmodSync(executable, 0o755); }
    const installed = { version, platform: local, executable, url: download(version).url, installedAt: '2026-12-11T00:00:00.000Z' };
    writeFileSync(join(chromeRoot(cache), version, 'chrome.json'), JSON.stringify(installed));
    return installed;
  }

  it('prefers the newest complete install over the system Chrome, and the environment over both', () => {
    install('148.0.7778.97');
    const newest = install('159.0.8154.59');
    install('160.0.8195.19', { executable: false });
    vi.stubEnv('PUPPETEER_EXECUTABLE_PATH', '');
    vi.stubEnv('CHROME_PATH', '');
    const preferred = resolveChromePath(cache);
    vi.stubEnv('CHROME_PATH', '/opt/chrome');

    expect({ listed: listInstalledChrome(cache).map(entry => entry.version), preferred, overridden: resolveChromePath(cache) })
      .toEqual({ listed: ['159.0.8154.59', '148.0.7778.97'], preferred: newest.executable, overridden: '/opt/chrome' });
  });
});
