import { useEffect, useRef, useState } from 'react';
import { Bot, Clock } from 'lucide-react';
import { GlassButton } from '@lec-space/ui/button';
import { Callout } from '@lec-space/ui/callout';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Tag, type TagTone } from '@lec-space/ui/tag';
import { OrbitAlertDialog } from '@/components/ui';
import { getOfficialRelease, getOfficialStatus, reloadOfficial, startOfficial, stopOfficial, uninstallOfficial, type OfficialOverlayId } from '@/services/officialOverlay';
import { OFFICIAL_DESKTOP_PET_ID, OFFICIAL_FLOATING_BALL_ID } from '@shared/officialExtensions';
import { useHubStore, useSessionStore, selectAccountScope } from '@/stores/useOrbitStore';
import styles from './OfficialOverlayControl.module.css';

type Props = { appId: OfficialOverlayId; active: boolean };
type Status = Awaited<ReturnType<typeof getOfficialStatus>>;
type Release = Awaited<ReturnType<typeof getOfficialRelease>>['remoteBundle'];

const phaseLabels = {
  stopped: '已停止',
  loading: '启动中',
  running: '运行中',
  failed: '启动失败',
  blocked: '请先关闭同名调试应用',
} as const;

const phaseTones: Record<keyof typeof phaseLabels, TagTone> = {
  stopped: 'neutral',
  loading: 'brand',
  running: 'success',
  failed: 'danger',
  blocked: 'warning',
};

const appMeta: Record<OfficialOverlayId, { name: string; desc: string; uninstallNote: string; icon: typeof Bot }> = {
  [OFFICIAL_DESKTOP_PET_ID]: {
    name: '桌宠',
    desc: '桌面互动陪伴、自定义皮肤、乐币投喂与机器人消息气泡，独立安装更新。',
    uninstallNote: '个人皮肤会保留。',
    icon: Bot,
  },
  [OFFICIAL_FLOATING_BALL_ID]: {
    name: '悬浮球',
    desc: '桌面悬浮快捷打卡、饮水与久坐健康记录，支持贴边隐藏与独立更新。',
    uninstallNote: '已设置的小程序提醒会取消，健康记录会保留。',
    icon: Clock,
  },
};

export function OfficialOverlayControl({ appId, active }: Props) {
  const account = useSessionStore(selectAccountScope);
  const signedIn = useSessionStore(state => state.auth.authenticated);
  const { name, desc, icon: Icon } = appMeta[appId];
  if (!signedIn) {
    return active ? (
      <Card className={styles.card}>
        <div className={styles.hero}>
          <span className={styles.emblem} data-app={appId} aria-hidden="true">
            <Icon size={20} />
          </span>
          <div className={styles.details}>
            <div className={styles.titleRow}>
              <strong className={styles.title}>官方{name}小程序</strong>
              <Tag size="sm" tone="neutral">未登录</Tag>
            </div>
            <p className={styles.desc}>{desc}</p>
            <div className={styles.meta} role="status">登录后可安装和管理官方悬浮小程序。</div>
          </div>
        </div>
      </Card>
    ) : null;
  }
  return <OverlayActions key={account + appId} appId={appId} active={active} />;
}

