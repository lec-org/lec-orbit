import { useEffect, useRef, useState } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitAlertDialog } from '@/components/ui';
import { getOfficialStatus, startOfficial, stopOfficial, uninstallOfficial, type OfficialOverlayId } from '@/services/officialOverlay';
import { selectAccountScope, useOrbitStore } from '@/stores/useOrbitStore';
import styles from './OfficialOverlayControl.module.css';

type Props = { appId: OfficialOverlayId; active: boolean };
type Status = Awaited<ReturnType<typeof getOfficialStatus>>;

export function OfficialOverlayControl({ appId, active }: Props) {
  const account = useOrbitStore(selectAccountScope);
  const signedIn = useOrbitStore(state => state.auth.authenticated);
  if (!signedIn) return active ? <div className={styles.row}>登录后可安装和管理官方悬浮小程序。</div> : null;
  return <OverlayActions key={account + appId} appId={appId} active={active} />;
}

function OverlayActions({ appId, active }: Props) {
  const name = appId === 'orbit-desktop-pet' ? '桌宠' : '悬浮球';
  const running = useOrbitStore(state => state.hubRuntime.apps.find(app => app.appId === appId)?.mode);
  const installed = useOrbitStore(state => state.hubInstalled.find(app => app.appId === appId)?.version);
  const [status, setStatus] = useState<Status>();
  const [revision, reload] = useState(0);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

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
  }, [active, appId, running, installed, revision, busy]);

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
      reload(n => n + 1);
    }
  }

  if (!active) return null;
  const label = status?.running ? '停止' : !status?.installedVersion ? '安装并启动'
    : status.needsUpdate ? '更新并启动' : '启动';
  return <div className={styles.row} role="group" aria-label={`官方${name}小程序`}>
    <div className={styles.details}>
      <strong>官方{name}小程序</strong>
      <div role="status">
        {busy ? '正在处理…' : status ? <>
          {status.installedVersion ? `v${status.installedVersion} · ${status.running ? '运行中' : '已停止'}` : '未安装'}
          {status.availableVersion && (!status.installedVersion || status.needsUpdate) && ` · 可用版本 v${status.availableVersion}`}
          {status.running && status.needsUpdate && '，停止后可更新'}
          {status.reason && <div>{status.reason}</div>}
        </> : !error && '正在检查版本…'}
      </div>
      {error && <div role="alert">{error}</div>}
    </div>
    <div className={styles.actions}>
      {status && (status.running || !status.reason) && <Button size="sm" disabled={busy}
        onClick={() => void run(status.running ? stopOfficial : startOfficial)}>{label}</Button>}
      {status?.installedVersion && !status.running && <Button size="sm" variant="destructive"
        disabled={busy} onClick={() => setConfirm(true)}>卸载</Button>}
      {(error || status?.reason) && <Button size="sm" disabled={busy}
        onClick={() => { setError(''); reload(n => n + 1); }}>刷新状态</Button>}
    </div>
    <OrbitAlertDialog open={confirm} onOpenChange={setConfirm} title={`卸载官方${name}小程序？`}
      description={`这台设备上的所有账号共享安装包。卸载后其他账号也需要重新安装。${appId === 'orbit-floating-ball' ? '已设置的小程序提醒会取消，健康记录会保留。' : '个人皮肤会保留。'}`}
      confirmLabel="确认卸载" busy={busy} confirmDisabled={!status?.installedVersion || status.running}
      onConfirm={() => run(uninstallOfficial)} />
  </div>;
}
