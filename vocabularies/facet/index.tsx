import type { ReactNode } from "react";
import { VocabularyPreview, type VocabularyDeclaration } from "@flanksource/clicky-ui/comments";
import { VOCABULARY_CATALOG } from "../../.agents/skills/diagram-designer/examples/vocabulary/catalog";
import { SwatchMarker } from "../../.agents/skills/diagram-designer/examples/vocabulary/common";
import { VOCABULARY_SECTIONS } from "../../.agents/skills/diagram-designer/examples/vocabulary/sections";
import items from "./items.json";

export const vocabulary = {
  alias: "facet",
  instructions: "This vocabulary describes Facet diagram styles: boxes, colour roles and treatments, lines, protocols, architecture elements, authorization models, canvases, frames, containers, actors, rails and callouts. Read `facet:type/key` as the swatch named `type/key` on the diagram-designer vocabulary sheet; it is a style variant, not a component name. Open the item's `references` (the specimen in `facet/.agents/skills/diagram-designer/examples/vocabulary/`) and the Facet component it renders, such as `BoxNode` in `facet/src/components/diagram`, before editing a diagram. The diagram-designer skill (`facet/.agents/skills/diagram-designer/SKILL.md`) explains when each variant applies. When a comment asks to use or change to a reference, apply that variant as its description says; when it identifies an existing element, read it as that element's current presentation, not a request to change it.",
  items,
} satisfies VocabularyDeclaration;

export const meta = { title: "Facet vocabulary", description: "Diagram-designer style swatches: boxes, lines, architecture elements, canvases, containers, actors, rails and callouts." };

const markSwatch = (name: string, specimen: ReactNode) => <VocabularyPreview id={name} className="block w-full">{specimen}</VocabularyPreview>;

export default function FacetVocabulary() {
  return <article className="space-y-8 bg-white p-4 text-slate-900 sm:p-6">
    <header className="space-y-2">
      <h1 className="text-xl font-semibold">{meta.title}</h1>
      <p className="text-sm text-slate-600">{meta.description}</p>
    </header>
    <SwatchMarker.Provider value={markSwatch}>
      {VOCABULARY_CATALOG.map(({ key, title }) => {
        const Section = VOCABULARY_SECTIONS[key];
        return <section key={key} aria-labelledby={`facet-${key}`} className="space-y-3">
          <h2 id={`facet-${key}`} className="text-lg font-semibold">{title}</h2>
          <Section />
        </section>;
      })}
    </SwatchMarker.Provider>
  </article>;
}
