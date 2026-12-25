import { DesktopUpdateStage, OrbitNavKey } from '../../shared/business-enums';
import { orbitRoleLabel } from '@shared/permissions';
import { OFFICIAL_DESKTOP_PET_ID } from '@shared/officialExtensions';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitAlertDialog } from '@/components/ui';
/** 偏好设置页：账号与身份管理（复用 Logto Account API 换头像与改密码）、外观主题、托盘、快捷键与缓存更新。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { Download, RefreshCw } from '@lec-space/icons';
import { getOrbitEndpoints } from '@shared/env';
import { getUpdateVersion, UpdateChangelogDialog } from '@/components/UpdateChangelogDialog';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { usePunchStore, useSessionStore } from '@/stores/useOrbitStore';
import type { BackdropTheme } from '@/components/ui/backdropPresets';
import { OfficialOverlayControl } from './OfficialOverlayControl';
import { PushBotPetCard } from './PushBotPetCard';
import { SettingsNavigation, SettingsPanel } from './SettingsNavigation';
import { SettingsHeader } from './SettingsHeader';
import { AccountSettingsPanel } from './AccountSettingsPanel';
import { AppearanceSettingsPanel } from './AppearanceSettingsPanel';
import { RemindersSettingsPanel } from './RemindersSettingsPanel';
import { StorageSettingsPanel } from './StorageSettingsPanel';
import { AvatarSettingsDialog, PasswordSettingsDialog } from './AccountDialogs';
import styles from './Settings.module.css';

// 任务管理器可以在 Orbit 运行时更改启动项。只同步这一项，保留尚未落盘的偏好预览。
async function refreshWindowsAutoLaunch() {
  const client = getOrbitClient();
  if (client.platform !== 'win32') return;
  try {
    const { autoLaunch, autoLaunchUnavailable } = await client.system.getConfig();
    useSessionStore.setState(({ config }) => ({ config: { ...config, autoLaunch, autoLaunchUnavailable } }));
  } catch (err) {
    useSessionStore.setState(({ config }) => ({ config: { ...config, autoLaunchUnavailable: true } }));
    notifyToast({
      tone: 'error', title: '无法读取 Windows 启动项',
      description: err instanceof Error ? err.message : '请稍后重试',
    });
  }
}

export function SettingsPage({ theme }: { theme: BackdropTheme }): JSX.Element {
  const authEpoch = useSessionStore((s) => s.authEpoch);
  const auth = useSessionStore((s) => s.auth);
  const category = useSessionStore((s) => s.settingsCategory);
  const identity = `${authEpoch}:${auth.authenticated}:${auth.profile?.subject ?? ''}`;
  const config = useSessionStore((s) => s.config);
  const feverThreshold = usePunchStore((s) => s.feverThreshold);
  const updateConfig = useSessionStore((s) => s.updateConfig);
  const setAuthState = useSessionStore((s) => s.setAuthState);
  const signOut = useSessionStore((s) => s.signOut);
  const setLoginModalOpen = useSessionStore((s) => s.setLoginModalOpen);
  const setActiveTab = useSessionStore((s) => s.setActiveTab);

  const updateInfo = useSessionStore((s) => s.updateInfo);
  const currentVersion = updateInfo?.currentVersion?.trim().replace(/^v/i, '') ?? '';
  const latestVersion = getUpdateVersion(updateInfo);
  const setUpdateInfo = useSessionStore((s) => s.setUpdateInfo);
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [changelogDialogOpen, setChangelogDialogOpen] = useState(false);

  // 名片或桌宠可直接切换分类。离开存储时卸载整棵日志（含独立的贡献者名片），返回不重开。
  useEffect(() => {
    if (category !== 'storage') {
      setChangelogDialogOpen(false);
      setClearCacheOpen(false);
    }
  }, [category]);

  useEffect(() => {
    void refreshWindowsAutoLaunch();
    window.addEventListener('focus', refreshWindowsAutoLaunch);
    return () => window.removeEventListener('focus', refreshWindowsAutoLaunch);
  }, []);

  const safeUpdateConfig = async (patch: Parameters<typeof updateConfig>[0]) => {
    try {
      await updateConfig(patch);
    } catch (err) {
      if (patch.autoLaunch !== undefined) await refreshWindowsAutoLaunch();
      notifyToast({
        tone: 'error',
        title: '保存偏好设置失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  // 程序坞（Dock）滑块拖动期间立即乐观更新 store 实时预览，并防抖落盘避免高频写文件。
  const dockSaveTimerRef = useRef<number | null>(null);
  const pendingDockPatchRef = useRef<Parameters<typeof updateConfig>[0]>({});
  useEffect(() => () => {
    if (dockSaveTimerRef.current !== null) {
      window.clearTimeout(dockSaveTimerRef.current);
      if (Object.keys(pendingDockPatchRef.current).length > 0) {
        void updateConfig(pendingDockPatchRef.current);
      }
    }
  }, [updateConfig]);

  const dockBaseSize = Math.max(28, Math.min(46, Math.round(config.dockBaseSize ?? 38)));
  const dockMagnification = Math.max(1, Math.min(1.75, Number((config.dockMagnification ?? 1.35).toFixed(2))));
  const isDockCustom = dockBaseSize !== 38 || Math.abs(dockMagnification - 1.35) > 0.005;

  const scheduleDockUpdate = (patch: { dockBaseSize?: number; dockMagnification?: number }) => {
    useSessionStore.setState((state) => ({ config: { ...state.config, ...patch } }));
    pendingDockPatchRef.current = { ...pendingDockPatchRef.current, ...patch };
    if (dockSaveTimerRef.current !== null) window.clearTimeout(dockSaveTimerRef.current);
    dockSaveTimerRef.current = window.setTimeout(() => {
      const toSave = pendingDockPatchRef.current;
      pendingDockPatchRef.current = {};
      dockSaveTimerRef.current = null;
      void safeUpdateConfig(toSave);
    }, 160);
  };

  const resetDockPreferences = () => {
    if (dockSaveTimerRef.current !== null) {
      window.clearTimeout(dockSaveTimerRef.current);
      dockSaveTimerRef.current = null;
    }
    pendingDockPatchRef.current = {};
    useSessionStore.setState((state) => ({
      config: { ...state.config, dockBaseSize: 38, dockMagnification: 1.35 },
    }));
    void safeUpdateConfig({ dockBaseSize: 38, dockMagnification: 1.35 });
  };

  const handleInstallUpdate = async () => {
    try {
      await getOrbitClient().system.installUpdate();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '启动更新安装失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  const handleDownloadUpdate = async () => {
    try {
      await getOrbitClient().system.downloadUpdate();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '下载更新包失败',
        description: err instanceof Error ? err.message : '请检查网络后重试',
      });
    }
  };

  // 更换头像弹窗状态
  const [avatarDialogOpen, setAvatarDialogOpen] = useState(false);
  const [avatarUrlInput, setAvatarUrlInput] = useState('');
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  // 修改密码弹窗状态
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const avatarRequest = useRef(0);
  const passwordRequest = useRef(0);
  const closeAvatarDialog = useCallback(() => {
    avatarRequest.current++;
    setAvatarDialogOpen(false);
    setAvatarUrlInput('');
    setAvatarError(null);
    setAvatarBusy(false);
  }, []);
  const closePasswordDialog = useCallback(() => {
    passwordRequest.current++;
    setPasswordDialogOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    setPasswordBusy(false);
  }, []);

  // 账号切换、登出或卸载时立即关闭并清空头像/改密弹窗与在途请求状态
  useLayoutEffect(() => {
    closeAvatarDialog();
    closePasswordDialog();
    return () => {
      avatarRequest.current++;
      passwordRequest.current++;
    };
  }, [authEpoch, auth.authenticated, auth.profile?.subject, closeAvatarDialog, closePasswordDialog]);

  const isCurrentAccount = () => {
    const current = useSessionStore.getState();
    return current.authEpoch === authEpoch && current.auth.authenticated &&
      current.auth.profile?.subject === auth.profile?.subject;
  };

  const openAvatarDialog = () => {
    setAvatarUrlInput(auth.profile?.avatar ?? '');
    setAvatarDialogOpen(true);
  };

  const updateAvatar = async (avatarUrl?: string | null) => {
    if (avatarBusy || !isCurrentAccount()) return;
    if (avatarUrl === '') {
      setAvatarError('请输入 HTTP 或 HTTPS 图片链接，或上传本地图片。');
      return;
    }
    const request = ++avatarRequest.current;
    const current = () => request === avatarRequest.current && isCurrentAccount();
    let failure = '更新头像链接失败。';
    if (avatarUrl === undefined) {
      failure = '上传头像失败，请重试。';
    } else if (avatarUrl === null) {
      failure = '恢复默认头像失败。';
    }
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const res = avatarUrl === undefined
        ? await getOrbitClient().auth.pickAndUploadAvatar()
        : await getOrbitClient().auth.updateAvatarUrl({ avatarUrl });
      if (!current() || res.cancelled) return;
      if (!res.ok) {
        setAvatarError(res.message || failure);
        return;
      }
      if (res.auth && res.auth.profile?.subject === auth.profile?.subject) setAuthState(res.auth);
      closeAvatarDialog();
      notifyToast(avatarUrl === null ? {
        tone: 'info',
        title: '已恢复默认头像',
        description: '将用姓名的第一个字作为头像。',
      } : {
        tone: 'success',
        title: 'LecSSO 头像已更新',
      });
    } catch (err) {
      if (current()) setAvatarError(err instanceof Error ? err.message : failure);
    } finally {
      if (current()) setAvatarBusy(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (passwordBusy || !isCurrentAccount()) return;
    if (!currentPassword) {
      setPasswordError('请输入当前密码。');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('新密码至少 8 位。');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的新密码不一致。');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('新密码不能与当前密码相同。');
      return;
    }
    const request = ++passwordRequest.current;
    const current = () => request === passwordRequest.current && isCurrentAccount();
    setPasswordBusy(true);
    setPasswordError(null);
    try {
      const res = await getOrbitClient().auth.changePassword({ currentPassword, newPassword });
      if (!current()) return;
      if (res.ok) {
        closePasswordDialog();
        notifyToast({
          tone: 'success',
          title: 'LecSSO 密码已修改',
        });
        return;
      }
      setPasswordError(res.message || '修改密码失败，请检查当前密码是否正确、新密码是否符合要求。');
    } catch (err) {
      if (current()) setPasswordError(err instanceof Error ? err.message : '修改密码失败，请重试。');
    } finally {
      if (current()) setPasswordBusy(false);
    }
  };

  const handleClearCache = async () => {
    await getOrbitClient().storage.clearUserCache();
    notifyToast({
      tone: 'success',
      title: '本地缓存已清理',
      description: '文档访问记录已清空，周报草稿已保留。',
    });
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const res = await getOrbitClient().system.checkUpdate();
      setUpdateInfo(res);
      if (res.stage === DesktopUpdateStage.Error) {
        notifyToast({
          tone: 'error',
          title: '检查更新失败',
          description: '请稍后重试。',
        });
      } else if (res.available) {
        const version = getUpdateVersion(res);
        notifyToast({
          tone: 'info',
          title: version ? `发现新版本 v${version}` : '发现新版本',
        });
      } else {
        notifyToast({
          tone: 'success',
          title: '已是最新版本',
        });
      }
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '检查更新失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const endpoints = getOrbitEndpoints();
  const displayName = auth.profile?.name || auth.profile?.username || '未登录';

  const renderUpdateControls = () => {
    if (updateInfo?.stage === DesktopUpdateStage.Downloaded) {
      return <Button
        variant="primary"
        size="sm"
        onClick={() => void handleInstallUpdate()}
      >
        {updateInfo.canAutoInstall ? '重启以更新' : '打开安装包更新'}
      </Button>;
    }
    if (updateInfo?.available) {
      const renderUpdateProgress = () => {
        if (updateInfo.stage === DesktopUpdateStage.Downloading) {
          if ((updateInfo.progressPercent ?? 0) >= 95 && updateInfo.canAutoInstall) {
            return '准备更新包…';
          }
          return `下载中 ${updateInfo.progressPercent ?? 0}%`;
        }
        return latestVersion ? `下载 v${latestVersion}` : '下载更新';
      };
      return <Button
        variant="primary"
        size="sm"
        icon={<Download size={14} />}
        aria-busy={updateInfo.stage === 'downloading'} disabled={updateInfo.stage === 'downloading'}
        onClick={() => void handleDownloadUpdate()}
      >
        {renderUpdateProgress()}
      </Button>;
    }
    return <Button
      variant="default"
      size="sm"
      icon={<RefreshCw size={14} />}
      aria-busy={checkingUpdate} disabled={checkingUpdate}
      onClick={() => void handleCheckUpdate()}
    >
      检查更新
    </Button>;
  };
  const resolveSettingsPage = () => {
    if (auth.authenticated) {
      return `${auth.profile?.username ?? auth.profile?.subject ?? ''} · ${
                        orbitRoleLabel(auth)
        }`;
    }
    return `身份中心：${endpoints.ssoEndpoint}`;
  };
  return (
    <div className={styles.page}>
      <SettingsHeader
        auth={auth}
        identity={identity}
        onOpenAdmin={() => setActiveTab(OrbitNavKey.CaptainAdmin)}
      />

      <SettingsNavigation value={category} onChange={settingsCategory => useSessionStore.setState({ settingsCategory })} />

      <AccountSettingsPanel
        category={category}
        auth={auth}
        identity={identity}
        displayName={displayName}
        identityDescription={resolveSettingsPage()}
        onOpenAvatarDialog={openAvatarDialog}
        onOpenPasswordDialog={() => setPasswordDialogOpen(true)}
        onSignOut={() => void signOut()}
        onOpenLogin={() => setLoginModalOpen(true)}
      />

      <AppearanceSettingsPanel
        category={category}
        theme={theme}
        config={config}
        feverThreshold={feverThreshold}
        isDockCustom={isDockCustom}
        dockBaseSize={dockBaseSize}
        dockMagnification={dockMagnification}
        safeUpdateConfig={safeUpdateConfig}
        scheduleDockUpdate={scheduleDockUpdate}
        resetDockPreferences={resetDockPreferences}
      />

      <RemindersSettingsPanel
        category={category}
        config={config}
        safeUpdateConfig={safeUpdateConfig}
      />

      <SettingsPanel id="pet" current={category} key={`pet:${identity}`}>
        <OfficialOverlayControl appId={OFFICIAL_DESKTOP_PET_ID} active={category === 'pet'} />
        <PushBotPetCard active={category === 'pet'} />
      </SettingsPanel>

      <StorageSettingsPanel
        category={category}
        updateInfo={updateInfo}
        updateControls={renderUpdateControls()}
        onOpenChangelog={() => setChangelogDialogOpen(true)}
        onOpenClearCache={() => setClearCacheOpen(true)}
      />

      <OrbitAlertDialog open={category === 'storage' && clearCacheOpen} onOpenChange={setClearCacheOpen} requireSlideToConfirm
        title="清理本地缓存" description="将清空本机缓存和文档访问记录，保留周报草稿。"
        confirmLabel="清理缓存" onConfirm={handleClearCache} />
      {category === 'storage' && <UpdateChangelogDialog
        key={`changelog:${identity}`}
        open={changelogDialogOpen}
        onOpenChange={setChangelogDialogOpen}
        mode={updateInfo?.available ? 'update' : 'history'}
        version={updateInfo?.available ? latestVersion : currentVersion}
        previousVersion={updateInfo?.available ? updateInfo.currentVersion : undefined}
        publishedAt={updateInfo?.publishedAt}
        releaseUrl={updateInfo?.releaseUrl}
        rawNotes={updateInfo?.releaseNotes}
        changelog={updateInfo?.available ? updateInfo.changelog : undefined}
        updateInfo={updateInfo?.available ? updateInfo : undefined}
      />}

      <AvatarSettingsDialog
        open={category === 'account' && avatarDialogOpen}
        dismissible={!avatarBusy}
        onClose={closeAvatarDialog}
        auth={auth}
        displayName={displayName}
        avatarUrlInput={avatarUrlInput}
        avatarBusy={avatarBusy}
        avatarError={avatarError}
        onAvatarUrlInputChange={setAvatarUrlInput}
        onUpdateAvatar={updateAvatar}
      />

      <PasswordSettingsDialog
        open={category === 'account' && passwordDialogOpen}
        dismissible={!passwordBusy}
        onClose={closePasswordDialog}
        onSubmit={handleChangePassword}
        currentPassword={currentPassword}
        newPassword={newPassword}
        confirmPassword={confirmPassword}
        passwordBusy={passwordBusy}
        passwordError={passwordError}
        onCurrentPasswordChange={setCurrentPassword}
        onNewPasswordChange={setNewPassword}
        onConfirmPasswordChange={setConfirmPassword}
      />
    </div>
  );
}
