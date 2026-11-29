# Constellation: Google Play privacy and export review

**Status (2026-11-29): Google Play submission/review deferred to v0.1.8; not a legal certification, Play approval, or a deployed-server audit.** The **public privacy policy, in-app privacy link, and Android background-location disclosure remain part of v0.1.5** and are included in its website and Android release verification. Preparing these does not authorize a Play upload.

## App and public privacy policy

- Developer: **Xyntopia LLC**; app ID: `space.taskyon.constellation`.
- Policy URL to supply in Play Console after the website is deployed: **https://constellation.taskyon.space/privacy/**.
- Owned static source: `public/privacy/index.html`, linked from the Android/browser About dialog.
- Privacy contact: `info@xyntopia.com` (already used in Taskyon's legal correspondence).
- No Constellation account creation; no central store of user location histories.
- **Local**: encrypted saved links/settings, a single last-known fix per saved follow (potentially until follow removal), optional encrypted 24-hour received-message history, and privacy-redacted diagnostic logs.
- **P2P**: precise or approximate live locations intentionally transmitted to user-authorized recipients, end-to-end encrypted.
- **Service metadata**: Taskyon relay and proxy can handle IP addresses, peer identifiers and connection timing; map storage and web hosting receive ordinary request metadata. Nix source is now configured for seven-day logs in journald, Nginx and Loki, but the deployment and effective retention are not verified; the public policy calls this a **target**, not a verified deletion guarantee.

## Play Data safety worksheet (verify in Play Console)

| Data category                               | On device                                                                                        | Leaves the device                                                                                                    | Treatment in questionnaire                                                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Precise and approximate location            | Accessed when user enables a share; encrypted last-known fix and optional local received history | **To authorized peer devices**, through E2EE, possibly relayed                                                       | Assess Google's user-initiated sharing exclusion and ephemeral-processing rules. Do not simply choose “no data shared” without checking these rules and actual product behavior.                             |
| IP addresses and network metadata           | Used by networking                                                                               | Visible to direct peers, relay infrastructure, web/map hosts and ISPs                                                | Evaluate `Device or other IDs` / other applicable types and whether any data is collected or shared by the app's operator or SDKs. Deployed relay image currently logs connection metadata; see audit below. |
| Peer identifiers and invitation information | Locally encrypted state and memory                                                               | Peer identifiers and routing metadata are visible to relay and recipients; **no link secrets belong in server logs** | Verify SDKs, relay application, browser source and published binary before choosing collection/sharing answers.                                                                                              |
| Photos/videos                               | Camera frames used locally for user-initiated QR decoding                                        | Not uploaded by Constellation for QR scanning                                                                        | Generally not collected; verify bundled SDK behavior.                                                                                                                                                        |
| Local app diagnostics                       | Redacted local journal; exported only on user action                                             | Only if user voluntarily shares a diagnostic export                                                                  | Treat as user-initiated transmission; make support/data safety statements match actual flow.                                                                                                                 |

**Important:** Google distinguishes off-device processing, user-initiated sharing and temporary processing. Proper E2EE and absence of a cloud location database do **not** alone settle all Data safety fields. Audit the final signed AAB, bundled SDKs and production relay logs before submitting. The Play Console answers apply across all active tracks.

## Location and foreground-service declarations

1. The Android manifest requests `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE_LOCATION` and `FOREGROUND_SERVICE_SPECIAL_USE` and targets SDK 36.
2. A new in-app background-location disclosure is shown **before** the Android permissions request, explains that device location is collected to share with authorized peers while the app is closed/not in use, identifies P2P transmission and non-retention of centralized location history, and requires affirmative continuation. A cancellation does not call the Android permission API.
3. Suggested Play Console background location purpose (**one core feature**): “Constellation lets users deliberately share their live location with trusted recipients while the sender's phone is locked or the app is closed. The foreground-service notification and share controls allow pausing and revocation. Without background location, an authorized recipient cannot receive refreshed locations while the sender is away from the app.”
4. Foreground-service `location` is for outgoing location sharing. `specialUse` is for actively receiving authorized saved shares in the background, without sampling the receiver's own location. The background-following **preference defaults on**, but requires a user-saved follow to have work to do. See [the specialUse declaration](ANDROID_SPECIAL_USE_PLAY_DECLARATION.md). This default-on design needs explicit Play reviewer confirmation.
5. Do **not** claim the background location or `specialUse` categories have been approved. Google requires form submissions, accurate notification behavior and a real Android video.

### Short permission-review video storyboard (target 30 seconds)

- **0–6 s:** Android Settings → “In background”; show the new prominent disclosure and its buttons.
- **6–12 s:** User selects “Continue to Android permissions”; show actual runtime prompt and all-the-time permission settings navigation.
- **12–18 s:** User creates a timed, revocable share and sees the active foreground notification.
- **18–26 s:** Send app to background/lock device; authorized second device receives a newly changed location.
- **26–30 s:** Pause or revoke the link and show its effect.

Record a **real installed app** on Android, not a mock video. Submit a separate demonstration of the `specialUse` receiver notification / opt-out if Play requests it. Never include real coordinates, home addresses, bearer invite URLs or keys in review videos.

## Relay and server-log audit

Source-only findings; **not evidence of deployed configuration**:

- `cloud/contabo_services.nix` deploys `xyntopia/taskyon-relay:bbd40278`, exposes WebSocket access behind Nginx at `relay.taskyon.space` and has a seven-day systemd-journal maximum retention setting.
- `frontend/packages/p2p-core/src/relay.ts` previously logged inbound IPs, peer IDs, connection identifiers and network addresses and enabled verbose libp2p logging globally. Local source changes remove routine personally identifying connection fields and that verbose setting.
- Cloud Nginx config now opts out of access logging on **the relay virtual host**. This does not disable non-relay logs or firewall/security telemetry.
- `cloud/observability_services.nix` now applies **168-hour retention** via Loki's persistent compactor and filesystem delete-request store, across all journal streams. The compactor deletes chunks asynchronously after a two-hour delay; the current legacy BoltDB shipper v11 schema remains unchanged for compatibility.
- `cloud/contabo_services.nix` now rotates journal files daily with seven-day maximum age and configures Nginx logrotate with daily rotation, seven copies and seven-day maximum rotated-file age. Non-relay request/error logs may include client metadata; default relay Nginx access logging is disabled.
- **Before claiming active seven-day server-metadata retention:** build/deploy the modified relay image; deploy Nginx and Loki configuration; inspect the effective NixOS service settings and historical files; review real `nginx`, journald, OCI, Loki and backup/provider log behavior. Local targeted NixOS evaluation passed for the pinned Grafana Loki 3.6.3 module, but the live server has not been reached (untrusted SSH host key) or deployed. See `cloud/LOG_PRIVACY.md` in the parent Taskyon workspace for verification commands. The public policy intentionally describes seven days as a **target** pending deployment.

Minimizing raw identifiers is preferable to retaining IP addresses for an arbitrary number of days, but the transport still necessarily processes network metadata in memory. Security/abuse controls may legitimately need bounded additional logs; handle those separately and document their retention.

## US export-law evidence and decision gate

Constellation implements standard encrypted P2P channels and device-local encrypted storage. The inspected source references libp2p/Noise, Ed25519, SHA-256 and AES-GCM; it does not, by itself, establish which ECCN or export exemption applies to the **distributed Android binary**.

Review under US BIS EAR with counsel or a qualified trade-compliance reviewer before checking the Play export certification:

1. Inventory the actual packaged cryptographic libraries and functions, including any non-standard cryptography, developer-restricted functionality and crypto-specific SDKs.
2. Determine the applicable ECCN or whether publicly available software falls outside EAR; evaluate whether **mass-market 5D992.c**, License Exception ENC or another category applies. Do not assume open source alone determines the Android binary's classification.
3. Confirm whether a BIS classification, notification or periodic self-classification report is required and document the rationale.
4. Review relevant sanctioned destinations, restricted parties and end users before the distribution declaration.
5. Record classification decision, reviewer, date, destination scope and source/binary versions internally. No determination has been made here.

Official references: [BIS encryption controls](https://www.bis.gov/learn-support/encryption-controls),
[BIS mass-market guidance](https://www.bis.gov/learn-support/encryption-controls/mass-market),
[Google Play User Data](https://support.google.com/googleplay/android-developer/answer/10144311),
[Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469),
[Play background location](https://support.google.com/googleplay/android-developer/answer/9799150).

## Remaining non-automatable gates

- Deploy and verify the privacy-policy URL and in-app link in the **signed Android build**.
- Verify Android 14–16 disclosure, permission-denial and background-use behavior on real devices; inspect the merged release manifest.
- Record the permission/FGS review video and submit the Play declarations.
- Review final Data safety answers, developer contact and retention with actual deployed relay/map providers.
- Complete the export classification review and decide whether to accept the US export certification.
- Obtain actual Google Play review acceptance. None of these steps are completed by passing local unit tests.
