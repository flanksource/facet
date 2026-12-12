import { fillPdfFormFromSchema, type JsonSchema } from '../utils/pdf-form-fill.js';
import { listSamples, readSamplePdf, readSampleSchema, readSampleData } from './samples/index.js';
import { playgroundAssets, readStaticFile, type PlaygroundAssets } from './playground-assets.js';

// Endpoints backing the Fill-PDF playground island: serve the built ES module
// bundle (entry, lazy chunks, workers), the built-in form samples, and a
// server-side fill that reuses fillPdfFormFromSchema in-process (no subprocess).

export const PLAYGROUND_FORM_PREFIX = '/playground-form/';

function badReq(message: string): Response {
  return Response.json({ error: { code: 'BAD_REQUEST', message } }, { status: 400 });
}

// fieldText reads a multipart field as text, accepting either a string field or
// an uploaded file part (so schema/data may be posted either way).
async function fieldText(v: FormDataEntryValue | null): Promise<string | undefined> {
  if (typeof v === 'string') return v;
  if (v instanceof File) return v.text();
  return undefined;
}

export async function handlePlaygroundForm(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  let relativePath: string;
  try { relativePath = decodeURIComponent(pathname.slice(PLAYGROUND_FORM_PREFIX.length)); }
  catch { return new Response('Invalid playground asset path', { status: 400 }); }
  let assets: PlaygroundAssets;
  try { assets = await playgroundAssets(); }
  catch (error) { return new Response(`Fill-PDF island unavailable: ${error instanceof Error ? error.message : String(error)}\n`, { status: 503 }); }
  const file = await readStaticFile(assets.formDir, relativePath);
  if (!file) return new Response('Playground asset not found', { status: 404 });
  return new Response(request.method === 'HEAD' ? null : new Uint8Array(file.bytes), {
    headers: { 'content-type': file.contentType, 'cache-control': 'no-cache' },
  });
}

export function handleFillSamples(): Response {
  return Response.json(listSamples());
}

export function handleFillSampleSchema(id: string): Response {
  const schema = readSampleSchema(id);
  if (!schema) return Response.json({ error: { code: 'NOT_FOUND', message: `unknown sample ${id}` } }, { status: 404 });
  return new Response(schema, { headers: { 'content-type': 'application/json; charset=utf-8' } });
}

export function handleFillSampleData(id: string): Response {
  const data = readSampleData(id);
  // A sample without example data is valid — return an empty object.
  return new Response(data ?? '{}', { headers: { 'content-type': 'application/json; charset=utf-8' } });
}

// handleFillPdf fills a blank AcroForm PDF from form data using a JSON Schema's
// x-pdf-field annotations. Multipart fields: `schema` (JSON), `data` (JSON), and
// either a `pdf` file part or a `sample` id naming a built-in form.
export async function handleFillPdf(request: Request): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return badReq('expected multipart/form-data with schema, data and pdf|sample');
  }

  const schemaRaw = await fieldText(form.get('schema'));
  const dataRaw = await fieldText(form.get('data'));
  if (schemaRaw === undefined || dataRaw === undefined) {
    return badReq('schema and data fields are required');
  }
  let schema: JsonSchema;
  let data: unknown;
  try {
    schema = JSON.parse(schemaRaw) as JsonSchema;
  } catch {
    return badReq('schema is not valid JSON');
  }
  try {
    data = JSON.parse(dataRaw);
  } catch {
    return badReq('data is not valid JSON');
  }

  let pdfBytes: Uint8Array | undefined;
  const pdf = form.get('pdf');
  if (pdf instanceof File) {
    pdfBytes = new Uint8Array(await pdf.arrayBuffer());
  } else {
    const sample = form.get('sample');
    if (typeof sample === 'string' && sample) {
      pdfBytes = readSamplePdf(sample);
      if (!pdfBytes) return badReq(`unknown sample ${sample}`);
    }
  }
  if (!pdfBytes) return badReq("provide a 'pdf' file part or a 'sample' id");

  try {
    const result = await fillPdfFormFromSchema(pdfBytes, schema, data);
    return new Response(Buffer.from(result.bytes), {
      headers: {
        'content-type': 'application/pdf',
        'cache-control': 'no-store',
        'X-Fill-Count': String(result.filledCount),
        'X-Fill-Skipped': String(result.skippedCount),
        'X-Fill-Warnings': String(result.warnings.length),
      },
    });
  } catch (e) {
    return Response.json(
      { error: { code: 'FILL_FAILED', message: e instanceof Error ? e.message : String(e) } },
      { status: 500 },
    );
  }
}
