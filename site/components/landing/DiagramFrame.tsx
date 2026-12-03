import { useEffect, useRef, useState } from 'react';

// From ~/.agents/skills/flanksource-website/assets/DiagramFrame.tsx.
// facet renders a diagram at a fixed canvas width with its arrows baked in, so
// the page scales the whole iframe to the column rather than reflowing it.
//
// `src` is the already-resolved URL of a `facet html --inline` render (resolve it
// with withBase at the call site). `width` is the canvas width the template declares.
//
// Change from the skill asset: the frame re-measures when its wrapper resizes,
// because the landing page swaps a wide and a narrow figure with CSS and a frame
// that loaded while hidden measures zero height.
export function DiagramFrame({ src, width, title }: { src: string; width: number; title: string }) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const loadedRef = useRef(false);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState(0);

  const measure = () => {
    const document = frameRef.current?.contentDocument;
    const root = document?.getElementById('facet-root');
    if (!document?.body || !root) throw new Error(`diagram ${src} has no #facet-root; re-render it with facet html --inline`);
    loadedRef.current = true;
    document.body.style.margin = '0';
    const measured = Math.ceil(root.getBoundingClientRect().height);
    if (measured > 0) setHeight(measured);
  };

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry!.contentRect.width === 0) return;
      setScale(Math.min(1, entry!.contentRect.width / width));
      if (loadedRef.current) measure();
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [width]);

  // A statically rendered page can finish loading the iframe before React
  // hydrates and attaches onLoad, so measure now if it is already complete.
  useEffect(() => {
    if (frameRef.current?.contentDocument?.readyState === 'complete' && frameRef.current.contentDocument.body?.childElementCount) {
      measure();
    }
  }, []);

  return (
    <div ref={wrapperRef} className="w-full overflow-hidden rounded-card border border-night-edge bg-night" style={{ height: height * scale || undefined }}>
      <iframe
        ref={frameRef}
        src={src}
        title={title}
        onLoad={measure}
        scrolling="no"
        className="block border-0"
        style={{ width, height: height || 600, transform: `scale(${scale})`, transformOrigin: '0 0' }}
      />
    </div>
  );
}
