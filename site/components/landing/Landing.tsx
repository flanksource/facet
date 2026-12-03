import type { ComponentType, ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { withBase } from '@rspress/core/runtime';
import { Docx, Html, Pdf, Png, Pptx } from '@flanksource/icons/mi';
import { UiArrowRight, UiBraces, UiFileText, UiGlobe, UiLayoutTemplate, UiPalette, UiScan } from '@flanksource/clicky-ui/icons';
import '@fontsource-variable/inter';
import '@fontsource/fira-code/400.css';
import '@fontsource/fira-code/500.css';
import { AnimatedGridPattern } from '../magicui/animated-grid-pattern';
import { AnimatedShinyText } from '../magicui/animated-shiny-text';
import { BorderBeam } from '../magicui/border-beam';
import { MagicCard } from '../magicui/magic-card';
import { ShimmerButton } from '../magicui/shimmer-button';
import { cn } from '../magicui/utils';
import { CopyCommand } from './CopyCommand';
import { DiagramFrame } from './DiagramFrame';
import { HeroPanel } from './HeroPanel';

type Glyph = ComponentType<{ className?: string }>;

const GITHUB = 'https://github.com/flanksource/facet';
const INSTALL = 'npm install -g @flanksource/facet-cli';
const QUICK_START = '/guide/quick-start';

const FORMATS: { name: string; use: string; icon: Glyph }[] = [
  { name: 'HTML', use: 'self-contained page', icon: Html },
  { name: 'PDF', use: 'print', icon: Pdf },
  { name: 'PNG', use: 'images and social cards', icon: Png },
  { name: 'DOCX', use: 'editable Word', icon: Docx },
  { name: 'PPTX', use: 'editable slides', icon: Pptx },
];

const FEATURES: { title: string; body: ReactNode; href: string; link: string; icon: Glyph; className?: string }[] = [
  {
    title: '40+ print-ready components',
    body: 'StatCard, Section, BulletList, headers, footers, page numbers and a table of contents, tuned for print and the browser.',
    href: QUICK_START,
    link: 'Build a datasheet',
    icon: UiLayoutTemplate,
    className: 'md:col-span-2',
  },
  {
    title: 'Page sizes for print and social',
    body: 'A4 and Letter, 16:9 and 4:3 slides, and LinkedIn, Reddit and Google Ads presets.',
    href: '/guide/page-sizes',
    link: 'Page-size presets',
    icon: UiFileText,
  },
  {
    title: 'Themes you install',
    body: (
      <>
        Install a theme as a dependency, select it with <Flag>--theme</Flag>, and edit its palette in the playground.
      </>
    ),
    href: '/guide/themes',
    link: 'Packaged themes',
    icon: UiPalette,
  },
  {
    title: 'Data checked before it renders',
    body: (
      <>
        <Flag>--data</Flag> and <Flag>--data-loader</Flag> feed the template from JSON, YAML or a script. <Flag>--schema</Flag> validates that data against a
        JSON Schema first.
      </>
    ),
    href: `${QUICK_START}#feed-it-data`,
    link: 'Data flags',
    icon: UiBraces,
    className: 'md:col-span-2',
  },
  {
    title: 'A render API with a playground',
    body: (
      <>
        <Flag>facet serve</Flag> runs the same pipeline behind an HTTP API with a worker pool, a cache and an editor with live preview on port 3010.
      </>
    ),
    href: `${GITHUB}#facet-serve`,
    link: 'facet serve on GitHub',
    icon: UiGlobe,
    className: 'md:col-span-2',
  },
  {
    title: 'Inspect what you shipped',
    body: (
      <>
        <Flag>facet inspect</Flag> lists the fonts, colours, sections and embedded images inside a PDF, DOCX or PNG.
      </>
    ),
    href: '/guide/inspection',
    link: 'Inspection options',
    icon: UiScan,
  },
];

function Flag({ children }: { children: ReactNode }) {
  return <code className="rounded bg-night-raised px-1.5 py-0.5 font-mono text-[0.85em] text-night-text">{children}</code>;
}

function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="group inline-flex items-center gap-2 font-medium text-night-purple no-underline hover:underline">
      {children}
      <UiArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </a>
  );
}

function SectionHead({ eyebrow, title, muted, lead }: { eyebrow: string; title: string; muted?: string; lead?: ReactNode }) {
  return (
    <div className="mb-12 max-w-3xl">
      <div className="mb-3 font-mono text-eyebrow text-night-purple uppercase">{eyebrow}</div>
      <h2 className="m-0 text-title text-balance text-night-text">
        {title}
        {muted ? <span className="text-night-muted"> {muted}</span> : null}
      </h2>
      {lead ? <p className="m-0 mt-5 max-w-2xl text-lead text-night-muted">{lead}</p> : null}
    </div>
  );
}

