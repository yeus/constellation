import type { YamuxMuxerInit } from '@chainsafe/libp2p-yamux'

/**
 * Yamux keepalive options for a libp2p node. Omitting the interval keeps the library
 * default (30 s on both sides); `0` turns the keepalive off for callers that already
 * keep the connection alive with an application-level ping.
 */
export function yamuxKeepAliveOptions(keepAliveIntervalMs?: number): YamuxMuxerInit {
  if (keepAliveIntervalMs === undefined) return {}
  if (keepAliveIntervalMs === 0) return { enableKeepAlive: false }
  return { keepAliveInterval: keepAliveIntervalMs }
}
