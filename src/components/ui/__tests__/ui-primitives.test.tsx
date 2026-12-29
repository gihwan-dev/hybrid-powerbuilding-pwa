import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnimatedTabs,
  BottomSheet,
  CollapsibleSection,
  NrsScale,
  NumberStepper,
  SegmentedChoice,
  SparklineChart,
  ToggleSwitch,
} from '../index';

afterEach(() => {
  cleanup();
});

describe('v3 UI primitives', () => {
  it('supports direct numeric typing and stepper buttons in NumberStepper', () => {
    const onChange = vi.fn();
    function Harness() {
      const [val, setVal] = useState(75.0);
      return (
        <NumberStepper
          label="체중"
          value={val}
          step={0.5}
          min={40}
          max={150}
          unit="kg"
          allowDecimal={true}
          directInput={true}
          onChange={(next) => {
            setVal(next);
            onChange(next);
          }}
        />
      );
    }

    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: '체중 0.5kg 증가' }));
    expect(onChange).toHaveBeenLastCalledWith(75.5);

    fireEvent.click(screen.getByRole('button', { name: '체중 0.5kg 감소' }));
    expect(onChange).toHaveBeenLastCalledWith(75);

    const input = screen.getByLabelText('체중') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '78.2' } });
    expect(onChange).toHaveBeenLastCalledWith(78.2);
  });

  it('renders 0-10 two-row grid and severity badges in NrsScale', () => {
    function Harness() {
      const [score, setScore] = useState<number | null>(null);
      return <NrsScale label="무릎 통증" value={score} onChange={setScore} />;
    }

    render(<Harness />);
    expect(screen.getByText('0 통증 없음')).toBeInTheDocument();
    expect(screen.getByText('10 극심한 통증')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '무릎 통증 0점' }));
    expect(screen.getByText('NRS 0')).toBeInTheDocument();
    expect(screen.getByText('통증 없음')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '무릎 통증 8점' }));
    expect(screen.getByText('NRS 8')).toBeInTheDocument();
    expect(screen.getByText('부하 중단 권고')).toBeInTheDocument();
  });

  it('supports single and multi-select modes in SegmentedChoice', () => {
    const onSingleChange = vi.fn();
    const onMultiChange = vi.fn();
    const options = [
      { value: 'fresh', label: '가뿐해요' },
      { value: 'normal', label: '보통이에요' },
      { value: 'tired', label: '조금 피곤해요' },
      { value: 'exhausted', label: '많이 지쳤어요' },
    ];

    function Harness() {
      const [single, setSingle] = useState('fresh');
      const [multi, setMulti] = useState<string[]>(['fresh']);
      return (
        <div>
          <SegmentedChoice
            label="오늘 컨디션"
            options={options}
            value={single}
            onChange={(val) => {
              if (typeof val === 'string') {
                setSingle(val);
                onSingleChange(val);
              }
            }}
          />
          <SegmentedChoice
            label="컨디션 태그"
            options={options}
            value={multi}
            multiple={true}
            columns="auto"
            onChange={(val) => {
              if (Array.isArray(val)) {
                setMulti(val);
                onMultiChange(val);
              }
            }}
          />
        </div>
      );
    }

    render(<Harness />);
    const singleGroup = screen.getByRole('group', { name: '오늘 컨디션' });
    fireEvent.click(singleGroup.querySelectorAll('button')[2]!);
    expect(onSingleChange).toHaveBeenCalledWith('tired');

    const multiGroup = screen.getByRole('group', { name: '컨디션 태그' });
    fireEvent.click(multiGroup.querySelectorAll('button')[1]!);
    expect(onMultiChange).toHaveBeenCalledWith(['fresh', 'normal']);
  });

  it('opens and closes vaul-backed BottomSheet via close button and Escape key', () => {
    const onClose = vi.fn();
    render(
      <BottomSheet
        open={true}
        onClose={onClose}
        title="체크인 시트"
        description="오늘 컨디션을 기록해 주세요"
      >
        <p>바텀시트 본문</p>
      </BottomSheet>,
    );

    expect(screen.getByRole('dialog', { name: '체크인 시트' })).toBeInTheDocument();
    expect(screen.getByText('오늘 컨디션을 기록해 주세요')).toBeInTheDocument();
    expect(screen.getByText('바텀시트 본문')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('switches AnimatedTabs and updates panels, ToggleSwitch, and CollapsibleSection', () => {
    function Harness() {
      const [tab, setTab] = useState<'today' | 'history'>('today');
      const [enabled, setEnabled] = useState(false);
      return (
        <div>
          <AnimatedTabs
            value={tab}
            onChange={setTab}
            ariaLabel="보기 전환"
            items={[
              { value: 'today', label: '오늘', badge: 2, content: <p>오늘 패널</p> },
              { value: 'history', label: '기록', content: <p>기록 패널</p> },
            ]}
          />
          <ToggleSwitch
            label="자동 동기화"
            checked={enabled}
            onChange={setEnabled}
          />
          <CollapsibleSection title="세부 항목" defaultOpen={false}>
            <p>접힌 내용</p>
          </CollapsibleSection>
        </div>
      );
    }

    render(<Harness />);
    expect(screen.getByText('오늘 패널')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '기록' }));
    expect(screen.getByText('기록 패널')).toBeInTheDocument();

    const toggle = screen.getByRole('switch', { name: '자동 동기화' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('button', { name: '세부 항목' }));
    expect(screen.getByText('접힌 내용')).toBeInTheDocument();
  });

  it('handles 0 points, 1 point, and multi-point line and bar variants safely in SparklineChart', () => {
    const { rerender } = render(
      <SparklineChart data={[]} ariaLabel="빈 차트" emptyLabel="데이터 없음" />,
    );
    expect(screen.getByText('데이터 없음')).toBeInTheDocument();

    rerender(
      <SparklineChart
        data={[{ label: '오늘', value: 75.2 }]}
        unit="kg"
        ariaLabel="단일 포인트 차트"
      />,
    );
    const singleSvg = screen.getByRole('img', { name: '단일 포인트 차트' });
    expect(singleSvg.innerHTML).not.toContain('NaN');
    expect(screen.getByText('최근 75.2kg')).toBeInTheDocument();

    rerender(
      <SparklineChart
        data={[74.5, 75.0, 75.4]}
        variant="bar"
        unit="kg"
        ariaLabel="막대 차트"
      />,
    );
    const barSvg = screen.getByRole('img', { name: '막대 차트' });
    expect(barSvg.querySelectorAll('rect')).toHaveLength(3);
    expect(barSvg.innerHTML).not.toContain('NaN');
  });
});
