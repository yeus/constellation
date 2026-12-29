import {
  defineFrpServiceProtocol,
  mergeFrpProtocols,
  type ProtocolMessage,
} from '@taskyon/protocol'
import { sensorProtocolV1 } from '@taskyon/protocol/sensor'
import { z } from 'zod'

export const SHARE_STREAM_PROTOCOL = '/constellation/location-share/2.0.0' as const
export const SHARE_STREAM_PROTOCOL_V3 = '/constellation/location-share/3.0.0' as const
export const SHARE_STREAM_PROTOCOL_V4 = '/constellation/location-share/4.0.0' as const
export const SHARE_STREAM_PROTOCOLS = [
  SHARE_STREAM_PROTOCOL_V4,
  SHARE_STREAM_PROTOCOL_V3,
  SHARE_STREAM_PROTOCOL,
] as const

const admittedSession = z
  .object({
    sessionId: z.string().min(16).max(64),
    expiresAt: z.number().int().positive().nullable(),
    precision: z.enum(['exact', 'approximate']),
    sourceName: z.string().max(32).optional(),
    heartbeatIntervalMs: z.number().int().min(5_000).max(60_000),
  })
  .strict()
const redemptionRefusals = [
  z
    .object({
      ended: z.literal(true),
      reason: z.enum(['revoked', 'expired']),
      endedAt: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      approvalPending: z.literal(true),
      retryAfterMs: z.number().int().min(5_000).max(60_000),
    })
    .strict(),
  z.object({ accessDenied: z.literal(true) }).strict(),
] as const

const shareDefinition = {
  service: 'share',
  id: 'dev.constellation.share',
  version: '2',
  commands: {
    redeem: {
      request: z
        .object({
          shareId: z.string().min(16).max(64),
          viewerNonce: z.string().min(16).max(128),
          proof: z.string().min(32).max(128),
          label: z.string().trim().min(1).max(32).optional(),
        })
        .strict(),
      response: z.union([admittedSession, ...redemptionRefusals]),
      defaultTimeoutMs: 10_000,
    },
    heartbeat: {
      request: z.object({ sessionId: z.string().min(16).max(64) }).strict(),
      response: z.object({ receivedAt: z.number().int().nonnegative() }).strict(),
      defaultTimeoutMs: 10_000,
    },
    leave: {
      request: z.object({ sessionId: z.string().min(16).max(64) }).strict(),
      defaultTimeoutMs: 5_000,
    },
    stopFollowing: {
      request: z
        .object({
          sessionId: z.string().min(16).max(64),
          eventId: z.string().min(16).max(64),
        })
        .strict(),
      response: z.object({ recordedAt: z.number().int().positive() }).strict(),
      defaultTimeoutMs: 10_000,
    },
    stopNotice: {
      request: z
        .object({
          shareId: z.string().min(16).max(64),
          eventId: z.string().min(16).max(64),
          proof: z.string().min(32).max(128),
        })
        .strict(),
      response: z.object({ recordedAt: z.number().int().positive() }).strict(),
      defaultTimeoutMs: 10_000,
    },
    offerReturn: {
      request: z
        .object({
          sessionId: z.string().min(16).max(64),
          url: z.string().url().max(4_096),
          ownerPeerId: z.string().min(1).max(256),
        })
        .strict(),
      defaultTimeoutMs: 10_000,
    },
  },
  streams: {
    sessions: {
      closed: z
        .object({
          sessionId: z.string().min(16).max(64),
          reason: z.enum(['expired', 'revoked', 'disconnected', 'error']),
        })
        .strict(),
    },
  },
} as const

export const shareProtocolV2 = defineFrpServiceProtocol(shareDefinition)
const shareDefinitionV3 = {
  ...shareDefinition,
  version: '3',
  commands: {
    ...shareDefinition.commands,
    heartbeat: {
      ...shareDefinition.commands.heartbeat,
      request: z
        .object({
          sessionId: z.string().min(16).max(64),
          receipt: z
            .object({
              sourceId: z.string().min(1).max(256),
              sequence: z.number().int().nonnegative(),
              capturedAt: z.number().int().nonnegative(),
            })
            .strict()
            .optional(),
          /** Hint only; never grants additional precision or sensor permissions. */
          viewing: z.boolean().optional(),
        })
        .strict(),
    },
  },
} as const

export const shareProtocolV3 = defineFrpServiceProtocol(shareDefinitionV3)

/**
 * Version 4 tells an authorized viewer that the source is paused, never why. Negotiating it
 * also promises that the source accepts 60 s heartbeats, which v2 and v3 sources may not.
 */
export const shareProtocolV4 = defineFrpServiceProtocol({
  ...shareDefinitionV3,
  version: '4',
  commands: {
    ...shareDefinitionV3.commands,
    redeem: {
      ...shareDefinitionV3.commands.redeem,
      response: z.union([
        admittedSession.extend({ paused: z.boolean().optional() }).strict(),
        ...redemptionRefusals,
      ]),
    },
    heartbeat: {
      ...shareDefinitionV3.commands.heartbeat,
      response: z
        .object({
          receivedAt: z.number().int().nonnegative(),
          paused: z.boolean().optional(),
        })
        .strict(),
    },
  },
})

export const constellationProtocolV2 = mergeFrpProtocols({
  id: 'dev.constellation.location-share',
  version: '2',
  base: sensorProtocolV1,
  extension: shareProtocolV2,
})

export const constellationProtocolV3 = mergeFrpProtocols({
  id: 'dev.constellation.location-share',
  version: '3',
  base: sensorProtocolV1,
  extension: shareProtocolV3,
})

export const constellationProtocolV4 = mergeFrpProtocols({
  id: 'dev.constellation.location-share',
  version: '4',
  base: sensorProtocolV1,
  extension: shareProtocolV4,
})

export const parseConstellationMessageV4 = (value: unknown) =>
  constellationProtocolV4.message.parse(value)

export const parseConstellationMessageV3 = (value: unknown) =>
  constellationProtocolV3.message.parse(value)

export type ConstellationMessage = ProtocolMessage<typeof constellationProtocolV2>
export const parseConstellationMessage = (value: unknown): ConstellationMessage =>
  constellationProtocolV2.message.parse(value) as ConstellationMessage
