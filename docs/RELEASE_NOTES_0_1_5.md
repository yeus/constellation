# Constellation 0.1.5 — release notes (draft)

**Not published.** This draft describes the planned stable 0.1.5 behavior. Final release notes must reflect the exact accepted candidate and final artifacts.

## Highlights

- **Private sharing with an easier first-use flow.** Open a location invitation into an introduction before joining any peer connection; explicit consent remains mandatory. Share links and QR codes may be created and copied even while a relay is unreachable, with connection attempts recovering separately. Single-recipient approvals use four-letter device verification; multi-viewer links do not prompt for individual approval.
- **Map-first following and clearer identity.** Enter the map immediately; add a peer or share your location back when you choose. Followed peers have distinct, user-adjustable vivid colors, with a minimal hue/brightness picker. Your own position displays a clearly labeled `me` marker in Taskyon colors, including light/dark variants.
- **Better peripheral navigation.** One compact rail covers both peers outside the visible map and large uncertainty areas, ordered by map distance plus disclosed uncertainty. The rail respects menu/footer space and hides lower-priority items when space is tight; all peers remain available in Following.
- **Safer peer controls.** Individual Revoke peer is located in expanded peer details, away from the Show on map shortcut. Blocking an identified viewer does not revoke unrelated viewers on the same shared link. Follow, sharing and ended-history states are differentiated.
- **More reliable Android background behavior.** Receive updates while the app is backgrounded when permitted by OS policy; preserve authorized links and bounded last-known fixes through reconnects. On-screen received-message history is optional, encrypted, bounded to 24 hours and off by default; the redacted native reliability journal survives restarts.
- **Lower-power Android sharing.** Request low-frequency background network location (1/5/10 minute choices, five minutes by default) and passive movement hints; use short authenticated active-viewing boosts within a ten-minute-per-twenty-minute budget. Stop continuous location sampling with no connected viewers. Battery Saver/Doze, permission and network provider availability still govern actual updates.
- **UI and diagnostics refinements.** Safer dialog placement on short screens, system-inset-aware Android layout, and clearer disconnected/permission/power states; extensive automated browser, P2P and Android regression coverage.

## Privacy and limitations

- **Privacy policy included in v0.1.5:** [Constellation privacy policy](https://constellation.taskyon.space/privacy/) is linked from the app's About screen and served by the website. It distinguishes local encrypted last-known positions and optional 24-hour received history from server metadata, and explains the Taskyon relay's configured seven-day log-retention target without claiming deployment has been verified. Confirm the page is publicly reachable before the release.
- End-to-end encrypted device-to-device transport; relays forward encrypted data but cannot read disclosed locations. A valid bearer invitation is sensitive and should be shared privately.
- The app does not guarantee continuous updates: Android OS power policy, GPS/network provider availability, offline peers and relays can delay observations. The last-known location is historical, not evidence that the peer is currently there.
- **Battery:** The maintainer observed a substantial improvement on a physical device, but a valid controlled 24-hour Android per-app battery measurement was **not performed** (the app was frequently in the foreground). No 2% consumption compliance is claimed for 0.1.5; a stricter **1% measured target** is planned for a later release.
- An intermittent native WebView/GPU crash has been observed on a legacy Android 10 AOSP/no-GMS emulator. Physical-device compatibility and extended overnight/battery conditions vary by device and are not universally proven.
- General multiparty Group transport/mesh, Bluetooth forwarding, Taskyon Space messaging, and fine-grained conditional power/network policies are **not** part of this release.

## Platforms and downloads

Final publication should list the actual signed Android arm64 APK, Linux x86_64 AppImage and Flatpak artifacts, checksums and any supported/browser caveats. Do not reuse rc.3 downloads for a later candidate or stable tag. **v0.1.5 is distributed through GitHub Releases, not Google Play or F-Droid.** Prepared store integration and metadata remain in the repository for later releases.

## Verification status

Source behavior and tests are tracked in `SYSTEM_DEFINITION.csv`; the current audit and remaining acceptance decisions are in [the rc.4 readiness record](V0_1_5_RC_4_GATE.md). Replace this section with the exact final clean-commit checks, signed artifact verification and maintainer field-acceptance summary before publishing.
