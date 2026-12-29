import type { ReactNode } from 'react';

export interface FullHeightPageProps {
  /** Fixed top header slot (always rendered inside a non-shrinking wrapper). */
  header: ReactNode;
  /** Expanding body content slot (`flex-1 min-h-0 flex flex-col`). */
  children: ReactNode;
  /** Extra classes appended to the root `<main>` shell. */
  className?: string;
  /** Extra classes appended to the header slot wrapper. */
  headerClassName?: string;
  /** Extra classes appended to the expanding body slot wrapper. */
  bodyClassName?: string;
  /** Adds extra mobile bottom clearance when a floating bottom bar is present. */
  hasFloatingBottomBar?: boolean;
  /** Optional accessible label for `<main>`. */
  ariaLabel?: string;
  testId?: string;
}

/**
 * Structural full-height layout shell required for every top-level tab view.
 *
 * On desktop (`lg:` >= 1024px) it fills the entire center column height
 * (`lg:h-full lg:min-h-0 lg:max-w-none lg:overflow-hidden`) with a fixed
 * `shrink-0` header and an expanding `flex-1 min-h-0 flex flex-col` body so
 * inner bento cards and `OverlayScrollArea` regions never leave dead space at
 * the bottom or right edge.
 *
 * On mobile (`< 1024px`) it preserves the centered single-column flow inside
 * the outer mobile scroll area and leaves room for the fixed 4-tab bottom bar.
 */
export function FullHeightPage({
  header,
  children,
  className = '',
  headerClassName = '',
  bodyClassName = '',
  hasFloatingBottomBar = false,
  ariaLabel,
  testId,
}: FullHeightPageProps) {
  const mobileBottomPaddingClass = hasFloatingBottomBar
    ? 'pb-[calc(9.5rem+env(safe-area-inset-bottom,0px))]'
    : 'pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))]';

  return (
    <main
      data-layout-shell="full-height-page"
      data-testid={testId}
      aria-label={ariaLabel}
      className={`mx-auto flex w-full min-h-full min-h-0 max-w-md flex-col gap-4 px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] ${mobileBottomPaddingClass} lg:h-full lg:min-h-0 lg:max-w-none lg:gap-5 lg:overflow-hidden lg:px-7 lg:py-6 ${className}`.trim()}
    >
      <div
        data-layout-slot="header"
        className={`shrink-0 ${headerClassName}`.trim()}
      >
        {header}
      </div>
      <div
        data-layout-slot="body"
        className={`flex min-h-0 flex-1 flex-col ${bodyClassName}`.trim()}
      >
        {children}
      </div>
    </main>
  );
}
