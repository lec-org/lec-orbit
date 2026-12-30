/** 扩展敏感能力授权确认与权限管理弹窗（通用，不含业务 appId）。 */
import type { JSX } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button } from '@lec-space/ui/plain-button';
import { Callout } from '@lec-space/ui/callout';
import { Tag } from '@lec-space/ui/tag';
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';
import {
  extensionScopeDescription,
  extensionScopeLabel,
  isSensitiveExtensionScope,
} from '@shared/extension';
import type {
  MiniAppPermissionScope,
  OrbitAppManifest,
} from '@shared/miniapp';
import type { ExtensionGrantState } from '@shared/extension';
import styles from './ExtensionPermissionDialogs.module.css';

export interface ExtensionPermissionPrompt {
  appId: string;
  appName: string;
  manifest: OrbitAppManifest;
  missingScopes: MiniAppPermissionScope[];
}

export function ExtensionPermissionPromptDialog({
  prompt,
  busy = false,
  error = '',
  onCancel,
  onConfirm,
}: {
  prompt: ExtensionPermissionPrompt | null;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}): JSX.Element {
  return (
    <OrbitModalDialog
      open={Boolean(prompt)}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
      size="md"
      title={prompt ? `授权《${prompt.appName}》扩展能力` : '授权扩展能力'}
      description="以下敏感能力需要当前账号明确授权；同意后才会安装或启动扩展。"
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button variant="primary" size="sm" disabled={busy} onClick={onConfirm}>
            {busy ? '授权中…' : '允许并继续'}
          </Button>
        </>
      }
    >
      {prompt && (
        <div className={styles.body}>
          <div className={styles.scopeList}>
            {prompt.missingScopes.map((scope) => (
              <div key={scope} className={styles.scopeRow}>
                <div className={styles.scopeTitle}>
                  <ShieldCheck size={14} aria-hidden="true" />
                  <strong>{extensionScopeLabel(scope)}</strong>
                  <Tag size="sm" tone="warning">敏感能力</Tag>
                </div>
                <span className={styles.scopeDesc}>{extensionScopeDescription(scope)}</span>
              </div>
            ))}
          </div>
          {error && <Callout tone="danger">{error}</Callout>}
        </div>
      )}
    </OrbitModalDialog>
  );
}

export function ExtensionPermissionsDialog({
  open,
  appId,
  appName,
  manifest,
  state,
  busy = false,
  error = '',
  onOpenChange,
  onGrant,
  onRevoke,
}: {
  open: boolean;
  appId: string;
  appName: string;
  manifest: OrbitAppManifest | null;
  state?: ExtensionGrantState;
  busy?: boolean;
  error?: string;
  onOpenChange: (open: boolean) => void;
  onGrant?: (appId: string, scopes: MiniAppPermissionScope[]) => void;
  onRevoke?: (appId: string, scopes: MiniAppPermissionScope[]) => void;
}): JSX.Element {
  const scopes = manifest?.permissions?.scopes ?? [];
  const granted = state?.grantedScopes ?? [];
  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      size="md"
      title={`《${appName}》扩展权限`}
      description="敏感能力需要单独授权；普通能力随扩展声明提供，无需单独确认。"
      footer={
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      }
    >
      <div className={styles.body}>
        {manifest ? (
          <div className={styles.scopeList}>
            {scopes.length === 0 && <span className={styles.scopeDesc}>该扩展未声明任何能力。</span>}
            {scopes.map((scope) => {
              const sensitive = isSensitiveExtensionScope(scope);
              const isGranted = granted.includes(scope);
              const handleGrant = () => onGrant?.(appId, [scope]);
              const handleRevoke = () => onRevoke?.(appId, [scope]);
              return (
                <div key={scope} className={styles.scopeRow}>
                  <div className={styles.scopeTitle}>
                    <strong>{extensionScopeLabel(scope)}</strong>
                    <Tag size="sm" tone={sensitive ? 'warning' : 'neutral'}>
                      {sensitive ? '敏感能力' : '普通能力'}
                    </Tag>
                    {sensitive && (
                      <Tag size="sm" tone={isGranted ? 'success' : 'neutral'}>
                        {isGranted ? '已授权' : '未授权'}
                      </Tag>
                    )}
                  </div>
                  <span className={styles.scopeDesc}>{extensionScopeDescription(scope)}</span>
                  {sensitive && (
                    <div className={styles.scopeActions}>
                      {isGranted ? (
                        <Button variant="destructive" size="sm" disabled={busy} onClick={handleRevoke}>
                          撤销授权
                        </Button>
                      ) : (
                        <Button variant="secondary" size="sm" disabled={busy} onClick={handleGrant}>
                          授权
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <span className={styles.scopeDesc}>未找到扩展能力清单。</span>
        )}
        {error && <Callout tone="danger">{error}</Callout>}
      </div>
    </OrbitModalDialog>
  );
}
