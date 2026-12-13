import { describe, expect, it } from 'vitest';
import { frameRenderError } from './page-runtime-worker.js';

const fingerprint = '1c38dd71e942c51abad8a7bcdf403aa421974aeeae961af8a1b3fbccf09dab04';

describe('frameRenderError', () => {
  it('marks an import the runtime does not provide as unsupported, without the source fingerprint and revision', () => {
    const error = frameRenderError({
      file: `${fingerprint}/node-api/Report.tsx`,
      phase: 'link',
      message: `/src/${fingerprint}/node-api/Report.tsx?revision=7339d65d-ae45&page=${fingerprint}%2Fnode-api%2FReport.tsx:1: import node:os is outside the library set; allowed packages: react`,
    });
    expect({ code: error.code, status: error.statusCode, message: error.message }).toEqual({
      code: 'BROWSER_UNSUPPORTED', status: 422,
      message: 'node-api/Report.tsx: link: node-api/Report.tsx:1: import node:os is outside the library set; allowed packages: react',
    });
  });

  it('reports a failure while rendering as a render failure', () => {
    const error = frameRenderError({ file: `${fingerprint}/Report.tsx`, phase: 'render', message: 'title is undefined' });
    expect({ code: error.code, message: error.message }).toEqual({ code: 'RENDER_FAILED', message: 'Report.tsx: render: title is undefined' });
  });
});
