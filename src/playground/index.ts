import { mountFillPdf } from './fill-pdf-app';
import { isThemeColor, isThemeFontStack, renderThemeColors, renderThemeFonts } from './theme-pickers';
import { createBrowserPreview, inspectStyles } from './browser-runtime';

const preview = createBrowserPreview();

// The playground page reads these through window.FacetPlayground. The bundle is
// an ES module, so nothing is exposed as a global unless it is assigned here.
export const FacetPlayground = {
  mountFillPdf,
  isThemeColor,
  isThemeFontStack,
  renderThemeColors,
  renderThemeFonts,
  createBrowserPreview,
  inspectStyles,
  renderBrowserPage: preview.render,
  disposeBrowserPage: preview.dispose,
  invalidateBrowserPage: preview.invalidate,
  showBrowserError: preview.showError,
};

declare global {
  interface Window { FacetPlayground: typeof FacetPlayground }
}

window.FacetPlayground = FacetPlayground;
