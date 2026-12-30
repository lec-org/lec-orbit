import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExtensionGrantState } from '@shared/extension';
import type { MiniAppPermissionScope, OrbitAppManifest } from '@shared/miniapp';
import type { ExtensionPermissionPrompt } from '@/components/ExtensionPermissionDialogs';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { manifestSensitiveScopes } from '../hubExtensionUx';

export interface ExtensionPermissionsTarget {
  appId: string;
  appName: string;
  manifest: OrbitAppManifest;
}

export interface ExtensionUninstallTarget {
  appId: string;
  appName: string;
}

export function useHubExtensionActions({
  scope,
  extensionAppIds,
  refreshHubLocal,
}: {
  scope: string;
  extensionAppIds: string[];
  refreshHubLocal: () => Promise<void>;
}) {
  const [extensionStates, setExtensionStates] = useState<Record<string, ExtensionGrantState>>({});
  const [extensionBusyIds, setExtensionBusyIds] = useState<ReadonlySet<string>>(new Set());
  const busyIdsRef = useRef<Set<string>>(new Set());
  const [permissionPrompt, setPermissionPrompt] = useState<ExtensionPermissionPrompt | null>(null);
  const [permissionPromptBusy, setPermissionPromptBusy] = useState(false);
  const [permissionPromptError, setPermissionPromptError] = useState('');
  const pendingResolveRef = useRef<((allowed: boolean) => void) | null>(null);
  const [permissionsTarget, setPermissionsTarget] = useState<ExtensionPermissionsTarget | null>(null);
  const [permissionsBusy, setPermissionsBusy] = useState(false);
  const [permissionsError, setPermissionsError] = useState('');
  const [uninstallTarget, setUninstallTarget] = useState<ExtensionUninstallTarget | null>(null);
  const [uninstallBusy, setUninstallBusy] = useState(false);
  const idsKey = useMemo(
    () => Array.from(new Set(extensionAppIds)).sort().join('|'),
    [extensionAppIds],
  );

  const applyState = useCallback((state: ExtensionGrantState) => {
    setExtensionStates((prev) => ({ ...prev, [state.appId]: state }));
  }, []);

  useEffect(() => {
    setExtensionStates({});
    setPermissionPrompt(null);
    setPermissionPromptError('');
    setPermissionsTarget(null);
    setPermissionsError('');
    setUninstallTarget(null);
    if (pendingResolveRef.current) {
      pendingResolveRef.current(false);
      pendingResolveRef.current = null;
    }
    const ids = Array.from(new Set(extensionAppIds));
    if (ids.length === 0) return undefined;
    const hub = getOrbitClient().hub;
    if (!hub || typeof hub.getExtensionState !== 'function') return undefined;
    let active = true;
    void Promise.all(
      ids.map(async (appId) => {
        try {
          return await hub.getExtensionState(appId);
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (!active) return;
      setExtensionStates((prev) => {
        const next = { ...prev };
        for (const state of results) {
          if (state) next[state.appId] = state;
        }
        return next;
      });
    });
    return () => {
      active = false;
    };
    // scope 切换或扩展卡片集合变化时重新读取授权状态。
  }, [scope, idsKey]);

  useEffect(() => () => {
    if (pendingResolveRef.current) {
      pendingResolveRef.current(false);
      pendingResolveRef.current = null;
    }
  }, []);

  const runForApp = useCallback(async (appId: string, task: () => Promise<void>) => {
    if (busyIdsRef.current.has(appId)) return;
    busyIdsRef.current.add(appId);
    setExtensionBusyIds(new Set(busyIdsRef.current));
    try {
      await task();
    } finally {
      busyIdsRef.current.delete(appId);
      setExtensionBusyIds(new Set(busyIdsRef.current));
    }
  }, []);

  const setExtensionEnabled = useCallback(async (appId: string, enabled: boolean) => {
    await runForApp(appId, async () => {
      try {
        const next = await getOrbitClient().hub.setExtensionEnabled(appId, enabled);
        applyState(next);
        await refreshHubLocal().catch(() => undefined);
        notifyToast({
          tone: 'success',
          title: enabled ? '已启用扩展' : '已停用扩展',
        });
      } catch (err) {
        notifyToast({
          tone: 'error',
          title: enabled ? '启用扩展失败' : '停用扩展失败',
          description: err instanceof Error ? err.message : '请稍后重试',
        });
      }
    });
  }, [applyState, refreshHubLocal, runForApp]);

  const requestExtensionUninstall = useCallback((appId: string, appName: string) => {
    setUninstallTarget({ appId, appName });
  }, []);

  const cancelExtensionUninstall = useCallback(() => {
    if (!uninstallBusy) setUninstallTarget(null);
  }, [uninstallBusy]);

  const confirmExtensionUninstall = useCallback(async () => {
    if (!uninstallTarget || uninstallBusy) return;
    setUninstallBusy(true);
    try {
      await getOrbitClient().hub.uninstall(uninstallTarget.appId);
      setExtensionStates((prev) => {
        const next = { ...prev };
        delete next[uninstallTarget.appId];
        return next;
      });
      setUninstallTarget(null);
      await refreshHubLocal().catch(() => undefined);
      notifyToast({ tone: 'success', title: '已卸载扩展' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '卸载扩展失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setUninstallBusy(false);
    }
  }, [refreshHubLocal, uninstallBusy, uninstallTarget]);

  const grantExtensionScopes = useCallback(async (
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): Promise<ExtensionGrantState | null> => {
    try {
      const next = await getOrbitClient().hub.grantExtensionScopes(appId, scopes);
      applyState(next);
      return next;
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '授权扩展能力失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
      return null;
    }
  }, [applyState]);

  const revokeExtensionScopes = useCallback(async (
    appId: string,
    scopes: MiniAppPermissionScope[],
  ): Promise<ExtensionGrantState | null> => {
    try {
      const next = await getOrbitClient().hub.revokeExtensionScopes(appId, scopes);
      applyState(next);
      notifyToast({ tone: 'success', title: '已撤销扩展能力授权' });
      return next;
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '撤销扩展能力授权失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
      return null;
    }
  }, [applyState]);

  const openExtensionPermissions = useCallback((appId: string, appName: string, manifest: OrbitAppManifest) => {
    setPermissionsError('');
    setPermissionsTarget({ appId, appName, manifest });
  }, []);

  const closeExtensionPermissions = useCallback(() => {
    if (!permissionsBusy) setPermissionsTarget(null);
  }, [permissionsBusy]);

  const grantFromPermissions = useCallback(async (appId: string, scopes: MiniAppPermissionScope[]) => {
    if (permissionsBusy) return;
    setPermissionsBusy(true);
    setPermissionsError('');
    try {
      const next = await grantExtensionScopes(appId, scopes);
      if (!next) setPermissionsError('授权未完成，请稍后重试。');
    } finally {
      setPermissionsBusy(false);
    }
  }, [grantExtensionScopes, permissionsBusy]);

  const revokeFromPermissions = useCallback(async (appId: string, scopes: MiniAppPermissionScope[]) => {
    if (permissionsBusy) return;
    setPermissionsBusy(true);
    setPermissionsError('');
    try {
      const next = await revokeExtensionScopes(appId, scopes);
      if (!next) setPermissionsError('撤销未完成，请稍后重试。');
    } finally {
      setPermissionsBusy(false);
    }
  }, [permissionsBusy, revokeExtensionScopes]);

  const ensureLaunchPermissions = useCallback(async (
    appId: string,
    appName: string,
    manifest: OrbitAppManifest,
  ): Promise<boolean> => {
    const hub = getOrbitClient().hub;
    let current: ExtensionGrantState | null = null;
    if (hub && typeof hub.getExtensionState === 'function') {
      try {
        current = await hub.getExtensionState(appId);
        applyState(current);
      } catch {
        current = null;
      }
    }
    if (current?.enabled === false) {
      notifyToast({
        tone: 'warning',
        title: '扩展已停用',
        description: '请先在扩展卡片或设置中的「扩展管理」启用后再打开。',
      });
      return false;
    }
    const sensitive = manifestSensitiveScopes(manifest);
    if (sensitive.length === 0) return true;
    const granted = current?.grantedScopes ?? [];
    const missing = sensitive.filter((scope) => !granted.includes(scope));
    if (missing.length === 0) return true;
    return new Promise<boolean>((resolve) => {
      if (pendingResolveRef.current) {
        pendingResolveRef.current(false);
        pendingResolveRef.current = null;
      }
      pendingResolveRef.current = resolve;
      setPermissionPromptError('');
      setPermissionPrompt({ appId, appName, manifest, missingScopes: missing });
    });
  }, [applyState]);

  const confirmPermissionPrompt = useCallback(async () => {
    if (!permissionPrompt || permissionPromptBusy) return;
    setPermissionPromptBusy(true);
    setPermissionPromptError('');
    try {
      const next = await getOrbitClient().hub.grantExtensionScopes(
        permissionPrompt.appId,
        permissionPrompt.missingScopes,
      );
      applyState(next);
      const stillMissing = permissionPrompt.missingScopes.filter(
        (scope) => !next.grantedScopes.includes(scope),
      );
      if (stillMissing.length > 0) {
        setPermissionPromptError('仍有敏感能力未授权，请重试。');
        return;
      }
      const resolve = pendingResolveRef.current;
      pendingResolveRef.current = null;
      setPermissionPrompt(null);
      resolve?.(true);
    } catch (err) {
      setPermissionPromptError(err instanceof Error ? err.message : '授权失败，请稍后重试');
    } finally {
      setPermissionPromptBusy(false);
    }
  }, [applyState, permissionPrompt, permissionPromptBusy]);

  const cancelPermissionPrompt = useCallback(() => {
    if (permissionPromptBusy) return;
    const resolve = pendingResolveRef.current;
    pendingResolveRef.current = null;
    setPermissionPrompt(null);
    setPermissionPromptError('');
    resolve?.(false);
  }, [permissionPromptBusy]);

  return {
    extensionStates,
    extensionBusyIds,
    permissionPrompt,
    permissionPromptBusy,
    permissionPromptError,
    confirmPermissionPrompt,
    cancelPermissionPrompt,
    ensureLaunchPermissions,
    setExtensionEnabled,
    requestExtensionUninstall,
    cancelExtensionUninstall,
    confirmExtensionUninstall,
    uninstallTarget,
    uninstallBusy,
    grantExtensionScopes,
    revokeExtensionScopes,
    permissionsTarget,
    permissionsBusy,
    permissionsError,
    openExtensionPermissions,
    closeExtensionPermissions,
    grantFromPermissions,
    revokeFromPermissions,
  };
}
