/** 动态扩展管理列表：完全由已安装扩展 manifest 驱动，不含任何固定业务 appId。 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { Layers } from 'lucide-react';
import { GlassButton } from '@lec-space/ui/button';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { OrbitAlertDialog } from '@/components/ui';
import { ExtensionPermissionsDialog } from '@/components/ExtensionPermissionDialogs';
import type { ExtensionGrantState } from '@shared/extension';
import type {
  InstalledMiniAppRecord,
  MiniAppPermissionScope,
} from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { launchHubApp } from '@/services/hubLaunchFlow';
import { getHubLaunchState, useHubStore, useSessionStore } from '@/stores/useOrbitStore';
import {
  extensionScopeLabel,
  hubExtensionKindLabel,
  isManageableExtensionRecord,
  manifestCapabilityLabels,
  manifestSensitiveScopes,
  resolveHubExtensionKind,
} from '@/pages/hub/hubExtensionUx';
import styles from './ExtensionManagementPanel.module.css';

function InstalledExtensionItem({
  record,
  active,
}: {
  record: InstalledMiniAppRecord;
  active: boolean;
}): JSX.Element | null {
  const { manifest } = record;
  const kind = resolveHubExtensionKind(manifest);
  const capabilityLabels = manifestCapabilityLabels(manifest);
  const refreshHubLocal = useHubStore((s) => s.refreshHubLocal);
  const [grantState, setGrantState] = useState<ExtensionGrantState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [permissionsBusy, setPermissionsBusy] = useState(false);
  const [permissionsError, setPermissionsError] = useState('');
  const [uninstallOpen, setUninstallOpen] = useState(false);

  useEffect(() => {
    if (!active) return undefined;
    let current = true;
    const hub = getOrbitClient().hub;
    if (!hub || typeof hub.getExtensionState !== 'function') return undefined;
    hub.getExtensionState(record.appId).then(
      (state) => { if (current) setGrantState(state); },
      () => { if (current) setError('暂时无法读取扩展状态，请稍后重试。'); },
    );
    return () => { current = false; };
  }, [active, record.appId, record.version]);

  if (!active) return null;

  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '操作未完成，请稍后重试。');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = () => {
    const enabled = grantState?.enabled === false;
    void run(async () => {
      const next = await getOrbitClient().hub.setExtensionEnabled(record.appId, enabled);
      setGrantState(next);
      await refreshHubLocal().catch(() => undefined);
      notifyToast({ tone: 'success', title: enabled ? '已启用扩展' : '已停用扩展' });
    });
  };

  const handleOpen = async () => {
    if (grantState?.enabled === false) return;
    let current = grantState;
    if (!current) {
      const hub = getOrbitClient().hub;
      if (hub && typeof hub.getExtensionState === 'function') {
        try {
          current = await hub.getExtensionState(record.appId);
          setGrantState(current);
        } catch {
          current = null;
        }
      }
    }
    if (current?.enabled === false) return;
    const required = manifestSensitiveScopes(manifest);
    const granted = current?.grantedScopes ?? [];
    const missing = required.filter((scope) => !granted.includes(scope));
    if (missing.length > 0) {
      setPermissionsError(`打开前需先授权：${missing.map(extensionScopeLabel).join('、')}`);
      setPermissionsOpen(true);
      return;
    }
    await launchHubApp(
      { appId: record.appId },
      {
        appName: manifest.name,
        version: record.version,
        engine: manifest.engine,
        type: manifest.type,
      },
      getHubLaunchState,
    );
  };

  const handleUninstall = () => {
    void run(async () => {
      await getOrbitClient().hub.uninstall(record.appId);
      setUninstallOpen(false);
      await refreshHubLocal().catch(() => undefined);
      notifyToast({ tone: 'success', title: '已卸载扩展' });
    });
  };

  const handleGrant = (appId: string, scopes: MiniAppPermissionScope[]) => {
    if (permissionsBusy) return;
    setPermissionsBusy(true);
    setPermissionsError('');
    getOrbitClient().hub.grantExtensionScopes(appId, scopes).then(
      (next) => { setGrantState(next); setPermissionsBusy(false); },
      (cause: unknown) => {
        setPermissionsError(cause instanceof Error ? cause.message : '授权失败，请稍后重试。');
        setPermissionsBusy(false);
      },
    );
  };

  const handleRevoke = (appId: string, scopes: MiniAppPermissionScope[]) => {
    if (permissionsBusy) return;
    setPermissionsBusy(true);
    setPermissionsError('');
    getOrbitClient().hub.revokeExtensionScopes(appId, scopes).then(
      (next) => {
        setGrantState(next);
        setPermissionsBusy(false);
        void refreshHubLocal().catch(() => undefined);
        notifyToast({ tone: 'success', title: '已撤销扩展能力授权' });
      },
      (cause: unknown) => {
        setPermissionsError(cause instanceof Error ? cause.message : '撤销失败，请稍后重试。');
        setPermissionsBusy(false);
      },
    );
  };

  const disabled = grantState?.enabled === false;
  return (
    <Card className={styles.card} role="group" aria-label={`${manifest.name}扩展`}>
      <div className={styles.hero}>
        <span className={styles.emblem} aria-hidden="true">
          <Layers size={20} />
        </span>
        <div className={styles.details}>
          <div className={styles.titleRow}>
            <strong className={styles.title}>{manifest.name}</strong>
            <Tag size="sm" tone="neutral">v{record.version}</Tag>
            <Tag size="sm" tone="neutral">{hubExtensionKindLabel(kind)}</Tag>
            {disabled && <Tag size="sm" tone="warning">已停用</Tag>}
            {capabilityLabels.map((label) => (
              <Tag key={label} size="sm" tone="brand">{label}</Tag>
            ))}
          </div>
          {manifest.description && <p className={styles.desc}>{manifest.description}</p>}
          <div className={styles.meta} role="status">
            {busy ? '正在处理…' : disabled ? '扩展已停用，启用后可打开。' : '已安装扩展'}
          </div>
        </div>
        <div className={styles.actions}>
          <GlassButton
            material="tinted"
            size="sm"
            disabled={busy || disabled}
            onClick={() => void handleOpen()}
          >
            打开
          </GlassButton>
          <Button size="sm" disabled={busy} onClick={handleToggle}>
            {disabled ? '启用' : '禁用'}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => { setPermissionsError(''); setPermissionsOpen(true); }}>
            权限
          </Button>
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => setUninstallOpen(true)}>
            卸载
          </Button>
        </div>
      </div>
      {error && <Callout tone="danger" role="alert">{error}</Callout>}
      <ExtensionPermissionsDialog
        open={permissionsOpen}
        appId={record.appId}
        appName={manifest.name}
        manifest={manifest}
        state={grantState ?? undefined}
        busy={permissionsBusy}
        error={permissionsError}
        onOpenChange={(open) => { if (!permissionsBusy) setPermissionsOpen(open); }}
        onGrant={handleGrant}
        onRevoke={handleRevoke}
      />
      <OrbitAlertDialog
        open={uninstallOpen}
        onOpenChange={setUninstallOpen}
        title={`卸载《${manifest.name}》扩展？`}
        description="卸载会移除本机安装包，并清除本机的扩展授权、启停状态与本地数据（其他账号如需使用需重新安装/授权）。"
        confirmLabel="确认卸载"
        busy={busy}
        onConfirm={handleUninstall}
      />
    </Card>
  );
}

export function ExtensionManagementPanel({ active }: { active: boolean }): JSX.Element | null {
  const signedIn = useSessionStore((state) => state.auth.authenticated);
  const hubInstalled = useHubStore((state) => state.hubInstalled);
  const extensions = useMemo(
    () => hubInstalled.filter((record) => isManageableExtensionRecord(record)),
    [hubInstalled],
  );
  if (!active || !signedIn || extensions.length === 0) return null;
  return (
    <div className={styles.extensionList}>
      {extensions.map((record) => (
        <InstalledExtensionItem key={record.appId} record={record} active={active} />
      ))}
    </div>
  );
}
