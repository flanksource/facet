import { withBase } from '@rspress/core/runtime';
import { UiArrowRight } from '@flanksource/clicky-ui/icons';
import reportSource from '../../../examples/office/Report.tsx?raw';
import reportData from '../../../examples/office/data.json?raw';
import { BorderBeam } from '../magicui/border-beam';
import { CodeSample } from './CodeSample';

// Lines from running these commands in the repository root (facet 0.1.77).
// facet prints absolute output paths; they are shown relative to the repository here.
const TERMINAL: { kind: 'command' | 'info' | 'done'; text: string }[] = [
  { kind: 'command', text: 'facet pdf examples/office/Report.tsx -d examples/office/data.json -o output/' },
  { kind: 'info', text: 'ℹ Assembled PDF: 3 pages from 1 groups' },
  { kind: 'done', text: '✓ PDF generated: output/quarterly-review.pdf' },
  { kind: 'command', text: 'facet docx examples/office/Report.tsx -d examples/office/data.json -o output/' },
  { kind: 'done', text: '✓ DOCX generated: output/quarterly-review.docx' },
  { kind: 'command', text: 'facet pptx examples/office/Report.tsx -d examples/office/data.json -o output/' },
  { kind: 'done', text: '✓ PPTX generated: output/quarterly-review.pptx' },
];

function PaneLabel({ children, className }: { children: string; className?: string }) {
  return <div className={`border-b border-night-edge px-5 py-2.5 font-mono text-xs text-night-subtle ${className ?? ''}`}>{children}</div>;
}

function Terminal() {
  return (
    <div className="border-t border-night-edge bg-night">
      <PaneLabel>terminal</PaneLabel>
      <pre tabIndex={0} aria-label="Terminal: facet renders the example to PDF, DOCX and PPTX" className="m-0 overflow-x-auto bg-transparent p-5 font-mono text-[12.5px] leading-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-night-purple">
        {TERMINAL.map((line) => (
          <div key={line.text} className={line.kind === 'command' ? 'text-night-text' : line.kind === 'done' ? 'text-night-green' : 'text-night-muted'}>
            {line.kind === 'command' ? (
              <span className="mr-2 text-night-purple select-none" aria-hidden="true">
                $
              </span>
            ) : null}
            {line.text}
          </div>
        ))}
      </pre>
    </div>
  );
}

function RenderedPages() {
  return (
    <div className="flex flex-col border-t border-night-edge bg-night lg:border-t-0 lg:border-l">
      <PaneLabel>output/quarterly-review.pdf</PaneLabel>
      <div className="relative flex flex-1 items-start justify-center overflow-hidden px-6 pt-8 pb-10">
        <div className="relative w-[78%] max-w-[340px]">
          <img
            src={withBase('/renders/quarterly-review-page-2.png')}
            alt="Page 2 of the rendered PDF: the Activity ledger table, with Activity and Status columns."
            width={992}
            height={1403}
            loading="lazy"
            className="absolute top-0 left-[14%] block h-auto w-full rounded-sm opacity-60"
          />
          <img
            src={withBase('/renders/quarterly-review-page-1.png')}
            alt="Page 1 of the rendered PDF: Quarterly review. Revenue in North reached 120000, two next actions and a Region and Revenue table."
            width={992}
            height={1403}
            className="relative mt-6 block h-auto w-full rounded-sm ring-1 ring-night-edge"
          />
        </div>
      </div>
      <a
        href={withBase('/renders/quarterly-review.pdf')}
        className="group flex items-center gap-2 border-t border-night-edge px-5 py-3 text-sm font-medium text-night-purple no-underline hover:bg-night-card"
      >
        Open the PDF, 3 A4 pages
        <UiArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
      </a>
    </div>
  );
}

export function HeroPanel() {
  return (
    <figure aria-labelledby="hero-panel-caption" className="relative m-0 overflow-hidden rounded-card border border-night-edge bg-night-card shadow-[0_0_80px_-20px] shadow-night-rail/30">
      <div className="flex items-center gap-2 border-b border-night-edge px-4 py-3">
        <span className="h-2.5 w-2.5 rounded-full bg-night-edge" />
        <span className="h-2.5 w-2.5 rounded-full bg-night-edge" />
        <span className="h-2.5 w-2.5 rounded-full bg-night-edge" />
        <span className="ml-2 font-mono text-xs text-night-muted">examples/office</span>
      </div>
      <div className="grid lg:grid-cols-[1.45fr_1fr]">
        <div className="flex min-w-0 flex-col">
          <PaneLabel>Report.tsx</PaneLabel>
          <CodeSample source={reportSource} label="Report.tsx, the template" className="max-h-[420px]" />
          <PaneLabel className="border-t">data.json</PaneLabel>
          <CodeSample source={reportData} label="data.json, the data passed with -d" />
        </div>
        <RenderedPages />
      </div>
      <Terminal />
      <figcaption id="hero-panel-caption" className="sr-only">The office example: its template and data, the first two pages of the PDF facet rendered from them, and the commands that render it to PDF, DOCX and PPTX.</figcaption>
      <BorderBeam size={140} duration={11} borderWidth={1.5} />
    </figure>
  );
}
