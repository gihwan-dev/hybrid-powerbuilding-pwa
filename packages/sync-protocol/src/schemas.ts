import { z } from 'zod';
import { DeviceRoleSchema, SyncEntityTypeSchema } from './entities';
import { findSecretIssuesInPayload } from './secrets';

export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

export const SYNC_PUSH_MIN_EVENTS = 1;
export const SYNC_PUSH_MAX_EVENTS = 100;
export const SYNC_PULL_DEFAULT_LIMIT = 100;
export const SYNC_PULL_MAX_LIMIT = 500;
export const PAIR_TTL_MIN_SECONDS = 60;
export const PAIR_TTL_MAX_SECONDS = 600;
export const PAIR_TTL_DEFAULT_SECONDS = 300;
export const WS_TICKET_TTL_SECONDS = 30;

export const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const IsoTimestampSchema = z
  .string()
  .regex(ISO_TIMESTAMP_PATTERN, 'Expected ISO-8601 timestamp')
  .refine(
    (value) => Number.isFinite(Date.parse(value)),
    'Expected valid ISO-8601 timestamp',
  );

export const PairingCodeSchema = z
  .string()
  .regex(
    PAIRING_CODE_REGEX,
    'Expected 6-character uppercase code excluding 0, O, 1, I',
  );

export function normalizePairingCode(raw: string): string {
  return raw.trim().replace(/[\s-]+/g, '').toUpperCase();
}

export const EventIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^\S+$/, 'eventId must not contain whitespace');

export const EntityKeySchema = z.string().trim().min(1).max(160);
export const DeviceIdSchema = z.string().trim().min(1).max(128);
export const DeviceLabelSchema = z.string().trim().min(1).max(80);
export const SyncPayloadSchema = z.record(z.unknown()).nullable();

const SyncEventInputBaseSchema = z.object({
  eventId: EventIdSchema,
  entityType: SyncEntityTypeSchema,
  entityKey: EntityKeySchema,
  payload: SyncPayloadSchema,
  clientUpdatedAt: IsoTimestampSchema,
  deleted: z.boolean().optional(),
});

function refineNoSecrets(
  value: { payload: Record<string, unknown> | null },
  ctx: z.RefinementCtx,
): void {
  const issues = findSecretIssuesInPayload(value.payload, 'payload');
  for (const issue of issues) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['payload'],
      message: `${issue.path}: ${issue.reason}`,
    });
  }
}

export const SyncEventInputSchema =
  SyncEventInputBaseSchema.superRefine(refineNoSecrets);

export const StoredSyncEventSchema = SyncEventInputBaseSchema.extend({
  serverSeq: z.number().int().min(1),
  deviceId: DeviceIdSchema,
  receivedAt: IsoTimestampSchema,
  deleted: z.boolean(),
}).superRefine(refineNoSecrets);

export const SyncPushRequestSchema = z.object({
  events: z
    .array(SyncEventInputSchema)
    .min(SYNC_PUSH_MIN_EVENTS)
    .max(SYNC_PUSH_MAX_EVENTS),
});

export const SyncPushAckEventSchema = z.object({
  eventId: EventIdSchema,
  serverSeq: z.number().int().min(1),
  duplicate: z.boolean(),
});

export const SyncPushResponseSchema = z.object({
  acceptedCount: z.number().int().min(0),
  duplicateCount: z.number().int().min(0),
  latestSeq: z.number().int().min(0),
  events: z.array(SyncPushAckEventSchema),
});

export const SyncPullResponseSchema = z.object({
  events: z.array(StoredSyncEventSchema),
  latestSeq: z.number().int().min(0),
  hasMore: z.boolean(),
});

export const HubBootstrapRequestSchema = z.object({
  hubId: z.string().trim().min(1).max(128).optional(),
  deviceId: DeviceIdSchema.optional(),
  label: DeviceLabelSchema.optional(),
});

export const HubBootstrapResponseSchema = z.object({
  hubId: z.string().min(1).max(128),
  deviceId: DeviceIdSchema,
  deviceToken: z.string().min(16),
});

export const PairCreateRequestSchema = z.object({
  label: DeviceLabelSchema.optional(),
  ttlSeconds: z
    .number()
    .int()
    .min(PAIR_TTL_MIN_SECONDS)
    .max(PAIR_TTL_MAX_SECONDS)
    .default(PAIR_TTL_DEFAULT_SECONDS),
});

export const PairCreateResponseSchema = z.object({
  code: PairingCodeSchema,
  expiresAt: IsoTimestampSchema,
});

export const PairClaimRequestSchema = z.object({
  code: z
    .string()
    .transform((raw) => normalizePairingCode(raw))
    .pipe(PairingCodeSchema),
  deviceId: DeviceIdSchema,
  label: DeviceLabelSchema,
});

export const PairClaimResponseSchema = z.object({
  deviceId: DeviceIdSchema,
  role: z.literal('client'),
  deviceToken: z.string().min(16),
  latestSeq: z.number().int().min(0),
});

export const DeviceSummarySchema = z
  .object({
    deviceId: DeviceIdSchema,
    role: DeviceRoleSchema,
    label: DeviceLabelSchema,
    createdAt: IsoTimestampSchema,
    lastSeenAt: IsoTimestampSchema.nullable(),
    revokedAt: IsoTimestampSchema.nullable(),
  })
  .strict();

export const DeviceListResponseSchema = z.object({
  devices: z.array(DeviceSummarySchema),
});

export const DeviceRevokeRequestSchema = z.object({
  deviceId: DeviceIdSchema,
});

export const DeviceRevokeResponseSchema = z.object({
  deviceId: DeviceIdSchema,
  revokedAt: IsoTimestampSchema,
  closedSockets: z.number().int().min(0),
});

export const WsTicketResponseSchema = z.object({
  ticket: z.string().min(16),
  expiresAt: IsoTimestampSchema,
});

export const WsServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('sync_available'),
    latestSeq: z.number().int().min(0),
    originDeviceId: DeviceIdSchema,
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number().finite(),
  }),
]);

export const WsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ping'),
    ts: z.number().finite(),
  }),
]);

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.string().min(1),
  version: z.string().min(1),
});

export const ApiErrorResponseSchema = z.object({
  error: z.string().min(1),
  code: z.string().min(1),
  details: z.unknown().optional(),
});

export type SyncEventInput = z.infer<typeof SyncEventInputSchema>;
export type StoredSyncEvent = z.infer<typeof StoredSyncEventSchema>;
export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;
export type SyncPushAckEvent = z.infer<typeof SyncPushAckEventSchema>;
export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;
export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;
export type HubBootstrapRequest = z.infer<typeof HubBootstrapRequestSchema>;
export type HubBootstrapResponse = z.infer<typeof HubBootstrapResponseSchema>;
export type PairCreateRequest = z.infer<typeof PairCreateRequestSchema>;
export type PairCreateResponse = z.infer<typeof PairCreateResponseSchema>;
export type PairClaimRequest = z.infer<typeof PairClaimRequestSchema>;
export type PairClaimResponse = z.infer<typeof PairClaimResponseSchema>;
export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;
export type DeviceListResponse = z.infer<typeof DeviceListResponseSchema>;
export type DeviceRevokeRequest = z.infer<typeof DeviceRevokeRequestSchema>;
export type DeviceRevokeResponse = z.infer<typeof DeviceRevokeResponseSchema>;
export type WsTicketResponse = z.infer<typeof WsTicketResponseSchema>;
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
