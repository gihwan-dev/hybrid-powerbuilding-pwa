import { useState } from 'react';
import { ChatPanel } from './ChatPanel';
import { CycleConsultView } from './CycleConsultView';

export interface CoachViewProps {
  onOpenSettings: () => void;
}

export function CoachView({ onOpenSettings }: CoachViewProps) {
  const [isConsultOpen, setIsConsultOpen] = useState(false);

  return (
    <main className="mx-auto w-full max-w-md lg:max-w-3xl">
      <ChatPanel
        variant="page"
        onOpenSettings={onOpenSettings}
        onOpenCycleConsult={() => setIsConsultOpen(true)}
      />

      <CycleConsultView
        open={isConsultOpen}
        onClose={() => setIsConsultOpen(false)}
      />
    </main>
  );
}
