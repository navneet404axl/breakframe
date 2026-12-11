# BREAKFRAME acceptance handoff

## Run locally

```sh
npm ci
npm run dev -- --host 127.0.0.1
```

Open `http://127.0.0.1:5173/studio` or use the port reported by Vite. The local workflow uses IndexedDB, local motion presets, and labeled demo ballots.

```sh
npm run test:modules
npm run typecheck
npm run build
```

Use `npm run prepare:base44` to build and stage the release files locally. The linked app's public Vite configuration names are `VITE_BASE44_APP_ID`, `VITE_BASE44_API_ORIGIN`, `VITE_BASE44_LOGIN_ORIGIN`, and `VITE_BREAKFRAME_PUBLIC_ORIGIN`. The setup guide describes the origins that can be inferred and the steps that require publishing authorization. [Studio integration and release setup](studio-integration.md#release-preparation)

## Observed behavior

| Environment | Verified |
| --- | --- |
| Local Chrome and FFmpeg | A moving MP4 analyzed into three distinct previews. Compare dragging, crosshair positioning, timeline scrubbing, safe guides, and the watermark worked. Both kits updated the render. A disguised Sportsbook draft stayed in the input while the guarded final appeared in the canvas and downloaded video. All three WebMs played to the end at 720 × 1280 with VP9 at 30 fps and non-silent 48 kHz Opus foley. A 5.6-second fixture produced roughly 6.8-second outputs, with approximately 0.8 seconds of frozen source motion before release. |
| Local browser routes | A capture link survived refresh and delivered the clip to its paired tab while another studio pairing stayed intact. Project reload restored the saved creative. The 320 px ballot showed RAW and A/B/C without video. Counts showed zero, a submitted vote, and a tie. An edit invalidated approval and reapproval opened a fresh zero-vote ballot. A final Chrome run repeated the local workflow against the staged production build. |
| Simulated Base44 host in Chrome | The installed SDK and staged handlers rejected malformed and delayed AI results, refused foreign creator access, and preserved local import after a signed-video HTTP 403. An independently decoded QR matched the public-origin link and copy payload. Direct ballot navigation and refresh worked. Failed polling showed a retry state. A lost response followed by retry counted once, and independent AI and audience picks remained visible. |
| Base44 local emulator | CLI 0.3.12 loaded the staged schemas and Deno handlers. Anonymous private function requests and anonymous or non-admin direct entity writes were denied. The public ballot endpoints reached their input validators. This emulator lacks the entity `v2/list` route used by SDK 0.8.65, so the repository persistence check stopped at the first kit query. [Base44 local development](https://docs.base44.com/developers/backend/overview/local-dev/local-development-overview) |
| Linked Base44 app | A prior authenticated synthetic upload loaded directly from a signed private URL in Chrome and allowed canvas pixel reads. The current read-only checks reported zero deployed functions and `APP_NOT_PUBLISHED`. A prior live AI probe produced no confirmed response. |

Live project persistence, deployed permissions, QR scanning and refresh on a physical phone, cross-device uploads and counts, and a live model response remain unverified. Live settings and provisioning require an authorized deployment. Base44 can store more than one row when two requests create the first vote concurrently. Receipts and counts choose the earliest visible qualifying row per browser ID, with row ID as the timestamp tiebreaker. [Voting repository behavior](../src/features/voting/README.md)

## Review findings and ownership

| Severity | Reproduction before the fix | Owner and retest |
| --- | --- | --- |
| Medium | Edit A and immediately export within the redraw debounce. The download succeeds and the thumbnail stays blank. | Coordinator, [Studio render scheduling](../src/main.ts). Chrome verified the edited thumbnail returns. |
| Medium | Enable the watermark and move the crosshair into the lower half. The badge covers the headline during the freeze. | Coordinator, [canvas renderer](../src/utils/engine/canvasShaders.ts). Decoded frames and the preview showed the badge and headline fully visible. |
| Medium | Hold a Sportsbook AI reply, select Energy Drink, and release the reply before the kit write. The prior recommendation changes the newer draft and styles. | Coordinator, [Studio workflow](../src/ui/studioWorkflow.ts). Chrome verified the late result is ignored. |
| Medium | Enter `E@SY M0NEY` in Energy Drink and delay a switch to Sportsbook. The selector displays Sportsbook while preview and download still use Energy Drink. | Coordinator, [Studio workflow](../src/ui/studioWorkflow.ts). Chrome verified the applied kit stays selected until the new guardrails and render are ready. The decoded exports differed by kit and headline. |
| Medium | Submit RAW, refresh or open a second tab, then submit A. The ballot acknowledges A even though RAW is still counted. | Voting owner, [server](../src/features/voting/server.ts) and [ballot](../src/features/voting/ballot.ts). Chrome verified the receipt identifies RAW and the count stays at one. |
| Low | Edit a headline while the first AI response is held. The request spinner text remains after cancellation. | Coordinator, [Studio workflow](../src/ui/studioWorkflow.ts). Chrome verified the draft and status update. |
| Low | Hold the phone's creator check indefinitely. No retry becomes available. | Capture owner, [phone capture](../src/features/capture/phoneCapture.ts) and [Base44 client](../src/integrations/base44/client.ts). Chrome verified a fresh authenticated request after the 12-second deadline and ignored the first request’s late 401. |
| Low | Configure a private HTTPS host such as `192.168.1.5`. The capture screen offers a QR link that the ballot would reject. | Capture and voting owners, [shared origin check](../src/utils/publicOrigin.ts). Independent checks confirmed both builders reject the tested private hosts. |
| Low | Restore a saved project whose signed video returns HTTP 403. The dropzone reports an error while the Project menu keeps saying it is restoring. | Coordinator, [Studio workflow](../src/ui/studioWorkflow.ts). Chrome verified both report the terminal error and local import remains available. |

## Changed files and checks

- Studio and engine changes are in `src/main.ts`, `src/ui/studioWorkflow.ts`, and `src/utils/engine/canvasShaders.ts`, with regenerated `src/utils/breakframeEngine.ts`.
- Shared changes are in `src/contracts/services.ts`, `backend/base44/shared/contracts/voting.ts`, and `src/utils/publicOrigin.ts`.
- Capture changed `phoneCapture.ts`, `captureLink.ts`, and `capture.test.mjs` under `src/features/capture/`. The Base44 browser adapter changed `client.ts`, `transport.ts`, and `client.test.mjs` under `src/integrations/base44/`.
- Voting changed `ballot-controller.ts`, `ballot.ts`, `demo.ts`, `links.ts`, `protocol.ts`, `server.ts`, `service.ts`, `tally.ts`, `voting.test.mjs`, and `README.md` under `src/features/voting/`.
- The handoff is recorded here and in `docs/studio-integration.md`.

Typecheck, the production build, `git diff --check`, and all 67 module tests passed. Local release staging produced 20 function entries and four entity schemas.

## Manual acceptance checklist

1. Open Studio, import a moving MP4, and wait for all three previews. Hold **C** and drag the compare split. Move the crosshair and scrub the timeline.
2. Enable the watermark and guides. Switch between Energy Drink and Sportsbook. Enter `E@SY M0NEY` in Sportsbook and confirm the preview shows `CLUTCH!`. Move the crosshair down and check the watermark clears the headline.
3. Edit A and immediately download it. Confirm its thumbnail returns. Play A, B, and C through and check their portrait dimensions, distinct styles, freeze, and audio.
4. Save and reload. Pair a capture tab, refresh that link, and send a clip. Check that only its paired Studio analyzes it.
5. Approve, open a demo ballot, and vote RAW. Refresh and submit A from the same browser. Confirm RAW is still recorded and the total stays at one. Edit the creative, reapprove, and confirm the new ballot starts at zero.
6. After authorized deployment, exercise the public QR and direct refresh on a phone. Verify creator-only project and kit access, cross-device capture, private media, zero and tied live results, and one authorized AI request.
