import type { JSX } from 'react';
import { Card } from '@lec-space/ui/plain-card';
import { GlassSwitch } from '@lec-space/ui/switch';
import type { OrbitConfigSnapshot, OrbitConfigPatch } from '@shared/ipc';
import { OFFICIAL_FLOATING_BALL_ID } from '@shared/officialExtensions';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import { OfficialOverlayControl } from './OfficialOverlayControl';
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
  return (
      <SettingsPanel id="reminders" current={category}>
        <section aria-labelledby="reminders-title" className={styles.sectionStack}>
          <h2 className={styles.groupTitle} id="reminders-title">悬浮球与提醒</h2>
          <OfficialOverlayControl appId={OFFICIAL_FLOATING_BALL_ID} active={category === 'reminders'} />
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
