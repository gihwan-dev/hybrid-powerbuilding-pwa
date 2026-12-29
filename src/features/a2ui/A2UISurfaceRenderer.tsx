import {
  A2UI_ACTION_TYPES,
  A2UI_COMPONENT_TYPES,
  A2UI_MAX_DEPTH,
  A2UI_MAX_NODES,
  isForbiddenPrototypeKey,
  type A2UIActionType,
  type A2UIComponentType,
  type A2UINode,
  type A2UISurface,
  type A2UISurfaceId,
  type DynamicFieldValue,
  type DynamicFormField,
  type DynamicFormSchemaDef,
  type DynamicRecord,
} from '@liftlog/sync-protocol';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { EyeOff, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CollapsibleSection,
  NrsScale,
  NumberStepper,
  SegmentedChoice,
  SparklineChart,
  ToggleSwitch,
  triggerHapticLight,
  triggerHapticSuccess,
  type SegmentedChoiceOption,
  type SparklinePoint,
} from '../../components/ui';
import {
  buildInitialDynamicFormValues,
  validateDynamicFormValues,
} from './dynamic-form-validator';

const COMPONENT_SET = new Set<string>(A2UI_COMPONENT_TYPES);
const ACTION_SET = new Set<string>(A2UI_ACTION_TYPES);
const INPUT_COMPONENT_SET = new Set<string>([
  'NumberStepper',
  'NrsScale',
  'SegmentedChoice',
  'ChipMultiSelect',
  'ToggleSwitch',
  'TextAreaField',
]);
const SAFE_HEX_COLOR_REGEX =
  /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function resolveSafeHexColor(raw: string, fallback = '#0064FF'): string {
  return SAFE_HEX_COLOR_REGEX.test(raw) ? raw : fallback;
}

function isSafeFieldKey(key: string): boolean {
  return key.length > 0 && key !== '_form' && !isForbiddenPrototypeKey(key);
}

function readOwn<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;
}

function collectRenderableInputFieldKeys(surface: A2UISurface | null): Set<string> {
  const keys = new Set<string>();
  if (!surface) return keys;

  let visitedCount = 0;

  const walk = (nodes: readonly A2UINode[], depth: number): void => {
    if (depth > A2UI_MAX_DEPTH) return;
    for (const node of nodes) {
      if (visitedCount >= A2UI_MAX_NODES) return;
      if (!node || typeof node.id !== 'string' || !isSafeFieldKey(node.id)) {
        continue;
      }
      const rawType = node.type as string;
      if (!COMPONENT_SET.has(rawType)) {
        continue;
      }
      visitedCount += 1;

      if (INPUT_COMPONENT_SET.has(rawType)) {
        const rawKey = node.props?.fieldKey;
        const resolvedKey =
          typeof rawKey === 'string' && rawKey.length > 0 ? rawKey : node.id;
        if (isSafeFieldKey(resolvedKey)) {
          keys.add(resolvedKey);
        }
      }

      if (node.children && node.children.length > 0) {
        walk(node.children, depth + 1);
      }
    }
  };

  walk(surface.nodes, 1);
  return keys;
}

export interface A2UIIntentEvent {
  action: A2UIActionType;
  payload?: Record<string, unknown>;
  surfaceId: A2UISurfaceId;
  nodeId: string;
}

export interface A2UISurfaceRendererProps {
  surface: A2UISurface | null;
  formSchema?: DynamicFormSchemaDef;
  dateISO?: string;
  initialValues?: Record<string, unknown>;
  hidden?: boolean;
  canRevert?: boolean;
  hideSubmitButtons?: boolean;
  externalErrors?: Record<string, string>;
  onValuesChange?: (values: Record<string, DynamicFieldValue | undefined>) => void;
  onSubmitDynamicRecord?: (record: DynamicRecord) => void;
  onIntentAction?: (event: A2UIIntentEvent) => void;
  onHideSurface?: (surfaceId: A2UISurfaceId) => void;
  onRevertSurface?: (surfaceId: A2UISurfaceId) => void;
  className?: string;
}

function getStringProp(
  props: Record<string, unknown> | undefined,
  key: string,
  fallback = '',
): string {
  const val = props?.[key];
  return typeof val === 'string' ? val : fallback;
}

