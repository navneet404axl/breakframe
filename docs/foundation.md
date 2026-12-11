# BREAKFRAME integration foundation

## Phase 0 and baseline

Reviewed the Phase 0 audit and the BREAKFRAME PRD, including the entity model and capture, director, and voting requirements. The existing Vite studio and generated engine already cover local ingestion, motion analysis, the three styles, and background WebM export. The integration uses the existing studio and its `loadSafeVideo` path for uploaded clips.

| Baseline at `ff17b7f` on December 11, 2026 | Result |
| --- | --- |
| Worktree | Tracked files clean. The user's untracked `backend/base44/.gitignore` and `config.jsonc` and ignored app association already existed. |
| Dependencies | TypeScript 5.9.3 and Vite 8.4.2 already installed. Node 25.9.0 and npm 11.14.1. |
| `npm run typecheck` | Passed. |
| `npm run build` | Passed, including engine sync, typecheck, and bundling. |
| Failures | None. Engine and Base44 setup files matched their pre-build checksums. |

`predev` and `build` run `scripts/sync-engine.mjs`. The source modules are under `src/utils/engine/`. Check the status of `src/utils/breakframeEngine.ts` before running either command.

The existing local Base44 config declares `visibility: "public"`. The app's permissions, function and integration entitlements, signed-upload canvas access, and hosted deep links require live verification in their implementation phases.

## Ownership

