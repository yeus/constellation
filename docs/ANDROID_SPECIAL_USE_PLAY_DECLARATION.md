# Android foreground-service declaration for Constellation v0.1.5

**Status:** Prepared for submission, not approved by Google Play. Review against actual device recordings, final manifests, and Play Console fields before submitting.

## Proposed foreground-service types

- `location`: User-initiated, opt-in outgoing location sharing. The phone obtains its own location while a background share is active.
- `specialUse`: User-initiated, opt-in **receiving** of encrypted P2P location updates from previously saved, authorized peers. The receiver does not request or sample the phone's own location. It must keep its listening transport active when the UI is hidden. There is an ongoing foreground notification with an independent **Stop background following** action. The background-following preference is **on by default**, but a user must actively save a follow before this service has any receiving work; the user can disable it in Settings.

Manifest subtype: `Explicitly enabled continuous encrypted P2P receiving from saved authorized peers, with a persistent notification and user-controlled stop`.

Do not select `connectedDevice` by adding irrelevant permissions or inventing companion-device pairing. Do not claim `specialUse` is guaranteed to be accepted: it is reviewed case by case.

## Suggested Play Console description: specialUse

**Functionality:** Constellation lets a person explicitly save an end-to-end encrypted P2P location share sent by another person. Background following is enabled by default, so saving a follow can start reception in the background. The user can turn it off in Settings. The service maintains an encrypted connection to the user's already-authorized saved shares without requiring the screen to stay open. It does not obtain the receiving phone's own location, enable reciprocal sharing, or create a server-side movement history. Optional received-message history is local to the device and bounded to 24 hours. A foreground notification offers a Stop action, and Settings also provides an opt-out.

**Why uninterrupted operation matters:** The sender's location is used to view a voluntarily shared, time-sensitive position. Suspending the receiver delays updates, can leave a stale displayed location, and may require a new P2P negotiation. The app clearly marks stale or disconnected positions and recovers best-effort after connectivity returns; no delivery guarantee is claimed during Doze or connectivity restrictions.

**Why other foreground-service categories do not fit:** This is not a user-initiated bounded file download, media playback, navigation or sensing the local device's location. The P2P transport is for another human's authorized location share, not a paired Bluetooth/USB companion peripheral.

**User control and disclosure:** The preference is on by default, but the receiver only starts for a previously user-saved authorized follow. Closing the Activity alone does not authorize a new follow. A persistent notification states that Constellation is following saved peers and provides a Stop control. The user can disable background following in Settings. Notifications and Android power restrictions are disclosed. **Play-review risk:** verify Google accepts this default-on / save-to-initiate design; if not, changing the default requires explicit product approval and updated migration tests.

## Suggested Play Console description: location

**Functionality:** A person explicitly creates a time-limited, revocable location sharing link and chooses Android background sharing. Constellation shows a persistent foreground notification with pause/resume and allows link revocation in-app.

**Impact of interruption:** Recipients stop seeing fresh positions, and Constellation shows the last known position as delayed or stale. Automatic best-effort recovery is attempted when Android restores suitable network and power conditions.

## Required evidence video checklist

Record a real device or emulator with visible Android notifications. Show:

1. A sender sharing a location link and the receiver saving the incoming link.
2. Android receiver Settings showing “Keep receiving saved peers' locations in the background” checked by default, and the user explicitly saving a follow. Demonstrate the opt-out and its effect.
3. The ongoing “Constellation is following saved peers” notification with its independent Stop action.
4. App backgrounded / screen locked; location updates and honest stale status if paused by Android.
5. Open notification and stop background following; verify saved follow remains available when foreground resumes.
6. Outgoing location sharing separately: permissions, active notification, pause/resume and revocation.

Include a link to a hosted recording in the Play Console declaration; do not invent a video URL. Both foreground-service types require their own accurate description, interruption impact, and evidence video.

## Release verification

- Verify the merged Android manifest contains `FOREGROUND_SERVICE_SPECIAL_USE`, `location|specialUse`, and `android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE`.
- Build and test Android 14/15/16 with notifications disabled, location denied, screen lock, Doze, process/service recreation, and receiver-only use without local location permission.
- Ensure foreground-service startup is user-initiated and does not violate background-start restrictions on Android 12+.
- Run `yarn test:android:managed --receiver-standby-smoke` on a configured emulator. This scenario is a release gate, **not** a completed/observed test merely because its implementation exists.
- Google Play reviews `specialUse` use cases. If rejected, do not ship a noncompliant declaration; redesign and revalidate.

## Official policy references

- https://support.google.com/googleplay/android-developer/answer/13392821
- https://developer.android.com/develop/background-work/services/fgs/service-types
- https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start
