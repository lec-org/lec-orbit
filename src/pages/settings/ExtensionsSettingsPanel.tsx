import { useMemo, type JSX } from 'react';
import { Callout } from '@lec-space/ui/callout';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import { useHubStore, useSessionStore } from '@/stores/useOrbitStore';
import { isManageableExtensionRecord } from '@/pages/hub/hubExtensionUx';
import { ExtensionManagementPanel } from './ExtensionManagementPanel';
import { SettingsPanel } from './SettingsNavigation';
import styles from './Settings.module.css';

export function ExtensionsSettingsPanel({
  category,
}: {
  category: SettingsCategory;
}): JSX.Element {
  const signedIn = useSessionStore((state) => state.auth.authenticated);
  const hubInstalled = useHubStore((state) => state.hubInstalled);
  const extensions = useMemo(
    () => hubInstalled.filter((record) => isManageableExtensionRecord(record)),
    [hubInstalled],
  );
  const resolveContent = () => {
    if (!signedIn) {
      return (
        <Callout tone="info">
          登录 LecSSO 后可授权、启用和管理已安装扩展。
        </Callout>
      );
    }
    if (extensions.length === 0) {
      return (
        <Callout tone="info">
          尚未安装任何扩展。可在工坊的「扩展」分区安装扩展，安装后会在这里统一启停、打开和配置权限。
        </Callout>
      );
    }
    return <ExtensionManagementPanel active={category === 'extensions'} />;
  };
  return (
    <SettingsPanel id="extensions" current={category}>
      <section aria-labelledby="extensions-title" className={styles.sectionStack}>
        <h2 className={styles.groupTitle} id="extensions-title">扩展管理</h2>
        {resolveContent()}
      </section>
    </SettingsPanel>
  );
}
