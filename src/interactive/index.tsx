import { createContext, useContext, type ReactNode } from 'react';

export type ReportMode = 'print' | 'interactive';

/** createReportControls makes a typed controls provider; useControls returns null outside it, which is how a template knows it is printing. */
export function createReportControls<T>() {
  const Context = createContext<T | null>(null);
  function Provider({ value, children }: { value: T; children?: ReactNode }) {
    return <Context.Provider value={value}>{children}</Context.Provider>;
  }
  function useControls(): T | null {
    return useContext(Context);
  }
  return { Provider, useControls };
}

const ModeContext = createContext<ReportMode>('print');

export function ReportModeProvider({ mode, children }: { mode: ReportMode; children?: ReactNode }) {
  return <ModeContext.Provider value={mode}>{children}</ModeContext.Provider>;
}

export function useReportMode(): ReportMode {
  return useContext(ModeContext);
}

type SlotProps = { print?: ReactNode; interactive?: ReactNode; className?: string };

function Slot({ name, tag: Tag, print, interactive, className }: SlotProps & { name: string; tag: 'span' | 'div' }) {
  const mode = useReportMode();
  const content = mode === 'interactive' ? interactive : print;
  if (content === undefined || content === null || content === false) return null;
  return <Tag data-slot={name} data-mode={mode} className={className}>{content}</Tag>;
}

/** ControlSlot holds a control (verdict, input) in interactive mode and its static stand-in (a checkbox, a blank) in print. */
export function ControlSlot({ control, print, className }: { control?: ReactNode; print?: ReactNode; className?: string }) {
  return <Slot name="control" tag="span" print={print} interactive={control} className={className} />;
}

/** AnnotationSlot holds an editable comment in interactive mode and its recorded text in print. */
export function AnnotationSlot({ print, interactive, className }: SlotProps) {
  return <Slot name="annotation" tag="div" print={print} interactive={interactive} className={className} />;
}

/** SourceLink links to where a statement came from; with no href it prints the label as plain text. */
export function SourceLink({ href, children, className }: { href?: string; children?: ReactNode; className?: string }) {
  if (!href) return <span data-slot="source" className={className}>{children}</span>;
  return <a data-slot="source" href={href} target="_blank" rel="noreferrer" className={className}>{children}</a>;
}

/** TechnicalDetails is a native details element: expandable on screen, always expanded in print so no detail is hidden on paper. */
export function TechnicalDetails({ summary, children, open, className }: { summary: ReactNode; children?: ReactNode; open?: boolean; className?: string }) {
  const mode = useReportMode();
  return <details data-slot="details" open={mode === 'print' || !!open} className={className}>
    <summary>{summary}</summary>
    {children}
  </details>;
}
