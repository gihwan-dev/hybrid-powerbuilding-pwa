import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomSheet, OverlayScrollArea } from '../index';

afterEach(() => {
  cleanup();
});

describe('OverlayScrollArea', () => {
  it('renders vertical, horizontal, and both orientations with overlay scrollbar classes', () => {
    const { container, rerender } = render(
      <OverlayScrollArea
        orientation="vertical"
        testId="scroll-vertical"
        ariaLabel="세로 스크롤 영역"
      >
        <p>세로 콘텐츠</p>
      </OverlayScrollArea>,
    );

    expect(screen.getByText('세로 콘텐츠')).toBeInTheDocument();
    const verticalBars = container.querySelectorAll('.overlay-scroll-bar');
    expect(verticalBars).toHaveLength(1);
    expect(verticalBars[0]).toHaveAttribute('data-orientation', 'vertical');
    expect(verticalBars[0]?.className).toContain('absolute');
    expect(verticalBars[0]?.className).toContain('m-0.5');
    expect(verticalBars[0]?.className).not.toContain('top-0.5');
    expect(verticalBars[0]?.className).toContain('opacity-0');
    expect(verticalBars[0]?.className).toContain('transition-opacity');
    expect(verticalBars[0]?.className).not.toContain('transition-all');
    expect(verticalBars[0]?.className).not.toMatch(/\bborder-l-/);

    rerender(
      <OverlayScrollArea
        orientation="horizontal"
        testId="scroll-horizontal"
        ariaLabel="가로 스크롤 영역"
      >
        <div>가로 칩 목록</div>
      </OverlayScrollArea>,
    );

    const horizontalBars = container.querySelectorAll('.overlay-scroll-bar');
    expect(horizontalBars).toHaveLength(1);
    expect(horizontalBars[0]).toHaveAttribute('data-orientation', 'horizontal');
    expect(horizontalBars[0]?.className).toContain('absolute');
    expect(horizontalBars[0]?.className).toContain('opacity-0');

    rerender(
      <OverlayScrollArea
        orientation="both"
        testId="scroll-both"
        ariaLabel="양방향 스크롤 영역"
      >
        <div>양방향 콘텐츠</div>
      </OverlayScrollArea>,
    );

    const bothBars = container.querySelectorAll('.overlay-scroll-bar');
    expect(bothBars).toHaveLength(2);
    expect(bothBars[0]).toHaveAttribute('data-orientation', 'vertical');
    expect(bothBars[1]).toHaveAttribute('data-orientation', 'horizontal');
  });

  it('forwards viewportRef and onScroll callback cleanly', () => {
    const viewportRef = createRef<HTMLDivElement>();
    const onScroll = vi.fn();

    render(
      <OverlayScrollArea
        orientation="vertical"
        viewportRef={viewportRef}
        onScroll={onScroll}
        ariaLabel="뷰포트 참조 테스트"
      >
        <div>스크롤 내용</div>
      </OverlayScrollArea>,
    );

    expect(viewportRef.current).toBeInstanceOf(HTMLDivElement);
    expect(viewportRef.current).toHaveClass('overlay-scroll-viewport');

    fireEvent.scroll(viewportRef.current!);
    expect(onScroll).toHaveBeenCalledTimes(1);
  });

  it('translates vertical mouse wheel deltaY into horizontal scrollLeft when wheelHorizontal is enabled', () => {
    const viewportRef = createRef<HTMLDivElement>();

    render(
      <OverlayScrollArea
        orientation="horizontal"
        wheelHorizontal={true}
        viewportRef={viewportRef}
        ariaLabel="가로 휠 테스트"
      >
        <div>넓은 칩 리스트</div>
      </OverlayScrollArea>,
    );

    const viewport = viewportRef.current!;
    Object.defineProperty(viewport, 'scrollWidth', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(viewport, 'clientWidth', {
      configurable: true,
      value: 200,
    });
    viewport.scrollLeft = 0;

    const wheelEvent = new WheelEvent('wheel', {
      deltaY: 90,
      deltaX: 0,
      bubbles: true,
      cancelable: true,
    });
    viewport.dispatchEvent(wheelEvent);

    expect(wheelEvent.defaultPrevented).toBe(true);
    expect(viewport.scrollLeft).toBe(90);

    // At the start edge (scrollLeft = 0) scrolling up (-40) should not be swallowed
    viewport.scrollLeft = 0;
    const edgeEvent = new WheelEvent('wheel', {
      deltaY: -40,
      deltaX: 0,
      bubbles: true,
      cancelable: true,
    });
    viewport.dispatchEvent(edgeEvent);
    expect(edgeEvent.defaultPrevented).toBe(false);
    expect(viewport.scrollLeft).toBe(0);
  });

  it('does not hijack vertical wheel when wheelHorizontal is disabled', () => {
    const viewportRef = createRef<HTMLDivElement>();

    render(
      <OverlayScrollArea
        orientation="horizontal"
        wheelHorizontal={false}
        viewportRef={viewportRef}
        ariaLabel="가로 휠 비활성"
      >
        <div>넓은 칩 리스트</div>
      </OverlayScrollArea>,
    );

    const viewport = viewportRef.current!;
    Object.defineProperty(viewport, 'scrollWidth', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(viewport, 'clientWidth', {
      configurable: true,
      value: 200,
    });
    viewport.scrollLeft = 0;

    const wheelEvent = new WheelEvent('wheel', {
      deltaY: 90,
      deltaX: 0,
      bubbles: true,
      cancelable: true,
    });
    viewport.dispatchEvent(wheelEvent);

    expect(wheelEvent.defaultPrevented).toBe(false);
    expect(viewport.scrollLeft).toBe(0);
  });

  it('mounts OverlayScrollArea inside BottomSheet body without native overflow-y-auto', () => {
    render(
      <BottomSheet open={true} onClose={() => undefined} title="오버레이 바텀시트">
        <p>시트 본문</p>
      </BottomSheet>,
    );

    const dialog = screen.getByRole('dialog', { name: '오버레이 바텀시트' });
    expect(dialog.querySelector('.overlay-scroll-viewport')).toBeInTheDocument();
    expect(dialog.querySelector('.overlay-scroll-bar')).toBeInTheDocument();
  });
});
