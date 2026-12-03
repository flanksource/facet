import { useState } from 'react';
import { UiCheck, UiCopy } from '@flanksource/clicky-ui/icons';
import { cn } from '../magicui/utils';

type CopyState = 'idle' | 'copied' | 'failed';

const STATUS: Record<CopyState, string> = { idle: '', copied: 'Copied', failed: 'Copy failed: select the command and copy it' };

// The command is plain, selectable text before hydration; the button only adds a shortcut.
export function CopyCommand({ command, className }: { command: string; className?: string }) {
  const [state, setState] = useState<CopyState>('idle');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setState('copied');
    } catch (error) {
      console.error('Copying the install command failed', error);
      setState('failed');
    }
  };

  return (
    <div className={cn('max-w-full', className)}>
      <div className="flex items-center rounded-control border border-night-control bg-night-card font-mono text-sm">
        <span className="pl-4 text-night-green select-none" aria-hidden="true">
          $
        </span>
        <code className="min-w-0 flex-1 overflow-x-auto bg-transparent px-3 py-3 whitespace-nowrap text-night-text">{command}</code>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy command: ${command}`}
          className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-r-control border-0 border-l border-solid border-night-control bg-transparent text-night-muted transition-colors hover:bg-night-raised hover:text-night-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-night-purple"
        >
          {state === 'copied' ? <UiCheck className="h-5 w-5 text-night-green" /> : <UiCopy className="h-5 w-5" />}
        </button>
      </div>
      <p role="status" className={cn('m-0 mt-2 font-mono text-xs', state === 'failed' ? 'text-night-orange' : 'sr-only')}>
        {STATUS[state]}
      </p>
    </div>
  );
}
