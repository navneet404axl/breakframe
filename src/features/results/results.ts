import { isAiScore, isVariantSlot, type DirectorSummary } from '../../../backend/base44/shared/contracts/project.ts';
import {
  VOTE_CHOICES,
  sameVoteSession,
  type PublicBallot,
  type VoteChoice,
  type VoteResults,
} from '../../../backend/base44/shared/contracts/voting.ts';
import type { AppMode, ServiceState, VotingService } from '../../contracts/services.ts';
import { mountVoteShare } from '../voting/share.ts';
import { createResultsPoller } from './polling.ts';
import { ballotForCreative, summarizeAudience, type DisplayedCreative } from './summary.ts';
import './results.css';

export interface ResultsContext {
  readonly mode: AppMode;
  readonly displayedCreative: DisplayedCreative | null;
  readonly ballot: PublicBallot | null;
  readonly director: DirectorSummary | null;
}

export interface ResultsOptions {
  readonly service: (Pick<VotingService, 'getResults'> & { readonly mode: 'live' | 'demo' }) | null;
  readonly publicOrigin?: string | URL | null;
}

const PERCENT = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const CHOICE_LABELS: Readonly<Record<VoteChoice, string>> = { RAW: 'Raw', A: 'A', B: 'B', C: 'C', D: 'D', E: 'E' };

export function mountResults(host: HTMLElement, { service, publicOrigin }: ResultsOptions) {
  const events = new AbortController();
  const panel = document.createElement('section');
  panel.className = 'breakframe-results';
  panel.setAttribute('aria-label', 'Creative results');
  const modes = document.createElement('div');
  modes.className = 'breakframe-results-modes';
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', 'Results view');
  const aiMode = document.createElement('button');
  aiMode.type = 'button';
  aiMode.textContent = 'AI Director Pick';
  const bothMode = document.createElement('button');
  bothMode.type = 'button';
  bothMode.textContent = 'Both: AI Pick + Live Vote';
  modes.append(aiMode, bothMode);

  const directorCard = document.createElement('div');
  directorCard.className = 'breakframe-director-card';
  const directorPick = document.createElement('strong');
  const rationale = document.createElement('p');
  directorCard.append(directorPick, rationale);
  const share = document.createElement('div');
  const audience = document.createElement('div');
  audience.className = 'breakframe-audience';
  const heading = document.createElement('h3');
  heading.textContent = 'Audience Preference (%)';
  const demoLabel = document.createElement('p');
  demoLabel.className = 'breakframe-demo-label';
  demoLabel.textContent = 'Demo results';
  const voteCount = document.createElement('p');
  const highlight = document.createElement('p');
  highlight.className = 'breakframe-audience-highlight';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry tally';

  const rows = document.createElement('dl');
  rows.className = 'breakframe-audience-tally';
  const gauges = new Map<VoteChoice, { bar: HTMLElement; value: HTMLElement; row: HTMLElement }>();
  for (const vote of VOTE_CHOICES) {
    const row = document.createElement('div');
    const label = document.createElement('dt');
    label.textContent = CHOICE_LABELS[vote];
    const data = document.createElement('dd');
    const track = document.createElement('span');
    track.className = 'breakframe-audience-track';
    track.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('span');
    track.append(bar);
    const value = document.createElement('span');
    data.append(track, value);
    row.append(label, data);
    rows.append(row);
    gauges.set(vote, { bar, value, row });
  }
  audience.append(heading, voteCount, highlight, rows, status, retry);
  panel.append(demoLabel, modes, directorCard, share, audience);
  host.append(panel);

  let mode: AppMode = 'local';
  let ballot: PublicBallot | null = null;
  let both = false;
  let state: ServiceState<VoteResults> = { mode: 'local', status: 'idle' };
  let removeShare: (() => void) | undefined;

  function renderVotes() {
    aiMode.setAttribute('aria-pressed', String(!both));
    bothMode.setAttribute('aria-pressed', String(both));
    bothMode.textContent = mode === 'demo' ? 'Both: AI Pick + Demo Vote' : 'Both: AI Pick + Live Vote';
    audience.hidden = !both;
    demoLabel.hidden = mode !== 'demo';
    const tally = state.status === 'ready' && ballot && sameVoteSession(state.value.session, ballot.session)
      ? state.value : null;
    voteCount.hidden = rows.hidden = highlight.hidden = !tally;
    retry.hidden = !ballot || state.status !== 'failed';
    status.dataset.error = String(state.status === 'failed');
    if (tally) {
      const { leaders, preference } = summarizeAudience(tally);
      voteCount.textContent = `Votes Cast (n) ${tally.totalVotes}`;
      if (leaders.length === 0) highlight.textContent = 'No votes cast yet.';
      else if (leaders.length === 1) highlight.textContent = `Audience pick · ${CHOICE_LABELS[leaders[0]]}`;
      else highlight.textContent = `Audience tie · ${leaders.map((choice) => CHOICE_LABELS[choice]).join(', ')}`;
      for (const [choice, gauge] of gauges) {
        gauge.bar.style.width = `${preference[choice] * 100}%`;
        gauge.value.textContent = PERCENT.format(preference[choice]);
        gauge.row.dataset.leader = String(leaders.includes(choice));
      }
      status.textContent = '';
    } else if (state.status === 'failed') status.textContent = state.error.message;
    else if (state.status === 'unavailable') status.textContent = state.reason;
    else if (state.status === 'loading') status.textContent = 'Loading tally…';
    else if (service?.mode !== mode) status.textContent = 'Voting is unavailable.';
    else status.textContent = 'No ballot for the displayed creative.';
    status.hidden = !status.textContent;
  }

  const poller = createResultsPoller(service, (next) => {
    state = next;
    renderVotes();
  });

  function selectMode(showBoth: boolean) {
    both = showBoth;
    poller.setTarget(mode, both ? ballot : null);
    renderVotes();
  }
  aiMode.addEventListener('click', () => selectMode(false), { signal: events.signal });
  bothMode.addEventListener('click', () => selectMode(true), { signal: events.signal });
  retry.addEventListener('click', poller.retry, { signal: events.signal });
  directorPick.textContent = 'AI Director Pick unavailable';
  rationale.hidden = true;
  renderVotes();

  return {
    update(context: ResultsContext) {
      const nextBallot = service?.mode === context.mode ? ballotForCreative(context.displayedCreative, context.ballot) : null;
      const sameBallot = ballot === nextBallot || (
        ballot && nextBallot && ballot.status === nextBallot.status && sameVoteSession(ballot.session, nextBallot.session)
      );
      if (mode !== context.mode || !sameBallot) {
        removeShare?.();
        removeShare = nextBallot ? mountVoteShare(share, { mode: context.mode, ballot: nextBallot, publicOrigin }) : undefined;
      }

      mode = context.mode;
      ballot = nextBallot;
      const { director } = context;
      const valid = director && isVariantSlot(director.recommendedSlot) && isAiScore(director.aiScore);
      directorPick.textContent = valid
        ? `AI Director Pick · ${director.recommendedSlot} · ${director.aiScore}/100`
        : 'AI Director Pick unavailable';
      rationale.hidden = !valid || !director.winnerRationale.trim();
      rationale.textContent = valid ? director.winnerRationale : '';
      poller.setTarget(mode, both ? ballot : null);
      renderVotes();
    },

    dispose() {
      events.abort();
      poller.dispose();
      removeShare?.();
      panel.remove();
    },
  };
}
