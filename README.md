<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/flanksource/facet/main/assets/brand/source/facet-horizontal-reversed.svg">
    <img src="https://raw.githubusercontent.com/flanksource/facet/main/assets/brand/source/facet-horizontal.svg" alt="facet" width="300">
  </picture>
</p>

# @flanksource/facet

Build beautiful, print-ready datasheets and PDFs from React templates.

**@flanksource/facet** is a framework for creating professional datasheets, reports, and documentation using React components. It provides a rich component library optimized for print and browser rendering, along with a CLI for building HTML, PDF, PNG, editable Word documents (DOCX), and PowerPoint presentations (PPTX).

## Features

- 📄 **Print-optimized components** - 47+ components designed for professional datasheets
- 🎨 **React & TypeScript** - Full type safety and modern React patterns
- 🔧 **Zero-config CLI** - Build HTML, PDF, PNG, DOCX, and PPTX with a single command
- 🔗 **Component imports** - `import { StatCard } from '@flanksource/facet'`
- ⚡ **Fast builds** - Powered by Vite with smart caching
- 📦 **Shared runtimes** - installed toolchain and dependency caches outside your projects
- 🔀 **Live diagrams** - Box-and-arrow diagrams baked to static SVG via `// @live`

## Installation

### Option 1: npm (recommended)

```bash
npm install -g @flanksource/facet-cli
# or: pnpm add -g @flanksource/facet-cli
```

This installs the `facet` command, which runs on Node.js (>=24), and a matching platform runtime containing precompiled libraries and the rendering toolchain. Default rendering needs no pnpm or registry access after installation. New custom dependency sets require pnpm once, then reuse a shared cache. PDF, PNG, DOCX and PPTX also need system Chrome/Chromium; archive extraction requires `tar`. Run `facet doctor` to check the environment. For a Node-free installation, use the standalone binary below.

### Option 2: Standalone binary

