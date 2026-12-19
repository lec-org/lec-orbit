import { Tooltip, TooltipContent, TooltipTrigger } from '@lec-space/ui/tooltip';
import { cloneElement, type ReactElement } from 'react';

/** 原生 WebContentsView 在整个渲染器之上，此时用系统提示，不为悬停隐藏右侧内容。 */
export function SidebarTooltip({ native, label, children, side = 'right' }: {
  native: boolean;
  label: string;
  children: ReactElement<{ title?: string }>;
  side?: 'top' | 'right';
}) {
  if (native) return cloneElement(children, { title: label });
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}
