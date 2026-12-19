import { AppLaunchState } from '../shared/business-enums';
import { Badge } from '@lec-space/ui/plain-badge';
import { Tag } from '@lec-space/ui/tag';
import { SidebarTooltip } from './SidebarTooltip';
import { useState, type JSX } from 'react';
import { Button, IconButton } from '@lec-space/ui/plain-button';
import { ChevronRight, Download, Gamepad2, X } from 'lucide-react';
import { MiniAppLaunchProgressBar } from '@/components/MiniAppLaunchProgressModal';
import { cancelHubLaunch, dismissHubLaunchTask, enterHubLaunchTask } from '@/services/hubLaunchFlow';
import {
  isActiveLaunch,
  miniAppLaunchStatusLabels,
  useHubLaunchStore,
  type MiniAppLaunchTask,
} from '@/stores/useHubLaunchStore';
import styles from './MiniAppBackgroundTray.module.css';

function taskPriority(task: MiniAppLaunchTask): number {
  if (isActiveLaunch(task.status)) return 0;
  if (task.status === AppLaunchState.Ready) return 1;
  return 2;
}

export function getOrderedTrayTasks(
  tasksByAppId: ReadonlyMap<string, MiniAppLaunchTask>,
): MiniAppLaunchTask[] {
  return [...tasksByAppId.values()]
    .filter((task) => task.status !== AppLaunchState.Cancelled)
    .sort((a, b) => taskPriority(a) - taskPriority(b));
}

export function MiniAppBackgroundTray({ sidebarCollapsed, nativeTooltip }: { sidebarCollapsed: boolean; nativeTooltip: boolean }): JSX.Element | null {
  const tasksByAppId = useHubLaunchStore((s) => s.tasksByAppId);
  const openTaskModal = useHubLaunchStore((s) => s.openTaskModal);
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);

  const tasks = getOrderedTrayTasks(tasksByAppId);
  if (tasks.length === 0) return null;

  const selectedIndex = selectedAppId ? tasks.findIndex((item) => item.appId === selectedAppId) : -1;
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const task = tasks[activeIndex]!;

  const { appId, appName, status, percent } = task;
  const ready = status === AppLaunchState.Ready;
  const failed = status === AppLaunchState.Error;
  const stage = task.cancelling ? '正在中止' : miniAppLaunchStatusLabels[status];
  const summary = `${appName} · ${stage}${percent === null || ready ? '' : ` ${percent}%`}`;
  const label = tasks.length > 1 ? `${summary} · ${activeIndex + 1}/${tasks.length} 项加载任务` : summary;
  const open = () => openTaskModal(appId);
  const cycleNextTask = () => {
    const next = tasks[(activeIndex + 1) % tasks.length];
    if (next) setSelectedAppId(next.appId);
  };
  if (sidebarCollapsed) {
    return (
      <SidebarTooltip native={nativeTooltip} label={label} side="top">
        <IconButton size="sm" className={styles.rail} aria-label={label} onClick={open}>
          <Badge count={tasks.length} size="sm">{ready ? <Gamepad2 size={16} /> : <Download size={16} />}</Badge>
        </IconButton>
      </SidebarTooltip>
    );
  }

  const resolveMiniAppBackgroundTray = () => {
    if (ready) {
      return <Button variant="primary" size="sm" onClick={() => void enterHubLaunchTask(appId)}>立即进入</Button>;
    }
    if (failed) {
      return <Button
        variant="secondary"
        size="sm"
        icon={<X size={14} />}
        aria-label={`关闭《${appName}》失败提示`}
        title="关闭"
        onClick={() => dismissHubLaunchTask(appId)}
      />;
    }
    return <Button
      variant="destructive"
      size="sm"
      icon={<X size={14} />}
      aria-label={`中止加载《${appName}》`}
      title="中止加载"
      disabled={task.cancelling}
      onClick={() => void cancelHubLaunch(appId)}
    />;
  };
  const resolveTone = () => {
    if (failed) {
      return 'danger';
    }
    if (ready) {
      return 'success';
    }
    return 'brand';
  };
  return (
    <div className={`${styles.card} orbit-no-drag`}>
      <div className={styles.main}>
        <Button variant="ghost" size="sm" className={styles.summary} aria-label={label} title={label} onClick={open}>
          <span className={styles.name}>{appName}</span>
          <Tag size="sm" tone={resolveTone()}>
            {stage}{percent === null || ready ? '' : ` · ${percent}%`}
          </Tag>
        </Button>
        {tasks.length > 1 && (
          <Button variant="ghost" size="sm"
            className={styles.switcher}
            aria-label={`切换后台加载任务（当前第 ${activeIndex + 1} / ${tasks.length} 项）`}
            title="点击切换下一个后台任务"
            onClick={cycleNextTask}
          >
            <span>{activeIndex + 1}/{tasks.length}</span>
            <ChevronRight size={12} aria-hidden="true" />
          </Button>
        )}
      </div>
      {resolveMiniAppBackgroundTray()}
      {!failed && (
        <div className={styles.progress}>
          <MiniAppLaunchProgressBar percent={percent} />
        </div>
      )}
    </div>
  );
}
