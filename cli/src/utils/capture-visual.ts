import type { Page } from 'puppeteer-core';

export async function captureVisual(page: Page, selector: string): Promise<Uint8Array> {
  const element = await page.$(selector);
  if (!element) throw new Error(`Visual disappeared: ${selector}`);
  try {
    const isolation = await page.addStyleTag({ content: `body *:not(${selector}):not(${selector} *):not(:has(${selector})) { visibility: hidden !important; }` });
    try {
      return await element.screenshot({ type: 'png', omitBackground: true });
    } finally {
      await isolation.evaluate(style => style.remove());
      await isolation.dispose();
    }
  } finally {
    await element.dispose();
  }
}
