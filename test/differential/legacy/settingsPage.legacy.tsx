// AUTO-GENERATED from 24707b1:src/pages/settings/index.tsx by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
import { DesktopUpdateStage } from '../../../src/shared/business-enums';
import { canAccessAdminWorkspace, orbitRoleLabel } from '@shared/permissions';
import { OrbitNavKey } from '../../../src/shared/business-enums';
import { GlassButton } from '@lec-space/ui/button';
import { GlassSlider } from '@lec-space/ui/slider';
import { PasswordInput } from '@lec-space/ui/password-input';
import { Tag } from '@lec-space/ui/tag';
import { GlassSwitch } from '@lec-space/ui/switch';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Callout } from '@lec-space/ui/callout';
import { Input } from '@lec-space/ui/input';
import { OrbitAlertDialog, OrbitModalDialog } from '@/components/ui';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
import { Avatar } from '@lec-space/ui/avatar';
/** 偏好设置页：账号与身份管理（复用 Logto Account API 换头像与改密码）、外观主题、托盘、快捷键与缓存更新。 */
import { SubmitReportDialog } from '@/components/SubmitReportDialog';
import { GlobalShortcutSettings } from '@/pages/settings/GlobalShortcutSettings';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type JSX } from 'react';

import {
  Download,
  LogOut,
  RefreshCw,
  Trash2,
  Upload,
} from '@lec-space/icons';
import { Check, Camera, KeyRound, ShieldCheck, Sparkles } from 'lucide-react';
import { getOrbitEndpoints } from '@shared/env';
import type {
  FloatingBallTheme,
  FloatingBallVisual,
  ThemePreference,
} from '@shared/ipc';
import { UpdateChangelogDialog } from '@/components/UpdateChangelogDialog';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { backdropPresets, resolveBackdropPreset, type BackdropTheme } from '@/components/ui/backdropPresets';
import { PushBotPetCard } from '../../../src/pages/settings/PushBotPetCard';
import { SocialBindingsCard } from '../../../src/pages/settings/SocialBindingsCard';
import { SettingsNavigation, SettingsPanel } from '../../../src/pages/settings/SettingsNavigation';
import styles from '../../../src/pages/settings/Settings.module.css';

// 任务管理器可以在 Orbit 运行时更改启动项。只同步这一项，保留尚未落盘的偏好预览。
async function refreshWindowsAutoLaunch() {
  const client = getOrbitClient();
  if (client.platform !== 'win32') return;
  try {
    const { autoLaunch, autoLaunchUnavailable } = await client.system.getConfig();
    useOrbitStore.setState(({ config }) => ({ config: { ...config, autoLaunch, autoLaunchUnavailable } }));
  } catch (err) {
    useOrbitStore.setState(({ config }) => ({ config: { ...config, autoLaunchUnavailable: true } }));
    notifyToast({
      tone: 'error', title: '无法读取 Windows 启动项',
      description: err instanceof Error ? err.message : '请稍后重试',
    });
  }
}

