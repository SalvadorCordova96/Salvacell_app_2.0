'use client';

import { CircleHelp } from 'lucide-react';

export function FinanceTip({
  text,
  align = 'center',
}: {
  text: string;
  align?: 'start' | 'center' | 'end';
}) {
  return (
    <span
      className={`finance-tip finance-tip-${align}`}
      tabIndex={0}
      title={text}
      data-tip={text}
      aria-hidden="true"
    >
      <CircleHelp size={13} />
    </span>
  );
}
