import './style.css';
import './story/story.css';
import { parseRoute } from './route';
import { mountMusic } from './story/music';
import { SCENES } from './story/script';
import { mountStory } from './story/story';
import { mountTileDemos } from './tile-view';

// Two views on one page: the comic (default) and the engineers' proof (#proof), loaded on first visit.
const storyView = document.getElementById('story-view')!;
const proofView = document.getElementById('proof-view')!;
const proofHeading = document.getElementById('proof-heading');
const captionTitle = document.getElementById('caption-title');
const music = mountMusic(document.getElementById('sound') as HTMLButtonElement);
const tiles = mountTileDemos(document);
const story = mountStory(music.cue, () => tiles.setChanged(false));

function proofAnchor(hash: string): HTMLElement | null {
  if (!hash.startsWith('#') || hash.length < 2) return null;
  const target = document.getElementById(hash.slice(1));
  return target && proofView.contains(target) ? target : null;
}

let currentView: 'story' | 'proof' | null = null;

function route(fromHashChange: boolean): void {
  const anchor = proofAnchor(location.hash);
  const next = parseRoute(location.hash, SCENES.length, Boolean(anchor));
  const proof = next.view === 'proof';
  const switched = currentView !== null && currentView !== next.view;
  currentView = next.view;

  storyView.hidden = proof;
  proofView.hidden = !proof;
  document.body.dataset.view = next.view;
  music.setActive(!proof);

  if (proof) {
    story.pause();
    void import('./proof');
    if (anchor) anchor.scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
    if (fromHashChange && switched) (anchor ?? proofHeading)?.focus({ preventScroll: Boolean(anchor) });
  } else {
    story.resume(next.scene);
    if (switched) window.scrollTo(0, 0);
    if (fromHashChange && switched) captionTitle?.focus({ preventScroll: true });
  }
}

window.addEventListener('hashchange', () => route(true));
route(false);
