// @live
// How facet works, for the landing page at desktop width: a template and its
// data fan in to facet, which writes print formats (HTML, PDF, PNG) and
// editable Office files (DOCX, PPTX). Narrow screens get how-facet-works-narrow.tsx.
// Render with: pnpm run render:diagrams
import { Arrow, Diagram } from '@flanksource/facet';
import { Docx, Html, Json, Markdown, Pdf, Png, Pptx, React, Yaml } from '@flanksource/icons/mi';
import { Canvas, Card, Flag, Hub, Line, NIGHT, Tile, Title, column, flow, row } from './parts';

export default function HowFacetWorks() {
  return (
    <Canvas width={1100} padding="56px 40px">
      <Diagram className="relative">
        {(id) => (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={column(64)}>
                <Card id={id('template')} label="Template" color={NIGHT.green} width={300}>
                  <Title>A document as code</Title>
                  <div style={row(16)}>
                    <Tile icon={React} label="tsx" />
                    <Tile icon={Markdown} label="md" />
                    <Tile icon={Markdown} label="mdx" />
                  </div>
                  <Line>Pages, headers and sections from the component library</Line>
                </Card>
                <Card id={id('data')} label="Data" color={NIGHT.green} width={300}>
                  <Title>The numbers behind it</Title>
                  <div style={row(16)}>
                    <Tile icon={Json} label="json" />
                    <Tile icon={Yaml} label="yaml" />
                  </div>
                  <Line>
                    <Flag>--data</Flag> or <Flag>--data-loader</Flag>, checked by <Flag>--schema</Flag>
                  </Line>
                </Card>
              </div>

              <Hub id={id('facet')} width={264} />

              <div style={column(64)}>
                <Card id={id('print')} label="Print" color={NIGHT.orange} width={300}>
                  <Title>Pages to print or share</Title>
                  <div style={row(16)}>
                    <Tile icon={Html} label="html" />
                    <Tile icon={Pdf} label="pdf" />
                    <Tile icon={Png} label="png" />
                  </div>
                  <Line>PDF and PNG captured in Chromium at the template&apos;s page size</Line>
                </Card>
                <Card id={id('office')} label="Office" color={NIGHT.orange} width={300}>
                  <Title>Word and PowerPoint files</Title>
                  <div style={row(16)}>
                    <Tile icon={Docx} label="docx" />
                    <Tile icon={Pptx} label="pptx" />
                  </div>
                  <Line>Native headings, tables and TOC fields; slides at 16:9 or 4:3</Line>
                </Card>
              </div>
            </div>

            <Arrow from={id('template')} to={id('facet')} startAnchor="right" endAnchor={{ position: 'left', offset: { y: -40 } }} {...flow(NIGHT.green)} />
            <Arrow from={id('data')} to={id('facet')} startAnchor="right" endAnchor={{ position: 'left', offset: { y: 40 } }} {...flow(NIGHT.green)} />
            <Arrow from={id('facet')} to={id('print')} startAnchor={{ position: 'right', offset: { y: -40 } }} endAnchor="left" {...flow(NIGHT.rail, 3)} />
            <Arrow from={id('facet')} to={id('office')} startAnchor={{ position: 'right', offset: { y: 40 } }} endAnchor="left" {...flow(NIGHT.rail, 3)} />
          </>
        )}
      </Diagram>
    </Canvas>
  );
}
