import React from 'react';
import {
  AnnotationSlot, ControlSlot, SourceLink, TechnicalDetails, createReportControls,
} from '@flanksource/facet/interactive';

export type Check = { id: string; text: string; detail?: string; note?: string };

export type ChecklistControls = {
  verdict: (id: string) => React.ReactNode;
  comment: (id: string) => React.ReactNode;
  sourceHref?: (id: string) => string | undefined;
};

export const { Provider: ChecklistControlsProvider, useControls: useChecklistControls } = createReportControls<ChecklistControls>();

const Box = () => <span style={{ display: 'inline-block', width: '0.9em', height: '0.9em', border: '1px solid #64748b' }} />;

export default function ChecklistReport({ title, checks }: { title: string; checks: Check[] }) {
  const controls = useChecklistControls();
  return <section>
    <h1>{title}</h1>
    <ul style={{ listStyle: 'none', padding: 0 }}>
      {checks.map((check) => <li key={check.id}>
        <ControlSlot print={<Box />} control={controls?.verdict(check.id)} />{' '}
        <SourceLink href={controls?.sourceHref?.(check.id)}>{check.text}</SourceLink>
        <AnnotationSlot print={check.note} interactive={controls?.comment(check.id)} />
        {check.detail && <TechnicalDetails summary="Technical details">{check.detail}</TechnicalDetails>}
      </li>)}
    </ul>
  </section>;
}
