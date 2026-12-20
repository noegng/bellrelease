// The comic's controller: navigation, the proof stamps, the retouch of "Your turn" and its live delivery.
// Every stamp comes from testnet: a live read (Horizon or Soroban RPC simulation), a recorded tx hash,
// or an ML-DSA-65 check run in this tab on the recorded public keys.
import { addSmoke, PHOTO_H, PHOTO_W, plot, renderPhoto, retouchedPhoto, type Photo } from '../../../scripts/lib/photo';
import { encodePng } from '../../../scripts/lib/png';
import {
  bytesToHex,
  CTX_DELIVER,
  extractContractErrorCode,
  hexToBytes,
  sha256,
  verifyMlDsa65,
} from '../../../scripts/lib/pq-core';
import {
  deployment,
  describeError,
  explorer,
  horizonTransaction,
  NetworkError,
  proof,
  simulateDisputedClaim,
  simulatePendingDeliver,
  simulateVerifyDelivery,
  type Simulation,
} from '../stellar';
import { H, W, type Box, type PhotoArt } from './art';
import type { Cue } from './music';
import {
  drawScene,
  photoPixelAt,
  RETOUCH_SCENE,
  SCENES,
  sceneAlt,
  sceneCues,
  SIGN_SCENE,
  type Attempt,
  type Branch,
  type Outcome,
} from './scenes';

type Tone = 'good' | 'bad' | 'warn' | 'wait';

