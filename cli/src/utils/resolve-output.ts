import { statSync } from 'node:fs';
import { basename, dirname, extname } from 'path';

export function protectTemplate(template: string, outputPath: string): void {
  const output = statSync(outputPath, { throwIfNoEntry: false });
  if (!output) return;
  const source = statSync(template, { throwIfNoEntry: false });
  if (source && source.dev === output.dev && source.ino === output.ino) {
    throw new Error(`Refusing to overwrite template ${template}. Specify a different output with -o.`);
  }
}

export function resolveOutput(outputPath: string): { outputDir: string; outputName?: string } {
  if (outputPath.endsWith('/') || outputPath.endsWith('\\')) {
    return { outputDir: outputPath };
  }

  const ext = extname(outputPath);
  if (ext) {
    return { outputDir: dirname(outputPath), outputName: basename(outputPath, ext) };
  }

  return { outputDir: outputPath };
}
