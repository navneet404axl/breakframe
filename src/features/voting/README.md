# Voting and results integration

## Studio and ballot

- Create the live adapter with `createVotingService(functions)` from `service.ts` and A's configured `FunctionTransport`. For demo mode, share one `createDemoVotingService()` instance between the ballot and results views in the current page. Its data lives in memory and the UI labels it as demo data.
- On `/vote/:projectId?session=…`, call `readBallotLink(new URL(location.href))` from `links.ts` and pass the result to `mountBallot(host, { mode, session, service })`. Call the returned cleanup function when leaving the route. The ballot stores a browser-session ID under the exact project, vote session, revision, fingerprint, and mode. On a submission timeout, retry uses the same choice and ballot binding.
- Mount `mountResults(host, { service, publicOrigin })` from `../results/results.ts`. Call `update({ mode, displayedCreative, ballot, director })` when the displayed snapshot, its approval, or ballot changes. `displayedCreative` carries `{projectId, creativeRevision, fingerprint}`, with a null fingerprint for an unapproved display. Pass the current snapshot's checked director summary or null. Call `dispose()` on unmount. Remount with the matching adapter when switching between live and demo.
- To start a ballot, use the current approved fingerprint with `service.openSession({ expected, fingerprint, requestId })` and keep the returned ballot. Use `service.closeSession(ballot.session)` to close that exact session. Clear the displayed ballot immediately on a creative edit. Live sharing takes the HTTPS deployment origin serving the ballot route and validates the route/session link. Verify that route from a phone before distributing the QR.

## Hosted function wiring

Instantiate `createVotingHandlers(repository)` from `server.ts` in the server deployment. Include the portable `server.ts`, `protocol.ts`, and `tally.ts` there with their imports pointing to the shared contracts. Each endpoint takes the Phase 1 payload object and returns the shared `ServiceResult` envelope. For creator endpoints, derive `creatorId` from the server-authenticated session.

| Base44 function | Input body | Access | Ready value |
| --- | --- | --- | --- |
| `voting/openSession` | `OpenVoteSessionRequest` | Project owner | `PublicBallot` |
| `voting/closeSession` | `VoteSessionRef` | Project owner | `PublicBallot` |
| `voting/getBallot` | `VoteSessionId` | Public | `PublicBallot` |
| `voting/submitVote` | `VoteSubmission` | Public with exact open session | `VoteReceipt` with the recorded choice |
| `voting/getResults` | `VoteSessionRef` | Project owner | `VoteResults` |

- `VotingRepository.readProject` returns the canonical `Project` and `published` or null. Use `Project.vote_session` for the `PublishedVoteSession` object containing the timestamped ballot and open request ID. Use `vote_session_id` and `vote_status` as queryable mirrors.
- `replacePublication` compares a plain Project row ID, its expected owner and project revision, and the prior session ID and status in one conditional `updateMany` write. Accept exactly one updated row. Update only the voting fields. [Base44 concurrent updates](https://docs.base44.com/developers/backend/resources/entities/entity-schemas#concurrent-updates)
- `listVotes` reads all pages for the exact project ID, vote session ID, creative revision, and fingerprint, with an optional voter-session ID constraint. `appendVote` returns the provider-generated ID and creation time. Keep Project and RoomVote storage behind hosted functions. Wrap repository errors in a generic failure envelope and apply rate limits at the public endpoints.
- The tally and receipts use the earliest row per browser-session ID, by creation time then row ID. A repeat submission returns the recorded choice. A new submission re-reads the rows after appending to account for concurrent writes visible to the repository. A concurrent row can become visible after that read and change which row the tally keeps. On a closed ballot, the tally includes rows in `[openedAt, closedAt)`. [Base44 entity uniqueness](https://docs.base44.com/developers/backend/resources/entities/entity-schemas#uniqueness)

## Verification

`node --test src/features/voting/voting.test.mjs src/features/results/results.test.mjs` covers payload validation, permissions with an injected repository, close races, duplicate rows, stale results, retries, and demo isolation. The hosted repository, its permissions, and phone QR navigation require verification against the deployed application.
