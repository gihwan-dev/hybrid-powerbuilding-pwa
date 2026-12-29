import {
  TIME_HHMM_REGEX,
  findPrototypePollutionPaths,
  findSecretIssuesInPayload,
  isForbiddenPrototypeKey,
  type DynamicFieldValue,
  type DynamicFormField,
  type DynamicFormSchemaDef,
  type DynamicRecord,
  type JointPainArea,
  type JointPainEntry,
} from '@liftlog/sync-protocol';

export interface DynamicFormValidationResult {
  ok: boolean;
  values: Record<string, DynamicFieldValue>;
  errors: Record<string, string>;
}

export interface ExtractedDynamicJointPain {
  area: JointPainArea | null;
  bodyRegion: string;
  score: number;
  dateISO: string;
  recordedAt: string;
  schemaId: string;
  fieldKey: string;
  label: string;
  note?: string;
}

const REGION_TO_JOINT_AREA: ReadonlyArray<{
  area: JointPainArea;
  patterns: readonly RegExp[];
}> = [
  { area: 'knee', patterns: [/\bknees?\b/i, /무릎/] },
  { area: 'lower_back', patterns: [/lower[_ -]?backs?/i, /\blumbar\b/i, /허리/, /요추/] },
  { area: 'shoulder', patterns: [/\bshoulders?\b/i, /어깨/, /견관절/] },
  { area: 'elbow', patterns: [/\belbows?\b/i, /팔꿈치/, /주관절/] },
  { area: 'hip', patterns: [/\bhips?\b/i, /고관절/, /엉덩이/] },
  { area: 'wrist', patterns: [/\bwrists?\b/i, /손목/] },
  { area: 'ankle', patterns: [/\bankles?\b/i, /발목/] },
];

const GENERAL_BACK_PATTERN = /\bback\b/i;
const EXCLUDED_BACK_PATTERN = /(?:upper|mid)\s+back/i;

export function resolveJointPainArea(
  bodyRegion?: string,
  fieldKey?: string,
  label?: string,
): JointPainArea | null {
  const candidates = [bodyRegion, fieldKey, label]
    .filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    )
    .map((candidate) =>
      candidate
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' '),
    );

  for (const normalized of candidates) {
    for (const rule of REGION_TO_JOINT_AREA) {
      if (rule.patterns.some((pattern) => pattern.test(normalized))) {
        return rule.area;
      }
    }
  }

  for (const normalized of candidates) {
    if (
      GENERAL_BACK_PATTERN.test(normalized) &&
      !EXCLUDED_BACK_PATTERN.test(normalized)
    ) {
      return 'lower_back';
    }
  }

  return null;
}

function isEmptyValue(field: DynamicFormField, raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (field.type === 'text' || field.type === 'time' || field.type === 'enum') {
    return typeof raw === 'string' && raw.trim().length === 0;
  }
  if (field.type === 'multi_enum') {
    return Array.isArray(raw) && raw.length === 0;
  }
  if (field.type === 'number' || field.type === 'nrs_0_10') {
    return raw === '';
  }
  return false;
}

export function buildInitialDynamicFormValues(
  schema: DynamicFormSchemaDef | undefined,
  initialValues?: Record<string, unknown>,
): Record<string, DynamicFieldValue | undefined> {
  const draft: Record<string, DynamicFieldValue | undefined> = {};
  if (!schema) return draft;

  for (const field of schema.fields) {
    if (isForbiddenPrototypeKey(field.key)) continue;

    if (
      initialValues &&
      Object.prototype.hasOwnProperty.call(initialValues, field.key)
    ) {
      const provided = initialValues[field.key];
      if (provided !== undefined && provided !== null) {
        draft[field.key] = provided as DynamicFieldValue;
        continue;
      }
    }

    if (field.defaultValue !== undefined) {
      draft[field.key] = Array.isArray(field.defaultValue)
        ? [...field.defaultValue]
        : field.defaultValue;
    } else if (field.type === 'boolean') {
      draft[field.key] = false;
    } else if (field.type === 'multi_enum') {
      draft[field.key] = [];
    }
  }

  return draft;
}

