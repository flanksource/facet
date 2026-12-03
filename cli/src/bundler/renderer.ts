/**
 * HTML assembly utilities — inline rendered CSS into the rendered HTML so the
 * output is a single self-contained document.
 */

/**
 * Combine HTML and CSS into a self-contained HTML document
 *
 * If the HTML already contains a <style> tag with the CSS (from the component),
 * this returns the HTML as-is. Otherwise, it inlines the CSS.
 *
 * @param html - HTML content
 * @param css - CSS content to inline
 * @returns Complete HTML document
 */
export function combineHTMLAndCSS(html: string, css: string): string {
  return withUtf8Charset(inlineCSS(html, css));
}

// withUtf8Charset leads the head with a utf-8 charset when the document
// declares none: without one in its first 1024 bytes a browser decodes it as
// windows-1252 ("·" becomes "Â·"), and the inlined CSS alone outruns that.
function withUtf8Charset(html: string): string {
  if (/<meta\b[^>]*\bcharset\s*=/i.test(html)) {
    return html;
  }
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (head) => `${head}\n<meta charset="utf-8">`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (open) => `${open}<head>\n<meta charset="utf-8">\n</head>`);
  }
  // A bare fragment: lead with the declaration, after any doctype.
  const doctype = /^\s*<!doctype[^>]*>\s*/i.exec(html)?.[0] ?? '';
  return `${doctype}<meta charset="utf-8">\n${html.slice(doctype.length)}`;
}

function inlineCSS(html: string, css: string): string {
  // If no CSS provided, return HTML as-is
  if (!css) {
    return html;
  }

  // Otherwise, inline the CSS into the <head>
  // Find the </head> tag and insert CSS before it.
  // The replacement is passed as a function: as a string, `$&`, `$'` and `$n`
  // inside the generated CSS would be expanded as substitution patterns rather
  // than inserted literally.
  if (html.includes('</head>')) {
    return html.replace('</head>', () => `<style>${css}</style></head>`);
  }

  // If no <head>, try to insert after <html>
  if (html.includes('<html')) {
    return html.replace(/<html[^>]*>/, (match) => `${match}<head><style>${css}</style></head>`);
  }

  // Fallback: wrap in complete HTML document
  return `<!DOCTYPE html>
<html>
<head>
<style>${css}</style>
</head>
<body>
${html}
</body>
</html>`;
}
