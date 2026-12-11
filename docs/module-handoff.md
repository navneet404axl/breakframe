# BREAKFRAME module handoff

The modules implement the shared interfaces in [Phase 1](foundation.md). The [Studio integration](studio-integration.md) records the composed routes, browser checks, and release steps. This handoff records the reviewed module boundaries.

## Ownership

| Owner | Implementation and tests |
| --- | --- |
| Agent A | `src/integrations/base44/` and `src/features/capture/` |
| Agent B | `src/features/director/` and `src/features/brand/` |
| Agent C | `src/features/voting/` and `src/features/results/` |
| Coordinator | Shared contracts, backend configuration and schemas, dependencies, entry points, routing, studio state, shared styles, and this handoff |

## Compose the browser modules

Use `createBase44Services({ appId, apiOrigin, loginOrigin })` from [client.ts](../src/integrations/base44/client.ts). Its `functions` transport goes to both `createDirectorService(functions)` and `createVotingService(functions)`. Supply the non-secret app ID and the app-specific HTTPS API origin for SDK function requests. Supply the configured Base44 login origin for creator sign-in. Capture and vote sharing take the verified public HTTPS origin serving BREAKFRAME. Check the published routes on direct navigation and refresh. The editor URL is for managing the app.

### Capture and studio

1. Dispatch `/capture` before the studio module initializes its DOM. Call `mountPhoneCapture(host, { creator, uploads, signIn })` and run its cleanup on unmount. The capture screen reads the fragment, preserves the token in session storage for the same-tab sign-in return, and uses a stable request ID when retrying the same file.
2. In the studio, mount `mountStudioPairing(host, { captures, uploads, publicOrigin, getCurrentRevision, onReady })` and include the capture styles. The mount owns pairing actions, QR, status, and retry. Treat a local import or mode switch as a target change and call `controller.stop()` immediately. Call `dispose()` on route exit.
3. In `onReady(receipt, video)`, install the accepted video and clip revision together through the existing studio analysis path. The controller has already loaded the authorized URL through `loadSafeVideo`. It owns stale video cleanup until delivery. Keep the local picker and drag-and-drop available on storage or CORS failure. Download the local WebM when rendering succeeds and report optional hosted export persistence separately.

### Director and brand

1. Use `preparePeakPreview(analysis.previewDataUrl, signal)` to produce a bounded JPEG. Pass the active shared revisions, analysis metadata, and a monotonically increasing local edit version to one `createDirectorRequests` controller per studio. Call `invalidate()` when a clip, kit, or rendered creative input changes, including unsaved edits.
2. Pass the accepted response to `buildDirectedCreative`. Use `brandGuardrails.reviewCopy` for typed headlines and `guardCreativeEdits` for the complete snapshot. Display the draft, blocking reason, and compliant replacement. Render and export from the guarded final copy. Send the drafts to guarded server persistence and hold any creative with an unresolved final copy for correction.
3. Use `buildLocalCreative` for explicitly labeled deterministic suggestions. Its summary and notes carry no model result. Apply `invalidateStaleApproval` and retire the displayed vote session when the render inputs change. Issue approval from the saved server snapshot and recheck its fingerprint before publishing. Second-kit prefetch is off until its request budget and revision handling are verified.

### Ballot and results

1. On `/vote/:projectId?session=<id>`, call `readBallotLink(new URL(location.href))` and use its result for `mountBallot(host, { mode, session, service })`. Run the cleanup on route change. The ballot uses a stable browser identifier scoped to this session, a single outstanding submission, and zero video.
2. Mount `mountVoteShare(host, { mode, ballot, publicOrigin })` with the ballot returned by opening the current approved creative. Dispose the share mount whenever mode, session, or origin changes. Use the same configured origin for QR and copied links.
3. Mount `mountResults(host, { service, publicOrigin })`. Call `update({ mode, displayedCreative, ballot, director })` whenever any input changes and call `dispose()` on unmount. The displayed creative consists of the project ID, creative revision, and fingerprint. Keep the AI recommendation and the audience tally as independent inputs.
4. Remount with the matching adapter when switching live and demo. In demo mode, reuse one `createDemoVotingService()` instance across ballot and results. Demo votes stay in memory and the UI identifies them as demo data.

## Base44 endpoints and permissions

The four local schemas in [entities](../backend/base44/entities/) explicitly deny direct client operations. Hosted functions authenticate creator requests with the SDK's request context, derive the owner from that context, and use service-role data access only after authorizing the operation. The public surface is `voting/getBallot` and `voting/submitVote`. Publish only the narrow ballot or receipt DTO. [Base44 entity security](https://docs.base44.com/developers/backend/resources/entities/security)

