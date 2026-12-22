// "Hold the front page": the words of the 60-second comic, its dialogue, the reader's moves and its sounds.
// No numbers here: amounts, ledgers and hashes are revealed in the proof view only.
import type { Cue } from './music';

export type ActKey = 'check' | 'lock' | 'deliver';
export type Speaker = 'amara' | 'editor' | 'rescuer';
export type StampId = 'fund' | 'lock' | 'refused' | 'claim' | 'proof';

export interface Bubble {
  who: Speaker;
  text: string;
  /** Seconds after the scene starts, or after `act` when set. */
  at: number;
  act?: ActKey;
  /** Hide this bubble once `untilAct` has been triggered. */
  untilAct?: ActKey;
}

export interface Action {
  key: ActKey;
  label: string;
  /** The button's text once the move is made. */
  done: string;
  /** One line under the buttons: who the reader plays and what the move does. */
  hint: string;
  requires?: ActKey;
}

export interface SceneInfo {
  title: string;
  caption: string;
  /** Text alternative for the canvas, dialogue included. */
  alt: string;
  bubbles: readonly Bubble[];
  actions?: readonly Action[];
  stamp?: { id: StampId; at: number; act?: ActKey };
  cues: readonly (readonly [number, Cue])[];
  actCues?: Partial<Record<ActKey, readonly (readonly [number, Cue])[]>>;
  /** Seconds a reader spends on the scene in the intended pace. */
  length: number;
}

