import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { CatalogCard } from './catalog';
import { specimenKind } from './specimenKind';
import { tokenCssVariable } from './tokenVar';
import { identifierText } from './Identifier';

export function formatTokenValue(raw: unknown, type?: string, unit = ''): string {
  if (typeof raw === 'string') {
    try { return formatTokenValue(JSON.parse(raw), type, unit); } catch { return raw + unit; }
  }
  if (Array.isArray(raw)) return type === 'cubicBezier' ? `cubic-bezier(${raw.join(', ')})` : raw.join(', ');
  if (raw && typeof raw === 'object') {
    if ('value' in raw && 'unit' in raw) return `${raw.value}${raw.unit}`;
    if ('hex' in raw) return String(raw.hex);
    return Object.entries(raw).map(([key, value]) => `${key}: ${formatTokenValue(value)}`).join(', ');
  }
  return `${raw ?? ''}${unit}`;
}

// A size wider than the bed is drawn at its true width and clipped, as in the generic size specimen.
function FigmaSize({ hooks, variable }: { hooks: Record<string, string>; variable: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setClipped((element.firstElementChild as HTMLElement).offsetWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [variable]);
  return (
    <div className="figma-size" {...hooks}>
      <div className="specimen-viewport" ref={viewport} data-clipped={clipped || undefined}><div className="figma-mark figma-mark--size" data-specimen-mark="" style={{ width: variable }} /></div>
      {/* Keep the mark aligned when the same row includes both clipped and fitting sizes. */}
      <small aria-hidden={!clipped}>{clipped ? 'clipped' : '\u00a0'}</small>
    </div>
  );
}

export function FigmaSpecimen({ card, family }: { card: CatalogCard; family: string }) {
  const token = card.tokens[0];
  const variableName = tokenCssVariable(token.path);
  const variable = `var(${variableName})`;
  const kind = specimenKind(token, family);
  const hooks = { 'data-specimen': kind, 'data-token-path': token.path, 'data-specimen-var': variableName };
  if (family === 'color') return <div className="figma-mark figma-mark--color" {...hooks} data-specimen-mark="" style={{ background: variable }} />;
  if (family === 'space') return token.path.endsWith('.px-0')
    ? <span className="figma-mark figma-mark--zero" {...hooks} data-specimen-mark="">0 · no gap</span>
    : <div className="figma-mark figma-mark--space" {...hooks} data-specimen-mark="" style={{ gap: variable, width: variable }} />;
  if (family === 'size') return <FigmaSize hooks={hooks} variable={variable} />;
  if (family === 'radius') return <div className="figma-mark figma-mark--radius" {...hooks} data-specimen-mark="" style={{ borderRadius: variable }} />;
  if (family === 'opacity') return <div className="figma-mark figma-mark--opacity" {...hooks} data-specimen-mark="" style={{ opacity: variable }} />;
  if (family === 'type / size') return <span className="figma-type-frame" {...hooks}><span className="figma-mark figma-mark--type" data-specimen-mark="" style={{ fontSize: variable }}>Aa · Caelos</span></span>;
  if (family === 'type / line') return <span className="figma-type-frame" {...hooks}><span className="figma-mark figma-mark--type" data-specimen-mark="" style={{ lineHeight: variable }}>Aa · line height</span></span>;
  return <span className="figma-type-frame" {...hooks}><span className="figma-mark figma-mark--type" data-specimen-mark="" style={{ fontWeight: variable }}>Aa · Caelos</span></span>;
}

export function FigmaTierOneSpecimen({ card }: { card: CatalogCard }) {
  const specimen = card.figmaSpecimen!;
  if (specimen.kind === 'gap') return <div className="figma-recipe-gap" data-specimen="gap">No catalog recipe yet</div>;
  if (specimen.kind === 'surface-layer') return <div className="figma-surface-layer" data-layer={specimen.layer} />;
  if (specimen.kind === 'separator') return <div className="figma-separator" data-axis={specimen.axis} />;
  // Figma's relationship studies set words apart by the relationship's spacing token.
  return <div className="figma-relationship" data-relationship={specimen.relationship} data-setting={specimen.setting}>
    {specimen.relationship === 'inset' ? <span>Content</span> : <><span>One</span><span>Two</span></>}
  </div>;
}

function easingCurve([xStart, yStart, xEnd, yEnd]: number[]) {
  return `M 0 1 C ${xStart} ${1 - yStart} ${xEnd} ${1 - yEnd} 1 0`;
}

// Analytic unit-step response: the coefficients are the family's catalog parameters.
function springCurve(parameters: Record<string, number>) {
  const { stiffness, damping, mass } = parameters;
  const omega = Math.sqrt(stiffness / mass);
  const decay = damping / (2 * mass);
  const discriminant = decay * decay - omega * omega;
  const rate = discriminant > 0 ? decay - Math.sqrt(discriminant) : decay;
  const horizon = 6 / rate;
  const points = Array.from({ length: 121 }, (_, index) => {
    const time = index / 120 * horizon;
    let remaining;
    if (Math.abs(discriminant) < Number.EPSILON) remaining = Math.exp(-decay * time) * (1 + decay * time);
    else if (discriminant < 0) {
      const frequency = Math.sqrt(-discriminant);
      remaining = Math.exp(-decay * time) * (Math.cos(frequency * time) + decay / frequency * Math.sin(frequency * time));
    } else {
      const root = Math.sqrt(discriminant);
      remaining = ((decay + root) * Math.exp((-decay + root) * time) - (decay - root) * Math.exp((-decay - root) * time)) / (2 * root);
    }
    // Stable SVG serialization across server and browser Math implementations.
    return `${index === 0 ? 'M' : 'L'} ${(index / 120).toFixed(6)} ${remaining.toFixed(6)}`;
  });
  return points.join(' ');
}

export function Specimen({ card, family }: { card: CatalogCard; family: string }) {
  const token = card.tokens[0];
  const source = card.specimen;
  const kind = specimenKind(card.alias && source ? source : token, card.alias ? '' : family, source);
  const variable = tokenCssVariable(card.alias ?? token.path);
  const css = `var(${variable})`;
  const raw = source?.rawValue ?? token.value;
  const viewport = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    if (kind !== 'size' || !viewport.current) return;
    const element = viewport.current;
    const measure = () => setClipped((element.firstElementChild as HTMLElement).offsetWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [kind, variable]);

  function drawing(className: string, style: CSSProperties, children?: ReactNode) {
    return <div className={className} data-specimen-drawing="" style={style}>{children}</div>;
  }
  const block = <span className="specimen-block" />;
  const dot = <span className="specimen-dot" />;
  const catalog = ['angle', 'tracking', 'word-spacing', 'fraction', 'spring', 'value'].includes(kind);
  let content: ReactNode;
  switch (kind) {
    case 'swatch':
      content = <ul className="swatch-list"><li className="swatch" data-swatch="" data-token-path={token.path} aria-label={token.path} style={{ background: css }} /></ul>;
      break;
    case 'gap':
      content = drawing('specimen-gap', { gap: css }, <>{block}{block}<span className="specimen-bracket" style={{ inlineSize: css }} /></>);
      break;
    case 'radius': content = drawing('specimen-square', { borderRadius: css }); break;
    case 'border': content = <svg className="specimen-square specimen-edge" data-specimen-drawing="" style={{ strokeWidth: css }} aria-label="Edge width"><rect /></svg>; break;
    case 'blur': content = <div className="specimen-blur-ground">{block}{drawing('specimen-blur-layer', { backdropFilter: `blur(${css})` })}</div>; break;
    case 'font-size': content = drawing('specimen-text', { fontSize: css }, 'Aa'); break;
    case 'line-height': content = drawing('specimen-text', { lineHeight: css }, <>Sample text<br />Sample text</>); break;
    case 'distance': content = <div className="specimen-distance">{dot}{drawing('specimen-dot specimen-ghost', { translate: css })}</div>; break;
    case 'size': content = drawing('specimen-sized', { inlineSize: css, blockSize: css }); break;
    case 'font-family': content = drawing('specimen-text', { fontFamily: css }, 'Aa Bb 0123'); break;
    case 'font-weight': content = drawing('specimen-text', { fontWeight: css }, 'Aa Bb'); break;
    case 'duration': content = <div className="specimen-track">{drawing('specimen-dot specimen-motion-dot', { animationDuration: css })}</div>; break;
    case 'easing': {
      const points = raw as number[];
      content = <><svg className="specimen-plot" viewBox="0 -0.2 1 1.4" aria-label="Easing curve" data-control-points={JSON.stringify(points)}><path d={easingCurve(points)} /></svg><div className="specimen-track">{drawing('specimen-dot specimen-motion-dot', { animationTimingFunction: css })}</div></>;
      break;
    }
    case 'opacity': content = <div className="specimen-contrast">{drawing('specimen-square', { opacity: css })}</div>; break;
    case 'saturation': content = drawing('specimen-strip', { filter: `saturate(${css})` }); break;
    case 'angle': content = drawing('specimen-arrow', { transform: `rotate(${formatTokenValue(raw, token.type, 'deg')})` }, '→'); break;
    case 'fraction': content = <div className="specimen-track">{drawing('specimen-fill', { inlineSize: formatTokenValue(Number(raw) * 100, undefined, '%') })}</div>; break;
    case 'scale': content = <div className="specimen-outline">{drawing('specimen-square', { scale: css })}</div>; break;
    case 'stack': content = <div className="specimen-stack">{block}{drawing('specimen-square', { zIndex: css })}</div>; break;
    case 'spring': content = <><svg className="specimen-plot" viewBox="0 -0.2 1 1.4" aria-label="Spring step response"><path d={springCurve(source!.spring!)} /></svg><small>{token.path.split('.').at(-1)}</small></>; break;
    case 'tracking': content = drawing('specimen-text', { letterSpacing: formatTokenValue(raw, token.type, 'em') }, 'Tracking'); break;
    case 'word-spacing': content = drawing('specimen-text', { wordSpacing: formatTokenValue(raw, token.type, 'em') }, 'Words in space'); break;
    case 'feature': {
      const feature = token.path.split('.').at(-1);
      content = <div className="specimen-feature"><span style={{ fontFeatureSettings: `"${feature}" on` }}>0O0 <small>on</small></span><span data-specimen-drawing="" style={{ fontFeatureSettings: `"${feature}" ${css}` }}>0O0 <small>off</small></span></div>;
      break;
    }
    default: content = null;
  }
  return <div className="specimen" data-specimen={kind} data-token-path={token.path} data-specimen-var={catalog ? 'catalog' : variable}>
    {content && <div className="specimen-viewport" ref={viewport} data-clipped={clipped || undefined}>{content}</div>}
    {clipped && <small>clipped</small>}
    <code>{identifierText(formatTokenValue(raw, source?.type ?? token.type))}</code>
    {card.alias && <p>→ {identifierText(card.alias)}</p>}
  </div>;
}