Browser adapters use `functions.fetch` with an abort signal and the Phase 1 `ServiceResult` envelope. JSON mutations send the contract inputs directly. Media uploads send multipart fields `input` (JSON) and `file`. Use a JSON `null` value to represent a successful void operation. Keep signed URLs, capture tokens, and service credentials out of logs. [Base44 functions SDK](https://docs.base44.com/developers/references/sdk/docs/interfaces/functions.md#fetch)

| Hosted surface | Integration requirement |
| --- | --- |
| `project/*` in [wire.ts](../src/integrations/base44/wire.ts) | Call `createProjectServer(repository, brandGuardrails, Date.now, privateMedia)` with a `CreatorProjectRepository` and `PrivateProjectMedia`. Map the canonical aggregate and private `last_mutation` marker. Resolve the same creator and `creation_request_id` to the original project. Compare the exact record ID, owner, and revisions, and stamp the mutation and vote retirement in the same conditional write. Reconstruct copy decisions with B's guardrails on save and approval. Attach exports only to a matching creative and check the requested asset relationship before signing. |
| `capture/*` in [wire.ts](../src/integrations/base44/wire.ts) | Use `createCaptureServer(projectRepository, assetRepository)` with authenticated creator IDs. Resolve the token hash privately. Match the exact provider record ID, owner, project/clip/creative revisions, and pairing ID/status in one conditional write. Advance the clip and project together, clear derived creative and approval, and retire the prior publication. Retry receipts by the same upload request ID. |
| `project/seedBrandKits` | Use `seedOwnerBrandKits(creatorId, store)` with `ensureOwnerKit` for `sportsbook` and `energy_drink`. Provision stable row identities per creator through a serialized initialization or an atomic backing store. Reuse the canonical rows and preserve creator edits. Base44's check-then-create can race, so simultaneous first-time initialization needs a verified provisioning strategy. |
| `director/direct` | Instantiate `createHostedDirectorHandler` with request-scoped creator, project, kit, and server Core integrations. The handler bounds the JPEG, validates the request and output, invokes the model using one private signed peak frame, and rechecks the revision. Verify the model can fetch that signed image in the linked app. |
| `voting/openSession`, `closeSession`, `getBallot`, `submitVote`, `getResults` | Use `createVotingHandlers(repository)`. The owner opens and closes voting and receives totals. Public reads and submissions match the exact session and creative. Replace publication with a conditional write on the project row and list exact-session votes with pagination. Preserve server creation times for the closed tally cutoff and browser-session deduplication. |

Use `Core.UploadPrivateFile` in the media repository and link its `file_uri` to the newly staged immutable asset. Signing looks up that key through the authenticated creator's current stored clip, variant export, or kit logo reference. Persist each upload's digest proof with the private pairing receipt or project mutation. Retries with matching bytes and normalized metadata recover the earlier result, and a reused ID with different bytes fails. The hosted modules cap private media at 50 MiB to bound hashing and staging memory. Preserve attached assets when a write acknowledgment is ambiguous. Discard a staged asset only after confirming it is unreferenced and a verified deletion API is available.

### Package the hosted modules

Bundle `server/{projects,capture,brandKits}.ts` from the Base44 integration, `brand/guardrails.ts`, `director/hosted.ts`, and `voting/server.ts` as six ES2022 library entries with Vite's ES format. Copy all output chunks together into `backend/base44/shared/` and import their named exports from the matching function directories. The bundles include the Phase 1 contracts and portable dependencies.

Each endpoint exports a handler that creates the request-scoped SDK client, obtains the creator with `auth.me()` for owner-only operations, and invokes the appropriate portable handler using the Base44 repositories. Send a JSON result envelope, with a sanitized failure if the provider throws. Verify anonymous and different-owner API attempts against the deployed rules before enabling public voting or hosted uploads. [Base44 backend functions](https://docs.base44.com/developers/backend/resources/backend-functions/overview#share-code-between-functions) [Base44 conditional writes](https://docs.base44.com/developers/backend/resources/entities/entity-schemas#concurrent-updates)

## Verification

`npm run test:modules` passed 63 tests. `npm run typecheck` and `npm run build` passed. The module tests use native TypeScript loading in Node 22.18 or newer and explicit test doubles for provider calls. The production build ran engine synchronization and reproduced the existing studio bundles. All 11 browser entry points and all six portable hosted entries passed separate Vite bundling checks. The hosted bundles were loaded locally and their exports were verified.

| Read-only review | Verified fixes |
| --- | --- |
| A reviewed B | Single complete JPEG with metadata stripped, configured leetspeak punctuation, and approval invalidation for blank copy. |
| B reviewed C | Public session projections, load and submission deadlines with retry, and visible demo labels in both results views. |
| C reviewed A | App-scoped SDK routing, capture deadlines, request validation before repository access, and byte-bound upload retries. |

The authenticated CLI confirmed that the linked Base44 app has zero deployed functions. A live storage probe uploaded one private synthetic 1,666-byte MP4 and generated a signed URL. The signed GET returned HTTP 200 with the original bytes and a CORS header allowing `http://127.0.0.1:5173`. An unsigned HEAD returned HTTP 403. This verifies actual storage transport for the local origin. Browser canvas access, the deployed Studio origin, and end-to-end capture, director, and voting require hosted entry points and browser tests. [Base44 private storage](https://docs.base44.com/developers/references/sdk/docs/type-aliases/integrations.md#uploadprivatefile)
