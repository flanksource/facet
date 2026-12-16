import type { ComponentType, ReactNode } from 'react';
import { Azure, AzureAvailabilitySet, AzureResourceGroup, AzureSubscription, AzureVnet, GcpProject, GcpVirtualPrivateCloud, GoogleCloud } from '@flanksource/icons/mi';
import { FaAws } from 'react-icons/fa';
import { IoBusinessOutline, IoCloudOutline, IoExpandOutline, IoFlagOutline, IoGlobeOutline, IoLockClosedOutline, IoPersonOutline } from 'react-icons/io5';
import { DENSITY_TOKENS, useDiagramStyle, type Density } from './style';
import { EditableText, type DataAttributes } from './editable';

type Glyph = ComponentType<{ size?: number | string; color?: string }>;

export interface CloudGroupPreset {
  /** The label draw.io gives a new group of this kind. */
  label: string;
  stroke: string;
  text: string;
  fill?: string;
  dashed?: boolean;
  /** False draws the edge in the fill colour, as draw.io does for subnets and projects. */
  edge?: boolean;
  /** The corner badge: `filled` is a monochrome glyph, white on a square of the group colour (AWS's group icons); `logo` a vendor logo in its own colours. */
  icon?: { glyph: Glyph; badge: 'filled' | 'logo' };
}

const filled = (glyph: Glyph) => ({ glyph, badge: 'filled' as const });
const logo = (glyph: Glyph) => ({ glyph, badge: 'logo' as const });

/**
 * Cloud groups in draw.io's style: a square-cornered group whose kind is told by its edge (colour, dashes) and a
 * badge flush in its top-left corner. AWS follows draw.io's AWS 2021 groups, whose icons are filled squares in the
 * group colour; Azure and Google Cloud have no official draw.io groups and follow their architecture-centre
 * conventions in the same chrome.
 */
export const CLOUD_GROUPS = {
  aws: {
    cloud: { label: 'AWS Cloud', stroke: '#232F3E', text: '#232F3E', icon: filled(FaAws) },
    account: { label: 'AWS Account', stroke: '#CD2264', text: '#CD2264', icon: filled(IoPersonOutline) },
    region: { label: 'Region', stroke: '#00A4A6', text: '#147EBA', dashed: true, icon: filled(IoFlagOutline) },
    'availability-zone': { label: 'Availability Zone', stroke: '#147EBA', text: '#147EBA', dashed: true },
    vpc: { label: 'VPC', stroke: '#8C4FFF', text: '#8C4FFF', icon: filled(IoCloudOutline) },
    'public-subnet': { label: 'Public subnet', stroke: '#7AA116', text: '#248814', fill: '#F2F6E8', edge: false, icon: filled(IoLockClosedOutline) },
    'private-subnet': { label: 'Private subnet', stroke: '#00A4A6', text: '#147EBA', fill: '#E6F6F7', edge: false, icon: filled(IoLockClosedOutline) },
    'security-group': { label: 'Security group', stroke: '#DD3522', text: '#DD3522' },
    'auto-scaling-group': { label: 'Auto Scaling group', stroke: '#D86613', text: '#D86613', dashed: true, icon: filled(IoExpandOutline) },
    'data-center': { label: 'Corporate data center', stroke: '#7D8998', text: '#5A6C86', icon: filled(IoBusinessOutline) },
  },
  azure: {
    cloud: { label: 'Microsoft Azure', stroke: '#0078D4', text: '#0078D4', icon: logo(Azure) },
    subscription: { label: 'Subscription', stroke: '#0078D4', text: '#0078D4', dashed: true, icon: logo(AzureSubscription) },
    'resource-group': { label: 'Resource group', stroke: '#767676', text: '#505050', dashed: true, icon: logo(AzureResourceGroup) },
    region: { label: 'Region', stroke: '#0078D4', text: '#0078D4', dashed: true, icon: filled(IoGlobeOutline) },
    vnet: { label: 'Virtual network', stroke: '#00BCF2', text: '#0063B1', fill: '#F2FBFE', icon: logo(AzureVnet) },
    subnet: { label: 'Subnet', stroke: '#00BCF2', text: '#0063B1', dashed: true },
    'availability-set': { label: 'Availability set', stroke: '#773ADC', text: '#773ADC', dashed: true, icon: logo(AzureAvailabilitySet) },
  },
  gcp: {
    cloud: { label: 'Google Cloud', stroke: '#9AA0A6', text: '#5F6368', icon: logo(GoogleCloud) },
    project: { label: 'Project', stroke: '#F1F3F4', text: '#5F6368', fill: '#F1F3F4', edge: false, icon: logo(GcpProject) },
    region: { label: 'Region', stroke: '#4285F4', text: '#1967D2', dashed: true },
    zone: { label: 'Zone', stroke: '#9AA0A6', text: '#5F6368', dashed: true },
    vpc: { label: 'VPC network', stroke: '#34A853', text: '#188038', fill: '#E6F4EA', edge: false, icon: logo(GcpVirtualPrivateCloud) },
    subnet: { label: 'Subnet', stroke: '#34A853', text: '#188038', dashed: true },
  },
} as const satisfies Record<string, Record<string, CloudGroupPreset>>;

