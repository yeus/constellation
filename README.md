<p align="center">
  <img src="public/icon.svg" width="96" height="96" alt="Constellation icon">
</p>

<h1 align="center">Constellation</h1>

<p align="center">Share your live location privately, for as long as you choose.</p>

<p align="center">
  <a href="https://constellation.taskyon.space"><strong>Open the web app</strong></a>
  · <a href="https://github.com/yeus/constellation/releases/latest"><strong>Download Android &amp; Linux apps</strong></a>
  · <a href="https://github.com/yeus/constellation">GitHub project</a>
</p>

Constellation is a free, open-source app for live location sharing. Create a
private link or QR code and send it to someone you trust. They can open it in
their browser without creating an account.

> **No cloud location history.** Your location updates travel between your
> device and the people you authorize over end-to-end encrypted,
> peer-to-peer connections. If a direct connection is unavailable, a relay may
> forward the encrypted traffic, but it cannot read your location.
> Constellation has no cloud database for locations and keeps no server-side
> location history.
>
> There is no centrally stored location timeline. The app may retain an
> encrypted last-known position per followed peer and optional encrypted
> received-message history for up to 24 hours **locally on your device**.
> Saved links and sharing settings may also be kept in protected device
> storage. People you share with can copy or save what they receive.

> **Early release:** Constellation 0.1 is under active development. Background
> updates can be delayed by battery settings, GPS availability, or connectivity.

