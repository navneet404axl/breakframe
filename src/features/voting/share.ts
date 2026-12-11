import qrcode from 'qrcode-generator';
import type { PublicBallot } from '../../../backend/base44/shared/contracts/voting.ts';
import type { AppMode } from '../../contracts/services.ts';
import { buildPublicBallotUrl } from './links.ts';
import './voting.css';

export interface VoteShareOptions {
  readonly mode: AppMode;
  readonly ballot: PublicBallot;
  readonly publicOrigin?: string | URL | null;
}

export function mountVoteShare(host: HTMLElement, { mode, ballot, publicOrigin }: VoteShareOptions): () => void {
  const panel = document.createElement('div');
  panel.className = 'breakframe-vote-share';
  host.append(panel);
  const remove = () => panel.remove();
  if (mode !== 'live' || ballot.status !== 'open') return remove;

  const link = buildPublicBallotUrl(publicOrigin, ballot.session);
  const feedback = document.createElement('p');
  feedback.className = 'breakframe-vote-share-feedback';
  feedback.setAttribute('role', 'status');
  if (!link) {
    feedback.textContent = 'Set the public studio origin to share this ballot.';
    panel.append(feedback);
    return remove;
  }

  try {
    const qr = qrcode(0, 'M');
    qr.addData(link.href);
    qr.make();
    const image = document.createElement('img');
    image.src = qr.createDataURL(4, 16);
    image.alt = 'Scan to open the public ballot';
    panel.append(image);
  } catch {
    feedback.textContent = 'QR code unavailable. Use the ballot link.';
  }

  const controls = document.createElement('div');
  controls.className = 'breakframe-vote-share-controls';
  const anchor = document.createElement('a');
  anchor.href = link.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener';
  anchor.textContent = 'Open ballot';

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy ballot link';
  const events = new AbortController();
  copy.addEventListener('click', async () => {
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(link.href);
      if (!events.signal.aborted) feedback.textContent = 'Ballot link copied.';
    } catch {
      if (!events.signal.aborted) feedback.textContent = 'Copy unavailable. Use the ballot link.';
    } finally {
      if (!events.signal.aborted) copy.disabled = false;
    }
  }, { signal: events.signal });
  controls.append(copy, anchor);
  panel.append(controls, feedback);
  return () => {
    events.abort();
    remove();
  };
}
