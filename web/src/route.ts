export type Route = { view: 'proof' } | { view: 'story'; scene: number };

export function parseRoute(hash: string, sceneCount: number, isProofAnchor = false): Route {
  if (hash === '#proof' || isProofAnchor) return { view: 'proof' };
  const match = /^#scene-(\d+)$/.exec(hash);
  if (!match) return { view: 'story', scene: 0 };
  const scene = Math.max(0, Math.min(sceneCount - 1, Number(match[1]) - 1));
  return { view: 'story', scene };
}

export function stepTarget(current: number, delta: -1 | 1, sceneCount: number): number | null {
  const next = current + delta;
  return next >= 0 && next < sceneCount ? next : null;
}