[0.1.5 release notes (draft, not yet published)](docs/RELEASE_NOTES_0_1_5.md) describe the upcoming stable release and its known limitations. The [Constellation privacy policy](https://constellation.taskyon.space/privacy/) is part of v0.1.5 and linked from the app. [Google Play Open Testing](docs/GOOGLE_PLAY_OPEN_TESTING.md) is prepared but deferred to v0.1.6; no Play upload is performed for v0.1.5. [F-Droid listing metadata](fastlane/metadata/android/en-US/) is prepared, but submission is paused; see the [checklist](docs/FDROID_SUBMISSION.md).

## Choose how to use it

| Platform        | Get started                                                                              | What to expect                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Web browser** | [Open Constellation](https://constellation.taskyon.space)                                | No installation. Keep the app open while sharing.                                                              |
| **Android**     | [Download the APK](https://github.com/yeus/constellation/releases/latest)                | Can keep sharing in the background, with the required location permissions. Currently built for arm64 devices. |
| **Linux**       | [Download an AppImage or Flatpak](https://github.com/yeus/constellation/releases/latest) | A separate desktop app. Currently built for x86_64 systems.                                                    |

For Android, open the downloaded APK and allow installation from that source if
prompted. For Linux AppImage, allow the downloaded file to run as a program in
its file properties, then open it. For Flatpak, install the downloaded bundle
with your software manager or `flatpak install --user ./APP.flatpak`, replacing
`APP.flatpak` with the downloaded filename. Linux needs an unlocked desktop
keyring to save private sharing settings.

## Share in three steps

1. **Choose what to share.** Tap **Share location**, select exact location, an
   approximate area (1 km radius), or a very coarse area (20 km radius), and choose
   how long the link lasts.
2. **Send the private link or QR code.** Anyone with it can view your location
   while the link is active. Treat it like a password.
3. **Stay in control.** See connected viewers, manage your active links, and
   stop a link whenever you want. Each link can be stopped separately.

Received a link? Open it to preview the location. Choose **Keep following** to
save it on your device. You can follow several people, give them private
nicknames and colors, and use **Following** in the upper-left menu to see their
latest updates. Sharing your own location back is a separate choice.

## Built for private sharing

- **No account needed:** share a link rather than signing up.
- **Your choice of precision:** share a point or an approximate area.
- **Your choice of duration:** links expire, and you can stop them earlier.
- **Multiple people:** follow several locations and see when they last updated.
- **Android background sharing:** keep an active share running when the app is
  closed, subject to Android permissions and power settings.
- **Open source:** inspect the code, report a problem, or help improve it.

## How Constellation protects your privacy

Constellation sends live location updates over **end-to-end encrypted peer
connections**. The receiving device can decrypt them; an intermediary forwarding
the connection cannot read your location. Constellation has no central location
database and keeps no server-side location history. This protects the contents
of the connection, while the devices and people at either end still need your
trust.

### Direct connections and relays

The goal is to connect your devices directly whenever the network allows it.
Phones and browsers often sit behind routers, firewalls, or mobile networks
that make incoming connections difficult. A **relay** helps the peers find and
reach each other. It can also forward encrypted traffic when a direct connection
cannot be established. Using a relay does not make it a location-storage server
or give its operator the keys to read your location.

A connection can use a relay for setup and then carry location updates over a
direct WebRTC connection. If it stays relayed, the location payloads remain
end-to-end encrypted. The current browser implementation needs a configured
relay for reachability; direct data transfer does not yet mean the app can start
or reconnect with no relay available. Reducing relay dependence is a goal,
not a guarantee of the current version.

Relays can see connection metadata, including network addresses, peer IDs,
connection times, and traffic volume. Encryption does not hide that metadata.
A relay operator could record it, or retain encrypted traffic, even though it
cannot decrypt the location payloads. The app's lack of a central location
history is not a promise that every network operator keeps no logs. The
Taskyon-operated server configuration targets seven days of operational log
retention; cleanup is asynchronous and the live rollout still requires
verification. Independent network providers may keep their own records.

For details, read the [Constellation privacy policy](https://constellation.taskyon.space/privacy/).

### What stays on your devices

The app temporarily holds live location in memory; it does not maintain a
server-side location timeline. A single last-known location per saved follow
may remain encrypted on your device until the follow ends or is removed.
Optional received-message history is encrypted locally and kept for up to 24
hours when enabled. Saved links, active-share settings, and chosen peer names
may remain in protected local storage so you can recover after a restart.
Private nicknames stay local. Each new share form gets a fresh suggested name,
which you can change or clear. It is not reused as a device-wide profile.

Treat a sharing link like a password: someone who gets it may request access,
subject to the link's approval and recipient settings. Names are exchanged
after contact is established, rather than embedded in the URL. Sharing back is
an explicit separate permission; it does not reveal other viewers or their
locations.

### The limits of this protection

- **Recipients:** an authorized viewer can copy, photograph, or disclose what
  they receive. Stopping or revoking a share prevents future authorized access;
  it cannot erase information already received.
- **Devices and app code:** compromised devices or untrusted code can access
  information before encryption or after decryption. In a browser, the site
  serving the app controls the code you run.
- **Maps:** the map host sees requests and the requesting network address.
  Requests may reveal the area you view, especially after centering on yourself.
- **Approximate locations:** sharing an area reduces precision but does not
  guarantee anonymity. Repeated observations, familiar places, or trajectories
  may still reveal sensitive patterns.
- **Availability:** encryption cannot keep a connection working through total
  network loss or networks that block the available transports. Battery and
  operating-system restrictions can also delay background updates.

## A few things to know

Keep private links private: recipients can save or forward what they receive.
Approximate sharing reduces precision but does not hide every detail of your
movement. Relays can see connection metadata, and the map provider sees map
requests that may reveal the area you are viewing. Browser sharing depends on
the configured relay being reachable.

Open **Privacy and licenses** from the menu for details. The menu also links to
the GitHub project and app downloads.

## Screenshots

<p align="center">
  <img src="https://github.com/yeus/constellation/releases/latest/download/constellation-welcome.png" height="400" alt="Browser privacy introduction over the map">
  <img src="https://github.com/yeus/constellation/releases/latest/download/constellation-share.png" height="400" alt="Browser sharing settings for precision and duration">
  <img src="https://github.com/yeus/constellation/releases/latest/download/constellation-following.png" height="400" alt="Browser Following list with two fictional locations">
</p>

## Help and contribute

[Report a problem or suggest an improvement](https://github.com/yeus/constellation/issues).
Please describe what happened and which app you use. Review any logs or
screenshots before posting them, and remove private links or personal details.

Want to build Constellation or contribute code? See the
[development and release guide](docs/DEVELOPMENT.md).

## License and map credits

Constellation is [MIT licensed](LICENSE). The map credits OpenStreetMap
contributors, Protomaps, and ESA WorldCover. See
[third-party notices](THIRD_PARTY_NOTICES.md) for bundled software and map assets.

## Sharing settings (v0.1.3)

The link dialog controls the optional name, precision, duration, viewer limit and
approval. **Menu → Settings** controls this device's sharing behavior: while the
app is open or in the background, update frequency, and pausing on metered networks
or Data Saver. Saving changes applies to all active and future links, including
share-back, without changing their URLs or access choices.

Android starts with a background-sharing setup that explains location and
notification permissions. If you decline, choose **Use while app is open**
explicitly. Browser and desktop sharing works while the app is open; background
sharing requires the native Android app. Existing installations with legacy
per-link behavior keep it until you review and save global settings.

Optional per-link behavior overrides are planned for a later release through the
peer list. They are not available in v0.1.3.
