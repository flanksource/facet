import { isValidElement, type ReactNode } from 'react';
import CsvTable from './CsvTable';
import SyntaxHighlighter from './SyntaxHighlighter';

const DELIMITERS: Record<string, string> = { csv: ',', tsv: '\t' };

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (isValidElement(node)) return nodeText((node.props as { children?: ReactNode }).children);
  return '';
}

/**
 * CSV and TSV fences in MDX/Markdown render as tables.
 * Mermaid keeps its source for browser rendering. Other languages go through
 * SyntaxHighlighter. MDX identifies each fence by the child's `language-*` class.
 */
export function MdxCodeBlock({ children }: { children?: ReactNode }) {
  const code = isValidElement(children) ? (children.props as { className?: string; children?: ReactNode }) : undefined;
  const language = /language-([\w-]+)/.exec(code?.className ?? '')?.[1]?.toLowerCase() ?? 'text';
  const source = nodeText(code?.children ?? children).replace(/\n$/, '');
  if (language === 'mermaid') return <pre><code className="language-mermaid">{source}</code></pre>;
  const delimiter = DELIMITERS[language];
  if (delimiter) return <CsvTable source={source} delimiter={delimiter} />;
  return <SyntaxHighlighter code={source} language={language} />;
}

/** The MDX components every Facet Markdown/MDX page renders with. */
export const mdxComponents = { pre: MdxCodeBlock };
