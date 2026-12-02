import type { ConnectionManagerInit, ConnectionMonitorInit } from 'libp2p'

// Relayed SDP/ICE negotiation needs a larger budget than the TCP defaults.
const BROWSER_CONNECTION_TIMEOUT_MS = 30_000

/**
 * Connection budgets and liveness pings for a browser node. Kept free of transport
 * imports so the policy is testable in Node without loading WebRTC.
 * Omitting `connectionMonitor` keeps libp2p's default 10 s ping on every connection.
 */
export const browserConnectionInit = (connectionMonitor?: ConnectionMonitorInit) => ({
  connectionManager: {
    dialTimeout: BROWSER_CONNECTION_TIMEOUT_MS,
    addressDialTimeout: BROWSER_CONNECTION_TIMEOUT_MS,
    inboundUpgradeTimeout: BROWSER_CONNECTION_TIMEOUT_MS,
  } satisfies ConnectionManagerInit,
  ...(connectionMonitor ? { connectionMonitor } : {}),
})
