import type { ReactNode } from 'react';

// Colours a TSX or JSON source for display only: strings, JSX tag names and a
// handful of keywords. Anything it does not recognise stays plain text.
const TOKEN = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(<\/?[A-Za-z][\w.]*)|\b(import|from|export|default|function|return|interface|const)\b/g;

function highlight(line: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of line.matchAll(TOKEN)) {
    const [text, string, tag] = match;
    if (match.index > last) parts.push(line.slice(last, match.index));
    const tone = string ? 'text-night-green' : tag ? 'text-night-purple' : 'text-night-orange';
    parts.push(
      <span key={match.index} className={tone}>
        {text}
      </span>,
    );
    last = match.index + text.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

export function CodeSample({ source, label, className }: { source: string; label: string; className?: string }) {
  const lines = source.replace(/\n$/, '').split('\n');
  return (
    <pre tabIndex={0} aria-label={label} className={`m-0 overflow-auto bg-transparent p-5 font-mono text-[12.5px] leading-6 text-night-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-night-purple ${className ?? ''}`}>
      <code className="bg-transparent p-0 text-inherit">
        {lines.map((line, index) => (
          <div key={index} className="whitespace-pre">
            <span className="mr-4 inline-block w-5 text-right text-night-subtle select-none" aria-hidden="true">
              {index + 1}
            </span>
            {highlight(line)}
          </div>
        ))}
      </code>
    </pre>
  );
}
