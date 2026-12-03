import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VOCABULARY_CATALOG } from "../../.agents/skills/diagram-designer/examples/vocabulary/catalog";
import FacetVocabulary, { vocabulary } from "./index";

const html = renderToStaticMarkup(<FacetVocabulary />);

describe("Facet vocabulary page", () => {
  it("declares unique, described items whose type is the id prefix and whose section is in the catalog", () => {
    const sections = new Set<string>(VOCABULARY_CATALOG.map(({ key }) => key));
    expect(vocabulary.alias).toBe("facet");
    expect(new Set(vocabulary.items.map(item => item.id)).size).toBe(vocabulary.items.length);
    expect(vocabulary.items.filter(item => !(item.id.startsWith(`${item.type}/`) && item.label === item.id && item.description.trim() && item.references.length && sections.has(item.section)))).toEqual([]);
  });

  it("renders exactly one anchored preview per declared item, in declaration order", () => {
    const markers = [...html.matchAll(/data-vocabulary-preview="([^"]+)" data-comment-anchor="vocabulary:([^"]+)"/g)].map(([, id, anchor]) => [id, anchor]);
    expect(markers).toEqual(vocabulary.items.map(item => [item.id, item.id]));
  });

  it("renders one section per catalog entry", () => {
    expect([...html.matchAll(/<section\b/g)]).toHaveLength(VOCABULARY_CATALOG.length);
  });
});
