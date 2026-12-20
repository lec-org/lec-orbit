import type { JSX } from 'react';
import { Card } from '@lec-space/ui/plain-card';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { GlassButton } from '@lec-space/ui/button';
import { Tag } from '@lec-space/ui/tag';
import { Camera, KeyRound, LogOut } from 'lucide-react';
import type { AuthState } from '@shared/ipc';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import { SocialBindingsCard } from './SocialBindingsCard';
import { SettingsPanel } from './SettingsNavigation';
import styles from './Settings.module.css';

export function AccountSettingsPanel({
  category,
  auth,
  identity,
  displayName,
  identityDescription,
  onOpenAvatarDialog,
  onOpenPasswordDialog,
  onSignOut,
  onOpenLogin,
}: {
  category: SettingsCategory;
  auth: AuthState & { permissionsPending?: boolean };
  identity: string;
  displayName: string;
  identityDescription: string;
  onOpenAvatarDialog: () => void;
  onOpenPasswordDialog: () => void;
  onSignOut: () => Promise<void> | void;
  onOpenLogin: () => void;
}): JSX.Element {
  return (
      <SettingsPanel id="account" current={category}>
        <Card>
          <div className={styles.accountRow}>
            <div className={styles.accountLeft}>
              {auth.authenticated ? (
                <button
                  type="button"
                  className={styles.avatarButton}
                  title="点击更换头像"
                  onClick={onOpenAvatarDialog}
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
                  {identityDescription}
                </div>
              </div>
            </div>
            {auth.authenticated ? (
              <div className={styles.accountActions}>
                <Button
                  variant="default"
                  size="sm"
                  icon={<Camera size={14} />}
                  onClick={onOpenAvatarDialog}
                >
                  更换头像
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<KeyRound size={14} />}
                  onClick={() => onOpenPasswordDialog()}
                >
                  修改密码
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<LogOut size={14} />}
                  onClick={() => void onSignOut()}
                >
                  退出登录
                </Button>
              </div>
            ) : (
              <GlassButton material="tinted" onClick={() => onOpenLogin()}>
                立即登录
              </GlassButton>
            )}
          </div>
        </Card>

        {auth.authenticated && <SocialBindingsCard key={identity} active={category === 'account'} />}
      </SettingsPanel>
  );
}
