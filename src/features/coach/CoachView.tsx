import { useState } from 'react';
import { ChatPanel } from './ChatPanel';
import { CycleConsultView } from './CycleConsultView';

export interface CoachViewProps {
  onOpenSettings: () => void;
}

export function CoachView({ onOpenSettings }: CoachViewProps) {
  const [isConsultOpen, setIsConsultOpen] = useState(false);

  return (
    <main className="mx-auto flex h-full w-full max-w-md flex-col overflow-hidden lg:max-w-3xl">
      <ChatPanel
        variant="page"
        onOpenSettings={onOpenSettings}
        onOpenCycleConsult={() => setIsConsultOpen(true)}
        className="min-h-0 flex-1"
      />

      <CycleConsultView
        open={isConsultOpen}
        onClose={() => setIsConsultOpen(false)}
      />
    </main>
  );
}
