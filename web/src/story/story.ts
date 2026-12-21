// The comic's controller: navigation, the reader's moves, speech bubbles, sounds and proof stamps.
// Every stamp points to prototype C's recorded testnet sale A; opening one only reads Horizon.
import { renderPhoto } from '../../../scripts/lib/photo';
import { saleA, type ReplayStep } from '../replay';
import { horizonTransaction, NetworkError } from '../stellar';
import { H, W } from './art';
import { Diorama } from './diorama';
import type { Cue } from './music';
import { drawScene, makeAssets, type FrameOut } from './scenes';
import { SCENES, type Action, type ActKey, type Bubble, type StampId } from './script';

type Tone = 'good' | 'warn' | 'wait';

interface Stamp {
  tone: Tone;
  kicker: string;
  title: string;
  detail: string;
  href: string;
}

const HOLD_MS = 900;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const step = (key: string): ReplayStep => saleA.steps.find((s) => s.key === key)!;

// ---------------------------------------------------------------- stamps: the replay, read live

const STAMP_TEXT: Record<StampId, { title: string; detail: string; step?: string }> = {
  fund: { title: 'Proof checked, price locked', detail: 'The contract verified the proof before accepting the agency’s money.', step: 'fund' },
  lock: { title: 'Refunds paused, key still private', detail: 'Amara bought time to collect her fee without sharing the key.', step: 'lock' },
  refused: { title: 'Refund refused', detail: 'After the original deadline, a refund simulation was refused while the payment was reserved.' },
  claim: { title: 'Paid and decrypted', detail: 'One transaction paid Amara and published the release key; the agency rebuilt the exact original file.', step: 'claim' },
  proof: { title: 'Real sale on Stellar testnet', detail: 'See Amara’s payment, then try a separate demo of post-quantum signatures (ML-DSA).' },
};

async function loadStamp(id: StampId): Promise<Stamp> {
  const text = STAMP_TEXT[id];
  if (!text.step) return { tone: 'good', kicker: 'Testnet replay', ...text, href: '#proof' };
  const s = step(text.step);
  try {
    const tx = await horizonTransaction(s.hash!);
    const agrees = tx.successful === (s.status === 'SUCCESS') && tx.ledger === s.ledger;
    return agrees
      ? { tone: 'good', kicker: 'Testnet replay · confirmed live', ...text, href: s.href }
      : { tone: 'warn', kicker: 'Testnet replay · differs now', ...text, href: s.href };
  } catch (err) {
    const why = err instanceof NetworkError ? 'Horizon unreachable' : 'not readable now';
    return { tone: 'warn', kicker: `Testnet replay · ${why}`, ...text, href: s.href };
  }
}

// ---------------------------------------------------------------- controller

export interface Story {
  /** Shows the story at `scene` (0-based) and starts the animation. */
  resume(scene: number): void;
  pause(): void;
}

const DEFAULT_ANCHOR = { amara: { x: W * 0.25, y: H * 0.3 }, editor: { x: W * 0.75, y: H * 0.3 }, rescuer: { x: W * 0.45, y: H * 0.35 } } as const;