function OverlayActions({ appId, active }: Props) {
  const { name, desc, uninstallNote, icon: Icon } = appMeta[appId];
  const instance = useHubStore(state => state.hubRuntime.apps.find(app => app.appId === appId));
  const installed = useHubStore(state => state.hubInstalled.find(app => app.appId === appId));
  const [status, setStatus] = useState<Status>();
  const [release, setRelease] = useState<Release>();
  const [versionError, setVersionError] = useState('');
  const [revision, reload] = useState(0);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setRelease(undefined);
    setVersionError('');
    getOfficialRelease(appId).then(
      target => { if (current) setRelease(target.remoteBundle); },
      cause => { if (current) setVersionError(cause instanceof Error ? cause.message : '无法检查版本，请稍后重试'); },
    );
    return () => { current = false; };
  }, [active, appId, revision]);

  useEffect(() => {
    if (!active) {
      setConfirm(false);
      setStatus(undefined);
      setError('');
      return;
    }
    if (busy) return;
    let current = true;
    setStatus(undefined);
    getOfficialStatus(appId).then(
      next => { if (current && !pending.current) setStatus(next); },
      () => { if (current && !pending.current) setError('暂时无法读取小程序状态，请重试。'); },
    );
    return () => { current = false; };
  }, [active, appId, instance?.mode, instance?.loading, instance?.error, installed?.version, installed?.sha256, revision, busy]);

  async function run(action: typeof startOfficial) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await action(appId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作未完成，请刷新状态后重试。');
    } finally {
      pending.current = false;
      setBusy(false);
      setConfirm(false);
      if (action === startOfficial) reload(n => n + 1);
    }
  }

  if (!active) return null;
  const canStop = status && status.phase !== 'stopped' && status.phase !== 'blocked';
  const canUninstall = status?.phase === 'stopped' && !!status.installedVersion;
  const needsUpdate = Boolean(
    release &&
    status?.installedVersion &&
    (release.version !== status.installedVersion ||
      release.bundleSha256.toLowerCase() !== status.installedSha256?.toLowerCase()),
  );
  const badgeText = !status
    ? undefined
    : !status.installedVersion && status.phase === 'stopped'
      ? '未安装'
      : phaseLabels[status.phase];
  const badgeTone: TagTone = !status
    ? 'neutral'
    : !status.installedVersion && status.phase === 'stopped'
      ? 'neutral'
      : phaseTones[status.phase];

  return (
    <Card className={styles.card} role="group" aria-label={`官方${name}小程序`}>
      <div className={styles.hero}>
        <span className={styles.emblem} data-app={appId} aria-hidden="true">
          <Icon size={20} />
        </span>
        <div className={styles.details}>
          <div className={styles.titleRow}>
            <strong className={styles.title}>官方{name}小程序</strong>
            {badgeText && <Tag size="sm" tone={badgeTone}>{badgeText}</Tag>}
            {status?.installedVersion && <Tag size="sm" tone="neutral" variant="outline">v{status.installedVersion}</Tag>}
            {release && (!status?.installedVersion || needsUpdate) && (
              <Tag size="sm" tone="brand">可用版本 v{release.version}</Tag>
            )}
          </div>
          <p className={styles.desc}>{desc}</p>
          <div className={styles.meta} role="status">
            {busy ? '正在处理…' : status ? (
              <>
                {canStop && needsUpdate && '检测到新版本，停止后可更新'}
                {!release && !versionError && '正在检查版本…'}
              </>
            ) : !error && '正在读取本地状态…'}
          </div>
        </div>
        <div className={styles.actions}>
          {canStop && <Button size="sm" disabled={busy} onClick={() => void run(stopOfficial)}>停止</Button>}
          {status?.phase === 'failed' && <Button size="sm" disabled={busy} onClick={() => void run(reloadOfficial)}>重新加载</Button>}
          {status?.phase === 'stopped' && release && (
            <GlassButton material="tinted" size="sm" disabled={busy} onClick={() => void run(startOfficial)}>
              {!status.installedVersion ? '安装并启动' : needsUpdate ? '更新并启动' : '启动'}
            </GlassButton>
          )}
          {canUninstall && (
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => setConfirm(true)}>卸载</Button>
          )}
          {(error || versionError) && (
            <Button size="sm" disabled={busy} onClick={() => { setError(''); reload(n => n + 1); }}>刷新状态</Button>
          )}
        </div>
      </div>
      {(error || versionError) && (
        <Callout tone="danger" role="alert">
          {error || versionError}
        </Callout>
      )}
      <OrbitAlertDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`卸载官方${name}小程序？`}
        description={`这台设备上的所有账号共享安装包。卸载后其他账号也需要重新安装。${uninstallNote}`}
        confirmLabel="确认卸载"
        busy={busy}
        confirmDisabled={!canUninstall}
        onConfirm={() => run(uninstallOfficial)}
      />
    </Card>
  );
}
