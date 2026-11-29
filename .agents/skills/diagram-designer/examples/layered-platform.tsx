// @live
import React from 'react';
import { Page, Diagram, Arrow, COLORS } from '@flanksource/facet';
import { Argo, Aws, Azure, Flux, Gitlab, GoogleCloud, Http, K8S, Prometheus, Slack, Teams, Terraform } from '@flanksource/icons/mi';

type Icon = React.ComponentType<{ className?: string }>;
type Tone = 'commercial' | 'community' | 'oss';

// One source of truth for tier styling and the legend, so the two cannot drift.
const TONES: Record<Tone, { label: string; color: string }> = {
  commercial: { label: 'Commercial', color: COLORS.accent },
  community: { label: 'Community', color: COLORS.outputBorder },
  oss: { label: 'Open source', color: COLORS.muted },
};

// Row geometry shared by the frame and both side columns: the side heading equals the inputs band,
// the row gap, the frame's top border and its top padding (less the tier gap that follows the heading),
// so every chip sits level with its tier.
const INPUTS_HEIGHT = 64;
const ROW_GAP = 24;
const FRAME_BORDER = 2;
const FRAME_PADDING = 24;
const TIER_GAP = 12;
const SIDE_HEADING_HEIGHT = INPUTS_HEIGHT + ROW_GAP + FRAME_BORDER + FRAME_PADDING - TIER_GAP;
const FRAME_WIDTH = 600;
const DEPLOY_GAP = 24;
const DEPLOY_OFFSET = (FRAME_WIDTH + DEPLOY_GAP) / 4;

const tint = (color: string, alpha: string) => `${color}${alpha}`;
const connector = { showHead: false, path: 'straight', strokeWidth: 1.5, color: COLORS.muted, dashness: { strokeLen: 2, nonStrokeLen: 3 } } as const;

