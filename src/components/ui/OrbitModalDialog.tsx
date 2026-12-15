import { Component, createRef, type ReactNode } from 'react';
import {
  Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, type DialogSize,
} from '@lec-space/ui/dialog';

/** 标准模态对话框。footer 由页面提供操作按钮，标题始终可被读屏识别。 */
export interface OrbitModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  size?: DialogSize;
  /** 仅在已打开的弹窗内切换视图时改变；初始化期间可传 null 暂停过渡。 */
  transitionKey?: string | number | null;
  /** 切换到尚在加载的视图时保持原高度；同一视图刷新不触发过渡。 */
  transitionPending?: boolean;
  /** 业务内容需要宽屏布局时将样式应用到公开面板。 */
  className?: string;
  /** 提交期间阻止关闭按钮、遮罩和 Esc 中断操作。 */
  dismissible?: boolean;
  footer?: ReactNode;
  /** 仅需描述与确认操作的弹窗可以省略正文。 */
  children?: ReactNode;
}

type PanelProps = Pick<OrbitModalDialogProps, 'open' | 'transitionKey' | 'transitionPending' | 'size' | 'className' | 'children'>;
type PanelSize = { width: string; height: string };

/** 在 React 替换视图前取当前帧，连点反向切换也能从途中接续。 */
class TransitionPanel extends Component<PanelProps> {
  private panel = createRef<HTMLDivElement>();
  private animations: Animation[] = [];
  private holdingHeight = false;

  private viewChanged(previous: PanelProps) {
    return previous.transitionKey !== this.props.transitionKey || (this.holdingHeight && !this.props.transitionPending);
  }

  getSnapshotBeforeUpdate(previous: PanelProps): PanelSize | null {
    const { open, transitionKey } = this.props;
    const panel = this.panel.current;
    if (!open || !previous.open || transitionKey == null || previous.transitionKey == null
      || !this.viewChanged(previous) || !panel?.animate
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;

    // 进入、退出及打开时回填草稿仍由 Dialog 自己处理。
    const { width, height, opacity } = getComputedStyle(panel);
    return opacity === '1' ? { width, height } : null;
  }

  private cancelMotion() {
    if (this.holdingHeight) {
      this.panel.current?.style.removeProperty('height');
      this.holdingHeight = false;
    }
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
  }

  componentWillUnmount() {
    this.cancelMotion();
  }

  componentDidUpdate(previous: PanelProps, _state: unknown, from: PanelSize | null) {
    if (previous.open === this.props.open && !this.viewChanged(previous)) return;
    this.cancelMotion();
    const panel = this.panel.current;
    if (!panel || !from) return;
    if (this.props.transitionPending) {
      panel.style.height = from.height;
      this.holdingHeight = true;
      return;
    }

    const { width, height } = getComputedStyle(panel);
    if (from.width === width && from.height === height) return;

    const timing = { duration: 300, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' };
    const overflow = panel.scrollHeight > panel.clientHeight ? 'hidden scroll' : 'hidden';
    if (from.width === width) {
      // 省略高度终值，让浏览器跟随实际的 fit-content，加载完成也不会跳回旧尺寸。
      this.animations.push(panel.animate([{ height: from.height, overflow }, { overflow }], timing));
      return;
    }

    // 仅收窄时保留新正文的排版；展开的时间轴、分栏和常驻控件随边框伸展。
    const narrowing = parseFloat(from.width) > parseFloat(width);
    for (const view of panel.querySelectorAll('[data-dialog-view]')) {
      if (narrowing) {
        const targetWidth = getComputedStyle(view).width;
        this.animations.push(view.animate({ width: [targetWidth, targetWidth] }, timing));
      }
      const secondary = view.getAttribute('data-dialog-view') === 'secondary';
      this.animations.push(view.animate({ opacity: [secondary ? 0 : 0.55, 1] }, {
        duration: 180, delay: secondary ? 60 : 0, fill: 'backwards', easing: 'ease-out',
      }));
    }
    this.animations.push(panel.animate([{ ...from, overflow }, { width, height, overflow }], timing));
  }

  render() {
    const { size, className, children } = this.props;
    return (
      <DialogContent size={size} className={className} render={<div ref={this.panel} />} style={{ interpolateSize: 'allow-keywords' }}>
        {children}
      </DialogContent>
    );
  }
}

/** 原生视图避让由 Dialog 向 UIProvider 登记，退场结束后自动释放。 */
export function OrbitModalDialog({
  open, onOpenChange, title, description, size, transitionKey, transitionPending, className, dismissible = true, footer, children,
}: OrbitModalDialogProps) {
  const content = <>
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogClose disabled={!dismissible} variant="icon" aria-label="关闭" />
    </DialogHeader>
    {description && <DialogDescription data-dialog-view={transitionKey === undefined ? undefined : ''}>{description}</DialogDescription>}
    {children}
    {footer && <DialogFooter>{footer}</DialogFooter>}
  </>;
  return (
    <Dialog open={open} dismissible={dismissible} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      {transitionKey === undefined
        ? <DialogContent size={size} className={className}>{content}</DialogContent>
        : <TransitionPanel open={open} transitionKey={transitionKey} transitionPending={transitionPending}
            size={size} className={className}>{content}</TransitionPanel>}
    </Dialog>
  );
}
