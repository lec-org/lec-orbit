import { AppLaunchState } from '../shared/business-enums';
import { Steps, Step } from '@lec-space/ui/steps';
import { Progress, ProgressTrack, ProgressIndicator } from '@lec-space/ui/progress';
import { Button } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import { Archive, CheckCircle2, CircleAlert, Download, Gamepad2, ShieldCheck } from 'lucide-react';
import { engineDisplayLabel, formatBytesCompact } from '@shared/miniapp';
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';
import { cancelHubLaunch, dismissHubLaunchTask, enterHubLaunchTask } from '@/services/hubLaunchFlow';
import { isActiveLaunch, miniAppLaunchStatusLabels, useHubLaunchStore } from '@/stores/useHubLaunchStore';
import styles from './MiniAppLaunchProgressModal.module.css';

const steps = [
  { status: 'downloading', label: '下载资源', Icon: Download },
  { status: 'verifying', label: '校验文件', Icon: ShieldCheck },
  { status: 'extracting', label: '解压安装', Icon: Archive },
  { status: 'starting', label: '启动游戏', Icon: Gamepad2 },
] as const;

/** 总量未知时交由组件显示不确定进度，零百分比仍是确定进度。 */
export function MiniAppLaunchProgressBar({ percent, label }: { percent: number | null; label?: string }) {
  return (
    <Progress value={percent} tone="brand" aria-label={label ?? '加载进度'}>
      <ProgressTrack><ProgressIndicator /></ProgressTrack>
    </Progress>
  );
}

export function MiniAppLaunchProgressModal() {
  const activeModalAppId = useHubLaunchStore((state) => state.activeModalAppId);
  const tasksByAppId = useHubLaunchStore((state) => state.tasksByAppId);
  const openTaskModal = useHubLaunchStore((state) => state.openTaskModal);
  const minimizeToBackground = useHubLaunchStore((state) => state.minimizeToBackground);
  const task = activeModalAppId === null ? undefined : tasksByAppId.get(activeModalAppId);
  if (!task || task.status === AppLaunchState.Cancelled) return null;

  const visibleTasks = [...tasksByAppId.values()].filter((item) => item.status !== AppLaunchState.Cancelled);

  const { appId, status, percent, receivedBytes, totalBytes, speedBytesPerSec, extractedFiles, totalFiles } = task;
  const active = isActiveLaunch(status);
  const ready = status === 'ready';
  const failed = status === 'error';
  const label = miniAppLaunchStatusLabels[status];
  const resolveStepIndex = () => {
    if (status === 'preparing') {
      return 0;
    }
    if (ready) {
      return 3;
    }
    return steps.findIndex((step) => step.status === status);
  };
  const stepIndex = resolveStepIndex();
  const close = () => {
    if (failed) dismissHubLaunchTask(appId);
    else minimizeToBackground(appId);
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
  const renderLaunchActions = () => {
    if (active) {
      return <Button variant="destructive" disabled={Boolean(task.cancelling)} onClick={() => void cancelHubLaunch(appId)}>
        中止加载
      </Button>;
    }
    return <Button variant="primary" onClick={() => void enterHubLaunchTask(appId)}>
      {ready ? '立即进入' : '重试'}
    </Button>;
  };
  const resolveFooter = () => {
    if (active) {
      return '后台加载';
    }
    if (ready) {
      return '稍后进入';
    }
    return '关闭';
  };
  return (
    <OrbitModalDialog
      open
      onOpenChange={(open) => { if (!open) close(); }}
      title={(
        <span className={styles.header}>
          <span className={styles.appIcon} aria-hidden="true">
            <Gamepad2 size={23} />
            {task.iconUrl && (
              <img key={task.iconUrl} src={task.iconUrl} alt="" onError={(event) => {
                event.currentTarget.hidden = true;
              }} />
            )}
          </span>
          <span className={styles.appName}>{task.appName}</span>
        </span>
      )}
      footer={(
        <div className={styles.actions}>
          <Button variant="secondary" onClick={close}>
            {resolveFooter()}
          </Button>
          {renderLaunchActions()}
        </div>
      )}
    >
      <div className={styles.body}>
        {visibleTasks.length > 1 && (
          <div className={styles.taskTabs} role="tablist" aria-label="切换加载任务">
            {visibleTasks.map((item) => {
              const selected = item.appId === appId;
              const resolveMiniAppLaunchProgressModal = () => {
                if (item.status === AppLaunchState.Ready) {
                  return '就绪';
                }
                if (item.status === 'error') {
                  return '失败';
                }
                if (item.percent === null) {
                  return miniAppLaunchStatusLabels[item.status];
                }
                return `${item.percent}%`;
              };
              return (
                <button
                  key={item.appId}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={styles.taskTab}
                  data-active={selected}
                  onClick={() => openTaskModal(item.appId)}
                >
                  <span>{item.appName}</span>
                  <span className={styles.taskTabMeta}>
                    {resolveMiniAppLaunchProgressModal()}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className={styles.meta}>
          <Tag tone="neutral">v{task.version.replace(/^v/i, '')}</Tag>
          {task.engine && <Tag tone="neutral">{engineDisplayLabel(task.engine)}</Tag>}
          <div className={styles.status} role="status">
            <Tag tone={resolveTone()}>{task.cancelling ? '正在中止' : label}</Tag>
          </div>
        </div>

        <div className={styles.progressCard}>
          <Steps value={Math.max(0, stepIndex)} size="sm" allowClickSelect={false} aria-label="启动阶段">
            {steps.map(({ status: stepStatus, label: stepLabel, Icon }) => (
              <Step key={stepStatus} title={stepLabel} icon={<Icon size={15} />}
                status={(function resolveStatus() {
                  if (ready) {
                    return 'completed';
                  }
                  if (failed) {
                    return 'upcoming';
                  }
                  return undefined;
                })()} />
            ))}
          </Steps>

          {!failed && (
            <>
              <MiniAppLaunchProgressBar percent={percent} label={label} />
              <div className={styles.stats}>
                {percent !== null && <span>{percent}%</span>}
                {status === 'downloading' && receivedBytes !== undefined && (
                  <span>{formatBytesCompact(receivedBytes)}{totalBytes !== undefined && ` / ${formatBytesCompact(totalBytes)}`}</span>
                )}
                {status === 'downloading' && speedBytesPerSec !== undefined && (
                  <span>{formatBytesCompact(speedBytesPerSec)}/s</span>
                )}
                {status === 'extracting' && extractedFiles !== undefined && totalFiles !== undefined && (
                  <span>{extractedFiles} / {totalFiles} 个文件</span>
                )}
              </div>
            </>
          )}
        </div>

        {failed && (
          <div className={styles.notice} data-tone="error" role="alert">
            <CircleAlert size={16} />
            <span>{task.message || '游戏加载失败，请重试。'}</span>
          </div>
        )}
        {ready && (
          <div className={styles.notice} data-tone="success">
            <CheckCircle2 size={16} />
            <span>稍后可从侧栏进入游戏。</span>
          </div>
        )}
      </div>
    </OrbitModalDialog>
  );
}
