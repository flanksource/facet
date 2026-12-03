import React from 'react';
import { COLORS } from './colors';
import { BOX_CLASSES, DEFAULT_NODE_PALETTE, type BoxStyle, type NodeFonts, type NodePalette } from './nodeStyles';
import { DENSITY_TOKENS, useDiagramStyle, type Density } from './style';
import { EditableText, editableText, type DataAttributes } from './editable';

/** Which edge a port docks to, and where along that edge it sits. */
export type PortPosition =
  | 'top-left' | 'top-middle' | 'top-right'
  | 'bottom-left' | 'bottom-middle' | 'bottom-right'
  | 'left-top' | 'left-middle' | 'left-bottom'
  | 'right-top' | 'right-middle' | 'right-bottom';

type PortEdge = 'top' | 'bottom' | 'left' | 'right';

/**
 * A chip docked onto the box border — an interaction point such as an endpoint,
 * a protocol or a stage marker. Give it an `id` and an arrow may terminate on
 * the port itself rather than on the box as a whole.
 */
export interface BoxNodePort {
  /** Arrow endpoint id. Arrows may target a port; inner sections stay off-limits. */
  id?: string;
  position: PortPosition;
  /**
   * Extent along the docked edge: a width on top/bottom, a height on left/right.
   * Percentages resolve against the box. Defaults to the chip's content size.
   */
  size?: string;
  /** Chip fill. White text renders on top. Defaults to the box's header color. */
  color?: string;
  icon?: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  /** Chip label. Ignored when `node` is set. */
  label?: React.ReactNode;
  /** Escape hatch: render this instead of the icon+label chip. */
  node?: React.ReactNode;
}

export interface BoxNodeProps extends DataAttributes {
  variant?: BoxStyle;
  palette?: NodePalette;
  fonts?: NodeFonts;
  icon?: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  /** Arrow-endpoint id. Arrows target this outer container, never inner sections. */
  id?: string;
  /** Header content. May be a string or a node (e.g. icon + label). */
  title: React.ReactNode;
  /** Body content: sub-items, pills, icon grids, tables. */
  children?: React.ReactNode;
  /** Header background. White text is rendered on top. */
  headerColor?: string;
  /** Body background. Always a light tint — never dark. */
  bodyColor?: string;
  /** Border color for the whole box. */
  borderColor?: string;
  /** Minimum box width, e.g. "200px". */
  minWidth?: string;
  /** Shorthand for `density="compact"`; `density` wins when both are set. */
  compact?: boolean;
  /** Padding and type scale. Defaults to the DiagramStyleProvider density, else comfortable. */
  density?: Density;
  /** Dashed instead of solid border, for an open slot the reader fills with their own content. */
  dashed?: boolean;
  /**
   * Tailwind shadow class for the box, e.g. "shadow-2xl" for a hub. Pass
   * "shadow-none" for print: a shadow makes Chromium emit a PDF soft mask, and
   * some PDF viewers flatten those to opaque grey blocks behind the box.
   */
  shadow?: string;
  /** Chips docked onto the box border. See {@link BoxNodePort}. */
  ports?: BoxNodePort[];
  /**
   * Tailwind fallback for the header background, e.g. "bg-blue-600". When set
   * and no `borderColor` is given, the border color is derived from it.
   */
  className?: string;
  /** Tailwind fallback for the body background, e.g. "bg-blue-50". */
  bodyClassName?: string;
}

const TAILWIND_BG = /\bbg-([a-z]+)-(\d{2,3})\b/;

/** Map a Tailwind `bg-{color}-{shade}` class to a `border-{color}-600` class. */
export function deriveBorderClass(className: string | undefined): string | undefined {
  const match = className?.match(TAILWIND_BG);
  if (!match) return undefined;
  return `border-${match[1]}-600`;
}

/** How far a chip overlaps the box border, matching the box's `border-2`. */
const BORDER_WIDTH = 2;

/** Where along its edge a port sits, from the two halves of its position. */
const ALIGNMENT: Record<string, 'start' | 'middle' | 'end'> = {
  left: 'start',
  top: 'start',
  middle: 'middle',
  right: 'end',
  bottom: 'end',
};

/**
 * The two margins that run along an edge. Auto margins distribute ports along
 * it, so several ports share one slot side by side instead of stacking, and a
 * lone centred port centres against the box rather than against its neighbours.
 * Neither ever collides with the docked-side margin, which is perpendicular.
 */
const ALONG_EDGE: Record<PortEdge, [keyof React.CSSProperties, keyof React.CSSProperties]> = {
  top: ['marginLeft', 'marginRight'],
  bottom: ['marginLeft', 'marginRight'],
  left: ['marginTop', 'marginBottom'],
  right: ['marginTop', 'marginBottom'],
};

