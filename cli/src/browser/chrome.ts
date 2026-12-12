import { existsSync } from 'node:fs';
import puppeteer, { type Browser, type LaunchOptions } from 'puppeteer-core';
import { applySpawnedProcessPriority, buildLowPriorityCommand } from '../utils/subprocess-priority.js';
import { listInstalledChrome } from './install.js';

/** What a render needs from a browser: a pooled connection and a launched browser both provide it. */
export type RenderBrowser = Pick<Browser, 'newPage' | 'createBrowserContext'>;

/** A browser a render holds until `close`, which releases it (a pooled one keeps running). */
export type HeldBrowser = RenderBrowser & { close(): Promise<void> };

const SYSTEM_CHROME_PATHS: Record<string, string[]> = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
};

/**
 * The Chrome renders use: `PUPPETEER_EXECUTABLE_PATH`, then `CHROME_PATH`, then the newest Chrome for
 * Testing from `facet install chrome`, then the system install.
 */
export function resolveChromePath(cache?: string): string | undefined {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return listInstalledChrome(cache)[0]?.executable ?? (SYSTEM_CHROME_PATHS[process.platform] ?? []).find(existsSync);
}

export function requireChromePath(): string {
  const chromePath = resolveChromePath();
  if (!chromePath) throw new Error('Chrome/Chromium executable not found; run facet install chrome@latest, install Google Chrome, or set PUPPETEER_EXECUTABLE_PATH or CHROME_PATH');
  if (!existsSync(chromePath)) throw new Error(`Chrome executable ${chromePath} does not exist; fix PUPPETEER_EXECUTABLE_PATH or CHROME_PATH`);
  return chromePath;
}

/**
 * Chrome's own headless mode, behind the low-priority wrapper. `extraArgs` add to Puppeteer's defaults,
 * for example the profile and debugging port of a pooled instance.
 */
export async function buildBrowserLaunchOptions(options: {
  chromePath: string;
  platform?: NodeJS.Platform;
  sandbox?: boolean;
  userDataDir?: string;
  extraArgs?: string[];
}): Promise<LaunchOptions & { executablePath: string; args: string[] }> {
  const chromeArgs = await puppeteer.defaultArgs({
    headless: true,
    ...(options.userDataDir ? { userDataDir: options.userDataDir } : {}),
    args: [...(options.sandbox ? [] : ['--no-sandbox', '--disable-setuid-sandbox']), ...options.extraArgs ?? []],
  });
  const command = buildLowPriorityCommand({
    command: options.chromePath,
    args: chromeArgs,
    platform: options.platform,
  });
  return {
    executablePath: command.command,
    ignoreDefaultArgs: true,
    args: command.args,
  };
}

/** Launches a Chrome this process owns; `serve` pools these itself. One-shot renders use `acquireBrowser`. */
export async function launchBrowser(options: { sandbox?: boolean } = {}): Promise<Browser> {
  const browser = await puppeteer.launch(await buildBrowserLaunchOptions({ chromePath: requireChromePath(), ...options }));
  const process = browser.process();
  if (process?.pid !== undefined) {
    applySpawnedProcessPriority({ pid: process.pid, kill: () => process.kill() });
  }
  return browser;
}
