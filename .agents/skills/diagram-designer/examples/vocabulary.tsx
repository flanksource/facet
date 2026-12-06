// @live
import { Page } from '@flanksource/facet';
import { VOCABULARY_CATALOG } from './vocabulary/catalog';
import { VOCABULARY_SECTIONS } from './vocabulary/sections';

export default function Vocabulary() {
  return (
    <>
      {VOCABULARY_CATALOG.map(({ key, title }) => {
        const Example = VOCABULARY_SECTIONS[key];
        return <Page key={key} id={`vocabulary-${key}`} title={title}><Example /></Page>;
      })}
    </>
  );
}
