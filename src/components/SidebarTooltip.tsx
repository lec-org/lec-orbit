import { Tooltip, TooltipContent, TooltipTrigger } from '@lec-space/ui/tooltip';
import type { ReactElement } from 'react';

/** 原生 WebContentsView 在整个渲染器之上，此时用系统提示，不为悬停隐藏右侧内容。 */
export function SidebarTooltip({ native, label, children, side = 'right' }: {
  native: boolean;
  label: string;
  children: ReactElement<{ title?: string }>;
  side?: 'top' | 'right';
}) {
  return (
    <Tooltip disabled={native}>
      <TooltipTrigger render={children} title={native ? label : undefined} />
      {!native && <TooltipContent side={side}>{label}</TooltipContent>}
    </Tooltip>
  );
}
