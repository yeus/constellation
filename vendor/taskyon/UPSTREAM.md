# Vendored Taskyon packages

Constellation temporarily vendors complete source snapshots of `@taskyon/protocol`,
`@taskyon/p2p-core`, `@taskyon/diagnostics` and `@taskyon/pmtiles-cache`, so a fresh checkout
remains independently installable before those packages are released. The intended replacement is
installing these packages with Yarn from the Taskyon repository or a published npm release.

## Snapshot

- Source repository: Taskyon `frontend`, branch `dev`
- Base revision: `9fd90e55271b2b920188a574b8128f0785277b16`
- Snapshot date: 2026-12-01
- Scope: the complete package directories `packages/protocol`, `packages/p2p-core`,
  `packages/diagnostics` and `packages/pmtiles-cache`, excluding `node_modules` and generated
  `dist`. Each vendored directory is byte-identical to the upstream working tree it was copied from;
  verify with `diff -rq --exclude=node_modules --exclude=dist`.
- Upstream working-tree changes not yet committed at that revision:
  - `@taskyon/p2p-core` browser nodes accept an optional caller-owned libp2p `connectionMonitor`;
    connection budgets and the monitor live in the transport-free `browserConnectionPolicy.ts`
    with its focused test. Constellation uses it to ping private-peer connections every 60
    seconds instead of libp2p's 10-second default.
  - `startRelayLibp2p` accepts the same optional `connectionMonitor`, and
    `relayConnectionMonitorFromInterval` parses an operator interval (the Taskyon relay entry
    point reads `TASKYON_RELAY_PING_INTERVAL_MS`). Unset keeps libp2p's 10-second default; the
    deployed relay has not been rebuilt with a longer interval.

Earlier snapshots followed the retired Taskyon `constellation` branch; all of their changes are
contained in `dev`.

## Rules

Generic changes are made in Taskyon first and synchronized here. Do not patch these snapshots only
in Constellation. Generated `dist` directories are excluded; Constellation builds these workspaces
locally.

The copied packages retain Taskyon's MIT copyright notice in `vendor/taskyon/LICENSE`.

## PMTiles cache integration boundary

The map runtime has no Taskyon runtime in this application, so `src/map/pmtilesCacheStorage.ts`
implements the same narrow record/blob capability over the existing OPFS/IndexedDB stores. The
engine, schemas and tests remain upstream-owned and are not duplicated.