The [module implementation handoff](module-handoff.md#ownership) records the current worker paths. The coordinator owns the shared contracts and schemas, dependencies, routes, styles, and existing studio wiring. Workers request shared changes through the coordinator and use the shared contracts across feature boundaries.

## Service boundaries

- `backend/base44/shared/contracts/` contains models, validation, and correlation shared by Vite and hosted functions. The Base44 CLI bundles `base44/shared/` with the functions that import it. Use relative `.ts` imports from functions. [Base44 backend functions](https://docs.base44.com/developers/backend/resources/backend-functions/overview#share-code-between-functions)
- `src/contracts/services.ts` defines creator session, upload, project persistence, capture polling, director, guardrail, and voting interfaces. A exposes the SDK as a `FunctionTransport` that unwraps the provider response, validates the `ServiceResult` envelope, and leaves success data as `unknown`. B and C decode the payload from their own named functions. Hosted function bodies use JSON and return the shared result envelope. File and Blob transfer stays inside A's upload adapter.
- Mode is `local`, `demo`, or `live`. Service status is `idle`, `loading`, `ready`, `failed`, or `unavailable`. `failed` carries a typed operation error. `unavailable` explains a missing configuration or capability. Local uses the browser studio and its local presets. Demo requires explicit selection, uses fixtures in an owned `demo/` directory, and labels votes and AI output as demo data. Test doubles live in the relevant test or demo directories. Live adapters report failures in live mode.
- Creator tools and owned files require server-verified authorization. App ID may be public Vite config. Service-role credentials and integration secrets belong in server configuration. Use immutable asset IDs for footage, logos, and exports. Signed URLs are short-lived and obtained for the authorized asset when needed. Check the ID and active revision after signing, and hand the clip URL to the existing canvas-safe loader.

The coordinator owns the route dispatcher and studio state. A supplies the `/capture` screen and the pairing controls for `/studio`. The coordinator applies matching capture receipts through the existing video loader. B receives the current revision, analysis, and JPEG and returns checked proposals and copy decisions for the coordinator to apply. C receives the route's session ID for the ballot and the active approved creative and director summary for studio results.

## Project state and approval

- `projectRevision` advances on each project content write, including approvals and export attachment. `clipRevision` advances on source replacement or removal. `kitRevision` advances when a kit changes. `creativeRevision` advances on clip, kit, analysis, or creative edits. Revisions are nonnegative safe integers owned by the store and start at zero. Pairing and ballot lifecycle metadata use their own IDs and statuses.
- Writes compare the expected revisions against the current record. A clip replacement clears creative output and approval. A kit switch clears derived copy and approval. Store a complete canonical creative snapshot in the project write so partial writes of variant rows cannot become visible. Compare responses against active mode, project, revisions, and the latest request ID. Clear pending request IDs as soon as an unsaved edit makes them stale. Cancel outstanding reads when switching contexts.
- A creative snapshot contains exactly A, B, and C. The save request supplies drafts and proposed settings. The server validates exact slots and style, timing, and look values, resolves the persisted kit version, and reconstructs each copy decision with B's guardrails. The authorized export upload attaches asset IDs. A blocked draft can have a compliant replacement. A missing compliant replacement leaves `finalSfx` null and prevents approval or publication.
- The approval operation derives the approver from the authorized session, checks the stored copy decisions against the current kit, and recomputes the SHA-256 fingerprint from the stored creative. It covers the source asset and clip, kit, and creative revisions, frame timing and position, brand look, render flags, and final copy, style, and offset for A/B/C. The fingerprint is stable when an export is attached or the approval itself is saved. Any creative edit invalidates the approval. The same fingerprint can reference an optional Oasis sync.

### Guarded persistence handoff

B supplies `brandGuardrails` with the shared `BrandGuardrails` interface. The coordinator injects it into A's project persistence when wiring the hosted save and approve functions. The [handoff](module-handoff.md#base44-endpoints-and-permissions) records the implementation paths and endpoint boundaries.

### Base44 records for worker integration

Use the provider's built-in `id`, `created_date`, and `updated_date`. Map queryable fields below to the camelCase contract. Nested snapshots use the contract field names.

| Entity | Shared storage fields and rules |
| --- | --- |
| `BrandKit` | `owner_id`, `kit_revision`, `category`, `tone`, `look`, `banned_words`, `fallback_sfx`. `id` maps to `kitId`. |
| `Project` | `owner_id`, `title`, `project_revision`, `clip_revision`, `kit_id`, `kit_revision`, `creative_revision`, `status`, `clip`, `creative`, `approval`, `oasis_synced_fingerprint`. Private pairing fields are `capture_pairing_id`, `capture_token_hash`, `capture_status`, and `capture_pairing` for the binding and receipt. Voting uses `vote_session_id`, `vote_status`, and `vote_session` for the immutable session reference and open/close timestamps. |
| `HookVariant` | `project_id`, `creative_revision`, `slot`, `variant`. The three rows mirror a complete creative snapshot for that revision. The stored project snapshot is authoritative. |
| `RoomVote` | `project_id`, `vote_session_id`, `creative_revision`, `creative_fingerprint`, `voter_session_id`, `choice`. `id` and `created_date` map to `voteId` and `createdAt`. Access goes through the voting functions. |

## Capture and polling

1. The laptop holds a fresh studio session ID per tab and opens a pairing for its exact project and clip revision. A's authorized issuer generates the opaque 256-bit token and stores its hash with the creator, studio session, target, and ten-minute expiry. Issuing the next pairing for a project supersedes the previous one. The studio encodes the token in `/capture#pair=<token>` and keeps it out of logs and auth return URLs.
2. The signed-in phone presents the token and an upload request ID. The backend resolves the bound target and checks creator ownership and expiry. Stage the private upload, then attach it and consume the pairing in one conditional write to the exact project row, matching its revisions and active pairing. Persist the upload request ID in the receipt and use it to recover the same receipt on retry. Reject competing attachment attempts and clean up uncommitted assets. A lost issuance response is recovered by issuing a fresh pairing. Verify the conditional write before enabling live capture.
3. The laptop polls with `pairing.ref` and honors the returned interval or a throttling delay. The reference contains the binding and the token stays in the capture link. A received clip loads only when `matchesCaptureReceipt` confirms pairing ID, studio session ID, and the expected project and clip revisions. Cancel the pairing and its poll when the studio changes target. Expired or superseded pairings require a new QR code.

## Director and guardrails

Submit one JPEG peak frame with maximum side length 512 px and maximum decoded size 256 KiB. The request carries the source project, clip, kit, and creative revisions, a request ID, and the target kit revision. B checks the frame bounds and resolves the authorized kit in the hosted function before invoking the model.

Validate the unknown model response with `validateDirectorOutput`. It requires exactly A/B/C, the existing `black_ink`, `neon_pulse`, or `halftone_comic` styles, finite freeze offsets from −0.10 through +0.04 seconds, and an integer editorial score from 0 through 100. Render that score as `x/100`. Apply B's guardrails to each proposed or manually edited draft before applying final SFX to the studio.

Use `matchesDirectorContext` against the latest request and active revisions before applying an AI response. For second-kit prefetch, cache the result for its source and target kit. Consume it only when that source is still current before a kit switch and the resulting project still has the same clip and requested kit version.

## Voting and results

- Open a session for the current approved fingerprint. The session binds project ID, session ID, creative revision, and fingerprint. The QR targets `/vote/:projectId?session=<voteSessionId>`. Anonymous ballot reads expose the session and open/closed state, with buttons for Raw and A/B/C. Project records, clips, private kit data, and voter IDs stay behind authenticated or internal access.
- Accept submissions only for the exact open session, and scope results to that same session reference. Use server-generated open, close, and row creation times. If vote creation can race closure, the tally counts only rows committed in the session interval `[openedAt, closedAt)`. A changed displayed creative closes or retires the old session and requires a new one. An old link without a matching session returns closed or expired. The studio uses `sameVoteSession` before applying totals. Awaiting results and a ready tally of zero votes are distinct states.
- Keep a per-browser voter ID for the lifetime of each ballot. Base44 entity creation permits duplicate rows, so aggregate at most the earliest committed row per voter ID within the exact vote session, using row ID to break timestamp ties. This policy represents browser-session deduplication. Compute `Audience Preference (%)` from the accepted counts and present `Votes Cast (n)` separately. [Base44 entity schemas](https://docs.base44.com/developers/backend/resources/entities/entity-schemas)

## Foundation gate

Typecheck and build passed with the contracts in place. Runtime checks covered pairing isolation and stale receipts, AI output bounds, creative fingerprints, and vote-session identity. Independent review verified that A, B, and C can work in their assigned files. The review resolved the guarded persistence handoff, pairing token handling and upload retries, and the voting cutoff.
