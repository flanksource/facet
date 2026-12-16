import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renderTemplateHTML } from '../generators/html.js';
import { acquireBrowser } from '../browser/pool.js';
import { generatePNGBuffer } from '../utils/png-generator.js';
import { inspectDiagram } from './diagram-checks.js';
import { cwdRelativePath } from './external-paths.js';
import type { LintIssue } from './types.js';

export interface DiagramRenderer {
  render(file: string, cwd: string, outputDir: string, report: (issue: LintIssue) => void): Promise<{ pngPath: string; arrows: string[] }>;
}
export const defaultDiagramRenderer: DiagramRenderer = {
  async render(file, cwd, outputDir, report) {
    const outputName = `facet-lint-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const { html } = await renderTemplateHTML({ options: { template: file, outputDir, outputName, outputNameField: '', validate: false, verbose: false, live: true } });
    await mkdir(outputDir, { recursive: true });
    const browser = await acquireBrowser();
    try {
      const arrows: string[] = [];
      const png = await generatePNGBuffer(browser, html, { selector: 'body', inspect: async page => {
        const inspection = await inspectDiagram(page);
        arrows.push(...inspection.arrows);
        for (const issue of inspection.issues) report({ ...issue, file: cwdRelativePath(cwd, file) });
      } });
      const path = join(outputDir, `${outputName}.png`);
      await writeFile(path, png);
      return { pngPath: path, arrows };
    } finally { await browser.close(); }
  },
};
export async function createDiagramTempDir(): Promise<string> { return mkdtemp(join(tmpdir(), 'facet-lint-diagrams-')); }
