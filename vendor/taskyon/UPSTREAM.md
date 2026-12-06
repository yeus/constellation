# Vendored Taskyon packages

Constellation temporarily vendors complete source snapshots of `@taskyon/protocol`,
`@taskyon/p2p-core`, `@taskyon/diagnostics` and `@taskyon/pmtiles-cache`, so a fresh checkout
remains independently installable before those packages are released. The intended replacement is
installing these packages with Yarn from the Taskyon repository or a published npm release.

## Snapshot

- Source repository: Taskyon `frontend`, branch `dev.taskyon.space`
- Base revision: `a7ad536bdd2763f9be110d2e11a22da1265f7f2b`
- Snapshot date: 2026-12-06
- Scope: the complete package directories `packages/protocol`, `packages/p2p-core`,
  `packages/diagnostics` and `packages/pmtiles-cache`, excluding `node_modules` and generated
  `dist`. Each vendored directory is byte-identical to the upstream working tree it was copied from;
  verify with `diff -rq --exclude=node_modules --exclude=dist`.
- Upstream working-tree changes not yet committed at that revision:
  - `@taskyon/p2p-core` relay and browser nodes accept `muxerKeepAliveIntervalMs` (0 disables the
    yamux keepalive, unset keeps the library's 30 s default), and the relay entry point reads
    `TASKYON_RELAY_MUXER_KEEPALIVE_MS` and `TASKYON_RELAY_MAX_RESERVATIONS` through one shared
    whole-number parser (`positiveIntegerFromEnv`). Unset keeps the 30 s keepalive and 50
    reservations. The deployed relay has not been rebuilt with these settings.
  - Earlier at this revision: browser nodes accept a caller-owned libp2p `connectionMonitor`
    (Constellation pings private-peer connections every 60 seconds instead of libp2p's 10-second
    default), and `relayConnectionMonitorFromInterval` reads `TASKYON_RELAY_PING_INTERVAL_MS`.
  - The vendored `pmtiles-cache` copy is unchanged from the previous snapshot; upstream has since
    changed its HTTP source and cache modules. Resync it with the owning Taskyon package rather
    than editing the snapshot.

Earlier snapshots followed the retired Taskyon `constellation` branch; all of their changes are
contained in `dev.taskyon.space`.

## Rules

Generic changes are made in Taskyon first and synchronized here. Do not patch these snapshots only
in Constellation. Generated `dist` directories are excluded; Constellation builds these workspaces
locally.

The copied packages retain Taskyon's MIT copyright notice in `vendor/taskyon/LICENSE`.

## PMTiles cache integration boundary

The map runtime has no Taskyon runtime in this application, so `src/map/pmtilesCacheStorage.ts`
implements the same narrow record/blob capability over the existing OPFS/IndexedDB stores. The
engine, schemas and tests remain upstream-owned and are not duplicated.
