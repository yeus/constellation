# v0.1.5-rc.4 release-readiness review

Updated November 27, 2026 (US Pacific). **Preparation only.** No rc.4 tag, metadata bump, signed rc.4 artifact or stable 0.1.5 publication is authorized by this document.

## Source and scope

- Current reviewed source: `main`, commit `ed103b5` at the start of this audit, three commits after the published `v0.1.5-rc.3` tag (`5bc05fd`). Release/version metadata still says `0.1.5-rc.3` until the maintainer executes the normal release process.
- Since rc.3: the Taskyon-themed own-location marker (dark blue/light, orange/dark; orange text and inner dot in light mode), a single distance-plus-uncertainty-ranked peripheral peer rail, and a per-peer Revoke action moved into expanded peer details.
- No general Group mesh, Bluetooth relaying, conditional charging/network policies, or Taskyon Space messaging belongs in 0.1.5. These remain in future/0.2 scope.
- **v0.1.5 includes its privacy policy.** The static site must serve `https://constellation.taskyon.space/privacy/` from `public/privacy/index.html`; the Android About UI links to it. The page distinguishes local encrypted last-known positions/optional 24-hour history from server metadata, without asserting unverified log-retention deployment. Verify the public URL and in-app link before publishing. The existing background-location disclosure remains part of this version.
- **Google Play first upload, store listings, Data Safety submission, declarations, review videos, Play signing and service-account setup move to v0.1.6.** Do not publish v0.1.5 to Google Play. The optional CI job explicitly skips `v0.1.5*` tags, but GitHub Android APK/AAB generation remains unchanged. F-Droid submission is paused; upstream metadata stays in the repository and is not a 0.1.5 release blocker.
- The published rc.3 GitHub release description lists essentially the Vite dependency update rather than the complete app changes; use [the prepared 0.1.5 release notes](RELEASE_NOTES_0_1_5.md) as the basis for manual stable notes.

## Maintainer field feedback and battery decision

The maintainer reports that the installed **v0.1.5-rc.3** is consistent with no newly encountered bugs and is suitable for wider evaluation. The phone currently reports approximately **9% battery usage** attributed to Constellation. The time window, denominator, foreground/background split and other test conditions are unspecified; this is an observational indicator, **not** a controlled 24-hour app-attribution or nine-percentage-point battery-drain measurement. The earlier **2% maximum is not a blocking numerical criterion for v0.1.5**, following the maintainer's November 27 acceptance. A focused v0.1.6 battery-efficiency follow-up is tracked separately; the unversioned 1% aspirational goal is not a v0.1.6 acceptance criterion. This decision does not waive authorization, consent, reconnect or other correctness checks.

Although rc.3 was reportedly stable on the maintainer's physical phone, **rc.3 is not the current candidate source**: UI/layout and privacy/permission-flow edits after the tag must be compiled, signed and verified in a fresh release candidate before a stable v0.1.5 promotion. The published privacy-policy URL currently returned HTTP 404 during the November 28 audit: its source builds and passes Pages preflight, but the public page is not deployed. Treat public URL availability as an outstanding pre-release requirement.

Field evidence has not been recorded here for every case in [the two-device checklist](V0_1_5_FIELD_VALIDATION.md), notably two full nights with both devices, signed build upgrade/reboot, Android cutout and keyboard layouts, connected-peer revocation race, and received-history persistence. If the maintainer has already tested these cases, record the actual device/build and outcomes; otherwise treat them as known unverified coverage rather than fabricated passes.

The occasional Android 10 AOSP/no-GMS **WebView/GPU crash** remains a documented emulator compatibility issue, not evidence of a source-level regression or a verified real-device fix. No new 0.1.5 features are required to address it; disclose the limitation unless reproduced on a supported phone.

## Automated verification (current worktree)

The commands below must be executed **serially**: the vendor build rewrites artifacts consumed by Vite/Playwright. The full preflight requires a clean committed checkout, so it is **not meaningful while release-documentation edits remain uncommitted**.

| Check                                                                                     | Result                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corepack yarn ci:quick`                                                                  | **PASS**, on working tree: immutable install, format, typecheck/lint (10 test-fixture warnings; 0 errors), vendor tests/build, 323 app unit tests, 182 script tests, Android config, Vite build and release metadata |
| `corepack yarn playwright test --workers=1`                                               | **PASS**: 169 passed, 19 intentionally skipped, 0 failures across desktop/mobile in a single serialized 14.7-minute run                                                                                              |
| `corepack yarn check:map-source`                                                          | **PASS**: production map source, public PMTiles header and CORS validated                                                                                                                                            |
| `corepack yarn test:pages` and `corepack yarn screenshots`                                | **PASS**: Pages preflight; 1 screenshot scenario captured the welcome, sharing and Following images                                                                                                                  |
| `corepack yarn build:tauri:frontend` and `corepack yarn build:android:background-runtime` | **PASS**: frontend assets produced for Tauri and the Android background service; these are not signed native packages                                                                                                |
| Native Kotlin/JUnit and managed Android smoke/matrix on this updated checkout             | **NOT RUN**: this shell has no `java`, `adb`, `ANDROID_HOME` or Android SDK. Earlier rc.3 Android native/emulator evidence is historical, not retested for this documentation-only working-tree change               |
| `corepack yarn ci:preflight` on the **final committed release candidate revision**        | **NOT RUN**: deliberately requires a clean committed checkout; current documentation is uncommitted                                                                                                                  |
| Tagged signed ARM64 Android, AppImage and Flatpak builds                                  | **NOT RUN**: require explicitly authorized release and signing                                                                                                                                                       |
| Physical acceptance of the exact final signed package                                     | **MANUAL / NOT ESTABLISHED** by this automated review; maintainer has reported extensive earlier phone use                                                                                                           |

Earlier rc.3 release evidence remains in [the historical rc.3 gate](V0_1_5_RC_3_GATE.md). Do not silently reuse historical test counts as results for a newer source revision.

## Manual release path (not executed here)

1. Review the final diff, this readiness record and the draft release notes; confirm which physical-phone checks were performed and which risks are consciously accepted.
2. After explicitly authorizing any commit, run `corepack yarn ci:preflight` on that clean exact commit; record revision and real pass/skip counts. No concurrent vendor builds.
3. Per [the lifecycle policy](../AGENTS.md), behavior added since rc.3 requires an immutable rc.4 candidate and its own signed artifact/field acceptance before stable promotion. Do not relabel an rc.3 APK as rc.4 or stable.
4. Review `corepack yarn release 0.1.5-rc.4 --dry-run` for candidate preparation, then explicitly authorize the intended tag/publish operations. After RC acceptance, repeat the version and release checks for stable `0.1.5`.
5. Verify actual APK signature, architecture, checksums, upgrade preserving encrypted links, desktop artifacts, release notes, screenshot assets, Pages **including the live privacy policy**, and Android App Links. Do not require Play Console declarations, review videos, Play signing, or F-Droid inclusion to release v0.1.5 via GitHub; review the known Android 10 emulator limitation.

This document records decisions and evidence only: it never grants permission to commit, sign, tag or publish.
