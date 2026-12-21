// Tests for the three-step "where each step happens" diagram and mobile layout guards.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WHERE_FLOW_SUBTITLE,
  WHERE_FLOW_TITLE,
  WHERE_STEPS,
  buildWhereFlow,
  mountWhereFlow,
} from '../src/story/flow';

interface FakeNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeNode[];
  classList: { add: (...names: string[]) => void };
  setAttribute: (name: string, value: string) => void;
  append: (...nodes: FakeNode[]) => void;
  insertBefore: (node: FakeNode, ref: FakeNode | null) => void;
  querySelector: (selector: string) => FakeNode | null;
}

function makeFakeElement(tag: string): FakeNode {
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    dataset: {},
    attrs: new Map(),
    children: [],
    classList: {
      add: (...names: string[]) => {
        const cur = node.className ? node.className.split(/\s+/) : [];
        node.className = [...cur, ...names].join(' ');
      },
    },
    setAttribute(name: string, value: string) {
      node.attrs.set(name, value);
    },
    append(...nodes: FakeNode[]) {
      node.children.push(...nodes);
    },
    insertBefore(child: FakeNode, ref: FakeNode | null) {
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
    },
    querySelector(selector: string): FakeNode | null {
      for (const c of node.children) {
        if (selector.startsWith('#') && c.id === selector.slice(1)) return c;
        if (selector.startsWith('.') && c.className.split(/\s+/).includes(selector.slice(1))) return c;
        const found = c.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
  };
  return node;
}

const originalDocument = globalThis.document;

afterEach(() => {
  if (originalDocument === undefined) {
    delete (globalThis as { document?: Document }).document;
  } else {
    globalThis.document = originalDocument;
  }
});

const storyCss = readFileSync(new URL('../src/story/story.css', import.meta.url), 'utf8');

describe('three-step where-it-happens diagram', () => {
  it('defines the three steps in order: editor computer -> Stellar -> editor computer', () => {
    expect(WHERE_STEPS).toHaveLength(3);
    expect(WHERE_STEPS.map((s) => s.number)).toEqual([1, 2, 3]);
    expect(WHERE_STEPS.map((s) => s.location)).toEqual(['editor', 'stellar', 'editor']);

    expect(WHERE_STEPS[0]!.place).toMatch(/editor.*computer/i);
    expect(WHERE_STEPS[0]!.action).toMatch(/proofs checked/i);
    expect(WHERE_STEPS[0]!.note).toMatch(/off-chain/i);

    expect(WHERE_STEPS[1]!.place).toMatch(/Stellar/i);
    expect(WHERE_STEPS[1]!.action).toMatch(/payment locked/i);
    expect(WHERE_STEPS[1]!.action).toMatch(/key published/i);
    expect(WHERE_STEPS[1]!.action).toMatch(/payment released/i);
    expect(WHERE_STEPS[1]!.action).toMatch(/refund/i);

    expect(WHERE_STEPS[2]!.place).toMatch(/editor.*computer/i);
    expect(WHERE_STEPS[2]!.action).toMatch(/original decrypted/i);
  });

  it('never claims on-chain Groth16 verification or a key custodian', () => {
    const allCopy = [
      WHERE_FLOW_TITLE,
      WHERE_FLOW_SUBTITLE,
      ...WHERE_STEPS.flatMap((s) => [s.place, s.action, s.note]),
    ].join(' ');
    expect(allCopy).not.toMatch(/groth16 on[- ]chain|verified on[- ]chain|trusted custodian|always|guarantee/i);
    expect(allCopy).toMatch(/off-chain/i);
    expect(allCopy).toMatch(/no (middleman|key custodian)/i);
  });

  it('mounts accessible real-text markup before .tool-row and stays idempotent', () => {
    globalThis.document = {
      createElement: (tag: string) => makeFakeElement(tag),
      createElementNS: (_ns: string, tag: string) => makeFakeElement(tag),
    } as unknown as Document;

    const ending = makeFakeElement('div');
    const tileDemo = makeFakeElement('div');
    tileDemo.id = 'story-tile-demo';
    const actions = makeFakeElement('div');
    actions.className = 'tool-row';
    ending.append(tileDemo, actions);

    const mounted = mountWhereFlow(ending as unknown as HTMLElement) as unknown as FakeNode;
    expect(mounted.id).toBe('where-flow');
    expect(mounted.attrs.get('aria-labelledby')).toBe('where-flow-title');
    // Placed after the tile demo and before the Proof/Replay action row.
    expect(ending.children.map((c) => c.id || c.className)).toEqual(['story-tile-demo', 'where-flow', 'tool-row']);

    // Idempotent second call returns the same node without duplicating.
    const again = mountWhereFlow(ending as unknown as HTMLElement) as unknown as FakeNode;
    expect(again).toBe(mounted);
    expect(ending.children).toHaveLength(3);

    // Decorative SVG icons and step numbers are hidden from assistive tech; text stays real.
    const list = mounted.children.find((c) => c.tagName === 'OL');
    expect(list).toBeDefined();
    expect(list!.children).toHaveLength(3);
    for (const item of list!.children) {
      expect(item.tagName).toBe('LI');
      const head = item.children[0]!;
      const num = head.children[0]!;
      const svg = head.children[1]!;
      const place = head.children[2]!;
      expect(num.attrs.get('aria-hidden')).toBe('true');
      expect(svg.tagName).toBe('SVG');
      expect(svg.attrs.get('aria-hidden')).toBe('true');
      expect(place.textContent.length).toBeGreaterThan(0);
    }

    // Direct builder returns an independent section node.
    const built = buildWhereFlow() as unknown as FakeNode;
    expect(built.tagName).toBe('SECTION');
  });

  it('guards mobile tile figures against image overflow and styles the three-step flow', () => {
    expect(storyCss).toMatch(/\.ending-tile figure\s*\{[^}]*min-width:\s*0/);
    expect(storyCss).toMatch(/\.ending-tile :is\(img, canvas\)\s*\{[^}]*max-width:\s*100%/);
    expect(storyCss).toMatch(/\.where-steps\s*\{/);
    expect(storyCss).toMatch(/\.comic\[data-ending='true'\]/);
  });
});