const EDGES: Record<PortEdge, {
  aligns: string[];
  /** Grid cell of the edge's slot in the 3x3 wrapper. */
  slot: string;
  /**
   * The slot runs along its edge and packs ports against the box, so several
   * ports on one edge sit side by side; auto margins then place each one at its
   * own alignment.
   */
  axis: string;
  rounded: string;
  /** Pulls the chip onto the border on its docked side. */
  margin: 'marginTop' | 'marginBottom' | 'marginLeft' | 'marginRight';
  /** `size` is the extent along the edge, so which box it sets depends on it. */
  sizeProp: 'width' | 'height';
}> = {
  top: {
    aligns: ['left', 'middle', 'right'],
    slot: 'col-start-2 row-start-1',
    axis: 'flex flex-row items-end',
    rounded: 'rounded-t-md',
    margin: 'marginBottom',
    sizeProp: 'width',
  },
  bottom: {
    aligns: ['left', 'middle', 'right'],
    slot: 'col-start-2 row-start-3',
    axis: 'flex flex-row items-start',
    rounded: 'rounded-b-md',
    margin: 'marginTop',
    sizeProp: 'width',
  },
  left: {
    aligns: ['top', 'middle', 'bottom'],
    slot: 'col-start-1 row-start-2',
    axis: 'flex flex-col items-end',
    rounded: 'rounded-l-md',
    margin: 'marginRight',
    sizeProp: 'height',
  },
  right: {
    aligns: ['top', 'middle', 'bottom'],
    slot: 'col-start-3 row-start-2',
    axis: 'flex flex-col items-start',
    rounded: 'rounded-r-md',
    margin: 'marginLeft',
    sizeProp: 'height',
  },
};

const EDGE_ORDER: PortEdge[] = ['top', 'left', 'right', 'bottom'];

export interface PortPlacement {
  edge: PortEdge;
  /** Tailwind rounding, dropped on the docked side. */
  rounded: string;
  style: React.CSSProperties;
}

/**
 * Resolve a port's position into the flex alignment, border overlap and extent
 * that place its chip on the box edge.
 */
export function portPlacement(position: PortPosition, size?: string): PortPlacement {
  const [edge, align] = position.split('-') as [PortEdge, string];
  const spec = EDGES[edge];
  if (!spec || !spec.aligns.includes(align)) {
    throw new Error(
      `BoxNode: unknown port position "${position}". Expected one of ${EDGE_ORDER
        .flatMap((name) => EDGES[name].aligns.map((value) => `${name}-${value}`))
        .join(', ')}.`,
    );
  }
  const [start, end] = ALONG_EDGE[edge];
  const alignment = ALIGNMENT[align];
  return {
    edge,
    rounded: spec.rounded,
    style: {
      ...(alignment !== 'start' ? { [start]: 'auto' } : {}),
      ...(alignment !== 'end' ? { [end]: 'auto' } : {}),
      [spec.margin]: -BORDER_WIDTH,
      ...(size ? { [spec.sizeProp]: size } : {}),
    },
  };
}

function Port({ port, defaultColor }: { port: BoxNodePort; defaultColor: string }) {
  const { icon: Icon, label, node } = port;
  const placement = portPlacement(port.position, port.size);

  if (node != null) {
    return <div id={port.id} style={placement.style}>{node}</div>;
  }

  return (
    <div
      id={port.id}
      className={[
        'flex items-center gap-1.5 px-2 py-1 overflow-hidden',
        'text-[10px] font-bold text-white',
        placement.rounded,
      ].join(' ')}
      style={{ ...placement.style, backgroundColor: port.color ?? defaultColor }}
    >
      {Icon && <Icon className="w-3 h-3 shrink-0" />}
      {label != null && <span className="truncate">{label}</span>}
    </div>
  );
}

/**
 * A diagram node: a colored header above a light body. The primary node type
 * for node-and-arrow diagrams. Prefer the inline `headerColor`/`bodyColor`/
 * `borderColor` props with the COLORS palette; the Tailwind `className`/
 * `bodyClassName` props are a fallback that auto-derives the border.
 */