function Input({ icon: InputIcon, label }: { icon: Icon; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <div className="flex items-center gap-1.5 rounded-full border px-3 py-1 text-[9pt] font-semibold" style={{ borderColor: tint(COLORS.primary, '60'), color: COLORS.accent }}>
        <InputIcon className="h-4 w-4" />{label}
      </div>
      <svg width="14" height="10" viewBox="0 0 14 10">
        <polyline points="1,1 7,8 13,1" fill="none" stroke={COLORS.primary} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function Tier({ id, tone, title, items }: { id: string; tone: Tone; title: string; items: string[] }) {
  const { color } = TONES[tone];
  return (
    <div id={id} className="flex h-[72px] items-center gap-4 rounded-lg border-2" style={{ paddingInline: 16, backgroundColor: tint(color, '12'), borderColor: tint(color, '60') }}>
      <div className="w-[130px] shrink-0 text-[11pt] font-bold" style={{ color }}>{title}</div>
      <div className="flex flex-wrap gap-2">
        {items.map((item) => (
          <span key={item} className="rounded-full bg-white px-2.5 py-0.5 text-[8.5pt]" style={{ color: COLORS.accent, border: `1px solid ${tint(color, '40')}` }}>{item}</span>
        ))}
      </div>
    </div>
  );
}

function SideChip({ id, icon: ChipIcon, label }: { id: string; icon: Icon; label: string }) {
  return (
    <div className="flex h-[72px] items-center">
      <div id={id} className="flex w-full items-center gap-2 rounded-lg border bg-white px-3 py-2 text-[9pt] font-semibold" style={{ borderColor: tint(COLORS.muted, '50'), color: COLORS.accent }}>
        <ChipIcon className="h-5 w-5 shrink-0" />{label}
      </div>
    </div>
  );
}

function SideHeading({ label }: { label: string }) {
  return (
    <div className="flex items-end pb-3 text-[8pt] font-bold uppercase tracking-[0.2em]" style={{ height: SIDE_HEADING_HEIGHT, color: COLORS.muted }}>{label}</div>
  );
}

function DeployGroup({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <div id={id} className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-3" style={{ borderColor: COLORS.muted }}>
      <div className="text-[10pt] font-bold" style={{ color: COLORS.accent }}>{title}</div>
      <div className="flex items-center gap-5">{children}</div>
    </div>
  );
}

function DeployTarget({ icon: TargetIcon, label }: { icon: Icon; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <TargetIcon className="h-6 w-6" />
      <span className="text-[8pt]" style={{ color: COLORS.muted }}>{label}</span>
    </div>
  );
}

export default function LayeredPlatform() {
  return (
    <Page pageSize="a4-landscape" margins={{ top: 8, right: 8, bottom: 8, left: 8 }}>
      <Diagram className="w-max bg-white p-6">
        {(id) => (
          <>
            <div className="grid gap-x-10" style={{ rowGap: ROW_GAP, gridTemplateColumns: `150px ${FRAME_WIDTH}px 150px` }}>
              <div className="col-start-1 row-span-2 row-start-1 flex flex-col" style={{ rowGap: TIER_GAP }}>
                <SideHeading label="Integrations" />
                <SideChip id={id('in-k8s')} icon={K8S} label="Kubernetes" />
                <SideChip id={id('in-cloud')} icon={Aws} label="Cloud APIs" />
                <SideChip id={id('in-metrics')} icon={Prometheus} label="Prometheus" />
              </div>

              <div className="col-start-2 row-start-1 flex items-start justify-around" style={{ height: INPUTS_HEIGHT }}>
                <Input icon={Gitlab} label="Git" />
                <Input icon={Flux} label="Flux" />
                <Input icon={Argo} label="Argo CD" />
                <Input icon={Terraform} label="Terraform" />
                <Input icon={Http} label="Webhooks" />
              </div>

              <div id={id('frame')} className="relative col-start-2 row-start-2 flex flex-col rounded-xl" style={{ rowGap: TIER_GAP, border: `${FRAME_BORDER}px solid ${tint(COLORS.primary, '60')}`, padding: FRAME_PADDING }}>
                <div className="absolute -top-[13pt] left-6 bg-white px-2 text-[13pt] font-bold" style={{ color: COLORS.accent }}>Acme Platform</div>
                <Tier id={id('tier-commercial')} tone="commercial" title="Enterprise" items={['SSO & RBAC', 'Audit log', 'Multi-tenancy', 'Support']} />
                <Tier id={id('tier-community')} tone="community" title="Operations" items={['Playbooks', 'Notifications', 'Dashboards']} />
                <Tier id={id('tier-oss')} tone="oss" title="Core" items={['Config catalog', 'Health checks', 'Topology', 'Scrapers']} />
              </div>

              <div className="col-start-3 row-span-2 row-start-1 flex flex-col" style={{ rowGap: TIER_GAP }}>
                <SideHeading label="Applications" />
                <SideChip id={id('out-slack')} icon={Slack} label="Slack" />
                <SideChip id={id('out-teams')} icon={Teams} label="Teams" />
                <SideChip id={id('out-azure')} icon={Azure} label="Azure DevOps" />
              </div>

              <div className="col-start-2 row-start-3 mt-10 grid grid-cols-2" style={{ columnGap: DEPLOY_GAP }}>
                <DeployGroup id={id('deploy-saas')} title="SaaS">
                  <DeployTarget icon={Aws} label="AWS" />
                  <DeployTarget icon={GoogleCloud} label="Google Cloud" />
                </DeployGroup>
                <DeployGroup id={id('deploy-self')} title="Self-hosted">
                  <DeployTarget icon={K8S} label="Kubernetes" />
                  <DeployTarget icon={Terraform} label="Terraform" />
                </DeployGroup>
              </div>

              <div className="col-start-2 row-start-4 flex justify-center gap-6">
                {(Object.keys(TONES) as Tone[]).map((tone) => (
                  <div key={tone} className="flex items-center gap-2 text-[8.5pt]" style={{ color: COLORS.muted }}>
                    <span className="h-3 w-5 rounded-sm border-2" style={{ backgroundColor: tint(TONES[tone].color, '12'), borderColor: tint(TONES[tone].color, '60') }} />
                    {TONES[tone].label}
                  </div>
                ))}
              </div>
            </div>

            <Arrow {...connector} from={id('in-k8s')} to={id('tier-commercial')} startAnchor="right" endAnchor="left" />
            <Arrow {...connector} from={id('in-cloud')} to={id('tier-community')} startAnchor="right" endAnchor="left" />
            <Arrow {...connector} from={id('in-metrics')} to={id('tier-oss')} startAnchor="right" endAnchor="left" />
            <Arrow {...connector} from={id('tier-commercial')} to={id('out-slack')} startAnchor="right" endAnchor="left" />
            <Arrow {...connector} from={id('tier-community')} to={id('out-teams')} startAnchor="right" endAnchor="left" />
            <Arrow {...connector} from={id('tier-oss')} to={id('out-azure')} startAnchor="right" endAnchor="left" />
            <Arrow variant="secondary" path="straight" from={id('frame')} to={id('deploy-saas')} startAnchor={{ position: 'bottom', offset: { x: -DEPLOY_OFFSET } }} endAnchor="top" />
            <Arrow variant="secondary" path="straight" from={id('frame')} to={id('deploy-self')} startAnchor={{ position: 'bottom', offset: { x: DEPLOY_OFFSET } }} endAnchor="top" />
          </>
        )}
      </Diagram>
    </Page>
  );
}