Download the binary for your platform from [GitHub Releases](https://github.com/flanksource/facet/releases):

- **Linux (x64)**: `facet-linux-x64`
- **Linux (arm64)**: `facet-linux-arm64`
- **macOS (Apple Silicon)**: `facet-macos-arm64`

Make it executable and put it on your `PATH` (substitute the file you downloaded):
```bash
chmod +x facet-linux-x64
sudo mv facet-linux-x64 /usr/local/bin/facet
```

## Quick Start

### 1. Create a Template

Create a file `MyDatasheet.tsx` in your project:

```tsx
import React from 'react';
import {
  Document,
  Header,
  Page,
  StatCard,
  Section,
  BulletList
} from '@flanksource/facet';

export default function MyDatasheet() {
  return (
    <Document>
      <Header
        title="Mission Control Platform"
        subtitle="Cloud-Native Observability & Incident Management"
      />

      <Page>
        <Section title="Key Metrics">
          <div className="grid grid-cols-3 gap-4">
            <StatCard label="Response Time" value="< 2min" />
            <StatCard label="Uptime" value="99.99%" />
            <StatCard label="Incidents Resolved" value="1,247" />
          </div>
        </Section>

        <Section title="Key Features">
          <BulletList items={[
            'Real-time incident detection and alerting',
            'Automated runbook execution',
            'Multi-cloud observability',
            'Integrated ChatOps workflows'
          ]} />
        </Section>
      </Page>
    </Document>
  );
}
```

### 2. Build HTML Output

```bash
facet html MyDatasheet.tsx -o ./dist
```

This creates:
- Print-ready HTML with embedded styles
- Scoped HTML for embedding in docs (use `--css-scope` for a custom prefix)
- `.facet/` - Build cache directory (can be gitignored)

### 3. Generate PDF

```bash
facet pdf MyDatasheet.tsx
```

### 4. Export editable Word documents and PowerPoint slides

```bash
facet docx examples/office/Report.tsx -d examples/office/data.json -o output/report.docx
facet pptx examples/office/Report.tsx -d examples/office/data.json -o output/report.pptx
facet docx report.md -o output/
facet pptx report.mdx --font-size 20 -o output/
```

Both commands accept the shared render flags, data loaders, JSON Schema validation, classification policies, remote templates, and `--facet-url`. They require Chrome/Chromium locally; a remote Facet server supplies the browser when `FACET_URL` is set. `generateDOCX(options)` and `generatePPTX(options)` are also exported from `@flanksource/facet/cli`. The render API accepts `format: "docx"` or `format: "pptx"` and returns the usual result URL.

DOCX preserves editable headings, paragraphs, rich text, links, lists, code, and tables. `<Page>` provides section sizes and margins, while Word flows content across physical pages. Headers, footers, figures, and diagram components are captured as paired PDF and PNG assets in the browser. Word receives EMF pictures containing the original PDF bytes and a bitmap display representation, matching Word's PDF insertion format. Figures include their captions and legends, and page numbers remain native Word fields. Vector rendering and selectable diagram text in exported PDFs depend on the viewer's support for the embedded PDF representation. Flex and grid columns use native layout tables; data tables retain cell padding, borders, merges and vertical alignment.

`TableOfContents` exports native Word TOC and page-reference fields for its automatic targets. Accept Word's field-update prompt or use **References → Update Table** after pagination. Explicit page labels remain literal text. See [the Office examples](examples/office/README.md) for a runnable TOC, headers, footers and tables.

PPTX reflows content into 16:9 slides by default, or 4:3 when the template selects `pageSize="powerpoint-standard"`. `powerpoint-wide` explicitly selects 16:9. Use one PowerPoint size per deck. The default body size is 18pt. Each `<Page>` starts a slide; long text and tables continue across slides without shrinking text. Table column headers repeat, merged row groups stay together, and cells retain padding, vertical alignment, and per-side solid/dashed borders. Contents entries show their destination slide numbers and link to them after pagination. Headers and footers retain editable text, backgrounds, borders and page numbers. Headings stay with following content, and column groups stay together. An indivisible group that cannot fit produces an actionable error. Use `--font-size` to change the type scale.

Put speaker notes inside a `<Page>` with `<SlideNotes>`. Notes are a [classified region](#classified-regions) with `audience="presenter"` (override with the `audience` prop): render with `--allow audience=presenter` to carry them, or another audience such as `--allow audience=attendee` to remove them; a render with no `audience` policy fails. When permitted, `facet pptx` writes them to that slide's notes page (the first slide when a long page continues onto more). `facet html` (and the render API's `html` format) shows them as a collapsible "Speaker notes" pill in the page's bottom-right corner that opens into a notes card; themes move it with the `--facet-slide-notes-right` and `--facet-slide-notes-bottom` CSS properties. PDF, PNG and DOCX output omit them. Each paragraph or list item becomes one line of notes:

```tsx
<Page>
  <h1>Decisions requested</h1>
  <SlideNotes>
    <p>Ask for D1–D3 first.</p>
    <p>D4 can wait for the next review.</p>
  </SlideNotes>
</Page>
```

PPTX embeds complex visuals as images. DOCX embeds figures and diagram components as PDF-in-EMF pictures; ordinary images, SVG logos, and canvas captures remain images.

Choose how figures and diagrams are inserted with `--embed-format` and `--embed-size` on `facet pdf`, `facet docx` and `facet pptx`:

| Flag | Values | Default |
| --- | --- | --- |
| `--embed-format` | `pdf` (vector; PDF-in-EMF for Office) or `png` (raster) | `pdf` for pdf and docx, `png` for pptx |
| `--embed-size` | `1x`, `2x`, `3x`, `4x` device pixels per CSS pixel for PNG captures, including the EMF fallback bitmap | `2x` |

```bash
facet pptx deck.mdx --live --embed-format pdf -o output/     # vector diagrams in PowerPoint
facet pdf report.mdx --live --embed-format png --embed-size 3x -o output/
```

`facet pdf --embed-format png` rasterizes each outermost figure, `<FitFrame>` and diagram (captions included) and keeps the remaining text vector; `--embed-size` without `--embed-format png` is rejected for PDF because it would have no effect. Office layout can differ from PDF and browser output. Interactive controls and unsupported content fail explicitly. Configure sizes and chrome in the template; PDF encryption/signing and PNG capture options do not apply. The playground provides Office downloads alongside a labeled HTML source preview. See [the runnable Office example](examples/office/README.md).

### 5. Export Markdown with linked images

```bash
facet gfm examples/markdown/Review.tsx -o output/review.md
facet pdf output/review.md --skip-modules -o output/review.pdf
facet gfm-azure-devops examples/markdown/Review.tsx -o output/comment.md
```

Both commands write one UTF-8 Markdown file per template. Images are stored next to it in `<name>.images/`, with identical images sharing a file. Keep that directory beside the Markdown when moving it. Headings, links, lists, checkboxes, code and tables remain editable. Facet reads columns in document order and omits print headers, footers and speaker notes. Use `--live` for diagrams and the usual `--allow` flags for classified regions.

`gfm` writes GitHub alerts. `gfm-azure-devops` writes bold labels in blockquotes for pull request comments. Neither command posts comments. Charts, diagrams, canvas and SVG content become PNGs. For a single self-contained file, use `--inline`. Hosted PR viewers may block Base64 images.

Use `--markdown-style auto` (the default) for platform formatting. GitHub gets emphasized badges, native color previews and LaTeX progress bars. Azure DevOps gets inline badge and table colors and Unicode bars. Each bar includes a numeric value. Use `--markdown-style portable` for the shared subset, including Unicode progress, bold callout labels, aligned tables, sized images and collapsible sections. The render API accepts `markdownStyle` with the same values. HTTP(S) images remain external in both modes.

Components can supply semantic hints through `data-markdown-kind` (badge, status, progress or callout), `data-markdown-tone`, `data-markdown-symbol` and `data-markdown-text`. Use `data-markdown-code` for inline code or `data-markdown-fence` with `data-markdown-language` for a block. Use `data-markdown-math` for color and symbol expressions or `data-markdown-color` for a color literal. Keep hints inside the same classified region as the content. The exporter only processes the permitted DOM.

The versioned matrix lives in `cli/src/markdown/capabilities.json`. Regenerate Clicky's Go profile with `node cli/scripts/markdown-capabilities.mjs ../clicky` and verify it with `node cli/scripts/markdown-capabilities.mjs ../clicky --check`. Select `api.MarkdownPlatformGitHub` or `api.MarkdownPlatformAzureDevOps` in `api.MarkdownOptions.Platform`.

When rendering Markdown or MDX to PDF, Facet resolves relative images from the document's directory and embeds them in the PDF. Keep images inside the template project. The PDF uses the Markdown theme and reflows the content, so page breaks may differ from the original TSX.

Components can provide plain text with `data-markdown-text`, inline code with `data-markdown-code`, or a fenced code block with `data-markdown-fence`. The exporter treats the attribute value as literal content. Add `data-markdown-layout=""` on a container to separate flex and grid items, convert simple monospace spans to code and omit small decorative SVGs. Wrap restricted content in `Classified` so the same access policy applies before export.

To prepare a comment, run `gavel pr comment 42 --body-file output/comment.md --dry-run` in the target repository. Remove `--dry-run` to upload the local images and post the comment with hosted links.

Use `generateGFM` or `generateGFMAzureDevOps` from `@flanksource/facet/cli` with the same template and output options. Set `inlineImages: true` to embed images. The server transports a self-contained `text/markdown` result. The remote CLI writes linked files by default, just like the local CLI.

### Render PNG/PDF in multiple sizes

Use repeatable `--sizes` with exact presets or quoted globs. Facet lays out every variant at its selected size and appends the size to the filename:

```bash
facet png examples/page-sizes/Canvas.tsx --sizes 'facebook-*' --sizes 'linkedin-*' -o out/campaign.png
facet pdf examples/page-sizes/Canvas.tsx --sizes 'google-ads-*' -o out/campaign.pdf
```

Outputs include `campaign-facebook-square.png` and `campaign-google-ads-300x250.pdf`. Selections override template page sizes and work with remote rendering. See [multi-size rendering](docs/page-sizes.md#render-multiple-sizes) for custom dimensions, naming, capture options, and API usage.

### Inspect PDF, PNG and Word documents

```bash
facet inspect output/report.docx
facet inspect output/report.docx output/report.pdf output/diagram.png --json
facet inspect output/report.docx --fonts=true --font-position=false --colors=true --color-positions=false
facet inspect output/report.docx --embedded-images --json
```

`inspect` reads native font and color inventories without modifying inputs or extracting files. Fonts and colors are enabled by default; their positions are disabled. PNG font metadata is explicitly unavailable, and its colors use an approximate palette of up to 32 RGBA groups. PDF and DOCX font references describe declared names and resources. Section settings describe Word layout configuration rather than rendered pagination. See [inspection options and output](docs/inspection.md).

`--embedded-images` opts into image information and payload inspection. DOCX image entries include format, byte sizes, display dimensions, body/header/footer references, and preview relationships. PDFs inside EMF pictures, OLE objects, and raw PDF parts include their page and font information. Standalone PDFs report image resources with page and object references. Shared assets retain every reference. Document/package structure and references are always validated; embedded payload inspection runs only with the flag. PDF/DOCX inspection reports metadata; PNG visual checks apply to standalone PNG files.

## Performance benchmarks

Facet includes a repeatable end-to-end benchmark for cold and warm HTML/PDF generation:

```bash
cd cli
pnpm build
pnpm bench:render
pnpm bench:server

# Optional fixture and warm-iteration count
FACET_BENCH_ITERATIONS=5 pnpm bench:render -- \
  examples/SimpleReport.tsx examples/simple-data.json

# Large server document, including streamed PDF download
FACET_BENCH_SECTIONS=250 pnpm bench:server

# Select a benchmark template
FACET_BENCH_TEMPLATE=BenchmarkMixedReport pnpm bench:server
```

The benchmark uses the release SEA binary, clears `.facet/` before each cold run,
keeps caches for warm runs, enables `FACET_PROFILE`, and samples aggregate process-tree
RSS (Facet, pnpm/Vite, and Chromium). RSS is the sum of process resident sizes and may
count shared pages more than once; use it for comparisons rather than as an exact
physical-memory measurement.

### Performance checkpoints

Fixture: `cli/examples/SimpleReport.tsx` with `simple-data.json`. The first three
checkpoints report the mean of three warm runs. Stabilized checkpoints use the median
of five runs. Server benchmarks report per-request RSS and include downloading the
result PDF; `FACET_BENCH_SECTIONS` controls document size.

| Checkpoint | HTML cold | HTML warm | PDF cold | PDF warm | HTML warm peak RSS | PDF warm peak RSS |
|---|---:|---:|---:|---:|---:|---:|
| 2026-07-12 — SSR/Tailwind caches, minimal PDF passes, isolated contexts | 8.19 s | 1.05 s | 7.20 s | 1.57 s | 380 MB | 947 MB |
| 2026-07-12 — persistent server workspaces | 10.17 s | 1.10 s | 8.08 s | 1.97 s | 385 MB | 945 MB |
| 2026-07-12 — streamed cache responses and early PDF buffer release | 9.34 s | 1.41 s | 9.86 s | 2.39 s | 384 MB | 947 MB |
| 2026-07-12 — stabilized 5-run median, no metadata-only PDF rewrite | 11.30 s | 1.39 s | 9.83 s | 2.28 s | 379 MB | 961 MB |

The persistent-workspace phase targets server throughput, not one-shot CLI latency.
Its server benchmark sends unique data with every request to bypass final-output caching:

| Server checkpoint | First HTML | Subsequent HTML | First PDF | Subsequent PDF | Peak process-tree RSS |
|---|---:|---:|---:|---:|---:|
| Before persistent workspaces | 6.46 s | 3.86 s | 4.17 s | 4.64 s | 1,547 MB |
| After persistent workspaces | 8.04 s | 0.62 s | 0.95 s | 0.75 s | 1,544 MB |
| After streamed cache responses/buffer release | 5.89 s | 0.58 s | 0.75 s | 0.72 s | 1,568 MB |

The buffer-release checkpoint improved subsequent server HTML by approximately 6%
and PDF by approximately 4% in this run. Its primary goal is lower memory retention for
large documents and downloads; the small fixture and cold-install-dominated aggregate
RSS measurement do not demonstrate that benefit. The CLI timings regressed while RSS
was unchanged, despite this phase not changing the CLI rendering path materially; this
illustrates the current machine/load variance and should not be interpreted as a causal
regression without repeated controlled runs.

Subsequent HTML and PDF request latency improved by approximately **84%** while peak
RSS remained effectively unchanged. First-request values are dominated by dependency
installation and global pnpm/filesystem cache state, so they are substantially noisier.
The CLI checkpoint shows no expected improvement and some timing variance; its warm
RSS remained stable.

For the latest CLI checkpoint, warm PDF stages averaged approximately 567 ms for HTML
and 546 ms for Chromium/PDF. Cold runs remain dominated by dependency installation.

### Mixed-page multi-pass checkpoint

The `BenchmarkMixedReport` fixture exercises three page types, three page sizes,
headers, footers, content grouping, and `pdf-lib` compositing:

```bash
FACET_BENCH_TEMPLATE=BenchmarkMixedReport \
FACET_BENCH_FORMATS=pdf \
FACET_BENCH_SECTIONS=250 \
pnpm --dir cli bench:server
```

| Multi-pass checkpoint | Median PDF latency | Median peak RSS | Output size |
|---|---:|---:|---:|
| Cartesian type × size overlays | 3.82 s | 1,876 MB | 305 KB |
| Only overlays used by actual pages | 2.06 s | 1,891 MB | 208 KB |

Rendering only page type/size combinations that occur reduced latency by **46%** and
output size by **32%**. Peak RSS was effectively unchanged. This was retained because
it removes 12 unnecessary Chromium overlay renders for this fixture; broader benchmark
work was deferred until another concrete bottleneck justifies it. A bounded overlay
concurrency experiment was rejected: median latency regressed to 2.86 s (39% slower)
with no meaningful RSS improvement, confirming that Chromium overlay work contends
more than it parallelizes within one browser.

### Stabilized large-document baseline

The five-run median baseline using `FACET_BENCH_SECTIONS=250` includes fetching the
file-backed PDF result and records peak RSS separately for every request:

| Format | Median latency | Median request peak RSS | Output size |
|---|---:|---:|---:|
| HTML baseline | 476 ms | 986 MB | 189 KB |
| PDF baseline, including download | 1.37 s | 1,074 MB | 76 KB |
| PDF without metadata-only `pdf-lib` pass | 1.05 s | 1,049 MB | 193 KB |
| HTML after fragment concurrency safety | 526 ms | 988 MB | 189 KB |
| PDF after fragment concurrency safety | 878 ms | 1,047 MB | 193 KB |
| HTML with persistent SSR loader | 15 ms | 1,061 MB | 189 KB |
| PDF with persistent SSR loader | 363 ms | 1,327 MB | 193 KB |

Content-addressed header/footer fragments and workspace-wide build serialization fix
concurrent rendering correctness. They do not affect sequential benchmark architecture;
the lower latency in that checkpoint should be treated as run-to-run variance.

Persistent SSR loaders remove the per-request Node/Vite process startup. In this
checkpoint warm HTML became approximately **97% faster** and PDF approximately **59%
faster**, while median process-tree RSS increased by about 73 MB for HTML and 280 MB
for PDF because the Vite/React loader remains resident. Loaders are limited to four by
default (`FACET_MAX_SSR_LOADERS`), close after five idle minutes
(`FACET_SSR_LOADER_IDLE_MS`), and can be disabled with
`--no-persistent-ssr` or `FACET_PERSISTENT_SSR=false`.

Removing the metadata-only full-document load/save made the large PDF path approximately
**24% faster** and reduced median request peak RSS by approximately **2%**. Direct
Chromium PDFs are larger because they are no longer rewritten by `pdf-lib`; PDFs that
already require header/footer compositing still receive Facet Creator/Producer metadata.

The benchmark now also reports Chromium RSS and Node RSS/heap/external memory after
every request. A 30-request PDF-only stress run measured Chromium between 549–552 MB
while Node RSS rose from 194 MB to 254 MB and showed repeated heap collection cycles.
This points to V8 heap/allocator high-water retention rather than Chromium leakage. An
aggressive 545 MB Chromium recycle threshold increased median PDF latency from 1.05 s
to 1.51 s while changing median peak RSS from 1,049 MB to 1,046 MB, so RSS recycling
remains opt-in.

Benchmark environment: Intel Core i7-1260P (12 cores/16 threads), 16 GiB RAM,
Linux x86-64, Node.js 24.11.0, pnpm 9.15.9, and Chrome for Testing. Results from
other machines or Chromium versions should not be directly compared.

Add a new row after each performance change rather than replacing previous results.
Keep the fixture, iteration count, worker settings, and environment unchanged.

## How It Works

![](assets/how-it-works.svg)



### Build Process

**CLI mode** — without a Facet server URL, `facet html` and `facet pdf` run the full pipeline locally:

1. **Setup `.facet/`** — Creates an isolated build directory with symlinks to your sources
2. **Generate configs** — Auto-generates `vite.config.ts`, `tsconfig.json`, `entry.tsx`
3. **Vite SSR compile** — Compiles React + TypeScript + MDX via Vite
4. **React SSR render** — Renders components to static HTML with `ReactDOMServer`
5. **Tailwind CSS** — Extracts only the styles your template uses
6. **HTML output** — Combines markup + inlined CSS into a self-contained HTML file
7. **PDF output** *(optional)* — Puppeteer prints the HTML to PDF, with optional encryption and digital signatures

**Server mode** — `facet serve` wraps the same pipeline behind an HTTP API with a worker pool, LRU cache, optional S3 upload, and an interactive playground at `localhost:3010`.

When `FACET_URL` or `--facet-url` is set, the CLI loads and validates data locally, uploads the template project to `/render`, downloads the result, and writes it to the normal local output path. The upload excludes Git metadata, dependencies, Facet caches, temporary files, and build output.



## Page Component API

The `Page` component is the primary layout container for multi-page PDF documents.

Headers and footers are **not** `Page` props. They are declared once as siblings
inside `<Document>` and matched to pages by `type`, then composited onto every
physical page by the multi-pass pipeline described below.

```tsx
<Document title="Quarterly Report">
  {/* Chrome — declared once, applied to every page of the matching type */}
  <Header type="first" variant="solid" height={30} />
  <Header type="default" variant="minimal" height={14} />
  <Footer type="default" height={8}>
    <PageNo format="Page ${page} of ${total}" />
  </Footer>

  <Page
    type="first"
    title="Section Title"
    product="Mission Control"
    margins={{ top: 5, right: 0, bottom: 0, left: 0 }}
    watermark="DRAFT"
  >
    {/* page content */}
  </Page>
</Document>
```

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `children` | `ReactNode` | — | Page content |
| `id` | `string` | — | Stable target used by automatic `TableOfContents` entries |
| `title` | `string` | — | Section title bar text (renders a blue bar below the header) |
| `titleClassName` | `string` | — | Extra CSS class applied to the title bar |
| `product` | `string` | — | Sub-label shown in the title bar |
| `margins` | `PageMargins` | inherited | Content margins `{ top, right, bottom, left }` in mm; merged field-by-field over `<Document>` defaults |
| `pageSize` | `PageSize` | `'a4'` | Paper/screen presets, `powerpoint-wide`, `powerpoint-standard`, `facebook-*`, `linkedin-*`, `reddit-*`, `google-ads-*`, or custom `WxH` in mm. See the [page-size catalog](docs/page-sizes.md). |
| `type` | `PageType` | `'default'` | `'first' \| 'default' \| 'last'` — selects which `Header`/`Footer` this page gets |
| `watermark` | `string` | — | Diagonal watermark text (e.g. `"DRAFT"`, `"CONFIDENTIAL"`) |
| `className` | `string` | — | Extra CSS class applied to the `<main>` element |

> [!NOTE]
> `<Page>` clips rather than reflows — content that overflows a single `<Page>`
> is dropped. Long tables must be the direct overflow path (see
> `examples/kitchen-sink/MultiPageTable.tsx`).
>
> To debug header/footer zones and inspect computed font, line-height, and block spacing, use the `facet pdf --debug` CLI flag; there is no `debug` prop.

### Cover page and table of contents

`CoverPage` is an opinionated traditional first page. Compose `DocumentFields` into its lower section for ordered metadata; both labels and values remain on one line without truncation. `TableOfContents` accepts either a `target` matching a `Page id` or an element `id` inside a Page for automatic physical PDF numbering, or an explicit `page` label.

Automatic entries are clickable internal PDF links, including links between pages with different header types, sizes or margins. Targets resolve to their actual printed page when content flows across sheets. Explicit `page` labels are plain text. In multi-pass PDFs, internal fragment links require a unique target inside a Page; missing or duplicate targets fail PDF generation.

```tsx
<CoverPage title="Annual report" subtitle="Year ended 2026" id="cover">
  <DocumentFields fields={[
    { label: 'Prepared for', value: 'Board of Directors' },
    { label: 'Document number', value: 'ACME-2026-001' },
  ]} />
</CoverPage>

<Page id="contents">
  <TableOfContents items={[
    { title: 'Executive summary', target: 'summary' },
    { title: 'Appendix', page: 'A-1', level: 2 },
  ]} />
</Page>

<Page id="summary" title="Executive summary">
  {/* content */}
</Page>
```

For a continuously flowing Page, place the TOC and sections together without forcing page breaks. `Markdown firstHeadingId` anchors its first parsed heading while leaving raw HTML `id` attributes sanitized:

```tsx
<Page>
  <TableOfContents items={[{ title: '1. Introduction', target: 'section-1' }]} />
  <Markdown firstHeadingId="section-1">{'## 1. Introduction\n\nReport text.'}</Markdown>
</Page>
```

Automatic labels count from the first physical PDF sheet, including the cover and any logical `Page` that spans multiple sheets. Missing or duplicate targets fail PDF generation. HTML and PNG show an em dash for automatic entries because those formats have no physical PDF page number; explicit labels render unchanged in every format.

### Multi-page PDF layout

A single React document with mixed page sizes (e.g. `<Page pageSize="a4" type="first">`, `<Page pageSize="a4">`, `<Page pageSize="a4-landscape">`) is compiled into a final PDF via a 4-phase multi-pass pipeline:

1. **DOM Scan** — Puppeteer renders to DOM, measures header/footer heights per type×size group (e.g. `first:a4`, `default:a4`, `default:a4-landscape`)
2. **Extract** — Each unique type×size group's header and footer are rendered as isolated PDFs using a dedicated Puppeteer pass, loaded into pdf-lib
3. **Content Render** — Decorators are stripped from the DOM; `@page` margins are set to the measured header/footer heights; Puppeteer prints content-only PDFs per group
4. **Composite** — pdf-lib `page.drawPage()` overlays the correct header at the top and footer at the bottom of every physical page, producing a single merged PDF

```tsx
<Document>
  {/* Chrome is declared once per type, as a sibling of the pages */}
  <Header type="first" height={20} />
  <Footer type="first" height={10} />
  <Header type="default" height={18} />
  <Footer type="default" height={8} />

  {/* Cover page — picks up the type="first" header/footer */}
  <Page pageSize="a4" type="first">
    <CoverContent />
  </Page>

  {/* Standard A4 page — content starts after the header automatically */}
  <Page pageSize="a4">
    <BodyContent />
  </Page>

  {/* Landscape page for wide content — same default chrome, new size group */}
  <Page pageSize="a4-landscape">
    <WideTableContent />
  </Page>
</Document>
```

![](assets/pdf-layout.svg)

## Diagrams

Facet ships box-and-arrow diagram primitives for data-flow and architecture diagrams. Boxes are pure CSS (server-rendered), while arrows measure the rendered DOM positions of their endpoints at runtime.

| Component | Description |
|-----------|-------------|
| `Diagram` | Render-prop container. Yields an `id(name)` helper for stable, per-instance element ids and defers arrows until after mount. |
| `DiagreDiagram` | Auto-layout container with the same `id(name)` helper. Infers nodes and edges from direct `BoxNode` and `Arrow` children, then lays them out left-to-right or top-to-bottom. |
| `FitFrame` | Scales live content (e.g. a `Diagram`) down to its frame with a CSS transform instead of pre-rendering it to an image. Content is laid out at `layoutWidth` px (default 1280) and scaled to the frame width, and to `maxHeight` (a CSS length such as `128mm`) when given. `data-facet-ready` becomes `true` once every nested `data-facet-ready` is `true` and the scale has been computed. |
| `BoxNode` | Pure-CSS box with optional header/body, plus `ports` — chips docked on its border. Connected to other boxes via its `id`, or a port's. |
| `Tile` / `Zone` | Role-toned component box and containment boundary. `role` is one of `DIAGRAM_ROLES` (`existing`, `new`, `future`, `neutral`); `ROLE_TONES` holds each tone and `Marker` renders a numbered badge. |
| `Arrow` | Connector between two box ids (`from` / `to`), with `primary` / `secondary` presets. |
| `NodeSection` | Labeled vertical column of boxes (e.g. "Sources", "Outputs"). |
| `COLORS` | Shared 5-color diagram palette. |

```tsx
import { Diagram, BoxNode, Arrow, NodeSection, COLORS } from '@flanksource/facet';

<Diagram className="flex items-center justify-between gap-8">
  {(id) => (
    <>
      <NodeSection label="Sources">
        <BoxNode id={id('db')} title="PostgreSQL" />
      </NodeSection>
      <BoxNode id={id('engine')} title="Facet Engine"
        headerColor={COLORS.primary} borderColor={COLORS.primary} />
      <NodeSection label="Outputs">
        <BoxNode id={id('pdf')} title="PDF" />
      </NodeSection>

      <Arrow from={id('db')} to={id('engine')} variant="secondary" />
      <Arrow from={id('engine')} to={id('pdf')} />
    </>
  )}
</Diagram>
```

Use `DiagreDiagram` when the component should position its nodes. `gapX` and `gapY` set minimum and maximum pixel spacing; available container space determines the spacing within those bounds. Keep `BoxNode` and `Arrow` as direct children (fragments are allowed), and use `labelPosition` to place arrow labels on the line, above/left of it (`top`), or below/right of it (`bottom`).

```tsx
import { Arrow, BoxNode, DiagreDiagram } from '@flanksource/facet';

<DiagreDiagram direction="LR" gapX={{ min: 40, max: 100 }} gapY={{ min: 24, max: 60 }}>
  {(id) => <>
    <BoxNode id={id('source')} title="Source" />
    <BoxNode id={id('target')} title="Target" />
    <Arrow from={id('source')} to={id('target')} labelPosition="top" labels={{ middle: 'events' }} />
  </>}
</DiagreDiagram>
```

### Measured return paths

Save this example as `Return.sample.tsx`. A numeric column reserves pixels for a connector or label. String columns accept grid tracks. Stack related nodes inside a column and pass groups of section IDs to `equalHeights` to align their dividers.

```tsx
// @live
import { Arrow, BoxNode, Diagram } from '@flanksource/facet';

export default function ReturnSample() {
  return (
    <Diagram columns={['1fr', 144, '1fr']} equalHeights={id => [[id('source'), id('worker')]]}>
      {id => <>
        <div className="flex flex-col gap-8">
          <BoxNode id={id('source')} title="Source" />
          <BoxNode id={id('receipt')} title="Confirmation">
            <span id={id('received')}>12 received</span>
          </BoxNode>
        </div>
        <div className="col-start-3">
          <BoxNode id={id('worker')} title="Worker" />
        </div>
        <Arrow from={id('source')} to={id('worker')} path="straight"
          startAnchor={{ position: 'right', inset: 16 }} endAnchor={{ position: 'left', inset: 16 }}
          labels={{ middle: '12 requests' }} labelPosition="above" labelGap={4} />
        <Arrow from={id('worker')} to={id('receipt')} path="elbow" clearance={16}
          startAnchor="bottom" endAnchor={[{ position: 'right', alignTo: id('received') }, 'bottom']} />
      </>}
    </Diagram>
  );
}
```

An anchor's `inset` measures pixels from the top of a vertical edge or the left of a horizontal edge. `alignTo` projects the center of a named row onto the selected edge. Supply one of these options per anchor. `elbow` prefers the fewest bends through clear lanes. The second target above lets a short card receive a return underneath. Use `data-facet-obstacle` for custom obstacles. A blocked route without a clear alternative fails the render. `clearance` sets the departure and arrival distance in pixels and respects marker size. `labelGap` sets the space between the label and the line.

Facet measures the diagram after fonts load and reserves space for labels and return paths. Leave marker tips on the card boundary. Use Tailwind semantic utilities such as `border-border` and `bg-muted`. Live and static exports load inherited base styles before Facet and document overrides.

```sh
facet lint --diagrams Return.sample.tsx
facet lint --diagrams --diagrams-ai --llm-model agent:opus:medium --verbose Return.sample.tsx
```

### Editable markers

Nodes tag their rendered DOM so visual editors can map an element back to the prop that produced it. Markers are stable `data-editable-*` attributes; they add no styling.

| Component | Root marker | Current value read from | Text markers (`data-editable-text`) |
|-----------|-------------|-------------------------|-------------------------------------|
| `BoxNode`, `BrandBox` | `data-editable-box="variant"` | `data-box-style` | `title`, `description`, `footer` |
| `ContainerNode`, `BrandContainer` | `data-editable-container="variant"` | `data-container-style` | `tag`, `title`, `description`, `footer` |
| `Tile` | `data-editable-box="role"` | `data-role` | `title`, `detail` |
| `Zone` | `data-editable-container="role"` | `data-role` | `label` |

`data-editable-text="<prop>"` sits on the element whose text is exactly that prop's value, and only when the value is a string or number. A `ReactNode` value is left unmarked. When an icon shares the title's element, the title is wrapped in its own `<span>`. All six components also forward any `data-*` prop to their root element (for a `BoxNode` with `ports`, the box itself, not the ports grid).

### `// @live` — hydrate and bake

Because arrows are measured from the DOM, they can't be produced by server-side
rendering alone. Mark a template **live** by making its first line the `// @live`
directive:

```tsx
// @live
import React from 'react';
import { Diagram, BoxNode, Arrow } from '@flanksource/facet';
// ...
```

For live templates, facet runs one extra headless-browser pass: it hydrates the
SSR HTML, lets `Arrow` draw the connectors into the DOM, then captures the
now-static HTML with arrows baked as plain SVG. That baked HTML flows through the
unchanged HTML/PDF/PNG pipeline. The bake fails loudly if hydration never completes —
there is no silent arrow-less fallback.

This works in `facet html`, `facet pdf`, and `facet serve` (including the
playground). In the playground, pick **Live Diagram** from the **Example**
dropdown to try it.

## CLI Commands

### Lint templates, images and documents

```bash
facet lint Report.tsx diagram.png
facet lint diagrams/ --rule png-line-crossing
facet lint diagram.png --severity error
facet lint Report.tsx diagram.png --json > lint-results.json
facet lint report.docx report.pdf --embedded-images --json
```

Lint scans directories recursively for TSX, PNG, PDF and DOCX files. PNG checks run locally using image pixels, without a browser or AI service. `--severity info` is the default; `--severity warning` hides informational entries and `--severity error` reports only errors. Info-only reports exit 0. Warnings and errors return exit 1. Missing paths, invalid configuration, and unreadable or corrupt documents fail with the filename or option context.

`--json` writes a two-space-indented [ESLint JSON report](https://eslint.org/docs/latest/use/formatters/#json) to stdout. Results use absolute `filePath`, `messages`, numeric severities, and error/warning/fixable counts. Each message also carries its native `level`, `locations`, and available inspection `data`. Info entries use ESLint severity 1 and contribute to `warningCount`; a separate `infoCount` identifies them. They do not make lint fail. Errors use severity 2. Clean files and empty optional metadata are omitted; zero counts, zero coordinates and `false` values are retained. No reported findings produces `[]`. Banners and progress messages are suppressed even with `--verbose`. Operational failures go to stderr with exit code 2.

Source findings retain one-based ESLint `line`/`column` fields. Binary findings use native locations instead of synthetic source lines:

| Location type | Native fields |
| --- | --- |
| `source` | Line and optional column |
| `png` | Zero-based top-left pixel coordinates, image dimensions, measured bounds where available; units `px` |
| `pdf` | One-based page, indirect object reference and resource path where available; page data uses `pt` |
| `docx` | Package part, indexed local-name element path, relationship ID, role and asset path where available; embedded PDFs retain a nested `pdf` location |

Document info rules are `docx-section`, `docx-embedded-image`, `pdf-page` and `pdf-embedded-image`. Font inventories belong to `facet inspect` and are not collected by linters, including inside embedded PDFs. Image entries and information inside DOCX embedded PDFs require `--embedded-images`; `--rule` filters the resulting entries.

| PNG rule | Severity | Detects |
| --- | --- | --- |
| `png-empty` | Error | Completely transparent or uniform-colour images |
| `png-line-crossing` | Warning | Possible overlapping horizontal and vertical lines, reported at zero-based pixel coordinates |
| `png-edge-content` | Warning | Content at the capture boundary that may be clipped |

Line detection targets diagram strokes 1–6 pixels thick and at least 24 pixels long, with at least 90% continuity and contrast against their immediate surroundings. It allows corners and T junctions. Crossings and edge content need review because intentional junctions, full-bleed artwork, borders and grids can trigger warnings. This pixel heuristic does not detect text overlap, curved or diagonal connectors, or fully obscured coincident lines. A clean result is not a complete visual layout review.

### Remote rendering

Set `FACET_URL` or pass the global `--facet-url` option to submit `html`, `pdf`, and `png` jobs to a Facet server. The explicit flag takes precedence over the environment variable.

```bash
FACET_URL=https://facet.example.com facet pdf MyDatasheet.tsx -d data.json -o report.pdf
facet --facet-url https://facet.example.com html MyDatasheet.tsx -o ./dist/
facet --facet-url https://facet.example.com png MyDatasheet.tsx --width 1200 --height 630
```

Remote mode requires `tar` locally but does not require local Chromium or pnpm. Data loaders and schema validation still run locally. The server controls sandboxing, module mode, and cache lifecycle, so `--sandbox`, `--skip-modules`, and `--clear-cache` fail when combined with a Facet URL. A server or network error stops the command without falling back to local rendering.

### Shared modules

`--skip-modules` is a global option and may appear before or after any subcommand:

```bash
facet --skip-modules html MyDatasheet.tsx -d data.json
facet pdf MyDatasheet.tsx --skip-modules -o out.pdf
facet serve --skip-modules --templates-dir ./templates
```

Every install ships a runtime pinned to the CLI version. Facet, Clicky UI, and browser-compatible dependency exports such as `@flanksource/icons/mi` are available directly to templates. First use verifies and extracts it under `$XDG_CACHE_HOME/facet/runtimes/<archive-sha256>` without invoking a package manager, defaulting to `~/.cache/facet` when `XDG_CACHE_HOME` is unset. `FACET_CACHE_DIR` explicitly overrides the shared cache root. `--skip-modules` uses the selected runtime and ignores consumer manifests. Runtime selection honors `--runtime` and compatible cache entries, with the shipped runtime available by default. Server requests containing `dependencies` receive HTTP 400 in this mode.

Without `--skip-modules` or an explicit `--runtime`, project dependencies extend the resolved runtime. The runtime’s version wins whenever it already provides a package. Facet installs additional project dependencies once under `environments/<dependency-hash>`. Projects with equivalent dependencies share the same environment, including concurrent first renders. The key includes the base runtime, overrides, registry routing, local package dependency metadata, and the platform and Node ABI.

Compilation state lives separately under `compilations/`. Facet creates no project `.facet/node_modules` or consumer `node_modules` links. Linked library edits invalidate compilation while retaining the dependency environment. `--clear-cache` publishes a fresh generation for the selected custom environment and compilation; active readers retain their existing generation. It does not remove the installed default runtime. `--refresh` controls remote source retrieval.

Local `facet html --live --inline` renders reuse finished browser snapshots from `render-cache/` under the shared cache root. The key includes the runtime, template sources and assets, and render inputs. A cache hit writes to the requested output path without starting Vite or Chrome. Use `--clear-cache` to render again when a template depends on external state. `FACET_CACHE_MAX_SIZE` sets the byte limit, which defaults to 100 MiB.

`facet doctor` reports the shipped runtime, native tools and cache location. Missing runtime assets fail with a reinstall instruction; rendering errors never trigger a speculative dependency reinstall. See [runtime packaging and cache behavior](docs/runtimes.md) for build and verification commands.

### `facet runtime install [source]`

Register a runtime in the shared cache so Facet and Gavel can select it by name. The Facet and Clicky UI names use the precompiled libraries shipped with the CLI.

```bash
facet runtime install facet
facet runtime install clicky-ui
facet runtime list --selectors
facet html MyDatasheet.tsx --runtime facet --inline -o out.html
gavel edit MyDatasheet.tsx --facet-runtime clicky-ui
```

Pass a folder produced by `facet runtime build` to install a local runtime. See [local runtime installation](docs/runtimes.md#register-a-local-runtime).

Pass a Facet checkout with `--link` to register a linked runtime, `facet-link`, that loads Facet and its linked Clicky UI checkout straight from their source, like a pnpm workspace link. Source edits need no rebuild. See [linked runtimes](docs/runtimes.md#register-a-linked-checkout).

```bash
facet runtime install ~/src/facet --link
facet runtime list
```

### `facet html <template>`

Generate HTML from a React template.

```
facet html [options] <template>

Options:
  --css-scope <prefix>         CSS scope prefix for scoped HTML generation
  -s, --schema <file>          Path to JSON Schema file for data validation
  --no-validate                Skip data validation
  --lint                       Lint the template first; warnings print, errors skip the render
  -d, --data <file>            Path to JSON or YAML data file
  -l, --data-loader <file>     Path to data loader module (.ts or .js)
  -o, --output <path>          Output file path or directory (default: "dist")
  --output-name-field <field>  Data field to use for output filename
  -v, --verbose                Enable verbose logging
```

Facet automatically starts render-related child processes at below-normal scheduling priority so Vite, pnpm, data loaders, archive extraction, and Chromium yield resources to interactive OS workloads. It uses background task policy with niceness `+10` on macOS, niceness `+10` on Linux, and below-normal process priority on Windows.

**Example:**
```bash
facet html MyDatasheet.tsx -o ./dist --verbose
facet html MyDatasheet.tsx -d data.json -o report.html
```

### `facet pdf <template>`

Generate PDF from a React template.

```
facet pdf [options] <template>

Options:
  -s, --schema <file>          Path to JSON Schema file for data validation
  --no-validate                Skip data validation
  --lint                       Lint the template first; warnings print, errors skip the render
  -d, --data <file>            Path to JSON or YAML data file
  -l, --data-loader <file>     Path to data loader module (.ts or .js)
  -o, --output <path>          Output file path or directory (default: "dist")
  --output-name-field <field>  Data field to use for output filename
  -v, --verbose                Enable verbose logging
```

**Example:**
```bash
facet pdf IncidentReport.tsx -d incident.yaml -o incident.pdf
```

### `facet png <template>`

Generate a PNG from a React template. Facet captures the selected element at its **natural rendered size** — the DOM is never resized or reflowed to fit an output box. The selector must match exactly one HTML or SVG element.

`--width` / `--height` set the rasterization **scale**, not a canvas: Facet computes a scale factor from the element's natural size and renders the same layout at that pixel density, so text and vectors stay crisp. Passing both uses the smaller of the two ratios, preserving aspect ratio — the output is never padded to exactly `width × height`.

Page layout is controlled separately by `--viewport`, which sets the browser viewport the template is laid out against.

`--autocrop` trims the uniform background border off the capture, measured from painted pixels rather than DOM geometry — so it also removes whitespace *inside* the target, such as SVG `viewBox` padding or flex centering that no selector can exclude. Cropping happens before scaling, so `--width` sizes the cropped result, and the final image is still rasterized by the browser at that scale. `--autocrop-padding` re-adds a margin of background, clamped to the original capture: content already flush against an edge had no border to trim there, so none is invented. A capture that is a single flat colour is rejected — that almost always means the template rendered empty (a `Diagram` captured without `--live`, say).

```
facet png [options] <template>

Options:
  --width <pixels>             Scale the capture to this output width (default: natural size)
  --height <pixels>            Scale the capture to this output height (default: natural size)
  --selector <selector>        CSS selector for the capture target (default: "body")
  --viewport <WxH>             Browser viewport used for layout (default: 1280x800)
  --autocrop                   Trim the uniform background border off the capture
  --autocrop-padding <pixels>  Background margin left around autocropped content (default: 0)
  --lint                       Lint the template first; warnings print, errors skip the render
  -s, --schema <file>          Path to JSON Schema file for data validation
  --no-validate                Skip data validation
  -d, --data <file>            Path to JSON or YAML data file
  -l, --data-loader <file>     Path to data loader module (.ts or .js)
  -o, --output <path>          Output file path or directory
```

**Examples:**
```bash
# Capture the diagram exactly as it renders
facet png Diagram.tsx --selector '[data-facet-diagram]' -o preview.png

# Same layout, rendered at 2000px wide (height follows the aspect ratio)
facet png Diagram.tsx --selector '[data-facet-diagram]' --width 2000 -o preview@2x.png

# Lay out at 1920x1080, then scale the capture up to 3840px wide
facet png MyDatasheet.tsx --viewport 1920x1080 --width 3840 -o hero.png

# Trim the surrounding whitespace away, leaving a 24px background margin
facet png Diagram.tsx --live --autocrop --autocrop-padding 24 -o tight.png

# Crop first, then scale the cropped content to 2000px wide
facet png Diagram.tsx --live --autocrop --width 2000 -o hero@2x.png
```

### `facet lint [paths...]`

Lint explicit files or recursively scan lowercase `.tsx`, `.mdx`, and `.md` files. Hidden and generated directories are skipped, as are recursive TSX test/spec/story files. Built-in layout rules apply only to TSX; optional Vale checks apply to Markdown/MDX.

```text
facet lint [options] [paths...]
  --rule <name>       Run one built-in rule
  --severity <level>  warning or error (default: warning)
  --vale              Run Vale prose checks
  --diagrams          Check rendered diagram geometry and theme tokens (no AI)
  --diagrams-ai       Review rendered diagram PNGs through Captain (requires --diagrams)
  --llm-model         Captain selector such as agent:opus:medium
  --runtime           Select a runtime name or folder for diagram lint (repeatable)
```

Use a default-exported TSX or MDX sample that renders without input data. Facet looks for direct `Diagram`, `FlowDiagram` or `DiagreDiagram` JSX. An explicit diagram check with no candidates fails. Use the source template for an HTML export.

`--diagrams` live-renders each sample and checks the exported DOM before PNG capture. `diagram.detached` identifies a stroke endpoint more than half a CSS pixel from its intended anchor after scaling, offsets, insets and row alignment. `diagram.arrowhead` flags a displaced marker tip, an arrowhead wing crossing the anchor edge or a zero-length final segment. `diagram.missing-border` identifies unresolved Clicky UI border tokens. If an arrow lacks `data-facet-route`, rebuild the component runtime or select a matching build with `--runtime`.

`--diagrams-ai` sends Captain the PNG and a description of every connector, including node IDs and labels, path shape, resolved anchors, offsets and marker shapes. Choose a selector with `--llm-model` or `FACET_LLM_MODEL`. Confirm the model and provider with `--verbose`. Findings and failed or malformed reviews return a nonzero exit code.

Examples:

```sh
# Use Captain's configured default model
facet lint --diagrams --diagrams-ai docs/

# Select Claude explicitly through Captain
facet lint --diagrams --diagrams-ai --llm-model api:claude-sonnet-4-6 docs/
```

#### `no-data-driven-diagram`

Every `.tsx` file is also checked by the `facet/no-data-driven-diagram` [oxlint](https://oxc.rs/docs/guide/usage/linter/js-plugins.html) rule, run through the `oxlint` that ships with the CLI (not the one on `PATH`). In components rendering Facet `Diagram`, `FlowDiagram`, or `DiagreDiagram`, it warns once per `.map()`/`.flatMap()` call producing JSX, including HTML, SVG, fragments, custom components, legends beside the diagram, and same-file render helpers. Renamed and namespace imports and same-file callback references are supported. Shared palette/layout constants and maps producing ordinary data remain valid. Imported helper implementations are not traversed.

For example, `TIERS.map(tier => <div>{tier.title}</div>)`, `CONTROLS.map(renderControl)`, and `Object.keys(KINDS).map(kind => <span>{kind}</span>)` are reported inside diagram components. Write each rendered element explicitly as JSX. Static styling such as `style={{ color: PAPER.ink }}` remains valid. Ordinary list components unrelated to a diagram are unaffected.

Outside diagram components, the existing check still warns when a recognized diagram shape in a callback reads the callback parameter, directly or through a derived value:

```tsx
// warns: `<rect>` is drawn from data (`zones.map`); write each diagram shape as JSX so it can be edited in place.
{zones.map((zone) => <rect key={zone.id} x={zone.x} y={zone.y} width={zone.w} height={zone.h} />)}
```

Shapes are facet `BoxNode`, `ContainerNode`, `BrandBox`, `BrandContainer`, `Tile`, `Zone` and `Arrow` (imported from `@flanksource/facet` or a subpath, renamed or namespace imports included) and the intrinsic SVG `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `path`, `text` and `g`. Outside diagram components, a shape in a map that reads none of the callback's parameters is fine, and `key` is ignored. Inside diagram components, repeated static JSX is also reported because its instances share one source element. `--rule no-data-driven-diagram` runs only this rule, `--severity error` hides it (it is a warning), and `// facet-lint-disable-next-line` suppresses one finding at the iterator call site. `--diagrams` prints source findings before live rendering and retains them if rendering fails. `oxlint` is a dependency of the CLI package; the standalone SEA binary cannot resolve it, so `facet lint` fails loudly on `.tsx` files there. Use the npm distribution.

To run the rule from `gavel lint` or plain oxlint, enable the plugin in `.oxlintrc.json` (it needs oxlint 1.50 or newer and `@flanksource/facet` installed):

```json
{
  "jsPlugins": ["@flanksource/facet/oxlint"],
  "rules": { "facet/no-data-driven-diagram": "warn" }
}
```

`facet html`, `facet png` and `facet pdf` accept `--lint` to run the same lint over their templates first: the report is printed, warnings do not stop the render, and any lint error exits non-zero before rendering.

### `facet serve`

Start an API server with a built-in playground for interactive template development.

```
facet serve [options]

Options:
  -p, --port <number>          Server port (default: 3010)
  --templates-dir <dir>        Directory containing templates (default: ".")
  --workers <count>            Number of browser workers (default: 2)
  --max-renders-per-worker <n> Recycle Chromium after N renders (default: 50)
  --max-queue-depth <count>    Maximum queued browser requests (default: 20)
  --max-worker-age <ms>        Maximum Chromium worker age (default: 1800000)
  --max-worker-rss <mb>        Linux Chromium RSS recycle threshold (default: 0/off)
  --worker-acquire-timeout <ms> Browser queue wait timeout (default: 30000)
  --no-persistent-ssr          Disable persistent SSR loader processes
  --timeout <ms>               Render timeout in milliseconds (default: 300000)
  --api-key <key>              API key for authentication
  --max-upload <bytes>         Max upload size in bytes (default: 52428800)
  --cache-max-size <bytes>     Max render cache size in bytes (default: 104857600)
  --s3-endpoint <url>          S3 endpoint URL
  --s3-bucket <name>           S3 bucket name
  --s3-region <region>         S3 region (default: us-east-1)
  --s3-prefix <prefix>         S3 key prefix
  -v, --verbose                Enable verbose logging
```

**Example:**
```bash
facet serve --templates-dir ./templates --port 3010

# With authentication
facet serve --api-key my-secret-key

# With S3 upload
facet serve --s3-endpoint https://s3.amazonaws.com --s3-bucket my-bucket

# Reuse the immutable Facet-only modules for every request
facet serve --skip-modules --templates-dir ./templates
```

The playground is available at `http://localhost:3010/` with a Monaco editor, live preview, and render logs. Use the **Example** dropdown to load a starting point:

- **Datasheet** — a multi-component TSX template
- **Live Diagram** — a `// @live` box-and-arrow diagram (see [Diagrams](#diagrams))
- **Markdown** — a plain `.md` document auto-wrapped in a printable page
- **MDX** — Markdown prose mixed with Facet React components

Switching examples sets the editor language and the file extension sent to the server (`.tsx`, `.md`, or `.mdx`).

See [openapi.yaml](openapi.yaml) for the full API specification.

### Docker

```bash
docker run -p 3000:3000 -v ./templates:/templates ghcr.io/flanksource/facet
```

### Helm

```bash
helm install facet ./chart
```

See [chart/values.yaml](chart/values.yaml) for configuration options.

### Why `.facet/`?

Similar to Next.js (`.next/`) or Nuxt (`.nuxt/`), the `.facet/` directory:
- **Isolates build artifacts** - Keeps your project clean
- **Enables fast rebuilds** - Symlinks avoid file copying
- **Supports incremental builds** - Only rebuilds what changed
- **Simplifies debugging** - All build files in one place

**Add to `.gitignore`:**

```gitignore
.facet/
dist/
```

## Import Patterns

### Named Imports (Recommended)
```tsx
import { StatCard, Header, Page } from '@flanksource/facet';
```

### TypeScript Support

All components include full TypeScript definitions:

```tsx
import { StatCard } from '@flanksource/facet';

<StatCard
  label="Response Time"  // string
  value="< 2min"         // string | number
  trend="up"             // 'up' | 'down' | 'neutral' (optional)
  icon="clock"           // string (optional)
/>
```

## Styling

Components use Tailwind CSS for styling. Facet supports **Tailwind CSS v4 only** (with `@tailwindcss/vite`); an installed `tailwindcss` of any other major fails the build with an error naming the version found. Include Tailwind in your project:

```bash
pnpm add -D tailwindcss@^4 @tailwindcss/vite@^4
```

No `tailwind.config.js` or `postcss.config.js` is needed: Facet generates its own Tailwind v4 configuration (the print type scale, `@source` entries for your template, and the rendered-class pass) in `.facet/`.

## Markdown & MDX

Markdown (`.md`) and MDX (`.mdx`) files are first-class templates — `facet html`,
`facet pdf`, `facet serve`, and inline renders all accept them directly. A
Markdown/MDX template is auto-wrapped in a printable `<Page>` with prose styling,
so you can render a plain document with zero React boilerplate:

```bash
facet pdf Report.md
```

MDX additionally lets you mix prose with Facet React components, and exposes the
loaded data as props:

```mdx
import { StatCard } from '@flanksource/facet';

# {props.title}

This is **MDX content** with a React component:

<StatCard label="Users" value="10,000+" />
```

### Admonitions

GitHub-style alerts work in both `.md` and `.mdx`. A blockquote whose first line
is one of five labels renders as a coloured callout with its own icon and title:

```markdown
> [!NOTE]
> Context worth noticing while skimming.

> [!CAUTION]
> Never include credentials or other secrets in generated reports.
```

| Syntax | Tone | Use for |
|---|---|---|
| `> [!NOTE]` | blue | Context worth noticing while skimming |
| `> [!TIP]` | emerald | A better way to do the thing |
| `> [!IMPORTANT]` | purple | Necessary to get the result |
| `> [!WARNING]` | amber | Needs attention to avoid a problem |
| `> [!CAUTION]` | red | Risk of data loss or a security hole |

A plain `>` blockquote — or `> ` with a `.info` class in TSX — stays the untinted
zinc aside.

In MDX (and TSX) the same five tones are available as a component, which adds an
identifier chip, a label override and an attribution for annotated documents:

```mdx
import { CalloutBox } from '@flanksource/facet';

<CalloutBox variant="caution" badge="N14" label="Correction" source="Jonno">
  The two enforcement checks cannot be implemented as written.
</CalloutBox>
```

`<CalloutBox variant="caution">` and `> [!CAUTION]` render the same box, so a
document can move between markdown and MDX without a visual seam. Pass
`emphasis` for a full border instead of the left rule, for callouts that block
rather than inform.

`label` and `icon` are set independently of `variant`, which is what lets one
tone carry several meanings. A review document can run amber "TODO", blue
"Assumption" and purple "Open question" callouts off the five built-in tones
without inventing new ones:

```mdx
<CalloutBox variant="warning" label="TODO" icon="important" badge="BCR-08">
  Run the first tabletop exercise and retain the record.
</CalloutBox>
```

`icon` names any tone's glyph and defaults to the variant's own. It also gives
the untinted `default` callout an icon, which it otherwise never draws.

## Classified regions

A Markdown document can carry regions that only some outputs are permitted to
include. Wrap them in `<Classified>` and declare, per build, which values are
allowed:

```markdown
<Classified tier="Internal">

Review notes that must not reach a customer.

</Classified>
```

```bash
facet pdf policy.md --allow tier=Public                     # region removed
facet pdf policy.md --allow tier=Public,Internal            # region kept
```

`--allow` is repeatable and takes `<attribute>=<value[,value]>`. A region is kept
only when **every** attribute it declares is permitted.

Three properties are deliberate:

- **Removal, not concealment.** Redaction runs on the Markdown AST before the
  bundle is built, so the text is absent from the output *and* from the build
  cache. Hiding a region with CSS leaves it in the file for anyone who looks.
- **Membership, not ranking.** Permitted values are an explicit set, never a
  threshold. A classification scheme need not be a total order — a tier can be
  less sensitive than another yet reach a wider audience — and `level <= clearance`
  quietly misfiles exactly those cases.
- **Fail closed.** A region declaring an attribute with no `--allow` fails the
  render. Forgetting the flag must never publish the content it was meant to
  govern.

TSX templates use the same rule through the `<Classified>` component:

```tsx
import { Classified } from '@flanksource/facet';

<Classified tier="Internal">
  <p>Review notes that must not reach a customer.</p>
</Classified>
```

The CLI compiles the build's policy into the bundle, so `--allow` governs both. The component removes the region from the rendered output (HTML, PDF, PNG, DOCX and PPTX), but for TSX the text still ships in the JavaScript bundle; Markdown regions are removed before bundling. Use `RedactPolicyProvider` to supply a policy outside the CLI, for example in Storybook or tests. `<SlideNotes>` is built on it.

Redaction applies to `.md` and `.mdx`, and to TSX through `<Classified>`. The policy is part of the build-cache key,
so two audiences of one document never share a cached bundle, and it travels with
`--facet-url` remote renders.

The header row — `badge`, `label` and `source` — has **no plain-markdown form**.
`> [!TYPE]` carries the tone and nothing else: its label is fixed to the tone
name, and there is no slot for an identifier or an attribution. An annotated
document that needs to say which note a callout is, and who raised it, has to
use `.mdx` (or raw HTML in `.md`, which `rehype-raw` passes through).

Note that plain `.md` is compiled with `format: 'md'`, which has no JSX — in a
`.md` file the blockquote syntax is the only route to an admonition. Rename to
`.mdx` to use components.

MDX can also be imported into a TSX template when you need a custom layout:

```tsx
// MyDatasheet.tsx
import Content from './content.mdx';

export default function MyDatasheet() {
  return (
    <Document>
      <Content />
    </Document>
  );
}
```

Try the **Markdown** and **MDX** entries in the playground's **Example** dropdown.

## Development

### Component Development

Use Storybook for component development:

```bash
pnpm run storybook
```

### Building the CLI

```bash
pnpm run build:cli
```

To build the npm CLI package from the current checkout and replace any existing
global `facet` command managed through npm's prefix:

```bash
task install
```

### Publishing

```bash
pnpm run prepublishOnly  # Builds CLI automatically
npm publish
```

## Architecture

- **`src/components/`** - React component library
- **`src/styles.css`** - Global styles and Tailwind
- **`cli/`** - CLI package source
  - **`cli/src/builders/`** - Build orchestration
  - **`cli/src/generators/`** - HTML/PDF/PNG generators
  - **`cli/src/utils/`** - Shared utilities
  - **`cli/src/plugins/`** - Vite plugins
- **`assets/`** - Static assets (logos, icons)

## Examples

See `examples/` for complete working examples:

- **Basic Datasheet** - Simple single-page datasheet
- **Multi-page Report** - Complex multi-page document
- **Security Report** - Security-focused datasheet
- **POC Evaluation** - POC evaluation template
- **Document Front Matter** - Traditional cover, document fields, and table of contents (`DocumentFrontMatter.tsx`)

## Claude Code plugin

This repo doubles as a Claude Code plugin marketplace. Installing it gives agents skills for authoring templates, driving the CLI, and designing diagrams.

```
/plugin marketplace add flanksource/facet
/plugin install facet-skills@flanksource-facet
```

| Skill | Covers |
| --- | --- |
| `facet-documents` | `Document`/`Page`/`Header`/`Footer`, page sizes and margins, the component library, the pt type scale, `Theme`, Markdown/MDX |
| `facet-cli` | `html`/`pdf`/`png`/`fill-pdf`/`serve`/`lint`/`doctor`, data loading, remote templates, troubleshooting |
| `diagram-designer` | Node-and-arrow architecture and ER diagrams, with runnable layout examples |
| `diagram-designer-schema` | Create and update schema-backed conceptual, logical, security and deployment diagrams |

Source and layout: [`.agents/skills/`](.agents/skills/README.md).

## Contributing

This is an internal Flanksource package. For issues or feature requests, contact the platform team.

## License

Proprietary - Flanksource Inc.

---

**Built with ❤️ by Flanksource**