interface Stamp {
  tone: Tone;
  kicker: string;
  title: string;
  detail: string;
  meta?: string;
  href: string;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const simMeta = (sim: Simulation): string => `Simulated on ledger ${sim.latestLedger} · ${sim.latencyMs} ms · nothing signed`;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

const pngHash = (photo: Photo): Promise<Uint8Array> => sha256(encodePng(photo.width, photo.height, photo.rgb));

// ---------------------------------------------------------------- live stamps per scene

async function recordedTxStamp(hash: string, base: Omit<Stamp, 'meta' | 'href'>, extra = ''): Promise<Stamp> {
  const href = explorer.tx(hash);
  try {
    const tx = await horizonTransaction(hash);
    return tx.successful
      ? { ...base, href, meta: `Confirmed live on Horizon · ledger ${tx.ledger}${extra}` }
      : { ...base, href, tone: 'warn', meta: 'Horizon now reports this transaction as failed' };
  } catch (err) {
    const why = err instanceof NetworkError ? 'Horizon unreachable right now' : errorText(err);
    return { ...base, href, meta: `Recorded at setup · ${why}${extra}` };
  }
}

/** Scene 3: the photo on screen is the paid file, and Amara's recorded seal verifies in this tab. */
async function sealStamp(): Promise<Stamp> {
  const href = explorer.tx(proof.deliverTxHash);
  const hashHex = bytesToHex(await pngHash(renderPhoto()));
  const message = hexToBytes(proof.canonicalMessageHex);
  const sealed =
    hashHex === proof.originalFileHashHex &&
    bytesToHex(message.slice(96)) === hashHex &&
    verifyMlDsa65(hexToBytes(proof.deliveredSigHex), message, hexToBytes(proof.sellerPqPublicKeyHex), CTX_DELIVER);
  return sealed
    ? {
        tone: 'good',
        kicker: 'Checked in your browser',
        title: 'Seal checks out',
        detail: `This photo, drawn in your tab, hashes to the paid file (SHA-256 ${hashHex.slice(0, 12)}…); Amara’s ML-DSA-65 (FIPS 204) seal over it verifies`,
        meta: 'Same seal accepted on-chain by deliver',
        href,
      }
    : { tone: 'bad', kicker: 'Checked in your browser', title: 'Seal mismatch', detail: 'The photo or the recorded seal does not verify', href };
}

/** Scene 6, contest branch: the recorded contest, and a live claim() that must be refused. */
async function frozenStamp(): Promise<Stamp> {
  let claim = '';
  try {
    const sim = await simulateDisputedClaim(proof.disputedDealIdHex);
    claim = sim.ok ? ' · claim() unexpectedly allowed' : ` · claim() refused live: ${describeError(sim.error)}`;
  } catch (err) {
    claim = ` · live claim() check failed: ${errorText(err)}`;
  }
  return recordedTxStamp(
    proof.contestTxHash,
    { tone: 'good', kicker: 'Testnet · contest', title: 'Frozen', detail: 'The agency’s ML-DSA-65 contest moved a second deal to Disputed' },
    claim,
  );
}

/** Scene 7: the paid deal's seal still passes CAP-87, live. */
async function holdsStamp(): Promise<Stamp> {
  const href = explorer.contract(deployment.bellreleaseContractId);
  try {
    const sim = await simulateVerifyDelivery(hexToBytes(proof.originalFileHashHex));
    return sim.ok
      ? { tone: 'good', kicker: 'Live · Soroban RPC', title: 'Still holds', detail: 'verify_delivery(original photo) passes ml_dsa_65_verify (CAP-87)', meta: simMeta(sim), href }
      : { tone: 'bad', kicker: 'Live · Soroban RPC', title: 'Check failed', detail: describeError(sim.error), meta: simMeta(sim), href };
  } catch (err) {
    return { tone: 'warn', kicker: 'Network unavailable', title: 'Recorded proof', detail: 'pnpm verify checks the same seal from a clone', meta: errorText(err), href: '#proof' };
  }
}

const wait = (title: string, detail: string, href: string): Stamp => ({ tone: 'wait', kicker: 'Checking testnet', title, detail, href });

const LIVE_STAMPS: Partial<Record<string, { pending: Stamp; load: () => Promise<Stamp> }>> = {
  1: {
    pending: wait('Fee locked', 'create_deal', explorer.tx(proof.createDealTxHash)),
    load: () =>
      recordedTxStamp(proof.createDealTxHash, {
        tone: 'good',
        kicker: 'Testnet · create_deal',
        title: 'Fee locked',
        detail: 'The agency locked the fee and registered both ML-DSA-65 public keys. Delivery binds the file hash to this deal.',
      }),
  },
  2: { pending: wait('Seal…', 'Verifying in your browser', explorer.tx(proof.deliverTxHash)), load: sealStamp },
  4: {
    pending: wait('Delivered', 'deliver', explorer.tx(proof.deliverTxHash)),
    load: () =>
      recordedTxStamp(proof.deliverTxHash, {
        tone: 'good',
        kicker: 'Testnet · deliver',
        title: 'Delivered',
        detail: 'deliver(original photo, Amara’s seal) passed ml_dsa_65_verify (CAP-87) on-chain',
      }),
  },
  '5-pay': {
    pending: wait('Paid to Amara', 'release', explorer.tx(proof.releaseTxHash)),
    load: () =>
      recordedTxStamp(proof.releaseTxHash, {
        tone: 'good',
        kicker: 'Testnet · release',
        title: 'Paid to Amara',
        detail: 'release(original photo, agency’s ML-DSA-65 seal): the escrow paid Amara; the agency signed its approval with ML-DSA-65 and Amara submitted the transaction',
      }),
  },
  '5-contest': { pending: wait('Frozen', 'contest', explorer.tx(proof.contestTxHash)), load: frozenStamp },
  6: { pending: wait('Still holds', 'verify_delivery', explorer.contract(deployment.bellreleaseContractId)), load: holdsStamp },
};

/** Turns the live answer to `deliver(retouched photo, Amara's seal)` into a story outcome and a stamp. */
async function judgeDelivery(fileHash: Uint8Array): Promise<{ outcome: Outcome; stamp: Stamp }> {
  const href = explorer.contract(deployment.bellreleaseContractId);
  const fallback = (err: unknown): { outcome: Outcome; stamp: Stamp } => ({
    outcome: 'network',
    stamp: {
      tone: 'warn',
      kicker: 'Network unavailable',
      title: 'No live answer',
      detail: `Recorded at setup for the reference retouch: ${describeError(proof.rejectPendingTamperedDeliverError)} inside CAP-87`,
      meta: errorText(err),
      href: '#proof',
    },
  });
  try {
    let sim = await simulatePendingDeliver(fileHash);
    let via = 'deliver(your retouch, Amara’s seal of the original)';
    // Someone may have delivered the pending deal since setup: the same CAP-87 check runs on the paid deal.
    if (!sim.ok && extractContractErrorCode(sim.error) === 6) {
      sim = await simulateVerifyDelivery(fileHash);
      via = 'verify_delivery(your retouch) on the paid deal (the pending deal was used since setup)';
    }
    if (sim.ok) {
      return {
        outcome: 'accepted',
        stamp: { tone: 'bad', kicker: 'Live · Soroban RPC', title: 'Not refused', detail: `Unexpected: ${via} passed`, meta: simMeta(sim), href },
      };
    }
    const cap87 = extractContractErrorCode(sim.error) === null;
    return {
      outcome: 'refused',
      stamp: {
        tone: cap87 ? 'good' : 'warn',
        kicker: 'Live simulation',
        title: 'Delivery refused',
        detail: `${via} → ${describeError(sim.error)}${cap87 ? ' inside CAP-87 ml_dsa_65_verify' : ''}`,
        meta: simMeta(sim),
        href: explorer.tx(proof.failedTransactions['retouched']),
      },
    };
  } catch (err) {
    return fallback(err);
  }
}

// ---------------------------------------------------------------- the photo the judge retouches

const BRUSH: readonly [number, number, number] = [16, 22, 30];

/** Renders `photo` at `scale` with square pixels (0.5 keeps every other pixel). */
function renderScaled(photo: Photo, scale: number): ImageData {
  const w = Math.round(photo.width * scale);
  const h = Math.round(photo.height * scale);
  const image = new ImageData(w, h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (Math.floor(y / scale) * photo.width + Math.floor(x / scale)) * 3;
      const j = (y * w + x) * 4;
      image.data.set([photo.rgb[i]!, photo.rgb[i + 1]!, photo.rgb[i + 2]!, 255], j);
    }
  }
  return image;
}

