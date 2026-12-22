import type { JSX } from 'react';
import { GlassButton } from '@lec-space/ui/button';
import { ShieldCheck } from 'lucide-react';
import type { AuthState } from '@shared/ipc';
import { canAccessAdminWorkspace } from '@shared/permissions';
import { SubmitReportDialog } from '@/components/SubmitReportDialog';
import styles from './Settings.module.css';

export function SettingsHeader({ auth, identity, onOpenAdmin }: {
  auth: AuthState & { permissionsPending?: boolean };
  identity: string;
  onOpenAdmin: () => void;
}): JSX.Element {
  return (
      <header className={styles.header}>
        <h1 className={styles.heading}>设置</h1>
        {auth.authenticated && <SubmitReportDialog key={identity} />}
        {canAccessAdminWorkspace(auth) && (
          <GlassButton
            material="tinted"
            size="sm"
            iconPosition="start" icon={<ShieldCheck size={14} />}
            onClick={() => onOpenAdmin()}
          >
            前往管理中心
          </GlassButton>
        )}
      </header>

  );
}