function Hero() {
  return (
    <header className="relative overflow-hidden border-b border-night-edge">
      <AnimatedGridPattern
        numSquares={36}
        maxOpacity={0.12}
        duration={3}
        className="[mask-image:radial-gradient(900px_circle_at_50%_20%,white,transparent)]"
      />
      <div className="pointer-events-none absolute -top-48 left-1/2 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-night-rail/25 blur-[120px]" />
      <div className="relative mx-auto max-w-6xl px-6 pt-16 pb-20 md:pt-24">
        <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
          <div className="mb-6 inline-flex rounded-full border border-night-edge bg-night-card/80 px-4 py-1.5 text-sm">
            <AnimatedShinyText className="mx-0">Open-source CLI and render server</AnimatedShinyText>
          </div>
          <h1 className="m-0 text-display text-night-text">
            React templates to{' '}
            <span className="bg-linear-to-r from-night-rail to-night-rail-end bg-clip-text text-transparent">PDF, Word and slides.</span>
          </h1>
          <p className="m-0 mt-6 max-w-xl text-lead text-night-muted">
            facet renders datasheets and reports written as React components to HTML, PDF, PNG, editable DOCX or PPTX, from JSON or YAML data validated
            against a schema.
          </p>
          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <ShimmerButton href={withBase(QUICK_START)} className="min-h-12 text-base font-semibold no-underline">
              Render your first PDF
            </ShimmerButton>
            <a
              href={GITHUB}
              className="flex min-h-12 items-center rounded-control border border-night-control px-6 text-base font-medium text-night-text no-underline transition-colors hover:border-night-purple hover:bg-night-card"
            >
              View on GitHub
            </a>
          </div>
          <CopyCommand command={INSTALL} className="mt-6 w-full max-w-md text-left" />
        </div>
        <div className="mt-16">
          <HeroPanel />
        </div>
      </div>
    </header>
  );
}