export default function BoxNode({
  variant: variantProp,
  palette: paletteProp,
  fonts: fontsProp,
  icon,
  description,
  footer,
  id,
  title,
  children,
  headerColor,
  bodyColor,
  borderColor,
  minWidth,
  compact,
  density: densityProp,
  dashed,
  shadow,
  ports,
  className,
  bodyClassName,
  ...dataAttributes
}: BoxNodeProps) {
  const style = useDiagramStyle();
  const variant = variantProp ?? style.shape?.box ?? 'header';
  const palette = paletteProp ?? style.palette;
  const fonts = fontsProp ?? style.fonts;
  const tokens = DENSITY_TOKENS[densityProp ?? (compact ? 'compact' : style.density)];
  if (!Object.prototype.hasOwnProperty.call(BOX_CLASSES, variant)) throw new Error(`Unknown box style: ${variant}`);
  const p = palette ?? DEFAULT_NODE_PALETTE;
  const header = variant === 'header';
  const dark = variant === 'chip-dark';
  headerColor ??= palette?.accent ?? (className ? undefined : p.accent);
  bodyColor ??= palette?.tint ?? (bodyClassName ? undefined : p.tint);
  borderColor ??= palette?.border;
  const usesInlineColors = headerColor != null || bodyColor != null || borderColor != null;
  const resolvedBorder = borderColor ?? (usesInlineColors ? COLORS.primary : undefined);
  const derivedBorderClass = resolvedBorder ? undefined : deriveBorderClass(className);
  const docked = ports?.length ? ports : undefined;

  const containerStyle: React.CSSProperties = {
    minWidth, fontFamily: fonts?.body,
    ...(!header ? {
      borderColor: variant === 'card' || variant === 'ghost' || variant === 'accent' ? p.panelBorder : borderColor ?? p.border,
      backgroundColor: dark ? p.dark : variant === 'ghost' || variant === 'borderless' ? 'transparent' : variant === 'tinted' || variant === 'tile' ? bodyColor ?? p.tint : p.surface,
      color: dark ? p.onDark : p.text,
      ...(variant === 'accent' ? { borderLeftColor: headerColor ?? p.accent } : {}),
    } : palette ? { color: p.text } : {}),
  };
  if (resolvedBorder && header) containerStyle.borderColor = resolvedBorder;

  const headerStyle: React.CSSProperties | undefined = headerColor
    ? { backgroundColor: headerColor }
    : undefined;
  const bodyStyle: React.CSSProperties | undefined = bodyColor
    ? { backgroundColor: bodyColor }
    : undefined;

  const box = (
    <div
      {...dataAttributes}
      id={id}
      data-editable-box="variant"
      className={[
        BOX_CLASSES[variant],
        dashed || variant === 'dashed' || variant === 'ghost' ? 'border-dashed' : 'border-solid',
        shadow ?? (header ? 'shadow-lg' : variant === 'card' ? 'shadow-sm' : ''),
        !header && className,
        derivedBorderClass,
        // The box is the grid's centre cell; ports occupy the surrounding slots.
        docked && 'col-start-2 row-start-2',
      ]
        .filter(Boolean)
        .join(' ')}
      style={containerStyle}
      data-box-style={variant}
    >
      {variant === 'stacked' && <span aria-hidden="true" data-node-stack className="absolute inset-0 -z-10 translate-x-1 translate-y-1 rounded-md" style={{ backgroundColor: p.surface, boxShadow: `0 0 0 1px ${p.border}` }} />}
      {variant === 'accent' ? (
        <>
          <div className="flex items-start gap-2" style={{ padding: tokens.header }}>
            {icon}
            <div className="min-w-0 text-left">
              <div className="font-bold" style={{ fontSize: tokens.title, fontFamily: fonts?.heading }}><EditableText prop="title">{title}</EditableText></div>
              {description != null && <div {...editableText('description', description)} className="leading-snug" style={{ fontSize: tokens.detail, color: p.muted }}>{description}</div>}
            </div>
          </div>
          {children != null && <div className={bodyClassName} style={{ padding: tokens.body }}>{children}</div>}
        </>
      ) : <>
      <div
        className={[
          'font-bold',
          header ? 'text-center text-white' : '',
          header && !headerStyle ? className : '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={{ padding: tokens.header, fontSize: tokens.title, ...(header ? headerStyle : {}), fontFamily: fonts?.heading, ...(header && palette ? { color: p.onAccent } : {}) }}
      >
        {icon != null ? <span className={variant === 'tile' ? 'flex flex-col items-center gap-2' : 'flex items-center justify-center gap-2'}>{icon}<EditableText prop="title">{title}</EditableText></span> : <EditableText prop="title">{title}</EditableText>}
      </div>
      {(description != null || children != null) && (
        <div
          className={bodyStyle ? undefined : bodyClassName}
          style={{ padding: tokens.body, ...(header ? bodyStyle : {}) }}
        >
          {description != null && <div {...editableText('description', description)} className="leading-snug" style={{ fontSize: tokens.detail, color: dark ? p.onDark : p.muted }}>{description}</div>}
          {children}
        </div>
      )}
      </>}
      {footer != null && <div {...editableText('footer', footer)} className="mx-2 border-t py-1 text-[9px]" style={{ borderColor: p.border, fontFamily: fonts?.mono }}>{footer}</div>}
    </div>
  );

  if (!docked) return box;

  // Ports cannot live inside the box: its root is overflow-hidden so rounded-xl
  // can clip the header's square corners, which would clip an overhanging chip
  // too. They are siblings in a 3x3 grid instead, laid out in normal flow so
  // nothing depends on absolute positioning surviving the Diagram width freeze.
  return (
    <div
      className="grid"
      style={{ gridTemplateColumns: 'auto auto auto', gridTemplateRows: 'auto auto auto' }}
    >
      {EDGE_ORDER.map((edge) => {
        const onEdge = docked.filter((port) => portPlacement(port.position).edge === edge);
        if (!onEdge.length) return null;
        return (
          <div key={edge} className={`${EDGES[edge].slot} ${EDGES[edge].axis} z-10`}>
            {onEdge.map((port, index) => (
              <Port
                key={port.id ?? `${port.position}-${index}`}
                port={port}
                defaultColor={headerColor ?? COLORS.primary}
              />
            ))}
          </div>
        );
      })}
      {box}
    </div>
  );
}