export function validateDynamicFormValues(
  schema: DynamicFormSchemaDef,
  rawValues: Record<string, unknown>,
): DynamicFormValidationResult {
  const cleanValues: Record<string, DynamicFieldValue> = {};
  const errors: Record<string, string> = {};

  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) {
    return {
      ok: false,
      values: cleanValues,
      errors: { _form: '입력값 형식이 올바르지 않아요' },
    };
  }

  const protoPaths = findPrototypePollutionPaths(rawValues, 'values');
  if (protoPaths.length > 0) {
    return {
      ok: false,
      values: cleanValues,
      errors: { _form: '허용되지 않는 키가 포함되어 있어요' },
    };
  }

  for (const field of schema.fields) {
    if (isForbiddenPrototypeKey(field.key)) {
      continue;
    }

    const hasOwn = Object.prototype.hasOwnProperty.call(rawValues, field.key);
    const raw = hasOwn ? rawValues[field.key] : undefined;

    if (isEmptyValue(field, raw)) {
      if (field.required) {
        errors[field.key] = `${field.label} 항목을 입력해 주세요`;
      }
      continue;
    }

    switch (field.type) {
      case 'number': {
        const parsed =
          typeof raw === 'number'
            ? raw
            : typeof raw === 'string' && raw.trim() !== ''
              ? Number(raw.trim())
              : NaN;
        if (!Number.isFinite(parsed)) {
          errors[field.key] = `${field.label} 항목은 숫자로 입력해 주세요`;
          break;
        }
        if (field.min !== undefined && parsed < field.min) {
          errors[field.key] = `${field.label} 항목은 ${field.min} 이상이어야 해요`;
          break;
        }
        if (field.max !== undefined && parsed > field.max) {
          errors[field.key] = `${field.label} 항목은 ${field.max} 이하여야 해요`;
          break;
        }
        cleanValues[field.key] = parsed;
        break;
      }

      case 'nrs_0_10': {
        const parsed =
          typeof raw === 'number'
            ? raw
            : typeof raw === 'string' && raw.trim() !== ''
              ? Number(raw.trim())
              : NaN;
        if (
          !Number.isFinite(parsed) ||
          !Number.isInteger(parsed) ||
          parsed < 0 ||
          parsed > 10
        ) {
          errors[field.key] = `${field.label} 점수는 0에서 10 사이 정수로 선택해 주세요`;
          break;
        }
        cleanValues[field.key] = parsed;
        break;
      }

      case 'enum': {
        if (typeof raw !== 'string') {
          errors[field.key] = `${field.label} 항목에서 옵션을 선택해 주세요`;
          break;
        }
        const allowed = new Set((field.options ?? []).map((opt) => opt.value));
        if (!allowed.has(raw)) {
          errors[field.key] = `${field.label} 항목에 허용되지 않는 선택지예요`;
          break;
        }
        cleanValues[field.key] = raw;
        break;
      }

      case 'multi_enum': {
        if (!Array.isArray(raw)) {
          errors[field.key] = `${field.label} 항목은 하나 이상 선택해 주세요`;
          break;
        }
        const allowed = new Set((field.options ?? []).map((opt) => opt.value));
        const normalized: string[] = [];
        let invalidOption = false;
        for (const item of raw) {
          if (typeof item !== 'string' || !allowed.has(item)) {
            invalidOption = true;
            break;
          }
          if (!normalized.includes(item)) {
            normalized.push(item);
          }
        }
        if (invalidOption) {
          errors[field.key] = `${field.label} 항목에 허용되지 않는 선택지가 있어요`;
          break;
        }
        if (field.required && normalized.length === 0) {
          errors[field.key] = `${field.label} 항목을 하나 이상 선택해 주세요`;
          break;
        }
        cleanValues[field.key] = normalized;
        break;
      }

      case 'boolean': {
        if (typeof raw !== 'boolean') {
          errors[field.key] = `${field.label} 항목은 켜기 또는 끄기로 선택해 주세요`;
          break;
        }
        cleanValues[field.key] = raw;
        break;
      }

      case 'text': {
        if (typeof raw !== 'string') {
          errors[field.key] = `${field.label} 항목은 문자로 입력해 주세요`;
          break;
        }
        const trimmed = raw.trim();
        if (trimmed.length > 500) {
          errors[field.key] = `${field.label} 항목은 500자 이내로 입력해 주세요`;
          break;
        }
        const secretIssues = findSecretIssuesInPayload(
          { text: trimmed },
          field.key,
        );
        if (secretIssues.length > 0) {
          errors[field.key] = '민감한 토큰이나 비밀번호 형식은 저장할 수 없어요';
          break;
        }
        cleanValues[field.key] = trimmed;
        break;
      }

      case 'time': {
        if (typeof raw !== 'string' || !TIME_HHMM_REGEX.test(raw.trim())) {
          errors[field.key] = `${field.label} 항목은 HH:MM 형식으로 입력해 주세요`;
          break;
        }
        cleanValues[field.key] = raw.trim();
        break;
      }
    }
  }

  return {
    ok: Object.keys(errors).length === 0,
    values: cleanValues,
    errors,
  };
}