/** Caches one image per scale; `invalidate` after the photo changes. */
function photoArt(current: () => Photo): PhotoArt & { invalidate(): void } {
  const cache = new Map<number, ImageData>();
  return {
    at(scale) {
      let image = cache.get(scale);
      if (!image) {
        image = renderScaled(current(), scale);
        cache.set(scale, image);
      }
      return image;
    },
    invalidate: () => cache.clear(),
  };
}

/** Bounding box of the pixels that differ from the original, or null. */
function diffBox(a: Photo, b: Photo): Box | null {
  let minX = PHOTO_W;
  let minY = PHOTO_H;
  let maxX = -1;
  let maxY = -1;
  for (let p = 0; p < PHOTO_W * PHOTO_H; p += 1) {
    const i = p * 3;
    if (a.rgb[i] === b.rgb[i] && a.rgb[i + 1] === b.rgb[i + 1] && a.rgb[i + 2] === b.rgb[i + 2]) continue;
    const x = p % PHOTO_W;
    const y = Math.floor(p / PHOTO_W);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// ---------------------------------------------------------------- controller

export interface Story {
  /** Shows the story at `scene` (0-based) and starts the animation. */
  resume(scene: number): void;
  pause(): void;
}

export function mountStory(onCue: (cue: Cue) => void = () => {}): Story {
  const canvas = el<HTMLCanvasElement>('comic-canvas');
  const comic = el('comic');
  const stampSlot = el('stamp-slot');
  const step = el('caption-step');
  const title = el('caption-title');
  const caption = el('caption-text');
  const retouchTools = el('retouch');
  const deliverButton = el<HTMLButtonElement>('deliver-attempt');
  const branchTools = el('branch');
  const ending = el('ending');
  const prev = el<HTMLButtonElement>('prev');
  const next = el<HTMLButtonElement>('next');
  const dots = el('dots');
  const backToStory = el<HTMLAnchorElement>('back-to-story');
  const retouchButtons = Array.from(retouchTools.querySelectorAll<HTMLButtonElement>('[data-retouch]'));
  const branchButtons = Array.from(branchTools.querySelectorAll<HTMLButtonElement>('[data-branch]'));

  const ctx = canvas.getContext('2d')!;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const original = renderPhoto();
  const erased = retouchedPhoto();
  let edited: Photo = { ...original, rgb: original.rgb.slice() };
  let retouched: Box | null = null;
  const originalArt = photoArt(() => original);
  const editedArt = photoArt(() => edited);

  let scene = 0;
  let sceneStart = performance.now();
  let running = false;
  let raf = 0;
  let attempt: Attempt | null = null;
  let attemptSeq = 0;
  let branch: Branch = 'pay';
  let stampKey = '';
  let stampShown = false;
  let lastT = 0;
  let painting = false;
  const live = new Map<string, Stamp>();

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

  const stampId = (i: number): string => (i === SIGN_SCENE ? `${i}-${branch}` : String(i));

  function showStamp(stamp: Stamp | null, key: string): void {
    if (!stamp) {
      stampSlot.replaceChildren();
      stampKey = '';
      return;
    }
    const a = document.createElement('a');
    a.className = `stamp stamp--${stamp.tone}${key === stampKey ? '' : ' stamp--in'}`;
    a.href = stamp.href;
    const external = !stamp.href.startsWith('#');
    if (external) {
      a.target = '_blank';
      a.rel = 'noopener';
    }
    // The story stays free of hashes and ledgers: they live in the tooltip, for screen readers, and in the proof view.
    const technical = stamp.meta ? `${stamp.detail} · ${stamp.meta}` : stamp.detail;
    a.title = technical;
    const parts: [string, string][] = [
      ['stamp-kicker', stamp.kicker],
      ['stamp-title', stamp.title],
      ['visually-hidden', technical],
      ['stamp-cta', Object.values(proof.failedTransactions).some(hash => stamp.href === explorer.tx(hash)) ? 'Recorded refusal ↗' : external ? 'Check on testnet ↗' : 'Open the proof →'],
    ];
    a.append(
      ...parts.map(([cls, value]) => {
        const span = document.createElement('span');
        span.className = cls;
        span.textContent = value;
        return span;
      }),
    );
    stampSlot.replaceChildren(a);
    stampKey = key;
  }

  function loadLive(id: string): void {
    const entry = LIVE_STAMPS[id];
    if (!entry || live.has(id)) return;
    void entry.load().then((stamp) => {
      live.set(id, stamp);
      if (stampId(scene) === id && stampShown) showStamp(stamp, id);
    });
  }

  function frame(now: number): void {
    const animate = !motion.matches;
    const t = animate ? (now - sceneStart) / 1000 : 1e3;
    drawScene(ctx, {
      scene,
      t,
      time: animate ? now / 1000 : 0,
      animate,
      photo: originalArt,
      edited: editedArt,
      retouched,
      attempt,
      branch,
    });
    // Reduced motion jumps to the final frame, so the beats in between stay silent.
    if (animate) for (const [at, cue] of sceneCues(scene, branch)) if (lastT < at && at <= t) onCue(cue);
    lastT = t;
    const at = SCENES[scene]!.stampAt;
    if (!stampShown && at !== undefined && t >= at) {
      stampShown = true;
      const id = stampId(scene);
      showStamp(live.get(id) ?? LIVE_STAMPS[id]?.pending ?? null, id);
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

  /** Restarts the current scene's animation, its sounds and its stamp. */
  function restartScene(): void {
    sceneStart = performance.now();
    lastT = 0;
    stampShown = false;
    showStamp(null, '');
    canvas.setAttribute('aria-label', sceneAlt(scene, branch));
    loadLive(stampId(scene));
  }

  function go(i: number): void {
    scene = Math.max(0, Math.min(SCENES.length - 1, i));
    attempt = null;
    attemptSeq += 1;
    painting = false;
    onCue('page');
    restartScene();
    const info = SCENES[scene]!;
    step.textContent = `${scene + 1} / ${SCENES.length}`;
    title.textContent = info.title;
    caption.textContent = info.caption;
    retouchTools.hidden = scene !== RETOUCH_SCENE;
    branchTools.hidden = scene !== SIGN_SCENE;
    ending.hidden = scene !== SCENES.length - 1;
    canvas.classList.toggle('paintable', scene === RETOUCH_SCENE);
    prev.disabled = scene === 0;
    next.hidden = scene === SCENES.length - 1;
    dotButtons.forEach((b, k) => (k === scene ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')));
    const hash = `#scene-${scene + 1}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    backToStory.href = hash;
    render();
  }

  // ------------------------------------------------ retouching

  function setEdited(photo: Photo): void {
    edited = photo;
    retouched = diffBox(original, edited);
    editedArt.invalidate();
    deliverButton.disabled = retouched === null;
    if (attempt) {
      attempt = null;
      attemptSeq += 1;
      showStamp(null, '');
    }
    render();
  }

  function paintAt(event: PointerEvent): void {
    const box = canvas.getBoundingClientRect();
    const at = photoPixelAt(((event.clientX - box.left) / box.width) * W, ((event.clientY - box.top) / box.height) * H);
    if (!at) return;
    const next: Photo = { ...edited, rgb: edited.rgb.slice() };
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) if (dx * dx + dy * dy <= 5) plot(next, at.x + dx, at.y + dy, BRUSH);
    }
    setEdited(next);
  }

  const RETOUCHES: Record<string, () => Photo> = {
    erase: () => {
      const next: Photo = { ...edited, rgb: edited.rgb.slice() };
      for (let i = 0; i < next.rgb.length; i += 1) if (original.rgb[i] !== erased.rgb[i]) next.rgb[i] = erased.rgb[i]!;
      return next;
    },
    smoke: () => addSmoke(edited),
    undo: () => ({ ...original, rgb: original.rgb.slice() }),
  };

  for (const button of retouchButtons) {
    const kind = button.dataset.retouch!;
    button.addEventListener('click', () => {
      onCue(kind === 'undo' ? 'page' : 'stamp');
      setEdited(RETOUCHES[kind]!());
    });
  }

  async function tryDelivery(): Promise<void> {
    const seq = (attemptSeq += 1);
    const anim: Attempt = { startedAt: performance.now() / 1000 };
    attempt = anim;
    deliverButton.disabled = true;
    showStamp(wait('Asking testnet…', 'Simulating deliver on the deployed contract', explorer.contract(deployment.bellreleaseContractId)), `attempt-${seq}`);
    render();
    const { outcome, stamp } = await judgeDelivery(await pngHash(edited));
    if (seq !== attemptSeq) return; // The reader moved on or edited again.
    anim.outcome = { type: outcome, at: performance.now() / 1000 };
    // The crack waits for the "asking" beat to finish (see yourTurn in scenes.ts).
    const untilImpact = Math.max(0, 0.4 - (anim.outcome.at - anim.startedAt));
    window.setTimeout(() => {
      onCue(outcome === 'refused' ? 'crack' : 'thud');
      if (outcome === 'refused') window.setTimeout(() => onCue('thud'), 350);
    }, untilImpact * 1000);
    showStamp(stamp, `attempt-${seq}`);
    deliverButton.disabled = retouched === null;
    render();
  }

  deliverButton.addEventListener('click', () => void tryDelivery());

  canvas.addEventListener('pointerdown', (event) => {
    if (scene !== RETOUCH_SCENE) return;
    painting = true;
    canvas.setPointerCapture(event.pointerId);
    paintAt(event);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (painting) paintAt(event);
  });
  const stopPainting = (): void => {
    painting = false;
  };
  canvas.addEventListener('pointerup', stopPainting);
  canvas.addEventListener('pointercancel', stopPainting);

  // ------------------------------------------------ the agency's choice

  for (const button of branchButtons) {
    button.addEventListener('click', () => {
      branch = button.dataset.branch as Branch;
      branchButtons.forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
      restartScene();
      render();
    });
  }

  // ------------------------------------------------ navigation

  canvas.addEventListener('click', () => {
    if (scene !== RETOUCH_SCENE) go(scene + 1);
  });
  prev.addEventListener('click', () => go(scene - 1));
  next.addEventListener('click', () => go(scene + 1));
  el('replay').addEventListener('click', () => go(0));
  motion.addEventListener('change', render);

  document.addEventListener('keydown', (event) => {
    if (!running || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select')) return;
    const onControl = Boolean(target?.closest('button, a'));
    if (event.key === 'ArrowRight' || (!onControl && (event.key === ' ' || event.key === 'Enter'))) {
      event.preventDefault();
      go(scene + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(scene - 1);
    }
  });

  // Whole-number scaling keeps every pixel square once there is room for 2× or more.
  function fit(): void {
    const room = Math.min(comic.parentElement!.clientWidth, Math.max(320, (window.innerHeight - 380) * (W / H)));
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
