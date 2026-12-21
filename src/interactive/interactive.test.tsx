import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AnnotationSlot, ControlSlot, ReportModeProvider, SourceLink, TechnicalDetails, createReportControls, useReportMode,
} from './index';

type Controls = { verdict: (key: string) => React.ReactNode; source?: string };
const { Provider, useControls } = createReportControls<Controls>();

function Probe() {
  const controls = useControls();
  return <span>{controls ? controls.verdict('a') : 'none'}</span>;
}

describe('createReportControls', () => {
  it('returns null outside a provider', () => {
    expect(renderToStaticMarkup(<Probe />)).toBe('<span>none</span>');
  });

  it('returns the typed value inside a provider, statically', () => {
    const html = renderToStaticMarkup(<Provider value={{ verdict: (key) => `verdict:${key}` }}><Probe /></Provider>);
    expect(html).toBe('<span>verdict:a</span>');
  });

  it('keeps separate factories independent', () => {
    const other = createReportControls<{ n: number }>();
    function Other() { return <b>{String(other.useControls())}</b>; }
    expect(renderToStaticMarkup(<Provider value={{ verdict: () => 'x' }}><Other /></Provider>)).toBe('<b>null</b>');
  });

  it('updates consumers when the value prop changes', () => {
    const { rerender } = render(<Provider value={{ verdict: () => 'one' }}><Probe /></Provider>);
    expect(screen.getByText('one')).toBeTruthy();
    rerender(<Provider value={{ verdict: () => 'two' }}><Probe /></Provider>);
    expect(screen.getByText('two')).toBeTruthy();
  });
});

describe('slots (static render)', () => {
  it('defaults to print mode: print content, no control', () => {
    const html = renderToStaticMarkup(<ControlSlot print={<i>box</i>} control={<button>pass</button>} />);
    expect(html).toBe('<span data-slot="control" data-mode="print"><i>box</i></span>');
  });

  it('renders the interactive control in interactive mode', () => {
    const html = renderToStaticMarkup(<ReportModeProvider mode="interactive"><ControlSlot print={<i>box</i>} control={<button>pass</button>} /></ReportModeProvider>);
    expect(html).toBe('<span data-slot="control" data-mode="interactive"><button>pass</button></span>');
  });

  it('renders nothing for an annotation with no content in the active mode', () => {
    expect(renderToStaticMarkup(<AnnotationSlot interactive={<textarea />} />)).toBe('');
  });

  it('prints an annotation as static text', () => {
    const html = renderToStaticMarkup(<AnnotationSlot print="Checked by QA" interactive={<textarea />} />);
    expect(html).toBe('<div data-slot="annotation" data-mode="print">Checked by QA</div>');
  });

  it('links a source when an href is present and prints plain text otherwise', () => {
    expect(renderToStaticMarkup(<SourceLink href="https://example.com/a">a.yaml</SourceLink>))
      .toBe('<a data-slot="source" href="https://example.com/a" target="_blank" rel="noreferrer">a.yaml</a>');
    expect(renderToStaticMarkup(<SourceLink>a.yaml</SourceLink>)).toBe('<span data-slot="source">a.yaml</span>');
  });

  it('expands technical details in print so nothing is hidden on paper', () => {
    const html = renderToStaticMarkup(<TechnicalDetails summary="Raw payload">{'{"a":1}'}</TechnicalDetails>);
    expect(html).toContain('<details');
    expect(html).toContain(' open=""');
    expect(html).toContain('Raw payload');
  });

  it('collapses technical details in interactive mode unless open is set', () => {
    const closed = renderToStaticMarkup(<ReportModeProvider mode="interactive"><TechnicalDetails summary="s">body</TechnicalDetails></ReportModeProvider>);
    expect(closed).not.toContain('open');
    const open = renderToStaticMarkup(<ReportModeProvider mode="interactive"><TechnicalDetails summary="s" open>body</TechnicalDetails></ReportModeProvider>);
    expect(open).toContain(' open=""');
  });

  it('useReportMode reports the provided mode', () => {
    const Mode = () => <>{useReportMode()}</>;
    expect(renderToStaticMarkup(<Mode />)).toBe('print');
    expect(renderToStaticMarkup(<ReportModeProvider mode="interactive"><Mode /></ReportModeProvider>)).toBe('interactive');
  });
});

describe('slots (interactive)', () => {
  function Check({ id }: { id: string }) {
    const [state, setState] = useState('pending');
    return <ControlSlot print={<span>[ ]</span>} control={<button onClick={() => setState('passed')}>{`${id}:${state}`}</button>} />;
  }

  it('lets a control inside a slot change state', () => {
    render(<ReportModeProvider mode="interactive"><Check id="s1" /></ReportModeProvider>);
    fireEvent.click(screen.getByText('s1:pending'));
    expect(screen.getByText('s1:passed')).toBeTruthy();
    expect(screen.queryByText('[ ]')).toBeNull();
  });

  it('wires provider controls through slots end to end', () => {
    const view = (
      <ReportModeProvider mode="interactive">
        <Provider value={{ verdict: (key) => key, source: 'https://example.com/src' }}>
          <Probe />
        </Provider>
      </ReportModeProvider>
    );
    render(view);
    expect(screen.getByText('a')).toBeTruthy();
  });

  it('toggles technical details open on summary click', () => {
    const { container } = render(<ReportModeProvider mode="interactive"><TechnicalDetails summary="More">body</TechnicalDetails></ReportModeProvider>);
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(container.querySelector('summary')!);
    expect(details.open).toBe(true);
  });
});
