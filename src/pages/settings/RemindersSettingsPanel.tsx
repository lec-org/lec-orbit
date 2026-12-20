import type { JSX } from 'react';
import { GlassSwitch } from '@lec-space/ui/switch';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import type { FloatingBallTheme, FloatingBallVisual, OrbitConfigSnapshot, OrbitConfigPatch } from '@shared/ipc';
import type { SettingsCategory } from '@/stores/useOrbitStore';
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
  );
}
