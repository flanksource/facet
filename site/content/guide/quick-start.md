---
title: Quick start
description: Install the facet CLI, write a template and render it to HTML, PDF, DOCX and PPTX.
---

# Quick start

Install the CLI, write one React template and render it to HTML, PDF, Word and PowerPoint. The steps are taken from the [repository README](https://github.com/flanksource/facet#quick-start).

## Install

```bash
npm install -g @flanksource/facet-cli
# or: pnpm add -g @flanksource/facet-cli
```

This installs the `facet` command, which runs on Node.js 24 or newer, and a matching platform runtime with precompiled libraries and the rendering toolchain. PDF, PNG, DOCX and PPTX also need a system Chrome or Chromium. Check the environment with:

```bash
facet doctor
```

For a Node-free install, download a standalone binary (`facet-linux-x64`, `facet-linux-arm64` or `facet-macos-arm64`) from [GitHub Releases](https://github.com/flanksource/facet/releases), make it executable and put it on your `PATH`.

## Write a template

Create `MyDatasheet.tsx`:

```tsx
import React from 'react';
import { Document, Header, Page, StatCard, Section, BulletList } from '@flanksource/facet';

export default function MyDatasheet() {
  return (
    <Document>
      <Header title="Mission Control Platform" subtitle="Cloud-Native Observability & Incident Management" />

      <Page>
        <Section title="Key Metrics">
          <div className="grid grid-cols-3 gap-4">
            <StatCard label="Response Time" value="< 2min" />
            <StatCard label="Uptime" value="99.99%" />
            <StatCard label="Incidents Resolved" value="1,247" />
          </div>
        </Section>

        <Section title="Key Features">
          <BulletList
            items={['Real-time incident detection and alerting', 'Automated runbook execution', 'Multi-cloud observability', 'Integrated ChatOps workflows']}
          />
        </Section>
      </Page>
    </Document>
  );
}
```

## Render it

```bash
facet html MyDatasheet.tsx -o ./dist
facet pdf MyDatasheet.tsx
```

`facet html` writes print-ready HTML with embedded styles. `facet pdf` writes the PDF. Both keep a build cache in `.facet/`, which you can add to `.gitignore`.

## Export Word and PowerPoint

The repository's office example renders one template, with its data, to all three formats. From a checkout of [flanksource/facet](https://github.com/flanksource/facet):

```bash
facet pdf examples/office/Report.tsx -d examples/office/data.json -o output/
facet docx examples/office/Report.tsx -d examples/office/data.json -o output/
facet pptx examples/office/Report.tsx -d examples/office/data.json -o output/
```

Each command writes `output/quarterly-review.*`, named from the `name` field in `data.json`. The PDF has 3 A4 pages; the deck has 6 slides, because the 40-row ledger continues across slides with its column headers repeated. DOCX keeps editable headings, paragraphs, lists, links and tables; `TableOfContents` becomes a native Word TOC field. No Office application or LibreOffice is needed to generate either file. The [office example README](https://github.com/flanksource/facet/tree/main/examples/office) covers headers, footers, contents and speaker notes.

## Feed it data

Every render command takes the same data flags:

| Flag | Effect |
| --- | --- |
| `-d, --data <file>` | JSON or YAML data file |
| `-l, --data-loader <file>` | `.ts` or `.js` module that exports the data |
| `-s, --schema <file>` | JSON Schema the data is validated against before rendering |
| `--no-validate` | Skip the validation |
| `-o, --output <path>` | Output file or directory |
| `--output-name-field <field>` | Data field that names the output file |

The loaded object reaches the template as its `data` prop.

## Next

- [Page sizes](/guide/page-sizes): presets for print, slides and social images, and `--sizes` to render several at once
- [Themes](/guide/themes): install and select a packaged document theme
- [Inspecting output](/guide/inspection): fonts, colours and structure of a PDF, DOCX or PNG
- [Rendering runtimes](/guide/runtimes): the installed toolchain and how HTML exports are packaged