function Formats() {
  return (
    <section aria-labelledby="formats-title" className="border-b border-night-edge">
      <div className="mx-auto max-w-6xl px-6 py-14">
        <h2 id="formats-title" className="m-0 mb-6 text-center font-mono text-eyebrow text-night-muted uppercase">
          One .tsx, .md or .mdx template. Five formats.
        </h2>
        <ul className="m-0 grid list-none grid-cols-2 overflow-hidden rounded-card border border-night-edge p-0 sm:grid-cols-5">
          {FORMATS.map(({ name, use, icon: Icon }, index) => (
            <li
              key={name}
              className={cn(
                'flex items-center gap-3 border-night-edge px-5 py-5',
                index > 0 && 'sm:border-l',
                index % 2 === 1 && 'border-l',
                index > 1 && 'border-t sm:border-t-0',
                index === FORMATS.length - 1 && 'col-span-2 sm:col-span-1',
              )}
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-night-text text-night">
                <Icon className="h-6 w-6" />
              </span>
              <span className="flex flex-col">
                <span className="font-mono text-sm font-medium text-night-text">{name}</span>
                <span className="text-sm text-night-muted">{use}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function HowItWorks() {
  const title = 'How facet works: a TSX, Markdown or MDX template and JSON or YAML data go into facet, which writes HTML, PDF and PNG for print, and DOCX and PPTX for Word and PowerPoint.';
  return (
    <section className="mx-auto max-w-6xl px-6 py-20 md:py-28">
      <SectionHead
        eyebrow="How it works"
        title="The template is the document."
        muted="facet turns it into files."
        lead="Write pages as React components or in Markdown and MDX, and pass JSON or YAML that a JSON Schema checks. facet lays the pages out in Chromium, prints PDF and PNG from that layout, and writes native Word and PowerPoint files."
      />
      <div className="hidden lg:block">
        <DiagramFrame src={withBase('/diagrams/how-facet-works.html')} width={1100} title={title} />
      </div>
      <div className="mx-auto max-w-[560px] lg:hidden">
        <DiagramFrame src={withBase('/diagrams/how-facet-works-narrow.html')} width={560} title={title} />
      </div>
      <div className="mt-8">
        <TextLink href={withBase(QUICK_START)}>Read the quick start</TextLink>
      </div>
    </section>
  );
}

function PrintAndOffice() {
  return (
    <section className="border-y border-night-edge">
      <div className="mx-auto max-w-6xl px-6 py-20 md:py-28">
        <SectionHead eyebrow="Print and Office" title="Send the PDF." muted="Hand over the Word file." />
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col rounded-card border border-night-edge bg-night-card p-8">
            <div className="mb-3 font-mono text-eyebrow text-night-purple uppercase">Print</div>
            <h3 className="m-0 text-heading text-night-text">PDF, PNG and HTML from one layout</h3>
            <p className="m-0 mt-3 leading-relaxed text-night-muted">
              Pages are laid out in Chromium at the size the template declares. Repeatable <Flag>--sizes</Flag> globs render a PNG or PDF for every page size
              in one run.
            </p>
            <div className="mt-auto pt-6">
              <TextLink href={withBase('/guide/page-sizes')}>Page-size presets</TextLink>
            </div>
          </div>
          <div className="flex flex-col rounded-card border border-night-edge bg-night-card p-8">
            <div className="mb-3 font-mono text-eyebrow text-night-purple uppercase">Office</div>
            <h3 className="m-0 text-heading text-night-text">DOCX and PPTX you can keep editing</h3>
            <p className="m-0 mt-3 leading-relaxed text-night-muted">
              Word files keep real headings, tables and TOC fields. PowerPoint decks reflow into 16:9 or 4:3 slides, and long tables continue onto new
              slides with their headers repeated. Neither needs Office or LibreOffice installed.
            </p>
            <p className="m-0 mt-4 font-mono text-xs text-night-subtle">The example above: 3 A4 pages as a PDF, 6 slides as a PPTX.</p>
            <div className="mt-auto pt-6">
              <TextLink href={`${GITHUB}/tree/main/examples/office`}>Office examples on GitHub</TextLink>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Features() {
  return (
    <section className="mx-auto max-w-6xl px-6 py-20 md:py-28">
      <SectionHead eyebrow="What ships with facet" title="From the first page" muted="to a render server." />
      <div className="grid gap-4 md:grid-cols-3">
        {FEATURES.map(({ title, body, href, link, icon: Icon, className }) => (
          <a key={title} href={href.startsWith('http') ? href : withBase(href)} className={cn('group block rounded-card no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-night-purple', className)}>
            <MagicCard className="h-full rounded-card">
              <div className="flex h-full flex-col gap-3 p-6">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-night-rail/15 text-night-purple">
                  <Icon className="h-5 w-5" />
                </span>
                <h3 className="m-0 text-heading text-night-text">{title}</h3>
                <p className="m-0 leading-relaxed text-night-muted">{body}</p>
                <span className="mt-auto inline-flex items-center gap-2 pt-2 text-sm font-medium text-night-purple">
                  {link}
                  <UiArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                </span>
              </div>
            </MagicCard>
          </a>
        ))}
      </div>
    </section>
  );
}

function FinalCallToAction() {
  return (
    <section className="mx-auto max-w-6xl px-6 pb-24">
      <div className="relative overflow-hidden rounded-3xl border border-night-edge bg-linear-to-br from-night-card to-night px-6 py-16 text-center md:px-8">
        <div className="pointer-events-none absolute -bottom-32 left-1/2 h-72 w-[640px] -translate-x-1/2 rounded-full bg-night-rail-end/20 blur-[100px]" />
        <h2 className="relative m-0 text-title text-night-text">Write a template. Run one command.</h2>
        <p className="relative mx-auto m-0 mt-4 max-w-2xl text-lead text-night-muted">
          Install the CLI and render the quick-start datasheet to PDF, Word or slides. facet renders Flanksource&apos;s own product datasheets.
        </p>
        <div className="relative mt-8 flex flex-col items-center gap-5">
          <ShimmerButton href={withBase(QUICK_START)} className="min-h-12 text-base font-semibold no-underline">
            Render your first PDF
          </ShimmerButton>
          <CopyCommand command={INSTALL} className="w-full max-w-md text-left" />
        </div>
        <BorderBeam size={160} duration={12} colorFrom="var(--color-night-green)" colorTo="var(--color-night-rail)" />
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-night-edge">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-4">
          <img src={withBase('/brand/facet-horizontal-reversed.svg')} alt="facet" width={96} height={44} className="h-auto w-24" />
          <p className="m-0 text-sm text-night-subtle">An open-source CLI and render server from Flanksource.</p>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <a href={withBase(QUICK_START)} className="text-night-muted no-underline hover:text-night-text">Quick start</a>
          <a href={withBase('/guide/page-sizes')} className="text-night-muted no-underline hover:text-night-text">Docs</a>
          <a href={GITHUB} className="text-night-muted no-underline hover:text-night-text">GitHub</a>
          <a href="https://flanksource.com" className="text-night-muted no-underline hover:text-night-text">Flanksource</a>
        </nav>
      </div>
    </footer>
  );
}

export function Landing() {
  return (
    <MotionConfig reducedMotion="user">
      <div className="facet-landing min-h-screen bg-night font-sans text-night-text">
        <Hero />
        <Formats />
        <HowItWorks />
        <PrintAndOffice />
        <Features />
        <FinalCallToAction />
        <Footer />
      </div>
    </MotionConfig>
  );
}
