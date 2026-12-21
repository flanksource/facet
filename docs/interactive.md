# Interactive report controls

`@flanksource/facet/interactive` is a React-only module (no Facet component, clicky-ui or other runtime dependency) for documents that render both as a printed report and as an interactive page. A template reads one typed controls object; when it is absent the template prints statically.

## API

```tsx
import {
  createReportControls, ReportModeProvider, useReportMode,
  ControlSlot, AnnotationSlot, SourceLink, TechnicalDetails,
} from '@flanksource/facet/interactive';
```

| Export | Purpose |
|---|---|
| `createReportControls<T>()` | Returns `{ Provider, useControls }`. `<Provider value={T}>` supplies the controls; `useControls()` returns `T \| null`, and `null` outside the provider. Each call makes an independent context. |
| `ReportModeProvider mode` / `useReportMode()` | `'print'` (default) or `'interactive'`. Selects which side of each slot renders. |
| `ControlSlot control print` | A control (verdict, input) in interactive mode; its static stand-in (a checkbox, a blank) in print. |
| `AnnotationSlot interactive print` | An editable comment in interactive mode; the recorded text in print. Renders nothing when the active mode has no content. |
| `SourceLink href` | An anchor to where a statement came from; plain text when `href` is absent. |
| `TechnicalDetails summary open` | A native `<details>`: collapsed on screen unless `open`, always expanded in print mode so nothing is hidden on paper. Browser-printing an interactive page keeps a closed `<details>` closed (the browser omits its body), so pass `open` where the body must appear on paper. |

Slots emit `data-slot` and `data-mode` attributes so a stylesheet can target them (for example hiding `[data-slot="control"][data-mode="interactive"]` under `@media print`).

## Pattern

1. Define the controls shape your document needs and create the provider once, at module scope.
2. In the body component call `useControls()`. Render the static form when it is `null`, and place controls through slots otherwise.
3. The host wraps the body in `ReportModeProvider` and `Provider` for the interactive page, and renders the body bare for PDF/HTML export. Everything renders with `renderToStaticMarkup`, so no client JavaScript is needed for export.

See `examples/interactive/ChecklistReport.tsx`.