export function extractDynamicJointPainRecords(
  schemas:
    | readonly DynamicFormSchemaDef[]
    | Record<string, DynamicFormSchemaDef>,
  records: readonly DynamicRecord[],
  options?: {
    dateISO?: string;
    minScore?: number;
  },
): ExtractedDynamicJointPain[] {
  const schemaMap = new Map<string, DynamicFormSchemaDef>();
  const schemaList = Array.isArray(schemas)
    ? schemas
    : Object.values(schemas);

  for (const schema of schemaList) {
    const existing = schemaMap.get(schema.schemaId);
    if (!existing || schema.version >= existing.version) {
      schemaMap.set(schema.schemaId, schema);
    }
  }

  const minScore = options?.minScore ?? 0;
  const extracted: ExtractedDynamicJointPain[] = [];

  for (const record of records) {
    if (options?.dateISO && record.dateISO !== options.dateISO) {
      continue;
    }

    const schema = schemaMap.get(record.schemaId);
    if (!schema) continue;

    for (const field of schema.fields) {
      if (field.safetyTag !== 'joint_pain') continue;
      if (!Object.prototype.hasOwnProperty.call(record.values, field.key)) {
        continue;
      }

      const rawVal = record.values[field.key];
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
        continue;
      }

      const clampedScore = Math.max(0, Math.min(10, Math.round(rawVal)));
      if (clampedScore < minScore) {
        continue;
      }

      const area = resolveJointPainArea(
        field.bodyRegion,
        field.key,
        field.label,
      );
      const bodyRegion = field.bodyRegion?.trim() || area || field.label;

      extracted.push({
        area,
        bodyRegion,
        score: clampedScore,
        dateISO: record.dateISO,
        recordedAt: record.recordedAt,
        schemaId: record.schemaId,
        fieldKey: field.key,
        label: field.label,
        ...(record.note ? { note: record.note } : {}),
      });
    }
  }

  return extracted.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

export function toStandardJointPainEntries(
  extracted: readonly ExtractedDynamicJointPain[],
): JointPainEntry[] {
  const byArea = new Map<JointPainArea, JointPainEntry>();
  for (const item of extracted) {
    if (!item.area) continue;
    const existing = byArea.get(item.area);
    if (!existing || item.score > existing.score) {
      const safeNote = (item.note ?? item.label).trim().slice(0, 200);
      byArea.set(item.area, {
        area: item.area,
        score: item.score,
        ...(safeNote ? { note: safeNote } : {}),
      });
    }
  }
  return Array.from(byArea.values());
}
