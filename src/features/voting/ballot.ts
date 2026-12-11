import { VOTE_CHOICES, type VoteChoice, type VoteSessionId } from '../../../backend/base44/shared/contracts/voting.ts';
import type { AppMode, VotingService } from '../../contracts/services.ts';
import { createBallotController, type BallotState } from './ballot-controller.ts';
import { createVoterSessionProvider } from './voter-session.ts';
import './voting.css';

export interface BallotOptions {
  readonly mode: AppMode;
  readonly session: VoteSessionId | null;
  readonly service: (Pick<VotingService, 'getBallot' | 'submitVote'> & { readonly mode: 'live' | 'demo' }) | null;
}

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export function mountBallot(host: HTMLElement, { mode, session, service }: BallotOptions): () => void {
  const events = new AbortController();
  const section = document.createElement('section');
  section.className = 'breakframe-ballot';

  const wordmark = document.createElement('p');
  wordmark.className = 'wordmark';
  wordmark.textContent = 'BREAKFRAME';
  const title = document.createElement('h1');
  title.textContent = mode === 'demo' ? 'Demo ballot' : 'Vote for a cut';

  const status = document.createElement('p');
  status.className = 'breakframe-ballot-status';
  status.setAttribute('role', 'status');
  section.append(wordmark, title, status);
  host.replaceChildren(section);

  if (!session || !service || service.mode !== mode) {
    status.textContent = session ? 'Voting is unavailable.' : 'This link is missing a vote session.';
    return () => section.remove();
  }

  const form = document.createElement('form');
  const choices = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = 'Choose a cut';
  choices.append(legend);

  const choiceGrid = document.createElement('div');
  choiceGrid.className = 'breakframe-ballot-choices';
  const inputs = new Map<VoteChoice, HTMLInputElement>();
  for (const choice of VOTE_CHOICES) {
    const option = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'breakframe-choice';
    input.value = choice;
    const label = document.createElement('span');
    label.textContent = choice;
    option.append(input, label);
    input.addEventListener('change', () => controller.select(choice), { signal: events.signal });
    choiceGrid.append(option);
    inputs.set(choice, input);
  }
  choices.append(choiceGrid);

  const send = document.createElement('button');
  send.className = 'breakframe-ballot-submit';
  send.type = 'submit';
  const retryLoad = document.createElement('button');
  retryLoad.type = 'button';
  retryLoad.textContent = 'Retry';
  form.append(choices, send);
  section.append(form, retryLoad);

  function render(state: BallotState) {
    const choosing = state.status === 'choosing';
    const sending = state.status === 'submitting';
    const retrying = state.status === 'submit_failed';
    form.hidden = !choosing && !sending && !retrying;
    retryLoad.hidden = state.status !== 'load_failed';
    choices.disabled = !choosing;
    form.setAttribute('aria-busy', String(sending));
    for (const [choice, input] of inputs) input.checked = 'choice' in state && state.choice === choice;
    send.disabled = sending || (choosing && state.choice === null);
    send.textContent = sending ? 'Sending…' : retrying ? 'Retry vote' : 'Submit vote';
    status.dataset.error = String('message' in state);
    if ('message' in state) status.textContent = state.message;
    else if (state.status === 'closed') status.textContent = 'This ballot has ended.';
    else if (state.status === 'submitted') {
      if (state.choice === state.recordedChoice) {
        status.textContent = mode === 'demo' ? 'Demo vote submitted.' : 'Vote submitted.';
      } else {
        const kind = mode === 'demo' ? 'demo vote' : 'vote';
        status.textContent = `This browser session already recorded a ${kind} for ${state.recordedChoice}.`;
      }
    }
    else if (state.status === 'loading') status.textContent = 'Loading ballot…';
    else if (sending) status.textContent = 'Sending vote…';
    else status.textContent = '';
    status.hidden = !status.textContent;
  }

  const controller = createBallotController({
    service,
    session,
    getVoterSessionId: createVoterSessionProvider(mode, browserStorage()),
    onState: render,
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void controller.submit();
  }, { signal: events.signal });
  retryLoad.addEventListener('click', () => void controller.load(), { signal: events.signal });
  void controller.load();

  return () => {
    events.abort();
    controller.dispose();
    section.remove();
  };
}
