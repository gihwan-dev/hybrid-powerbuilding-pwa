import { z } from 'zod';

export const CLIENT_WRITABLE_ENTITY_TYPES = [
  'workout_session',
  'f45_session',
  'pt_session',
  'recovery_check',
  'diet_log',
  'body_checkin',
  'coach_request',
  'profile_snapshot',
  'active_cycle',
  'chat_message',
  'daily_workout_plan',
  'daily_meal_timeline',
  'diet_profile',
  'a2ui_surface',
  'dynamic_form_schema',
  'dynamic_record',
  'coach_memory',
  'chat_session_summary',
] as const;

export const HUB_ONLY_ENTITY_TYPES = [
  'ai_plan',
  'ai_coach',
] as const;

export const SYNC_ENTITY_TYPES = [
  ...CLIENT_WRITABLE_ENTITY_TYPES,
  ...HUB_ONLY_ENTITY_TYPES,
] as const;

export type ClientWritableEntityType =
  (typeof CLIENT_WRITABLE_ENTITY_TYPES)[number];
export type HubOnlyEntityType = (typeof HUB_ONLY_ENTITY_TYPES)[number];
export type SyncEntityType = (typeof SYNC_ENTITY_TYPES)[number];

export const ClientWritableEntityTypeSchema = z.enum(
  CLIENT_WRITABLE_ENTITY_TYPES,
);
export const HubOnlyEntityTypeSchema = z.enum(HUB_ONLY_ENTITY_TYPES);
export const SyncEntityTypeSchema = z.enum(SYNC_ENTITY_TYPES);

export const DEVICE_ROLES = ['hub', 'client'] as const;
export type DeviceRole = (typeof DEVICE_ROLES)[number];
export const DeviceRoleSchema = z.enum(DEVICE_ROLES);

const CLIENT_WRITABLE_SET = new Set<string>(CLIENT_WRITABLE_ENTITY_TYPES);
const ALL_ENTITY_SET = new Set<string>(SYNC_ENTITY_TYPES);

/**
 * Ownership policy for sync writes:
 * - 'hub' can write every valid sync entity type (including ai_plan and ai_coach).
 * - 'client' can only write user-authored entities and is blocked from ai_plan/ai_coach.
 */
export function canRoleWriteEntity(
  role: DeviceRole,
  entityType: SyncEntityType,
): boolean {
  if (!ALL_ENTITY_SET.has(entityType)) {
    return false;
  }
  if (role === 'hub') {
    return true;
  }
  if (role === 'client') {
    return CLIENT_WRITABLE_SET.has(entityType);
  }
  return false;
}
