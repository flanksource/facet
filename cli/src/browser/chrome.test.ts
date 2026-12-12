import puppeteer from 'puppeteer-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserLaunchOptions } from './chrome.js';

describe('buildBrowserLaunchOptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  it('awaits Puppeteer defaults behind the macOS priority wrappers', async () => {
    vi.stubEnv('FACET_LOW_PRIORITY', '1');
    const chromePath = '/Applications/Chromium.app/Contents/MacOS/Chromium';
    const chromeArgs = ['--headless=new', '--no-sandbox', '--disable-setuid-sandbox'];
    vi.spyOn(puppeteer, 'defaultArgs').mockResolvedValue(chromeArgs);

    await expect(buildBrowserLaunchOptions({ chromePath, platform: 'darwin' })).resolves.toEqual({
      executablePath: '/usr/bin/nice',
      ignoreDefaultArgs: true,
      args: ['-n', '10', chromePath, ...chromeArgs],
    });
  });

  it("adds a pooled instance's profile and debugging port to Chrome's headless defaults", async () => {
    vi.stubEnv('FACET_LOW_PRIORITY', '0');
    const defaults = vi.spyOn(puppeteer, 'defaultArgs').mockResolvedValue(['--headless=new']);

    await buildBrowserLaunchOptions({ chromePath: '/usr/bin/chromium', userDataDir: '/cache/profile', extraArgs: ['--remote-debugging-port=0'] });

    expect(defaults).toHaveBeenCalledWith({
      headless: true, userDataDir: '/cache/profile',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--remote-debugging-port=0'],
    });
  });
});
