/**
 * Bounded, privacy-safe transport counters for the hourly journal. Counts never
 * carry peer identities, addresses, share IDs or coordinates; close reasons come
 * from the existing session-event vocabulary.
 */
export type TrafficSnapshot = {
  readonly connections: {
    readonly opened: number
    readonly closed: number
    readonly medianLifetimeMs: number | null
    readonly reasons: readonly { readonly reason: string; readonly count: number }[]
  }
  readonly messages: {
    readonly heartbeat: number
    readonly observation: number
    readonly receipt: number
    readonly closed: number
  }
  /** Location refreshes requested by the JavaScript runtime itself. */
  readonly locationRequests: {
    readonly subscribe: number
    readonly total: number
  }
}

export type TrafficMessageKind = keyof TrafficSnapshot['messages']

const MAX_RETAINED_LIFETIMES = 64

const median = (values: readonly number[]): number | null => {
  if (!values.length) return null
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2)
}

export const createTrafficCounters = () => {
  let opened = 0
  let closed = 0
  const lifetimes: number[] = []
  const reasons = new Map<string, number>()
  const messages: Record<TrafficMessageKind, number> = {
    heartbeat: 0,
    observation: 0,
    receipt: 0,
    closed: 0,
  }
  let subscribeRefreshRequests = 0
  return {
    connectionOpened: (): void => {
      opened += 1
    },
    connectionClosed: (reason: string, openedAt: number | undefined, now: number): void => {
      closed += 1
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
      if (openedAt !== undefined && now >= openedAt) {
        lifetimes.push(now - openedAt)
        if (lifetimes.length > MAX_RETAINED_LIFETIMES) lifetimes.shift()
      }
    },
    message: (kind: TrafficMessageKind): void => {
      messages[kind] += 1
    },
    locationRequest: (reason: 'subscribe'): void => {
      if (reason === 'subscribe') subscribeRefreshRequests += 1
    },
    snapshot: (): TrafficSnapshot => ({
      connections: {
        opened,
        closed,
        medianLifetimeMs: median(lifetimes),
        reasons: [...reasons]
          .map(([reason, count]) => ({ reason, count }))
          .sort((left, right) => right.count - left.count),
      },
      messages: { ...messages },
      locationRequests: {
        subscribe: subscribeRefreshRequests,
        total: subscribeRefreshRequests,
      },
    }),
  }
}

export type TrafficCounters = ReturnType<typeof createTrafficCounters>