function getNumberProp(
  props: Record<string, unknown> | undefined,
  key: string,
  fallback?: number,
): number | undefined {
  const val = props?.[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function getBooleanProp(
  props: Record<string, unknown> | undefined,
  key: string,
  fallback = false,
): boolean {
  const val = props?.[key];
  return typeof val === 'boolean' ? val : fallback;
}

function getOptionsProp(
  props: Record<string, unknown> | undefined,
  fallbackField?: DynamicFormField,
): SegmentedChoiceOption[] {
  const raw = props?.options;
  if (Array.isArray(raw)) {
    const parsed: SegmentedChoiceOption[] = [];
    for (const item of raw) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { value?: unknown }).value === 'string' &&
        typeof (item as { label?: unknown }).label === 'string'
      ) {
        const opt = item as {
          value: string;
          label: string;
          description?: unknown;
        };
        parsed.push({
          value: opt.value,
          label: opt.label,
          ...(typeof opt.description === 'string'
            ? { description: opt.description }
            : {}),
        });
      }
    }
    if (parsed.length > 0) return parsed;
  }

  return fallbackField?.options ?? [];
}

function getSparklineDataProp(
  props: Record<string, unknown> | undefined,
): (number | SparklinePoint)[] {
  const raw = props?.data ?? props?.points;
  if (!Array.isArray(raw)) return [];

  const result: (number | SparklinePoint)[] = [];
  for (const item of raw) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      result.push(item);
    } else if (
      item &&
      typeof item === 'object' &&
      typeof (item as { value?: unknown }).value === 'number' &&
      Number.isFinite((item as { value: number }).value)
    ) {
      const point = item as { value: number; label?: unknown };
      result.push({
        value: point.value,
        ...(typeof point.label === 'string' ? { label: point.label } : {}),
      });
    }
  }
  return result;
}

function getBadgeToneClass(tone: string): string {
  switch (tone) {
    case 'brand':
      return 'bg-[#E8F3FF] text-[#0064FF]';
    case 'success':
      return 'bg-[#E8F8F0] text-[#03B26C]';
    case 'warning':
      return 'bg-[#FFF4E5] text-[#D97706]';
    case 'danger':
      return 'bg-[#FEE2E2] text-[#DC2626]';
    default:
      return 'bg-[#F2F4F6] text-[#6B7684]';
  }
}

function getBannerToneClass(tone: string): string {
  switch (tone) {
    case 'success':
      return 'bg-[#E8F8F0] text-[#047857]';
    case 'warning':
      return 'bg-[#FFF4E5] text-[#B45309]';
    case 'danger':
      return 'bg-[#FEE2E2] text-[#B91C1C]';
    default:
      return 'bg-[#E8F3FF] text-[#0064FF]';
  }
}

