import React from 'react';
import { CalloutBox, Document, Page } from '@flanksource/facet';

export default function Review() {
  return (
    <Document title="Build review">
      <Page>
        <h1>Build review</h1>
        <p>All <strong>required checks</strong> passed.</p>
        <p><span data-markdown-kind="badge" data-markdown-tone="success" data-markdown-symbol="✓">Verified</span></p>
        <progress aria-label="Coverage" value={75} max={100} />
        <details open><summary>Checks</summary>
        <table>
          <thead><tr><th>Suite</th><th>Passed</th></tr></thead>
          <tbody><tr><td>Unit</td><td>24</td></tr><tr><td>Integration</td><td>12</td></tr></tbody>
        </table>
        </details>
        <pre><code className="language-diff">{'- pending\n+ passed'}</code></pre>
        <svg aria-label="Tests by suite" width="180" height="40">
          <rect width="160" height="16" fill="currentColor" />
          <rect y="22" width="80" height="16" fill="currentColor" />
        </svg>
        <CalloutBox variant="tip">Review the deployment log before merging.</CalloutBox>
      </Page>
    </Document>
  );
}
