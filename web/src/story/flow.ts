// Three-step visual architecture diagram shown at the end of the comic, before #proof:
// makes clear what runs locally on the editor's computer vs what settles on Stellar.

export type StepLocation = 'editor' | 'stellar';

export interface WhereStep {
  readonly number: 1 | 2 | 3;
  readonly location: StepLocation;
  readonly place: string;
  readonly action: string;
  readonly note: string;
  readonly icon: 'check' | 'stellar' | 'decrypt';
}

export const WHERE_FLOW_TITLE = 'Where each step happens';
export const WHERE_FLOW_SUBTITLE = 'Proofs stay off-chain. No middleman holds the key.';

export const WHERE_STEPS: readonly WhereStep[] = [
  {
    number: 1,
    location: 'editor',
    place: 'On the editor’s computer',
    action: 'Proofs checked',
    note: 'Off-chain, locally before paying.',
    icon: 'check',
  },
  {
    number: 2,
    location: 'stellar',
    place: 'On Stellar',
    action: 'Payment locked, key published, payment released (or refund)',
    note: 'Smart contract escrow · no key custodian.',
    icon: 'stellar',
  },
  {
    number: 3,
    location: 'editor',
    place: 'On the editor’s computer',
    action: 'Original decrypted',
    note: 'Opened locally with the published key.',
    icon: 'decrypt',
  },
] as const;

const SVG_NS = 'http://www.w3.org/2000/svg';

function iconSvg(kind: WhereStep['icon']): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('where-icon');

  const add = (tag: string, attrs: Record<string, string>) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  };

  if (kind === 'check') {
    // Desk monitor with checkmark: local off-chain verification.
    add('rect', { x: '2', y: '3', width: '16', height: '11' });
    add('path', { d: 'M7 17h6M10 14v3' });
    add('path', { d: 'M6.8 8.7l2.2 2.2 4.4-4.4' });
  } else if (kind === 'stellar') {
    // Strongbox lock + key hole: Soroban escrow on Stellar.
    add('rect', { x: '3', y: '8', width: '14', height: '10' });
    add('path', { d: 'M6.5 8V5.5a3.5 3.5 0 0 1 7 0V8' });
    add('circle', { cx: '10', cy: '12.5', r: '1.4', fill: 'currentColor', stroke: 'none' });
    add('path', { d: 'M10 13.5v2' });
  } else {
    // Desk monitor with framed photo mountain/sun: local decryption.
    add('rect', { x: '2', y: '3', width: '16', height: '11' });
    add('path', { d: 'M7 17h6M10 14v3' });
    add('path', { d: 'M4.5 11.8l3.2-3.2 2.4 2.2 2.2-2.2 3.2 3.2' });
    add('circle', { cx: '13.5', cy: '6.2', r: '1', fill: 'currentColor', stroke: 'none' });
  }

  return svg;
}

export function buildWhereFlow(): HTMLElement {
  const section = document.createElement('section');
  section.className = 'where-flow';
  section.id = 'where-flow';
  section.setAttribute('aria-labelledby', 'where-flow-title');

  const header = document.createElement('div');
  header.className = 'where-flow-head';

  const heading = document.createElement('h3');
  heading.className = 'where-flow-title';
  heading.id = 'where-flow-title';
  heading.textContent = WHERE_FLOW_TITLE;

  const sub = document.createElement('p');
  sub.className = 'where-flow-sub';
  sub.textContent = WHERE_FLOW_SUBTITLE;

  header.append(heading, sub);

  const list = document.createElement('ol');
  list.className = 'where-steps';

  for (const step of WHERE_STEPS) {
    const li = document.createElement('li');
    li.className = `where-step where-step--${step.location}`;
    li.dataset.location = step.location;

    const head = document.createElement('div');
    head.className = 'where-step-head';

    const num = document.createElement('span');
    num.className = 'where-num';
    num.setAttribute('aria-hidden', 'true');
    num.textContent = String(step.number);

    const place = document.createElement('span');
    place.className = 'where-place';
    place.textContent = step.place;

    head.append(num, iconSvg(step.icon), place);

    const action = document.createElement('p');
    action.className = 'where-action';
    action.textContent = step.action;

    const note = document.createElement('p');
    note.className = 'where-note';
    note.textContent = step.note;

    li.append(head, action, note);
    list.append(li);
  }

  section.append(header, list);
  return section;
}

/** Inserts the three-step flow inside `#ending`, before the final action row. Idempotent. */
export function mountWhereFlow(ending: HTMLElement): HTMLElement {
  const existing = ending.querySelector<HTMLElement>('#where-flow');
  if (existing) return existing;
  const flow = buildWhereFlow();
  const actions = ending.querySelector('.tool-row');
  if (actions) ending.insertBefore(flow, actions);
  else ending.append(flow);
  return flow;
}
