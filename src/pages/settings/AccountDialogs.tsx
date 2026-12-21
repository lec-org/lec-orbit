import type { FormEvent, JSX } from 'react';
import { OrbitModalDialog } from '@/components/ui';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { Input } from '@lec-space/ui/input';
import { PasswordInput } from '@lec-space/ui/password-input';
import { Callout } from '@lec-space/ui/callout';
import { Upload } from '@lec-space/icons';
import type { AuthState } from '@shared/ipc';
import styles from './Settings.module.css';

export function AvatarSettingsDialog({
  open,
  dismissible,
  onClose,
  auth,
  displayName,
  avatarUrlInput,
  avatarBusy,
  avatarError,
  onAvatarUrlInputChange,
  onUpdateAvatar,
}: {
  open: boolean;
  dismissible: boolean;
  onClose: () => void;
  auth: AuthState & { permissionsPending?: boolean };
  displayName: string;
  avatarUrlInput: string;
  avatarBusy: boolean;
  avatarError: string | null;
  onAvatarUrlInputChange: (value: string) => void;
  onUpdateAvatar: (avatarUrl?: string | null) => Promise<void> | void;
}): JSX.Element {
  return (
      <OrbitModalDialog
        open={open} dismissible={dismissible}
        onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}
        size="sm"
        title="更换 LecSSO 头像"
        description="新头像会同步到 Orbit、LecPunch 和工作室的其他应用。"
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
                onClick={() => void onUpdateAvatar()}
              >
                上传本地图片
              </Button>
              <span className={styles.dialogHint}>支持 PNG、JPG、WebP、GIF 和 BMP，最大 10 MB</span>
            </div>
          </div>

          <form className={styles.dialogForm} onSubmit={(event) => { event.preventDefault(); void onUpdateAvatar(avatarUrlInput.trim()); }}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>或输入图片链接（HTTP 或 HTTPS）</span>
              <Input
                placeholder="https://..."
                value={avatarUrlInput}
                onValueChange={onAvatarUrlInputChange}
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
                  onClick={() => void onUpdateAvatar(null)}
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
                  onClick={onClose}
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
  );
}

export function PasswordSettingsDialog({
  open,
  dismissible,
  onClose,
  onSubmit,
  currentPassword,
  newPassword,
  confirmPassword,
  passwordBusy,
  passwordError,
  onCurrentPasswordChange,
  onNewPasswordChange,
  onConfirmPasswordChange,
}: {
  open: boolean;
  dismissible: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  passwordBusy: boolean;
  passwordError: string | null;
  onCurrentPasswordChange: (value: string) => void;
  onNewPasswordChange: (value: string) => void;
  onConfirmPasswordChange: (value: string) => void;
}): JSX.Element {
  return (
      <OrbitModalDialog
        open={open} dismissible={dismissible}
        onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}
        size="sm"
        title="修改 LecSSO 登录密码"
      >
        <form className={styles.dialogForm} onSubmit={onSubmit}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>当前密码</span>
            <PasswordInput
              value={currentPassword}
              onValueChange={onCurrentPasswordChange}
              autoComplete="current-password"
              disabled={passwordBusy}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>新密码</span>
            <PasswordInput
              placeholder="至少 8 位，建议包含字母与数字"
              value={newPassword}
              onValueChange={onNewPasswordChange}
              autoComplete="new-password"
              disabled={passwordBusy}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>确认新密码</span>
            <PasswordInput
              value={confirmPassword}
              onValueChange={onConfirmPasswordChange}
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
                onClick={onClose}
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
  );
}