export const SCENES: readonly SceneInfo[] = [
  {
    title: 'Hold the front page',
    caption: 'Amara has the only photo of tonight’s rescue. The paper wants the Full HD original before it pays. Would you send it?',
    alt: 'Close on a newspaper layout table at the agency’s night desk, under an amber lamp. The front page is ready to print, except for a big blank hole where the photo should be. The camera pulls back: the editor stands by the desk, the wall clock nears press time. Editor: “Hold the front page!”',
    bubbles: [{ who: 'editor', text: 'Hold the front page!', at: 2.4 }],
    cues: [[0.4, 'tick'], [1.4, 'tick'], [2.4, 'thud']],
    length: 6,
  },
  {
    title: 'Hours earlier',
    caption: 'On the flooded pier, Amara caught the moment the rescuer reached the stranded man. One frame. Nobody else has it.',
    alt: 'Flashback, at night in the rain: over Amara’s shoulder, a flooded pier under a street lamp. A rescuer in an orange boat reaches up to a man crouching on the quay. Rescuer: “Grab my hand!” A flash: the frame freezes into Amara’s real photo.',
    bubbles: [{ who: 'rescuer', text: 'Grab my hand!', at: 0.9 }],
    cues: [[2.6, 'shutter']],
    length: 6,
  },
  {
    title: 'The call',
    caption: 'Amara calls the desk from her darkroom. She sends a small preview. The editor wants the full photo now.',
    alt: 'The two rooms side by side, like a dollhouse cut open: Amara’s darkroom glows red on the left, the agency’s night desk glows amber on the right. A thick wall stands between them, with a steel strongbox built into it. Amara: “I have the rescue.” A small preview appears on the editor’s screen. Editor: “Send it. Now.”',
    bubbles: [
      { who: 'amara', text: 'I have the rescue.', at: 0.8 },
      { who: 'editor', text: 'Send it. Now.', at: 2.6 },
    ],
    cues: [[0.2, 'phone'], [0.6, 'phone'], [2, 'scan']],
    length: 6,
  },
  {
    title: 'Who sends first?',
    caption: 'If Amara sends first, she may never be paid. If the agency pays first, it may get a different picture. So she encrypts the photo, which takes her computer several minutes, and sends that.',
    alt: 'Both characters face the wall between them. Amara: “Pay first. Then you get it.” Editor: “Pay blind? No.” A sealed parcel full of scrambled pixels slides from the darkroom through the wall and lands on the editor’s desk: the encrypted original.',
    bubbles: [
      { who: 'amara', text: 'Pay first. Then you get it.', at: 0.6 },
      { who: 'editor', text: 'Pay blind? No.', at: 2.2 },
    ],
    cues: [[3.6, 'page'], [4.6, 'thud']],
    length: 7,
  },
  {
    title: 'Your move: the agency',
    caption: 'You’re the editor. Check that the encrypted Full HD photo matches the preview, then lock the fee on Stellar.',
    alt: 'At the night desk, the sealed parcel sits next to the screen showing the preview. When you check, a beam links the parcel to the preview and a grid fills tile by tile and HD Match lights up. When you lock the price, coins drop into the strongbox and its lamp turns amber. Editor: “It matches.” Editor: “Price locked.”',
    bubbles: [
      { who: 'editor', text: 'It matches.', at: 1.2, act: 'check', untilAct: 'lock' },
      { who: 'editor', text: 'Price locked.', at: 1.4, act: 'lock' },
    ],
    actions: [
      { key: 'check', label: 'Check original', done: 'Original matches', hint: 'Your browser checks one real encrypted tile from our recorded sale of a NASA photo. The rest is a replay.' },
      { key: 'lock', label: 'Lock the price', done: 'Price locked', hint: 'The preview matches. Checking the encrypted tile’s proof…', requires: 'check' },
    ],
    stamp: { id: 'fund', at: 1.6, act: 'lock' },
    cues: [],
    actCues: { check: [[0, 'scan'], [1.1, 'match']], lock: [[0.2, 'coin'], [0.45, 'coin'], [0.7, 'coin'], [1.1, 'lock']] },
    length: 8,
  },
  {
    title: 'Your move, Amara',
    caption: 'The money is locked. The agency has verified your photo. All that’s left is to deliver it and get paid.',
    alt: 'In the red darkroom, the strongbox lamp glows amber and Amara holds the glowing key. When you deliver, a padlock snaps onto her side of the strongbox while the key stays in her hand. Amara: “Send it.”',
    bubbles: [{ who: 'amara', text: 'Send it.', at: 0.4, act: 'deliver' }],
    actions: [{ key: 'deliver', label: 'Deliver & get paid', done: 'Delivery started', hint: 'BellRelease protects your payment before sending the key.' }],
    stamp: { id: 'lock', at: 1, act: 'deliver' },
    cues: [],
    actCues: { deliver: [[0, 'lock']] },
    length: 6,
  },
  {
    title: 'Behind the scenes',
    caption: 'Before revealing the key, BellRelease temporarily blocks refunds. While the lock is active, Stellar would reject any refund request from the agency.',
    alt: 'Both rooms cut open around the strongbox. First, a padlock snaps onto Amara’s side of the strongbox while she still holds the key, opening extra time past the deadline mark. The clocks tick; on the agency’s side, the refund lever bounces back and the strongbox flashes red. Editor: “Refund?” Then the key flies from Amara’s hand into the strongbox and both lamps turn green. Amara: “Key sent.”',
    bubbles: [
      { who: 'editor', text: 'Refund?', at: 2.2 },
      { who: 'amara', text: 'Key sent.', at: 3.9 },
    ],
    stamp: { id: 'refused', at: 3 },
    cues: [[0.6, 'lock'], [1.4, 'tick'], [2, 'thud'], [2.3, 'crack'], [3.8, 'unlock']],
    length: 9,
  },
  {
    title: 'Paid. Now open the photo.',
    caption: 'Stellar pays Amara and reveals a secret. The editor’s computer combines it with the agency’s private key to open the Full HD photo.',
    alt: 'A double page split by the wall. Left, in the red darkroom: coins pour from the strongbox into Amara’s hands, under the words Payment received. Right, at the amber desk: the scrambled parcel clears row by row and the photo is decrypted on the screen. Amara: “Paid.” Editor: “Her shot.”',
    bubbles: [
      { who: 'amara', text: 'Paid.', at: 2.2 },
      { who: 'editor', text: 'Her shot.', at: 2.6 },
    ],
    stamp: { id: 'claim', at: 2.8 },
    cues: [[0.3, 'open'], [0.7, 'coin'], [0.95, 'coin'], [1.2, 'coin'], [1.45, 'coin'], [2.4, 'win']],
    length: 7,
  },
  {
    title: 'Front page. Photo by Amara.',
    caption: 'Amara sees her name under the rescue photo. The paper has its front page, and she’s been paid. Check the testnet payment for the NASA photo below.',
    alt: 'The same front page on the same table, framed just as at the start. The rescue photo now fills the hole, with the credit Photo: Amara. Printed copies stack up beside it. Editor: “Print it.”',
    bubbles: [{ who: 'editor', text: 'Print it.', at: 1.2 }],
    stamp: { id: 'proof', at: 2.6 },
    cues: [[0.3, 'press'], [1.3, 'press'], [2.3, 'press']],
    length: 5,
  },
];
