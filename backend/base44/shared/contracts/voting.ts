import { VARIANT_SLOTS, type CreativeFingerprint, type CreativeMutation } from './project.ts';

export const VOTE_CHOICES = ['RAW', ...VARIANT_SLOTS] as const;
export type VoteChoice = (typeof VOTE_CHOICES)[number];

export function isVoteChoice(value: unknown): value is VoteChoice {
  return VOTE_CHOICES.some((choice) => choice === value);
}

export interface VoteSessionId {
  readonly projectId: string;
  readonly voteSessionId: string;
}

export interface VoteSessionRef extends VoteSessionId {
  readonly creativeRevision: number;
  readonly fingerprint: CreativeFingerprint;
}

export interface OpenVoteSessionRequest extends CreativeMutation {
  readonly fingerprint: CreativeFingerprint;
}

export type VoteSession = {
  readonly session: VoteSessionRef;
  readonly openedAt: string;
} & (
  | { readonly status: 'open'; readonly closedAt: null }
  | { readonly status: 'closed'; readonly closedAt: string }
);

export type PublicBallot = Pick<VoteSession, 'session' | 'status'>;

export interface VoteSubmission {
  readonly session: VoteSessionRef;
  readonly voterSessionId: string;
  readonly choice: VoteChoice;
}

export interface VoteReceipt {
  readonly session: VoteSessionRef;
  readonly choice: VoteChoice;
}

export interface RoomVote extends VoteSubmission {
  readonly voteId: string;
  readonly createdAt: string;
}

export interface VoteResults {
  readonly session: VoteSessionRef;
  readonly counts: Readonly<Record<VoteChoice, number>>;
  readonly totalVotes: number;
}

export function sameVoteSession(a: VoteSessionRef, b: VoteSessionRef): boolean {
  return a.projectId === b.projectId && a.voteSessionId === b.voteSessionId
    && a.creativeRevision === b.creativeRevision && a.fingerprint === b.fingerprint;
}