export type CloudProvider = keyof typeof CLOUD_GROUPS;
export type CloudGroupKind<P extends CloudProvider = CloudProvider> = keyof typeof CLOUD_GROUPS[P] & string;

export interface CloudGroupProps<P extends CloudProvider = CloudProvider> extends DataAttributes {
  id?: string;
  provider: P;
  kind: CloudGroupKind<P>;
  /** Defaults to draw.io's label for the kind. */
  title?: ReactNode;
  children?: ReactNode;
  /** Padding, gaps and type scale. Defaults to the DiagramStyleProvider density, else comfortable. */
  density?: Density;
  minWidth?: string;
  className?: string;
}

const BADGE = 22;

export default function CloudGroup<P extends CloudProvider>({
  id, provider, kind, title, children, density, minWidth, className, ...dataAttributes
}: CloudGroupProps<P>) {
  const style = useDiagramStyle();
  const tokens = DENSITY_TOKENS[density ?? style.density];
  const presets: Record<string, CloudGroupPreset> = CLOUD_GROUPS[provider];
  const preset = Object.prototype.hasOwnProperty.call(presets, kind) ? presets[kind] : undefined;
  if (!preset) throw new Error(`Unknown ${provider} cloud group: ${kind}`);
  const Icon = preset.icon?.glyph;
  const isFilled = preset.icon?.badge === 'filled';
  return (
    <div {...dataAttributes} id={id} data-cloud-provider={provider} data-cloud-group={kind}
      className={['relative flex flex-col', className].filter(Boolean).join(' ')}
      style={{ minWidth, borderWidth: 1, borderStyle: preset.dashed ? 'dashed' : 'solid', borderColor: preset.edge === false ? preset.fill : preset.stroke,
        backgroundColor: preset.fill, color: preset.text, fontSize: tokens.title, fontFamily: style.fonts?.body }}>
      <div data-cloud-group-header className="flex items-start font-semibold" style={{ minHeight: BADGE, fontFamily: style.fonts?.heading }}>
        {Icon && <span data-cloud-group-badge={preset.icon!.badge} className="flex shrink-0 items-center justify-center"
          // Flush over the corner: the square covers the group's own edge, as draw.io places it.
          style={{ width: BADGE, height: BADGE, margin: '-1px 0 0 -1px', ...(isFilled ? { backgroundColor: preset.stroke } : {}) }}>
          <Icon size={isFilled ? 14 : 16} color={isFilled ? '#FFFFFF' : preset.stroke} />
        </span>}
        <span className="leading-tight" style={{ padding: `4px ${tokens.body} 0 ${Icon ? '4px' : tokens.body}` }}>
          <EditableText prop="title">{title ?? preset.label}</EditableText>
        </span>
      </div>
      <div className="flex flex-col" style={{ gap: tokens.gap, padding: tokens.body }}>{children}</div>
    </div>
  );
}
