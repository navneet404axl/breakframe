# BREAKFRAME Studio integration

## Local workflow

Run `npm run dev` and open `/studio`. Import a video with **Choose Video**, **New Clip**, or drag and drop. The project stores the source in IndexedDB, and **Project → Save project** saves the guarded creative. Reload the same project URL to restore the source, settings, drafts, and matching approval. The browser also remembers its most recent project.

The existing monitor, filmstrip, compare control, reticle, guides, watermark, and WebM downloads continue to use the same render pipeline. The brand kit and optional palette override supply the render colors and font. The headline input holds the original draft, and preview frames and every export read the checked final SFX. If the kit has a logo, the Studio preloads its authorized image for the watermark. The brand name remains available as a fallback.

**Project → Pair capture tab** opens a local paired capture route in another tab of this browser. Phone capture across devices uses a live project and a public HTTPS Studio origin. The capture receipt is checked against its original pairing and revisions before the existing analysis pipeline receives it.

**Apply local suggestions** uses motion presets. A configured live project can request AI direction. The Studio validates the full A/B/C response and displays the notes, pick, and score after applying a matching response. A later edit invalidates pending direction and clears the earlier recommendation. Second-kit prefetch is disabled.

**Brand Lead Approve** saves the creative and approves its fingerprint. An edit immediately retires the displayed approval and ballot. **Open demo voting** and the demo ballot exercise the same-session counts within this browser. Live projects share a mobile ballot through QR and copy-link controls. Each session binds the approved fingerprint and has its own counts. Vote deduplication is scoped to a browser session.

## Private Oasis review

In live Studio, the configured creator can use **Send to Oasis** after Brand Lead approval. Studio sends the styles, freeze offsets, and guarded final headlines for cuts A through E, along with the brand and motion context, to the private room. The three reviewers reply in Oasis. The send is recorded against the approved creative fingerprint. Retrying the same revision uses the same Oasis idempotency key. Brand Lead approval and public voting remain available independently of Oasis.

The `project/reviewInOasis` function reads these values from Base44 Secrets at request time. [Base44 hosted functions](https://docs.base44.com/developers/backend/resources/backend-functions/overview)

| Secret | Value |
| --- | --- |
| `OASIS_API_KEY` | An Oasis workspace API key. |
| `OASIS_REVIEW_TARGET` | JSON with `creatorId`, `orgId`, `roomId`, and the three `reviewerIds` as an array. Use the Base44 creator account ID and the IDs from the intended private Oasis room. |

The function checks the authenticated creator, project ownership, current approval, room privacy, and membership before posting. The review contains the creative metadata and reviewer IDs. Base44 retains the source video, signed links, and draft copy. [Oasis REST API](https://docs.joinoasis.com/api)

## Release preparation

Live mode uses these public Vite settings in `.env.local`.

| Setting | Value |
| --- | --- |
| `VITE_BASE44_APP_ID` | App ID from the linked Base44 dashboard. |
| `VITE_BASE44_API_ORIGIN` | App-specific HTTPS origin handling the Base44 functions. |
| `VITE_BASE44_LOGIN_ORIGIN` | Creator sign-in origin. Defaults to the configured API origin. |
| `VITE_BREAKFRAME_PUBLIC_ORIGIN` | HTTPS origin serving Studio, capture, and ballot links. Defaults to the current HTTPS origin for live links. |

Run `npm run prepare:base44` to build Studio and generate a release directory containing the static site, four entity schemas, and 21 hosted function entries. The staged functions bind the reviewed service logic to the Base44 SDK. Owner endpoints derive creator identity from the authenticated request. Only ballot lookup and submission are public. The build leaves the linked app setup files in the worktree intact. [Base44 hosted functions](https://docs.base44.com/developers/backend/resources/backend-functions/overview)

Publishing requires an approved release against the intended app ID. Review the app's remote schemas before applying the staged schema set, since the CLI synchronizes the full set. With authorization, run the following from the staged directory after filling in the verified origins and rebuilding.

```sh
npx base44 --app-id YOUR_APP_ID entities push
npx base44 --app-id YOUR_APP_ID functions deploy
npx base44 --app-id YOUR_APP_ID site deploy --no-build --publish
```

Verify `/studio`, `/capture`, and `/vote/:projectId` by direct navigation and refresh on the public host. The linked app uses the `/login` route for creator sign-in through Base44's Google or email/password SDK methods. The return URL is limited to live Studio or phone capture. A phone retains its pairing in the tab during sign-in. Use a signed-in creator on the phone and a signed-out browser for the ballot. Test create/save/reload, pairing, a private signed clip, and an AI response before using the live mode in a session. [Base44 authentication SDK](https://docs.base44.com/developers/references/sdk/docs/interfaces/auth) [Base44 schema synchronization](https://docs.base44.com/developers/references/cli/commands/entities-push) [Base44 site deployment](https://docs.base44.com/developers/references/cli/commands/site-deploy)

Project and kit replay use their creator-scoped keys and select a canonical Base44 row. Base44 conditional updates protect writes to an exact existing project row. Concurrent first-time provisioning still needs a serialized setup or a store with atomic uniqueness. This matters before opening creator onboarding beyond the initial owner. [Base44 concurrency](https://docs.base44.com/developers/backend/resources/entities/entity-schemas#concurrent-updates)

## Verification

The [independent acceptance handoff](studio-acceptance.md) records review findings, playback measurements, and the remaining live checks.

Chrome exercised local import, the separate capture tab, guarded draft versus final copy, brand kit changes, compare dragging, reticle positioning, timeline controls, safe guides, watermark, three WebM downloads, project reload, approval, and demo counts. A stale capture could not replace a newer import. Editing an approved creative removed the earlier tally and opened a fresh ballot at zero votes.

A second Chrome run used the installed SDK with a simulated Base44 host. It exercised the staged endpoint logic and verified invalid AI output rejection, validated AI variants and notes, guarded copy, QR-backed voting, independent AI and crowd choices, and a late AI response after an edit.

The linked Base44 app's private storage accepted a synthetic video. Chrome loaded its signed URL directly and read canvas pixels from it. The separate live AI probe did not return a confirmed result before its deadline.

The linked app reported zero deployed functions. The live persistence workflow, hosted deep-link fallback, and physical phone acceptance depend on an authorized deployment with the verified public origins.