function getGaugeBarColor(tone: string): string {
  switch (tone) {
    case 'carbs':
      return 'bg-[#3182F6]';
    case 'protein':
      return 'bg-[#0064FF]';
    case 'fat':
      return 'bg-[#FF9F0A]';
    case 'success':
      return 'bg-[#03B26C]';
    case 'warning':
      return 'bg-[#F04452]';
    default:
      return 'bg-[#0064FF]';
  }
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

interface TextAreaFieldInternalProps {
  label: string;
  value: string;
  placeholder?: string;
  rows?: number;
  error?: string;
  onChange: (nextValue: string) => void;
}

function TextAreaFieldInternal({
  label,
  value,
  placeholder,
  rows = 3,
  error,
  onChange,
}: TextAreaFieldInternalProps) {
  const id = useId();
  const errorId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[14px] font-bold text-[#191F28]">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        placeholder={placeholder}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-[14px] border border-transparent bg-[#F2F4F6] px-3.5 py-2.5 text-[14px] text-[#191F28] placeholder:text-[#8B95A1] focus:border-[#0064FF] focus:bg-white focus:outline-none"
      />
      {error ? (
        <p id={errorId} role="alert" className="text-[12px] font-semibold text-[#F04452]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function A2UISurfaceRenderer({
  surface,
  formSchema,
  dateISO,
  initialValues,
  hidden = false,
  canRevert = false,
  hideSubmitButtons = false,
  externalErrors,
  onValuesChange,
  onSubmitDynamicRecord,
  onIntentAction,
  onHideSurface,
  onRevertSurface,
  className = '',
}: A2UISurfaceRendererProps) {
  const shouldReduceMotion = useReducedMotion();

  const fieldMap = useMemo(() => {
    const map = new Map<string, DynamicFormField>();
    if (formSchema) {
      for (const field of formSchema.fields) {
        map.set(field.key, field);
      }
    }
    return map;
  }, [formSchema]);

  const [draftValues, setDraftValues] = useState<
    Record<string, DynamicFieldValue | undefined>
  >(() => buildInitialDynamicFormValues(formSchema, initialValues));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const onValuesChangeRef = useRef(onValuesChange);
  onValuesChangeRef.current = onValuesChange;
  const isDirtyRef = useRef(false);
  const serializedInitialValues = useMemo(
    () => JSON.stringify(initialValues ?? null),
    [initialValues],
  );
  const lastSyncedInitialKeyRef = useRef<string>(serializedInitialValues);
  const initialValuesRef = useRef(initialValues);
  initialValuesRef.current = initialValues;

  useEffect(() => {
    isDirtyRef.current = false;
    lastSyncedInitialKeyRef.current = serializedInitialValues;
    const nextDraft = buildInitialDynamicFormValues(
      formSchema,
      initialValuesRef.current,
    );
    setDraftValues(nextDraft);
    setFieldErrors({});
  }, [
    surface?.surfaceId,
    surface?.revision,
    formSchema?.schemaId,
    formSchema?.version,
    dateISO,
  ]);

  useEffect(() => {
    if (isDirtyRef.current) return;
    if (lastSyncedInitialKeyRef.current === serializedInitialValues) return;
    lastSyncedInitialKeyRef.current = serializedInitialValues;
    setDraftValues(
      buildInitialDynamicFormValues(formSchema, initialValuesRef.current),
    );
    setFieldErrors({});
  }, [serializedInitialValues, formSchema]);

  useEffect(() => {
    onValuesChangeRef.current?.(draftValues);
  }, [draftValues]);

  const effectiveErrors = useMemo(
    () =>
      externalErrors
        ? { ...externalErrors, ...fieldErrors }
        : fieldErrors,
    [externalErrors, fieldErrors],
  );

  const renderedInputFieldKeys = useMemo(
    () => collectRenderableInputFieldKeys(surface),
    [surface],
  );

  const setFieldValue = (fieldKey: string, nextValue: DynamicFieldValue) => {
    if (!isSafeFieldKey(fieldKey)) return;
    isDirtyRef.current = true;
    setDraftValues((prev) => ({
      ...prev,
      [fieldKey]: nextValue,
    }));
    setFieldErrors((prev) => {
      if (!readOwn(prev, fieldKey) && !readOwn(prev, '_form')) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      delete next._form;
      return next;
    });
  };

  const clearFieldValue = (fieldKey: string) => {
    if (!isSafeFieldKey(fieldKey)) return;
    isDirtyRef.current = true;
    setDraftValues((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, fieldKey)) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      return next;
    });
    setFieldErrors((prev) => {
      if (!readOwn(prev, fieldKey) && !readOwn(prev, '_form')) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      delete next._form;
      return next;
    });
  };

  const handleSubmitForm = (node: A2UINode) => {
    if (!formSchema) {
      setFieldErrors({ _form: '연결된 입력 폼 정의를 찾을 수 없어요' });
      return;
    }

    const validation = validateDynamicFormValues(formSchema, draftValues);
    if (!validation.ok) {
      const nextErrors: Record<string, string> = { ...validation.errors };
      const unrenderedMessages: string[] = [];
      for (const [errKey, message] of Object.entries(validation.errors)) {
        if (errKey === '_form') continue;
        if (!renderedInputFieldKeys.has(errKey)) {
          unrenderedMessages.push(message);
        }
      }
      if (unrenderedMessages.length > 0) {
        const existingFormError = readOwn(nextErrors, '_form');
        nextErrors._form = existingFormError
          ? `${existingFormError} ${unrenderedMessages.join(' ')}`
          : unrenderedMessages.join(' ');
      }
      setFieldErrors(nextErrors);
      return;
    }

    const record: DynamicRecord = {
      schemaId: formSchema.schemaId,
      schemaVersion: formSchema.version,
      dateISO: dateISO ?? getTodayIso(),
      recordedAt: new Date().toISOString(),
      values: validation.values,
    };

    isDirtyRef.current = false;
    setFieldErrors({});
    triggerHapticSuccess();
    onSubmitDynamicRecord?.(record);

    const actionProp = getStringProp(node.props, 'action');
    if (actionProp && ACTION_SET.has(actionProp) && surface) {
      onIntentAction?.({
        action: actionProp as A2UIActionType,
        payload: { record },
        surfaceId: surface.surfaceId,
        nodeId: node.id,
      });
    }
  };

  if (!surface || hidden) {
    return <AnimatePresence mode="popLayout" />;
  }

  let renderedCount = 0;

  const renderNode = (node: A2UINode, depth: number): ReactNode => {
    if (depth > A2UI_MAX_DEPTH || renderedCount >= A2UI_MAX_NODES) {
      return null;
    }
    if (!node || typeof node.id !== 'string' || !isSafeFieldKey(node.id)) {
      return null;
    }

    const rawType = node.type as string;
    if (!COMPONENT_SET.has(rawType)) {
      return null;
    }

    renderedCount += 1;
    const nodeType = rawType as A2UIComponentType;
    const props = node.props;
    const renderChildren = () =>
      (node.children ?? []).flatMap((child) => {
        const rendered = renderNode(child, depth + 1);
        if (rendered === null || rendered === undefined) {
          return [];
        }
        return [
          <div key={child.id} className="min-w-0">
            {rendered}
          </div>,
        ];
      });

    switch (nodeType) {
      case 'SectionCard': {
        const title = getStringProp(props, 'title');
        const subtitle = getStringProp(props, 'subtitle');
        const badge = getStringProp(props, 'badge');
        return (
          <div className="rounded-[20px] bg-white p-4 shadow-[0_2px_10px_rgba(25,31,40,0.04)]">
            {title || subtitle || badge ? (
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {title ? (
                    <h3 className="text-[16px] font-bold tracking-tight text-[#191F28]">
                      {title}
                    </h3>
                  ) : null}
                  {subtitle ? (
                    <p className="mt-0.5 text-[12px] text-[#6B7684]">
                      {subtitle}
                    </p>
                  ) : null}
                </div>
                {badge ? (
                  <span className="shrink-0 rounded-full bg-[#E8F3FF] px-2.5 py-0.5 text-[11px] font-bold text-[#0064FF]">
                    {badge}
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="space-y-3">{renderChildren()}</div>
          </div>
        );
      }

      case 'Stack': {
        const gap = getStringProp(props, 'gap', 'md');
        const gapClass =
          gap === 'sm' ? 'space-y-2' : gap === 'lg' ? 'space-y-4' : 'space-y-3';
        return <div className={gapClass}>{renderChildren()}</div>;
      }

      case 'Grid2Col': {
        return <div className="grid grid-cols-2 gap-2.5">{renderChildren()}</div>;
      }

      case 'Collapsible': {
        const title = getStringProp(props, 'title', '자세히 보기');
        const subtitle = getStringProp(props, 'subtitle') || undefined;
        const badge = getStringProp(props, 'badge') || undefined;
        const defaultOpen = getBooleanProp(props, 'defaultOpen', false);
        return (
          <CollapsibleSection
            title={title}
            subtitle={subtitle}
            badge={badge}
            defaultOpen={defaultOpen}
          >
            <div className="space-y-3">{renderChildren()}</div>
          </CollapsibleSection>
        );
      }

      case 'HeroMetric': {
        const label = getStringProp(props, 'label');
        const rawValue = props?.value;
        const valueText =
          typeof rawValue === 'number'
            ? Number.isFinite(rawValue)
              ? String(rawValue)
              : ''
            : typeof rawValue === 'string'
              ? rawValue
              : '';
        const unit = getStringProp(props, 'unit');
        const delta = getStringProp(props, 'delta');
        const caption = getStringProp(props, 'caption');
        return (
          <div className="rounded-[16px] bg-[#F2F4F6] px-4 py-3.5">
            {label ? (
              <p className="text-[12px] font-semibold text-[#6B7684]">{label}</p>
            ) : null}
            <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
              <span className="text-[28px] font-bold leading-none tracking-tight text-[#191F28]">
                {valueText}
              </span>
              {unit ? (
                <span className="text-[14px] font-semibold text-[#6B7684]">
                  {unit}
                </span>
              ) : null}
              {delta ? (
                <span className="ml-auto rounded-full bg-[#E8F3FF] px-2 py-0.5 text-[11px] font-bold text-[#0064FF]">
                  {delta}
                </span>
              ) : null}
            </div>
            {caption ? (
              <p className="mt-1 text-[12px] text-[#6B7684]">{caption}</p>
            ) : null}
          </div>
        );
      }

      case 'MacroGauge': {
        const label = getStringProp(props, 'label', '영양');
        const current = getNumberProp(props, 'current', 0) ?? 0;
        const target = Math.max(1, getNumberProp(props, 'target', 100) ?? 100);
        const unit = getStringProp(props, 'unit', 'g');
        const tone = getStringProp(props, 'tone', 'brand');
        const pct = Math.max(0, Math.min(100, Math.round((current / target) * 100)));
        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] tabular-nums">
              <span className="font-bold text-[#191F28]">{label}</span>
              <span className="font-semibold text-[#6B7684]">
                <strong className="text-[#191F28]">
                  {current}
                  {unit}
                </strong>{' '}
                / {target}
                {unit} ({pct}%)
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={label}
              aria-valuenow={current}
              aria-valuemin={0}
              aria-valuemax={target}
              className="h-2.5 w-full overflow-hidden rounded-full bg-[#F2F4F6]"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${getGaugeBarColor(tone)}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      }

      case 'BadgeChip': {
        const label = getStringProp(props, 'label');
        const tone = getStringProp(props, 'tone', 'brand');
        return (
          <span
            className={`inline-flex items-center rounded-full px-3 py-1 text-[12px] font-bold ${getBadgeToneClass(tone)}`}
          >
            {label}
          </span>
        );
      }

      case 'StatusBanner': {
        const title = getStringProp(props, 'title');
        const description = getStringProp(props, 'description');
        const tone = getStringProp(props, 'tone', 'info');
        return (
          <div
            role="status"
            className={`rounded-[16px] px-4 py-3 ${getBannerToneClass(tone)}`}
          >
            {title ? <p className="text-[14px] font-bold">{title}</p> : null}
            {description ? (
              <p className="mt-0.5 text-[12px] leading-relaxed opacity-90">
                {description}
              </p>
            ) : null}
          </div>
        );
      }

      case 'LineSparkline': {
        const data = getSparklineDataProp(props);
        const variant =
          getStringProp(props, 'variant', 'line') === 'bar' ? 'bar' : 'line';
        const unit = getStringProp(props, 'unit');
        const ariaLabel = getStringProp(props, 'ariaLabel', '추이 차트');
        const color = resolveSafeHexColor(
          getStringProp(props, 'color', '#0064FF'),
          '#0064FF',
        );
        return (
          <SparklineChart
            data={data}
            variant={variant}
            unit={unit}
            ariaLabel={ariaLabel}
            color={color}
          />
        );
      }

      case 'NoteText': {
        const text = getStringProp(props, 'text');
        const tone = getStringProp(props, 'tone', 'secondary');
        const toneClass =
          tone === 'primary'
            ? 'text-[#191F28] font-medium'
            : tone === 'muted'
              ? 'text-[#8B95A1]'
              : 'text-[#6B7684]';
        return (
          <p className={`text-[13px] leading-relaxed ${toneClass}`}>{text}</p>
        );
      }

      case 'NumberStepper': {
        const fieldKey = getStringProp(props, 'fieldKey', node.id);
        if (!isSafeFieldKey(fieldKey)) return null;
        const field = fieldMap.get(fieldKey);
        const label = getStringProp(props, 'label', field?.label ?? fieldKey);
        const unit = getStringProp(props, 'unit', field?.unit ?? '');
        const min = getNumberProp(props, 'min', field?.min ?? 0) ?? 0;
        const max = getNumberProp(props, 'max', field?.max ?? 9999) ?? 9999;
        const rawStep = getNumberProp(props, 'step', field?.step ?? 1) ?? 1;
        const step = rawStep > 0 ? rawStep : 1;
        const allowDecimal = !Number.isInteger(step);
        const currentVal = readOwn(draftValues, fieldKey);
        const numericValue =
          typeof currentVal === 'number' && Number.isFinite(currentVal)
            ? currentVal
            : null;

        return (
          <NumberStepper
            label={label}
            value={numericValue}
            min={min}
            max={max}
            step={step}
            unit={unit}
            allowDecimal={allowDecimal}
            directInput={true}
            placeholder={field?.placeholder}
            error={readOwn(effectiveErrors, fieldKey)}
            onChange={(nextVal) => setFieldValue(fieldKey, nextVal)}
            onClear={() => clearFieldValue(fieldKey)}
          />
        );
      }

      case 'NrsScale': {
        const fieldKey = getStringProp(props, 'fieldKey', node.id);
        if (!isSafeFieldKey(fieldKey)) return null;
        const field = fieldMap.get(fieldKey);
        const label = getStringProp(props, 'label', field?.label ?? fieldKey);
        const currentVal = readOwn(draftValues, fieldKey);
        const score =
          typeof currentVal === 'number' && Number.isFinite(currentVal)
            ? currentVal
            : null;
        return (
          <NrsScale
            label={label}
            value={score}
            error={readOwn(effectiveErrors, fieldKey)}
            onChange={(nextScore) => setFieldValue(fieldKey, nextScore)}
          />
        );
      }

      case 'SegmentedChoice': {
        const fieldKey = getStringProp(props, 'fieldKey', node.id);
        if (!isSafeFieldKey(fieldKey)) return null;
        const field = fieldMap.get(fieldKey);
        const label = getStringProp(props, 'label', field?.label ?? fieldKey);
        const options = getOptionsProp(props, field);
        const currentVal = readOwn(draftValues, fieldKey);
        const columns = getStringProp(props, 'columns') === 'auto' ? 'auto' : 2;
        return (
          <SegmentedChoice
            label={label}
            options={options}
            value={typeof currentVal === 'string' ? currentVal : ''}
            columns={columns}
            error={readOwn(effectiveErrors, fieldKey)}
            onChange={(nextVal) => {
              if (typeof nextVal === 'string') {
                setFieldValue(fieldKey, nextVal);
              }
            }}
          />
        );
      }

      case 'ChipMultiSelect': {
        const fieldKey = getStringProp(props, 'fieldKey', node.id);
        if (!isSafeFieldKey(fieldKey)) return null;
        const field = fieldMap.get(fieldKey);
        const label = getStringProp(props, 'label', field?.label ?? fieldKey);
        const options = getOptionsProp(props, field);
        const currentVal = readOwn(draftValues, fieldKey);
        return (
          <SegmentedChoice
            label={label}
            options={options}
            value={Array.isArray(currentVal) ? currentVal : []}
            multiple={true}
            columns="auto"
            error={readOwn(effectiveErrors, fieldKey)}
            onChange={(nextVal) => {
              if (Array.isArray(nextVal)) {
                setFieldValue(fieldKey, nextVal);
              }
            }}
          />
        );
      }

      case 'ToggleSwitch': {
        const fieldKey = getStringProp(props, 'fieldKey', node.id);
        if (!isSafeFieldKey(fieldKey)) return null;
        const field = fieldMap.get(fieldKey);
        const label = getStringProp(props, 'label', field?.label ?? fieldKey);
        const description = getStringProp(props, 'description') || undefined;
        const currentVal = readOwn(draftValues, fieldKey);
        return (
          <ToggleSwitch
            label={label}
            description={description}
            checked={typeof currentVal === 'boolean' ? currentVal : false}
            error={readOwn(effectiveErrors, fieldKey)}
            onChange={(nextVal) => setFieldValue(fieldKey, nextVal)}
          />
        );
      }

      case 'TextAreaField': {
        const fieldKey = getStringProp(props, 'fieldKey', node.id);
        if (!isSafeFieldKey(fieldKey)) return null;
        const field = fieldMap.get(fieldKey);
        const label = getStringProp(props, 'label', field?.label ?? fieldKey);
        const placeholder =
          getStringProp(props, 'placeholder', field?.placeholder ?? '') ||
          undefined;
        const rawRows = getNumberProp(props, 'rows', 3) ?? 3;
        const rows = Math.max(1, Math.min(12, Math.round(rawRows)));
        const currentVal = readOwn(draftValues, fieldKey);
        return (
          <TextAreaFieldInternal
            label={label}
            value={typeof currentVal === 'string' ? currentVal : ''}
            placeholder={placeholder}
            rows={rows}
            error={readOwn(effectiveErrors, fieldKey)}
            onChange={(nextVal) => setFieldValue(fieldKey, nextVal)}
          />
        );
      }

      case 'SubmitFormButton': {
        if (hideSubmitButtons) return null;
        const label = getStringProp(props, 'label', '저장하기');
        return (
          <button
            type="button"
            onClick={() => handleSubmitForm(node)}
            className="flex min-h-12 w-full cursor-pointer items-center justify-center rounded-[16px] bg-[#0064FF] px-4 py-3 text-[15px] font-bold text-white transition-transform duration-150 hover:bg-[#1B64DA] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
          >
            {label}
          </button>
        );
      }

      case 'IntentActionButton': {
        const label = getStringProp(props, 'label', '실행하기');
        const action = getStringProp(props, 'action');
        if (!ACTION_SET.has(action)) {
          return null;
        }
        const tone = getStringProp(props, 'tone', 'secondary');
        const payload =
          props?.payload &&
          typeof props.payload === 'object' &&
          !Array.isArray(props.payload)
            ? (props.payload as Record<string, unknown>)
            : undefined;
        const buttonClass =
          tone === 'primary'
            ? 'bg-[#0064FF] text-white hover:bg-[#1B64DA]'
            : 'bg-[#E8F3FF] text-[#0064FF] hover:bg-[#D5E8FF]';

        return (
          <button
            type="button"
            onClick={() => {
              triggerHapticLight();
              onIntentAction?.({
                action: action as A2UIActionType,
                payload,
                surfaceId: surface.surfaceId,
                nodeId: node.id,
              });
            }}
            className={`flex min-h-11 w-full cursor-pointer items-center justify-center rounded-[14px] px-4 py-2.5 text-[14px] font-bold transition-transform duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF] ${buttonClass}`}
          >
            {label}
          </button>
        );
      }
    }
  };

  return (
    <AnimatePresence mode="popLayout">
      <motion.section
        key={`${surface.surfaceId}-${surface.revision}`}
        layout={!shouldReduceMotion}
        initial={shouldReduceMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
        transition={
          shouldReduceMotion
            ? { duration: 0.01 }
            : { type: 'spring', stiffness: 360, damping: 32 }
        }
        aria-label={surface.title ?? surface.surfaceId}
        className={`space-y-3 ${className}`}
      >
        {surface.createdBy === 'ai' ? (
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="inline-flex items-center gap-1 rounded-full bg-[#E8F3FF] px-2.5 py-1 text-[11px] font-bold text-[#0064FF]">
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>AI가 구성함</span>
            </span>

            <div className="flex items-center gap-1.5">
              {canRevert && onRevertSurface ? (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticLight();
                    onRevertSurface(surface.surfaceId);
                  }}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-full bg-[#F2F4F6] px-3 py-2 text-[12px] font-semibold text-[#6B7684] hover:bg-[#E5E8EB] hover:text-[#191F28] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>되돌리기</span>
                </button>
              ) : null}

              {onHideSurface ? (
                <button
                  type="button"
                  onClick={() => {
                    triggerHapticLight();
                    onHideSurface(surface.surfaceId);
                  }}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-full bg-[#F2F4F6] px-3 py-2 text-[12px] font-semibold text-[#6B7684] hover:bg-[#E5E8EB] hover:text-[#191F28] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0064FF]"
                >
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>숨기기</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {readOwn(effectiveErrors, '_form') ? (
          <p
            role="alert"
            className="rounded-[12px] bg-[#FEE2E2] px-3.5 py-2 text-[13px] font-semibold text-[#B91C1C]"
          >
            {readOwn(effectiveErrors, '_form')}
          </p>
        ) : null}

        <div className="space-y-3">
          {surface.nodes.flatMap((node) => {
            const rendered = renderNode(node, 1);
            if (rendered === null || rendered === undefined) {
              return [];
            }
            return [<div key={node.id}>{rendered}</div>];
          })}
        </div>
      </motion.section>
    </AnimatePresence>
  );
}
