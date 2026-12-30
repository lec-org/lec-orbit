import { useMemo, type JSX } from 'react';
import { Card } from '@lec-space/ui/plain-card';
import { Callout } from '@lec-space/ui/callout';
import { GlassSwitch } from '@lec-space/ui/switch';
import type { OrbitConfigSnapshot, OrbitConfigPatch } from '@shared/ipc';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import { useHubStore } from '@/stores/useOrbitStore';
import { manifestSensitiveScopes } from '@shared/extension';
import { SettingsPanel } from './SettingsNavigation';
import styles from './Settings.module.css';

export function RemindersSettingsPanel({
  category,
  config,
  safeUpdateConfig,
}: {
  category: SettingsCategory;
  config: OrbitConfigSnapshot;
  safeUpdateConfig: (patch: OrbitConfigPatch) => Promise<void>;
}): JSX.Element {
  const hubInstalled = useHubStore((state) => state.hubInstalled);
  const reminderExtensions = useMemo(
    () => hubInstalled.filter((record) => manifestSensitiveScopes(record.manifest).includes('reminders.schedule')),
    [hubInstalled],
  );
  return (
      <SettingsPanel id="reminders" current={category}>
        <section aria-labelledby="reminders-title" className={styles.sectionStack}>
          <h2 className={styles.groupTitle} id="reminders-title">悬浮球与提醒</h2>
          {reminderExtensions.length > 0 && (
            <Callout tone="info">
              已安装提醒扩展：{reminderExtensions.map((record) => record.manifest.name).join('、')}。可在「扩展管理」中启用、禁用或撤销提醒权限。
            </Callout>
          )}
          <Card>
            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>专注日程提醒</span>}
              description={<span className={styles.settingDesc}>根据打卡时长和日程发送桌面通知。</span>}
              checked={config.remindersEnabled}
              onCheckedChange={(checked) => void safeUpdateConfig({ remindersEnabled: checked })}
            />
          </Card>
        </section>
      </SettingsPanel>
  );
}
