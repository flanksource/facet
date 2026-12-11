import { withViteServer } from '../src/bundler/vite-server.js';
import { Logger } from '../src/utils/logger.js';

const templatePath = process.argv[2];
if (!templatePath) throw new Error('Usage: pnpm exec oxnode cli/scripts/preview-runtime.ts <template.tsx>');
await withViteServer({ consumerRoot: process.cwd(), templatePath, data: {}, skipModules: true, logger: new Logger(false) }, async server => {
  process.stdout.write(`${JSON.stringify({ url: await server.start() })}\n`);
  await new Promise<void>(done => { process.once('SIGINT', done); process.once('SIGTERM', done); });
});