export function mountStory(onCue: (cue: Cue) => void = () => {}): Story {
  const canvas = el<HTMLCanvasElement>('comic-canvas');
  const comic = el('comic');
  const bubbleLayer = el('bubbles');
  const stampSlot = el('stamp-slot');
  const stepLabel = el('caption-step');
  const title = el('caption-title');
  const caption = el('caption-text');
  const moves = el('moves');
  const moveButtons = el('move-buttons');
  const moveHint = el('move-hint');
  const ending = el('ending');
  const prev = el<HTMLButtonElement>('prev');
  const next = el<HTMLButtonElement>('next');
  const dots = el('dots');
  const backToStory = el<HTMLAnchorElement>('back-to-story');

  const ctx = canvas.getContext('2d')!;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const renderer = new Diorama(W, H);
  const image = new ImageData(renderer.pixels, W, H);
  const assets = makeAssets(renderPhoto());

  let scene = 0;
  let sceneStart = performance.now();
  let acts: Partial<Record<ActKey, number>> = {};
  let running = false;
  let raf = 0;
  let lastT = 0;
  let hold = 0;
  let holdStart: number | null = null;
  let stampShown = false;
  let bubbles: { b: Bubble; node: HTMLElement }[] = [];
  const buttons = new Map<ActKey, HTMLButtonElement>();
  const live = new Map<StampId, Stamp>();

  const dotButtons = SCENES.map((info, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', `Scene ${i + 1}: ${info.title}`);
    b.addEventListener('click', () => go(i));
    li.append(b);
    dots.append(li);
    return b;
  });

  const sceneTime = (now: number): number => (now - sceneStart) / 1000;

  // ------------------------------------------------ stamps

  function showStamp(stamp: Stamp | null, fresh: boolean): void {
    if (!stamp) {
      stampSlot.replaceChildren();
      return;
    }
    const a = document.createElement('a');
    a.className = `stamp stamp--${stamp.tone}${fresh ? ' stamp--in' : ''}`;
    a.href = stamp.href;
    if (!stamp.href.startsWith('#')) {
      a.target = '_blank';
      a.rel = 'noopener';
    }
    a.title = stamp.detail;
    for (const [cls, value] of [
      ['stamp-kicker', stamp.kicker],
      ['stamp-title', stamp.title],
      ['visually-hidden', stamp.detail],
      ['stamp-cta', stamp.href.startsWith('#') ? 'Open the proof →' : 'Check on testnet ↗'],
    ] as const) {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = value;
      a.append(span);
    }
    stampSlot.replaceChildren(a);
  }

  function revealStamp(): void {
    const s = SCENES[scene]!.stamp;
    if (!s) return;
    stampShown = true;
    const ready = live.get(s.id);
    showStamp(ready ?? { tone: 'wait', kicker: 'Reading testnet…', title: STAMP_TEXT[s.id].title, detail: STAMP_TEXT[s.id].detail, href: '#proof' }, true);
    if (!ready) {
      const shownFor = scene;
      void loadStamp(s.id).then((stamp) => {
        live.set(s.id, stamp);
        if (scene === shownFor && stampShown) showStamp(stamp, false);
      });
    }
  }

  // ------------------------------------------------ bubbles

  function buildBubbles(): void {
    bubbles = SCENES[scene]!.bubbles.map((b) => {
      const node = document.createElement('p');
      node.className = `bubble bubble--${b.who}`;
      node.textContent = b.text;
      node.hidden = true;
      return { b, node };
    });
    bubbleLayer.replaceChildren(...bubbles.map((x) => x.node));
  }

  function placeBubbles(t: number, out: FrameOut): void {
    const animate = !motion.matches;
    for (const { b, node } of bubbles) {
      const actAt = b.act ? acts[b.act] : 0;
      const visible = actAt !== undefined && (!animate || t >= actAt + b.at);
      if (node.hidden === visible) node.hidden = !visible;
      if (!visible) continue;
      const at = out.anchors[b.who] ?? DEFAULT_ANCHOR[b.who];
      const x = Math.min(88, Math.max(12, (at.x / W) * 100));
      const y = Math.min(78, Math.max(16, (at.y / H) * 100));
      node.style.left = `${x.toFixed(2)}%`;
      node.style.top = `${y.toFixed(2)}%`;
    }
  }

  // ------------------------------------------------ frames

  function frame(now: number): void {
    const animate = !motion.matches;
    const t = animate ? sceneTime(now) : 1e3;
    const out = drawScene(ctx, renderer, image, assets, { scene, t, time: animate ? now / 1000 : 0, animate, acts, hold });
    placeBubbles(t, out);
    if (animate) {
      const info = SCENES[scene]!;
      for (const [at, cue] of info.cues) if (lastT < at && at <= t) onCue(cue);
      for (const [key, cues] of Object.entries(info.actCues ?? {}) as [ActKey, readonly (readonly [number, Cue])[]][]) {
        const start = acts[key];
        if (start !== undefined) for (const [at, cue] of cues) if (lastT < start + at && start + at <= t) onCue(cue);
      }
    }
    lastT = t;
    const s = SCENES[scene]!.stamp;
    if (s && !stampShown) {
      const base = s.act ? acts[s.act] : 0;
      if (base !== undefined && t >= base + s.at) revealStamp();
    }
  }

  function loop(now: number): void {
    frame(now);
    raf = requestAnimationFrame(loop);
  }

  /** Reduced motion draws on demand; otherwise the loop runs while the story is visible. */
  function render(): void {
    if (!running) return;
    cancelAnimationFrame(raf);
    if (motion.matches) frame(performance.now());
    else raf = requestAnimationFrame(loop);
  }

  // ------------------------------------------------ the reader's moves

  const ready = (a: Action): boolean => acts[a.key] === undefined && (!a.requires || acts[a.requires] !== undefined);

  function syncButtons(): void {
    for (const a of SCENES[scene]!.actions ?? []) {
      const b = buttons.get(a.key)!;
      const done = acts[a.key] !== undefined;
      b.disabled = !ready(a);
      b.textContent = done ? `✓ ${a.done}` : a.label;
      b.classList.toggle('primary', ready(a));
    }
    const pending = (SCENES[scene]!.actions ?? []).find(ready);
    moveHint.textContent = pending?.hint ?? (SCENES[scene]!.actions ? 'Done. Press Next to continue.' : '');
  }

  function act(key: ActKey): void {
    if (acts[key] !== undefined) return;
    acts[key] = motion.matches ? 0 : sceneTime(performance.now());
    hold = 0;
    holdStart = null;
    syncButtons();
    if (motion.matches) {
      // Reduced motion skips the animation but keeps the sounds' meaning.
      const last = SCENES[scene]!.actCues?.[key]?.at(-1);
      if (last) onCue(last[1]);
    }
    const next = (SCENES[scene]!.actions ?? []).find(ready);
    if (next) buttons.get(next.key)?.focus();
    render();
  }

  function buildButtons(): void {
    buttons.clear();
    const actions = SCENES[scene]!.actions;
    moves.hidden = !actions;
    if (!actions) {
      moveButtons.replaceChildren();
      return;
    }
    moveButtons.replaceChildren(
      ...actions.map((a) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.move = a.key;
        if (a.hold) {
          b.classList.add('hold');
          // Pointer: press and hold. Keyboard (click with detail 0): confirms at once.
          b.addEventListener('pointerdown', (e) => {
            if (b.disabled || e.button !== 0) return;
            b.setPointerCapture(e.pointerId);
            holdStart = performance.now();
            tickHold();
          });
          const cancel = (): void => {
            if (holdStart === null) return;
            holdStart = null;
            hold = 0;
            b.style.setProperty('--hold', '0');
          };
          b.addEventListener('pointerup', cancel);
          b.addEventListener('pointercancel', cancel);
          b.addEventListener('click', (e) => {
            if (e.detail === 0) act(a.key);
          });
        } else {
          b.addEventListener('click', () => act(a.key));
        }
        buttons.set(a.key, b);
        return b;
      }),
    );
    syncButtons();
  }

  function tickHold(): void {
    if (holdStart === null) return;
    hold = Math.min(1, (performance.now() - holdStart) / HOLD_MS);
    buttons.get('release')?.style.setProperty('--hold', hold.toFixed(3));
    if (hold >= 1) {
      buttons.get('release')?.style.setProperty('--hold', '0');
      act('release');
      return;
    }
    if (motion.matches) frame(performance.now());
    requestAnimationFrame(tickHold);
  }

  // ------------------------------------------------ navigation

  function go(i: number): void {
    scene = Math.max(0, Math.min(SCENES.length - 1, i));
    sceneStart = performance.now();
    acts = {};
    hold = 0;
    holdStart = null;
    lastT = 0;
    stampShown = false;
    showStamp(null, false);
    onCue('page');
    const info = SCENES[scene]!;
    stepLabel.textContent = `${scene + 1} / ${SCENES.length}`;
    title.textContent = info.title;
    caption.textContent = info.caption;
    canvas.setAttribute('aria-label', info.alt);
    buildBubbles();
    buildButtons();
    ending.hidden = scene !== SCENES.length - 1;
    prev.disabled = scene === 0;
    next.hidden = scene === SCENES.length - 1;
    dotButtons.forEach((b, k) => (k === scene ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')));
    const hash = `#scene-${scene + 1}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    backToStory.href = hash;
    render();
  }

  /** Next, a click on the picture or Space: makes the reader's pending move first, then turns the page. */
  function advance(): void {
    const pending = (SCENES[scene]!.actions ?? []).find(ready);
    if (pending) act(pending.key);
    else go(scene + 1);
  }

  canvas.addEventListener('click', advance);
  prev.addEventListener('click', () => go(scene - 1));
  next.addEventListener('click', advance);
  el('replay').addEventListener('click', () => go(0));
  motion.addEventListener('change', render);

  document.addEventListener('keydown', (event) => {
    if (!running || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select')) return;
    const onControl = Boolean(target?.closest('button, a'));
    if (event.key === 'ArrowRight' || (!onControl && (event.key === ' ' || event.key === 'Enter'))) {
      event.preventDefault();
      advance();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(scene - 1);
    }
  });

  // Whole-number scaling keeps every pixel square once there is room for 2× or more.
  function fit(): void {
    const room = Math.min(comic.parentElement!.clientWidth, Math.max(320, (window.innerHeight - 360) * (W / H)));
    const scale = room >= W * 2 ? Math.floor(room / W) : room / W;
    comic.style.width = `${Math.round(W * scale)}px`;
  }
  window.addEventListener('resize', fit);

  return {
    resume(i: number) {
      running = true;
      fit();
      go(i);
    },
    pause() {
      running = false;
      cancelAnimationFrame(raf);
    },
  };
}
