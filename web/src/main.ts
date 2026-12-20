import './style.css';
import './story/story.css';
import { mountMusic } from './story/music';
import { mountStory } from './story/story';

// Two views on one page: the comic (default) and the engineers' proof (#proof), loaded on first visit.
const storyView = document.getElementById('story-view')!;
const proofView = document.getElementById('proof-view')!;
const music = mountMusic(document.getElementById('sound') as HTMLButtonElement);
const story = mountStory(music.cue);

function route(): void {
  const proof = location.hash === '#proof';
  storyView.hidden = proof;
  proofView.hidden = !proof;
  document.body.dataset.view = proof ? 'proof' : 'story';
  music.setActive(!proof);
  if (proof) {
    story.pause();
    void import('./proof');
    window.scrollTo(0, 0);
  } else {
    const match = /^#scene-(\d+)$/.exec(location.hash);
    story.resume(match ? Number(match[1]) - 1 : 0);
  }
}

window.addEventListener('hashchange', route);
route();
