import '@testing-library/jest-dom/vitest';
import {
  A2UI_COMPONENT_TYPES,
  type A2UISurface,
  type DynamicFormSchemaDef,
  type DynamicRecord,
} from '@liftlog/sync-protocol';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  A2UISurfaceRenderer,
  extractDynamicJointPainRecords,
  toStandardJointPainEntries,
  validateDynamicFormValues,
} from '../index';

const NOW_ISO = '2026-12-28T09:00:00.000Z';

afterEach(() => {
  cleanup();
});

describe('A2UISurfaceRenderer & dynamic form engine', () => {
  it('renders all 18 whitelisted A2UI catalog components cleanly', () => {
    const schema: DynamicFormSchemaDef = {
      schemaId: 'full_catalog_check',
      version: 1,
      title: '전체 카탈로그 점검',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      fields: [
        {
          key: 'bodyWeight',
          label: '오늘 체중',
          type: 'number',
          unit: 'kg',
          min: 30,
          max: 200,
          step: 0.5,
          defaultValue: 75.5,
        },
        {
          key: 'shoulderPain',
          label: '어깨 통증 NRS',
          type: 'nrs_0_10',
          required: true,
          safetyTag: 'joint_pain',
          bodyRegion: 'shoulder',
        },
        {
          key: 'fatigueMood',
          label: '컨디션 상태',
          type: 'enum',
          options: [
            { value: 'fresh', label: '가뿐해요' },
            { value: 'tired', label: '조금 피곤해요' },
          ],
        },
        {
          key: 'symptoms',
          label: '특이 사항',
          type: 'multi_enum',
          options: [
            { value: 'stiff', label: '뻣뻣함' },
            { value: 'sore', label: '근육통' },
          ],
        },
        {
          key: 'fasted',
          label: '공복 측정',
          type: 'boolean',
          defaultValue: true,
        },
        {
          key: 'memo',
          label: '상세 메모',
          type: 'text',
          placeholder: '특이사항을 적어 주세요',
        },
      ],
    };

    const surface: A2UISurface = {
      surfaceId: 'checkin_form',
      revision: 1,
      title: '체크인 카드',
      createdBy: 'ai',
      updatedAt: NOW_ISO,
      schemaId: schema.schemaId,
      nodes: [
        {
          id: 'card_1',
          type: 'SectionCard',
          props: { title: '오늘 상태 요약', subtitle: 'AI 맞춤형 카드', badge: 'v3' },
          children: [
            {
              id: 'stack_1',
              type: 'Stack',
              props: { gap: 'md' },
              children: [
                {
                  id: 'grid_1',
                  type: 'Grid2Col',
                  children: [
                    {
                      id: 'hero_1',
                      type: 'HeroMetric',
                      props: { label: '주간 평균 체중', value: '75.4', unit: 'kg', delta: '-0.3kg' },
                    },
                    {
                      id: 'badge_1',
                      type: 'BadgeChip',
                      props: { label: '어깨 주의', tone: 'warning' },
                    },
                  ],
                },
                {
                  id: 'gauge_1',
                  type: 'MacroGauge',
                  props: { label: '단백질', current: 140, target: 180, unit: 'g', tone: 'protein' },
                },
                {
                  id: 'banner_1',
                  type: 'StatusBanner',
                  props: { title: '가벼운 워밍업 권장', description: '어깨 가동성 루틴을 먼저 진행하세요', tone: 'info' },
                },
                {
                  id: 'spark_1',
                  type: 'LineSparkline',
                  props: { data: [76.0, 75.8, 75.5], unit: 'kg', ariaLabel: '체중 변화' },
                },
                {
                  id: 'note_1',
                  type: 'NoteText',
                  props: { text: '통증이 6 이상이면 오버헤드 프레스를 대체해요' },
                },
              ],
            },
          ],
        },
        {
          id: 'collapse_1',
          type: 'Collapsible',
          props: { title: '상세 체크인 입력', defaultOpen: true },
          children: [
            { id: 'in_weight', type: 'NumberStepper', props: { fieldKey: 'bodyWeight' } },
            { id: 'in_nrs', type: 'NrsScale', props: { fieldKey: 'shoulderPain' } },
            { id: 'in_mood', type: 'SegmentedChoice', props: { fieldKey: 'fatigueMood' } },
            { id: 'in_multi', type: 'ChipMultiSelect', props: { fieldKey: 'symptoms' } },
            { id: 'in_bool', type: 'ToggleSwitch', props: { fieldKey: 'fasted' } },
            { id: 'in_text', type: 'TextAreaField', props: { fieldKey: 'memo' } },
            { id: 'btn_submit', type: 'SubmitFormButton', props: { label: '체크인 저장하기' } },
            {
              id: 'btn_intent',
              type: 'IntentActionButton',
              props: { label: '코치에게 질문하기', action: 'send_chat_intent', payload: { topic: 'shoulder' } },
            },
          ],
        },
      ],
    };

    const usedTypes = new Set<string>();
    const collectTypes = (nodes: A2UISurface['nodes']) => {
      for (const node of nodes) {
        usedTypes.add(node.type);
        if (node.children) collectTypes(node.children);
      }
    };
    collectTypes(surface.nodes);
    expect(usedTypes.size).toBe(A2UI_COMPONENT_TYPES.length);

    const onIntentAction = vi.fn();
    render(
      <A2UISurfaceRenderer
        surface={surface}
        formSchema={schema}
        dateISO="2026-12-28"
        onIntentAction={onIntentAction}
      />,
    );

    expect(screen.getByText('오늘 상태 요약')).toBeInTheDocument();
    expect(screen.getByText('75.4')).toBeInTheDocument();
    expect(screen.getByText('어깨 주의')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '단백질' })).toBeInTheDocument();
    expect(screen.getByText('가벼운 워밍업 권장')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '체중 변화' })).toBeInTheDocument();
    expect(screen.getByText('통증이 6 이상이면 오버헤드 프레스를 대체해요')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '체크인 저장하기' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '코치에게 질문하기' }));
    expect(onIntentAction).toHaveBeenCalledWith({
      action: 'send_chat_intent',
      payload: { topic: 'shoulder' },
      surfaceId: 'checkin_form',
      nodeId: 'btn_intent',
    });
  });

  it('validates and saves an AI-added shoulder pain dynamic form and extracts joint pain records for safety gates', () => {
    const shoulderSchema: DynamicFormSchemaDef = {
      schemaId: 'shoulder_pain_tracker',
      version: 2,
      title: '어깨 통증 추적',
      targetSurfaceId: 'checkin_form',
      createdBy: 'ai',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      fields: [
        {
          key: 'shoulderPainNrs',
          label: '어깨 통증 NRS',
          type: 'nrs_0_10',
          required: true,
          safetyTag: 'joint_pain',
          bodyRegion: 'shoulder',
        },
        {
          key: 'painNote',
          label: '통증 메모',
          type: 'text',
        },
      ],
    };

    const surface: A2UISurface = {
      surfaceId: 'checkin_form',
      revision: 2,
      title: '어깨 상태 체크',
      createdBy: 'ai',
      updatedAt: NOW_ISO,
      schemaId: shoulderSchema.schemaId,
      nodes: [
        {
          id: 'card',
          type: 'SectionCard',
          props: { title: '어깨 상태 입력' },
          children: [
            { id: 'nrs', type: 'NrsScale', props: { fieldKey: 'shoulderPainNrs' } },
            { id: 'note', type: 'TextAreaField', props: { fieldKey: 'painNote' } },
            { id: 'submit', type: 'SubmitFormButton', props: { label: '어깨 체크 저장' } },
          ],
        },
      ],
    };

    const onSubmit = vi.fn();
    render(
      <A2UISurfaceRenderer
        surface={surface}
        formSchema={shoulderSchema}
        dateISO="2026-12-28"
        onSubmitDynamicRecord={onSubmit}
      />,
    );

    // Submitting without required NRS score shows inline Korean validation message
    fireEvent.click(screen.getByRole('button', { name: '어깨 체크 저장' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('어깨 통증 NRS 항목을 입력해 주세요');

    // Select NRS 7 and enter note, then submit
    fireEvent.click(screen.getByRole('button', { name: '어깨 통증 NRS 7점' }));
    fireEvent.change(screen.getByLabelText('통증 메모'), {
      target: { value: '인클라인 프레스 동작에서 찌릿함' },
    });
    fireEvent.click(screen.getByRole('button', { name: '어깨 체크 저장' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const savedRecord = onSubmit.mock.calls[0]?.[0] as DynamicRecord;
    expect(savedRecord.schemaId).toBe('shoulder_pain_tracker');
    expect(savedRecord.schemaVersion).toBe(2);
    expect(savedRecord.values).toEqual({
      shoulderPainNrs: 7,
      painNote: '인클라인 프레스 동작에서 찌릿함',
    });

    // Verify extractDynamicJointPainRecords feeds safety gates cleanly
    const extracted = extractDynamicJointPainRecords(
      [shoulderSchema],
      [savedRecord],
      { dateISO: '2026-12-28' },
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0]).toMatchObject({
      area: 'shoulder',
      bodyRegion: 'shoulder',
      score: 7,
      fieldKey: 'shoulderPainNrs',
      label: '어깨 통증 NRS',
    });

    const standardEntries = toStandardJointPainEntries(extracted);
    expect(standardEntries).toEqual([
      {
        area: 'shoulder',
        score: 7,
        note: '어깨 통증 NRS',
      },
    ]);
  });

  it('strips unknown keys, rejects prototype pollution, and enforces field ranges in validateDynamicFormValues', () => {
    const schema: DynamicFormSchemaDef = {
      schemaId: 'sleep_and_pain',
      version: 1,
      title: '수면 및 통증',
      targetSurfaceId: 'checkin_form',
      createdBy: 'system',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      fields: [
        { key: 'sleepHours', label: '수면 시간', type: 'number', min: 0, max: 16, required: true },
        { key: 'bedTime', label: '취침 시각', type: 'time' },
      ],
    };

    const validResult = validateDynamicFormValues(schema, {
      sleepHours: 7.5,
      bedTime: '23:30',
      unexpectedKey: 'drop-me',
    });
    expect(validResult.ok).toBe(true);
    expect(validResult.values).toEqual({ sleepHours: 7.5, bedTime: '23:30' });
    expect('unexpectedKey' in validResult.values).toBe(false);

    const outOfRange = validateDynamicFormValues(schema, {
      sleepHours: 25,
      bedTime: '25:99',
    });
    expect(outOfRange.ok).toBe(false);
    expect(outOfRange.errors.sleepHours).toContain('16 이하');
    expect(outOfRange.errors.bedTime).toContain('HH:MM');

    const polluted = JSON.parse('{"__proto__": {"admin": true}, "sleepHours": 7}') as Record<string, unknown>;
    const protoResult = validateDynamicFormValues(schema, polluted);
    expect(protoResult.ok).toBe(false);
    expect(protoResult.errors._form).toContain('허용되지 않는 키');
  });

  it('shows AI attribution badge with hide and revert actions and safely ignores unknown component types', () => {
    const onHide = vi.fn();
    const onRevert = vi.fn();

    const unsafeRuntimeSurface = {
      surfaceId: 'today_top',
      revision: 3,
      title: '오늘 브리핑',
      createdBy: 'ai',
      updatedAt: NOW_ISO,
      nodes: [
        {
          id: 'unknown_widget',
          type: 'DangerousRawHtml',
          props: { html: '<script>alert(1)</script>' },
        },
        {
          id: 'safe_note',
          type: 'NoteText',
          props: { text: '안전한 노드만 정상 렌더링됩니다' },
        },
      ],
    } as unknown as A2UISurface;

    render(
      <A2UISurfaceRenderer
        surface={unsafeRuntimeSurface}
        canRevert={true}
        onHideSurface={onHide}
        onRevertSurface={onRevert}
      />,
    );

    expect(screen.getByText('AI가 구성함')).toBeInTheDocument();
    expect(screen.getByText('안전한 노드만 정상 렌더링됩니다')).toBeInTheDocument();
    expect(document.querySelector('script')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    expect(onRevert).toHaveBeenCalledWith('today_top');

    fireEvent.click(screen.getByRole('button', { name: '숨기기' }));
    expect(onHide).toHaveBeenCalledWith('today_top');
  });
});