export function SettingsPage({ theme }: { theme: BackdropTheme }): JSX.Element {
  const authEpoch = useOrbitStore((s) => s.authEpoch);
  const auth = useOrbitStore((s) => s.auth);
  const category = useOrbitStore((s) => s.settingsCategory);
  const identity = `${authEpoch}:${auth.authenticated}:${auth.profile?.subject ?? ''}`;
  const config = useOrbitStore((s) => s.config);
  const feverThreshold = useOrbitStore((s) => s.feverThreshold);
  const updateConfig = useOrbitStore((s) => s.updateConfig);
  const setAuthState = useOrbitStore((s) => s.setAuthState);
  const signOut = useOrbitStore((s) => s.signOut);
  const setLoginModalOpen = useOrbitStore((s) => s.setLoginModalOpen);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);

  const updateInfo = useOrbitStore((s) => s.updateInfo);
  const setUpdateInfo = useOrbitStore((s) => s.setUpdateInfo);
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
    useOrbitStore.setState((state) => ({ config: { ...state.config, ...patch } }));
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
    useOrbitStore.setState((state) => ({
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
    const current = useOrbitStore.getState();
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
      setAvatarError('请输入有效的 HTTP/HTTPS 图片链接，或直接点击上方上传本地图片。');
      return;
    }
    const request = ++avatarRequest.current;
    const current = () => request === avatarRequest.current && isCurrentAccount();
    let failure = '更新头像链接失败。';
    if (avatarUrl === undefined) {
      failure = '上传头像失败，请重试。';
    } else if (avatarUrl === null) {
      failure = '清空头像失败。';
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
        description: 'LecSSO 头像已清空，将显示姓名首字头像。',
      } : {
        tone: 'success',
        title: '头像已更新',
        description: res.message || '新头像已同步至 LecSSO 统一身份中心。',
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
      setPasswordError('新密码长度至少 8 位。');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的新密码不一致，请重新确认。');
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
          title: '密码已修改',
          description: res.message || '新密码已同步至 LecSSO 统一身份中心。',
        });
        return;
      }
      setPasswordError(res.message || '修改密码失败，请核对当前密码与密码复杂度要求。');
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
      description: '已清空接口缓存与文档访问记录，周报草稿保持完好。',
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
          description: '无法连接更新源，请检查网络后稍后重试。',
        });
      } else if (res.available) {
        notifyToast({
          tone: 'info',
          title: `发现新版本 v${res.latestVersion}`,
          description: '可在下方点击下载并在完成后重启安装。',
        });
      } else {
        notifyToast({
          tone: 'success',
          title: '已是最新版本',
          description: `当前版本 v${res.currentVersion}`,
        });
      }
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '检查更新失败',
        description: err instanceof Error ? err.message : '无法连接更新源，请稍后重试。',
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
        return `下载 v${updateInfo.latestVersion}`;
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
      <header className={styles.header}>
        <h1 className={styles.heading}>设置</h1>
        {auth.authenticated && <SubmitReportDialog key={identity} />}
        {canAccessAdminWorkspace(auth) && (
          <GlassButton
            material="tinted"
            size="sm"
            iconPosition="start" icon={<ShieldCheck size={14} />}
            onClick={() => setActiveTab(OrbitNavKey.CaptainAdmin)}
          >
            前往管理中心
          </GlassButton>
        )}
      </header>

      <SettingsNavigation value={category} onChange={settingsCategory => useOrbitStore.setState({ settingsCategory })} />

      <SettingsPanel id="account" current={category}>
        <Card>
          <div className={styles.accountRow}>
            <div className={styles.accountLeft}>
              {auth.authenticated ? (
                <button
                  type="button"
                  className={styles.avatarButton}
                  title="点击更换头像"
                  onClick={openAvatarDialog}
                >
                  <Avatar src={auth.profile?.avatar} alt={displayName} fallback={displayName.slice(0, 1)} size="lg" />
                  <span className={styles.avatarBadge} aria-hidden="true">
                    <Camera size={12} />
                  </span>
                </button>
              ) : (
                <Avatar alt="未登录" fallback={("未登录").slice(0, 1)} size="lg" />
              )}
              <div>
                <div className={styles.accountNameRow}>
                  <span className={styles.accountName}>
                    {auth.authenticated ? displayName : '尚未登录'}
                  </span>
                  <Tag tone={auth.authenticated ? 'brand' : 'neutral'}>LecSSO</Tag>
                </div>
                <div className={styles.accountMeta}>
                  {resolveSettingsPage()}
                </div>
              </div>
            </div>
            {auth.authenticated ? (
              <div className={styles.accountActions}>
                <Button
                  variant="default"
                  size="sm"
                  icon={<Camera size={14} />}
                  onClick={openAvatarDialog}
                >
                  更换头像
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<KeyRound size={14} />}
                  onClick={() => setPasswordDialogOpen(true)}
                >
                  修改密码
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<LogOut size={14} />}
                  onClick={() => void signOut()}
                >
                  退出登录
                </Button>
              </div>
            ) : (
              <GlassButton material="tinted" onClick={() => setLoginModalOpen(true)}>
                立即登录
              </GlassButton>
            )}
          </div>
        </Card>

        {auth.authenticated && <SocialBindingsCard key={identity} active={category === 'account'} />}
      </SettingsPanel>

      <SettingsPanel id="appearance" current={category}>
        <section aria-labelledby="appearance-title">
          <h2 className={styles.groupTitle} id="appearance-title">界面与底板</h2>
          <div className={styles.settingGrid}>
            <div className={`${styles.settingTile} ${styles.themeTile}`}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>界面主题</div>
                <div className={styles.settingDesc}>跟随系统或固定浅色 / 深色玻璃外观</div>
              </div>
              <SegmentedControl aria-label="界面主题"
                value={config.theme}
                onValueChange={(v) => void safeUpdateConfig({ theme: v as ThemePreference })}
                options={[
                  { value: 'system', label: '跟随' },
                  { value: 'light', label: '浅色' },
                  { value: 'dark', label: '深色' },
                ]}
              />
            </div>

            <div className={styles.backdropBlock} role="group" aria-labelledby="backdrop-title">
              <div id="backdrop-title" className={styles.settingTitle}>窗口底板</div>
              <div className={styles.presetGrid}>
                {Object.values(backdropPresets).map(preset => {
                  const activePreset = resolveBackdropPreset(config.backdropPreset);
                  return (
                  <button key={preset.id} type="button" className={styles.presetCard} aria-pressed={activePreset === preset.id}
                    onClick={() => void safeUpdateConfig({ backdropPreset: preset.id })}>
                    <span className={styles.presetPreview} style={{ background: theme === 'dark' ? preset.previewDark : preset.previewLight }} />
                    <span className={styles.presetText}><strong>{preset.name}</strong><small>{preset.description}</small></span>
                    {activePreset === preset.id && <Check className={styles.presetCheck} size={14} aria-hidden="true" />}
                  </button>
                  );
                })}
              </div>
            </div>
            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>底板柔缓流动</span>}
              description={<span className={styles.settingDesc}>
                {backdropPresets[resolveBackdropPreset(config.backdropPreset)].supportsMotion
                  ? '前台流光缓缓移动，并实时折射进导航玻璃。切至后台自动暂停。'
                  : '当前为静态底板。此偏好会在切换至流光底板时生效。'}
              </span>}
              checked={config.backdropMotion ?? true} onCheckedChange={(checked) => void safeUpdateConfig({ backdropMotion: checked })} />

            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>狂热打卡符文火焰</span>}
              description={<span className={styles.settingDesc}>同时在岗达 {feverThreshold} 人时显示动画，关闭不影响加成</span>}
              checked={config.frenzyFlamesEnabled}
              onCheckedChange={(checked) => void safeUpdateConfig({ frenzyFlamesEnabled: checked })}
            />
          </div>
        </section>

        <section aria-labelledby="desktop-title">
          <h2 className={styles.groupTitle} id="desktop-title">程序坞与桌面行为</h2>
          <div className={styles.settingGrid}>
            <div className={styles.dockBlock} role="group" aria-labelledby="dock-prefs-title">
              <div className={styles.dockBlockHeader}>
                <div>
                  <div id="dock-prefs-title" className={styles.settingTitle}>程序坞（Dock）</div>
                  <div className={styles.settingDesc}>实时调节左侧竖版 Dock 图标大小与悬停波峰放大倍率（矮窗时自动适配高度）</div>
                </div>
                {isDockCustom && (
                  <Button variant="ghost" size="sm" onClick={resetDockPreferences}>恢复默认</Button>
                )}
              </div>
              <div className={styles.dockSliderGrid}>
                <div className={styles.dockSliderCol}>
                  <div className={styles.dockSliderHead}>
                    <span className={styles.dockSliderLabel}>大小</span>
                    <span className={styles.dockSliderValue}>{dockBaseSize} px</span>
                  </div>
                  <GlassSlider
                    size="sm"
                    label="程序坞大小"
                    showValue={false}
                    min={28}
                    max={46}
                    step={2}
                    value={dockBaseSize}
                    onValueChange={(next) => scheduleDockUpdate({ dockBaseSize: Math.round(next) })}
                  />
                  <div className={styles.dockScaleTicks} aria-hidden="true">
                    <span>小</span>
                    <span>大</span>
                  </div>
                </div>

                <div className={styles.dockSliderCol}>
                  <div className={styles.dockSliderHead}>
                    <span className={styles.dockSliderLabel}>放大</span>
                    <span className={styles.dockSliderValue}>
                      {dockMagnification <= 1.005 ? '关闭' : `${dockMagnification.toFixed(2)}×`}
                    </span>
                  </div>
                  <GlassSlider
                    size="sm"
                    label="程序坞放大"
                    showValue={false}
                    min={1}
                    max={1.75}
                    step={0.05}
                    value={dockMagnification}
                    onValueChange={(next) => scheduleDockUpdate({ dockMagnification: Number(next.toFixed(2)) })}
                  />
                  <div className={styles.dockScaleTicksThree} aria-hidden="true">
                    <span>关闭</span>
                    <span>小</span>
                    <span>大</span>
                  </div>
                </div>
              </div>
            </div>

            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>关闭时最小化到托盘</span>}
              description={<span className={styles.settingDesc}>保持打卡计时与通知常驻后台运行</span>}
              checked={config.closeToTray}
              onCheckedChange={(checked) => void safeUpdateConfig({ closeToTray: checked })}
            />

            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>开机自动启动</span>}
              description={<span className={styles.settingDesc}>{config.autoLaunchUnavailable
                ? '无法确认 Windows 启动项状态，切回此窗口可重试'
                : '打包安装后生效，便于日常考勤与 SSO 授权'}</span>}
              disabled={config.autoLaunchUnavailable}
              checked={config.autoLaunch}
              onCheckedChange={(checked) => void safeUpdateConfig({ autoLaunch: checked })}
            />
          </div>
        </section>
      </SettingsPanel>

      <SettingsPanel id="reminders" current={category}>
        <section aria-labelledby="reminders-title">
          <h2 className={styles.groupTitle} id="reminders-title">悬浮球与提醒</h2>
          <div className={styles.settingGrid}>
            <div className={styles.floatingBlock} role="group" aria-labelledby="floating-prefs-title">
              <div className={styles.floatingBlockHeader}>
                <div className={styles.settingTileInfo}>
                  <div id="floating-prefs-title" className={styles.settingTitle}>桌面打卡悬浮球</div>
                  <div className={styles.settingDesc}>最小化或隐藏到托盘时浮现，回主窗自动收起</div>
                </div>
                <GlassSwitch
                  size="md"
                  aria-label="桌面打卡悬浮球"
                  checked={config.floatingBallEnabled}
                  onCheckedChange={(checked) => void safeUpdateConfig({ floatingBallEnabled: checked })}
                />
              </div>

              <div className={styles.floatingSubGrid}>
                <div className={styles.floatingSubCol}>
                  <div className={styles.floatingSubRow}>
                    <div className={styles.floatingReminderHead}>
                      <span className={styles.floatingSubLabel}>靠边自动隐藏</span>
                      <GlassSwitch
                        size="sm"
                        aria-label="靠边自动隐藏"
                        checked={config.floatingBallAutoHide ?? true}
                        onCheckedChange={(checked) => void safeUpdateConfig({ floatingBallAutoHide: checked })}
                      />
                    </div>
                    <span className={styles.settingDesc}>拖至左、右或顶边时自动缩进，悬停即可唤醒</span>
                  </div>

                  <div className={styles.floatingSubRow}>
                    <span className={styles.floatingSubLabel}>常态样式</span>
                    <SegmentedControl
                      aria-label="悬浮球常态样式"
                      value={config.floatingBallVisual ?? 'companion'}
                      onValueChange={(v) => void safeUpdateConfig({ floatingBallVisual: v as FloatingBallVisual })}
                      options={[
                        { value: 'companion', label: '动态桌宠' },
                        { value: 'minimal', label: '极简时间' },
                      ]}
                    />
                  </div>

                  <div className={styles.floatingSubRow}>
                    <span className={styles.floatingSubLabel}>球体配色</span>
                    <SegmentedControl
                      aria-label="悬浮球球体配色"
                      value={config.floatingBallTheme ?? 'auto'}
                      onValueChange={(v) => void safeUpdateConfig({ floatingBallTheme: v as FloatingBallTheme })}
                      options={[
                        { value: 'auto', label: '跟随' },
                        { value: 'dark', label: '深色' },
                        { value: 'light', label: '浅色' },
                      ]}
                    />
                  </div>

                  <div className={styles.floatingSubRow}>
                    <div className={styles.floatingReminderHead}>
                      <span className={styles.floatingSubLabel}>久坐提醒</span>
                      <GlassSwitch
                        size="sm"
                        aria-label="久坐提醒"
                        checked={config.sedentaryReminderEnabled ?? true}
                        onCheckedChange={(checked) => void safeUpdateConfig({ sedentaryReminderEnabled: checked })}
                      />
                    </div>
                    <SegmentedControl
                      aria-label="久坐提醒间隔"
                      value={String(config.sedentaryReminderMinutes ?? 60)}
                      onValueChange={(v) => void safeUpdateConfig({ sedentaryReminderMinutes: Number(v) })}
                      options={[
                        { value: '30', label: '30分' },
                        { value: '45', label: '45分' },
                        { value: '60', label: '60分' },
                        { value: '90', label: '90分' },
                      ]}
                    />
                  </div>
                </div>

                <div className={styles.floatingSubCol}>
                  <div className={styles.floatingSubRow}>
                    <div className={styles.floatingReminderHead}>
                      <span className={styles.floatingSubLabel}>饮水提醒</span>
                      <GlassSwitch
                        size="sm"
                        aria-label="饮水提醒"
                        checked={config.hydrationReminderEnabled ?? true}
                        onCheckedChange={(checked) => void safeUpdateConfig({ hydrationReminderEnabled: checked })}
                      />
                    </div>
                    <SegmentedControl
                      aria-label="饮水提醒间隔"
                      value={String(config.hydrationReminderMinutes ?? 45)}
                      onValueChange={(v) => void safeUpdateConfig({ hydrationReminderMinutes: Number(v) })}
                      options={[
                        { value: '30', label: '30分' },
                        { value: '45', label: '45分' },
                        { value: '60', label: '60分' },
                        { value: '90', label: '90分' },
                      ]}
                    />
                  </div>

                  <div className={styles.floatingSubRow}>
                    <span className={styles.floatingSubLabel}>每日饮水目标</span>
                    <SegmentedControl
                      aria-label="每日饮水目标"
                      value={String(config.hydrationDailyGoalMl ?? 2000)}
                      onValueChange={(v) => void safeUpdateConfig({ hydrationDailyGoalMl: Number(v) })}
                      options={[
                        { value: '1500', label: '1.5L' },
                        { value: '2000', label: '2.0L' },
                        { value: '2500', label: '2.5L' },
                        { value: '3000', label: '3.0L' },
                      ]}
                    />
                  </div>

                  <div className={styles.floatingSubRow}>
                    <span className={styles.floatingSubLabel}>单次饮水量 (ml)</span>
                    <SegmentedControl
                      aria-label="单次饮水量"
                      value={String(config.hydrationCupMl ?? 250)}
                      onValueChange={(v) => void safeUpdateConfig({ hydrationCupMl: Number(v) })}
                      options={[
                        { value: '150', label: '150' },
                        { value: '200', label: '200' },
                        { value: '250', label: '250' },
                        { value: '350', label: '350' },
                      ]}
                    />
                  </div>
                </div>
              </div>
            </div>

            <GlassSwitch className={`${styles.settingTile} ${styles.reminderTile}`} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>专注日程提醒</span>}
              description={<span className={styles.settingDesc}>按打卡时长与日程发送轻柔桌面通知</span>}
              checked={config.remindersEnabled}
              onCheckedChange={(checked) => void safeUpdateConfig({ remindersEnabled: checked })}
            />

          </div>
        </section>
      </SettingsPanel>

      <SettingsPanel id="pet" current={category} key={`pet:${identity}`}>
        <PushBotPetCard active={category === 'pet'} />
      </SettingsPanel>

      <SettingsPanel id="storage" current={category}>
        <GlobalShortcutSettings />

        <Card>
          <div className={styles.footerRow}>
            <div className={styles.footerLeft}>
              <span className={styles.footerLabel}>存储与版本</span>
              <Tag tone="neutral">v{updateInfo?.currentVersion ?? '0.1.0'}</Tag>
              {updateInfo?.checked && (
                <Tag tone={updateInfo.available ? 'brand' : 'success'}>
                  {updateInfo.available ? `发现新版本 v${updateInfo.latestVersion}` : '已是最新版本'}
                </Tag>
              )}
            </div>
            <div className={styles.footerRight}>
              <Button
                variant="default"
                size="sm"
                icon={<Sparkles size={14} />}
                onClick={() => setChangelogDialogOpen(true)}
              >
                {updateInfo?.available ? `v${updateInfo.latestVersion} 改了啥` : '更新日志'}
              </Button>
              <Button
                variant="default"
                size="sm"
                icon={<Trash2 size={14} />}
                onClick={() => setClearCacheOpen(true)}
              >
                清理缓存
              </Button>
              {renderUpdateControls()}
            </div>
          </div>
        </Card>
      </SettingsPanel>

      <OrbitAlertDialog open={category === 'storage' && clearCacheOpen} onOpenChange={setClearCacheOpen} requireSlideToConfirm
        title="清理本地缓存" description="将清空本机接口缓存与文档访问记录。周报草稿会保留。"
        confirmLabel="清理缓存" onConfirm={handleClearCache} />
      {category === 'storage' && <UpdateChangelogDialog
        key={`changelog:${identity}`}
        open={changelogDialogOpen}
        onOpenChange={setChangelogDialogOpen}
        mode={updateInfo?.available ? 'update' : 'history'}
        version={
          updateInfo?.available && updateInfo.latestVersion
            ? updateInfo.latestVersion
            : (updateInfo?.currentVersion ?? '0.2.0')
        }
        previousVersion={updateInfo?.available ? updateInfo.currentVersion : undefined}
        publishedAt={updateInfo?.publishedAt}
        releaseUrl={updateInfo?.releaseUrl}
        rawNotes={updateInfo?.releaseNotes}
        changelog={updateInfo?.available ? updateInfo.changelog : undefined}
        updateInfo={updateInfo?.available ? updateInfo : undefined}
      />}

      <OrbitModalDialog
        open={category === 'account' && avatarDialogOpen} dismissible={!avatarBusy}
        onOpenChange={(open) => { if (!open) closeAvatarDialog(); }}
        size="sm"
        title="更换 LecSSO 头像"
        description="上传后的头像会通过 LecSSO Account API 同步至 Orbit、LecPunch 与工作室其他应用。"
      >
        <div className={styles.dialogBody}>
          <div className={styles.avatarPreviewRow}>
            <Avatar
              src={avatarUrlInput.trim() || auth.profile?.avatar}
              alt={displayName} fallback={displayName.slice(0, 1)}
              size="lg"
            />
            <div className={styles.avatarPreviewMeta}>
              <Button
                variant="primary"
                icon={<Upload size={15} />}
                aria-busy={avatarBusy} disabled={avatarBusy}
                onClick={() => void updateAvatar()}
              >
                选择本地图片上传
              </Button>
              <span className={styles.dialogHint}>支持 PNG / JPG / WEBP / GIF，最大 10MB</span>
            </div>
          </div>

          <form className={styles.dialogForm} onSubmit={(event) => { event.preventDefault(); void updateAvatar(avatarUrlInput.trim()); }}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>或填写头像图片链接（HTTPS）</span>
              <Input
                placeholder="https://..."
                value={avatarUrlInput}
                onValueChange={setAvatarUrlInput}
                disabled={avatarBusy}
              />
            </label>
            {avatarError && <Callout tone="danger">{avatarError}</Callout>}
            <div className={styles.dialogFooter}>
              {auth.profile?.avatar ? (
                <Button
                  variant="default"
                  size="sm"
                  type="button"

                  disabled={avatarBusy}
                  onClick={() => void updateAvatar(null)}
                >
                  恢复默认
                </Button>
              ) : (
                <span />
              )}
              <div className={styles.dialogFooterRight}>
                <Button
                  variant="default"
                  size="sm"
                  type="button"
                  disabled={avatarBusy}
                  onClick={closeAvatarDialog}
                >
                  取消
                </Button>
                <Button variant="primary" size="sm" type="submit" aria-busy={avatarBusy} disabled={avatarBusy}>
                  保存链接
                </Button>
              </div>
            </div>
          </form>
        </div>
      </OrbitModalDialog>

      <OrbitModalDialog
        open={category === 'account' && passwordDialogOpen} dismissible={!passwordBusy}
        onOpenChange={(open) => { if (!open) closePasswordDialog(); }}
        size="sm"
        title="修改 LecSSO 登录密码"
        description="将先校验当前密码，再按 LecSSO 安全策略更新你的统一身份密码。"
      >
        <form className={styles.dialogForm} onSubmit={handleChangePassword}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>当前密码</span>
            <PasswordInput

placeholder="输入当前登录密码"
              value={currentPassword}
              onValueChange={setCurrentPassword}
              autoComplete="current-password"
              disabled={passwordBusy}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>新密码</span>
            <PasswordInput

placeholder="至少 8 位，建议包含字母与数字"
              value={newPassword}
              onValueChange={setNewPassword}
              autoComplete="new-password"
              disabled={passwordBusy}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>确认新密码</span>
            <PasswordInput

placeholder="再次输入新密码"
              value={confirmPassword}
              onValueChange={setConfirmPassword}
              autoComplete="new-password"
              disabled={passwordBusy}
            />
          </label>
          {passwordError && <Callout tone="danger">{passwordError}</Callout>}
          <div className={styles.dialogFooter}>
            <span />
            <div className={styles.dialogFooterRight}>
              <Button
                variant="default"
                size="sm"
                type="button"
                disabled={passwordBusy}
                onClick={closePasswordDialog}
              >
                取消
              </Button>
              <Button variant="primary" size="sm" type="submit" aria-busy={passwordBusy} disabled={passwordBusy}>
                确认修改
              </Button>
            </div>
          </div>
        </form>
      </OrbitModalDialog>
    </div>
  );
}
