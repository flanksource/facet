// @live
// How facet works, for phone and tablet widths: the same story as
// how-facet-works.tsx, flowing top to bottom so labels stay readable when scaled.
// Render with: pnpm run render:diagrams
import { Arrow, Diagram } from '@flanksource/facet';
import { Docx, Html, Json, Markdown, Pdf, Png, Pptx, React, Yaml } from '@flanksource/icons/mi';
import { Canvas, Card, Hub, NIGHT, Tile, column, flow, row } from './parts';

export default function HowFacetWorksNarrow() {
  return (
    <Canvas width={560} padding="40px 24px">
      <Diagram className="relative">
        {(id) => (
          <div style={{ ...column(72), alignItems: 'center' }}>
            <div style={{ ...row(16), alignItems: 'stretch' }}>
              <Card id={id('template')} label="Template" color={NIGHT.green} width={248}>
                <div style={row(12)}>
                  <Tile icon={React} label="tsx" />
                  <Tile icon={Markdown} label="md" />
                  <Tile icon={Markdown} label="mdx" />
                </div>
              </Card>
              <Card id={id('data')} label="Data" color={NIGHT.green} width={248}>
                <div style={row(12)}>
                  <Tile icon={Json} label="json" />
                  <Tile icon={Yaml} label="yaml" />
                </div>
              </Card>
            </div>

            <Hub id={id('facet')} width={400} />

            <div style={{ ...row(16), alignItems: 'stretch' }}>
              <Card id={id('print')} label="Print" color={NIGHT.orange} width={248}>
                <div style={row(12)}>
                  <Tile icon={Html} label="html" />
                  <Tile icon={Pdf} label="pdf" />
                  <Tile icon={Png} label="png" />
                </div>
              </Card>
              <Card id={id('office')} label="Office" color={NIGHT.orange} width={248}>
                <div style={row(12)}>
                  <Tile icon={Docx} label="docx" />
                  <Tile icon={Pptx} label="pptx" />
                </div>
              </Card>
            </div>

            <Arrow from={id('template')} to={id('facet')} startAnchor="bottom" endAnchor={{ position: 'top', offset: { x: -50 } }} {...flow(NIGHT.green)} />
            <Arrow from={id('data')} to={id('facet')} startAnchor="bottom" endAnchor={{ position: 'top', offset: { x: 50 } }} {...flow(NIGHT.green)} />
            <Arrow from={id('facet')} to={id('print')} startAnchor={{ position: 'bottom', offset: { x: -50 } }} endAnchor="top" {...flow(NIGHT.rail, 3)} />
            <Arrow from={id('facet')} to={id('office')} startAnchor={{ position: 'bottom', offset: { x: 50 } }} endAnchor="top" {...flow(NIGHT.rail, 3)} />
          </div>
        )}
      </Diagram>
    </Canvas>
  );
}
