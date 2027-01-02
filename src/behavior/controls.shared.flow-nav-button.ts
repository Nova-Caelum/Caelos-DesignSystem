import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { FlowNavButtonBehavior, FlowNavButtonProps } from '../../generated/components/mobile/FlowNavButton';

export type BehaviorProps = {
  onSelect: () => void;
};

const reducedMotion = '(prefers-reduced-motion: reduce)';

function onPreference(changed: () => void) {
  const preference = matchMedia(reducedMotion);
  preference.addEventListener('change', changed);
  return () => preference.removeEventListener('change', changed);
}

const read = (style: CSSStyleDeclaration, name: string) => style.getPropertyValue(`--${name}`).trim();

/** The colour of the line. With a cloud field in use the card paints two layers, and this is what they give together. */
function lineColour(style: CSSStyleDeclaration, tone: FlowNavButtonProps['tone']) {
  if (tone !== 'cloud') return read(style, 'sys-color-text-supporting');
  const [body, bodyAlpha, wash, washAlpha] = ['body', 'body-alpha', 'wash-start', 'wash-start-alpha']
    .map((name) => read(style, `primitives-shared-cloud-${name}`));
  return `color-mix(in srgb, ${wash} calc(${washAlpha} * 100%), color-mix(in srgb, ${body} calc(${bodyAlpha} * 100%), transparent))`;
}

export function useBehavior({ 'aria-label': label, behavior, selected, disabled, variant, tone = 'rest' }: FlowNavButtonProps): FlowNavButtonBehavior {
  const pill = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const shown = useRef(tone);
  const colour = useRef<Animation>(undefined);
  const still = useSyncExternalStore(onPreference, () => matchMedia(reducedMotion).matches, () => false);

  useLayoutEffect(() => {
    // Only the overline look has a line. The pill moves in the other one.
    const target = line.current ?? pill.current;
    if (!target) return;
    const style = getComputedStyle(target);
    const time = `${read(style, 'base-motion-duration-ms-180')} ${read(style, 'base-motion-easing-curve-0-16-1-0-3-1')}`;
    const moving = line.current ? ['opacity', 'transform'] : ['background-color'];
    target.style.transition = still ? 'none' : moving.map((property) => `${property} ${time}`).join(', ');
    return () => { target.style.transition = ''; };
  }, [variant, still]);

  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = tone;
    if (before === tone || !line.current) return;

    const style = getComputedStyle(line.current);
    const time = read(style, 'primitives-shared-cloud-duration');
    // A change on the way starts from the colour of that moment.
    const from = colour.current?.playState === 'running' ? style.backgroundColor : lineColour(style, before);
    colour.current?.cancel();
    if (matchMedia(reducedMotion).matches) return;
    colour.current = line.current.animate(
      { backgroundColor: [from, lineColour(style, tone)], backgroundImage: ['none', 'none'] },
      // The browser writes a time of the catalog in seconds.
      { duration: parseFloat(time) * (time.endsWith('ms') ? 1 : 1000), easing: read(style, 'primitives-shared-cloud-ease') },
    );
  }, [tone]);

  return {
    parts: {
      root: {
        'aria-disabled': disabled || undefined,
        'aria-label': disabled ? `${label}, coming soon` : label,
        'aria-current': selected ? 'page' : undefined,
        onClick: behavior?.onSelect,
      },
      indicator: { ref: pill },
      selected: {
        ref: line,
        style: { transform: selected ? 'none' : 'scaleX(var(--base-motion-scale-factor-0-4))' },
      },
    },
  };
}
