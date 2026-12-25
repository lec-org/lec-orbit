import type { JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { GlassSwitch } from '@lec-space/ui/switch';
import { GlassSlider } from '@lec-space/ui/slider';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Check } from 'lucide-react';
import type { OrbitConfigPatch, OrbitConfigSnapshot, ThemePreference } from '@shared/ipc';
import { backdropPresets, resolveBackdropPreset, type BackdropTheme } from '@/components/ui/backdropPresets';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import { SettingsPanel } from './SettingsNavigation';
import styles from './Settings.module.css';

export function AppearanceSettingsPanel({
  category,
  theme,
  config,
  feverThreshold,
  isDockCustom,
  dockBaseSize,
  dockMagnification,
  safeUpdateConfig,
  scheduleDockUpdate,
  resetDockPreferences,
}: {
  category: SettingsCategory;
  theme: BackdropTheme;
  config: OrbitConfigSnapshot;
  feverThreshold: number;
  isDockCustom: boolean;
  dockBaseSize: number;
  dockMagnification: number;
  safeUpdateConfig: (patch: OrbitConfigPatch) => Promise<void>;
  scheduleDockUpdate: (patch: { dockBaseSize?: number; dockMagnification?: number }) => void;
  resetDockPreferences: () => void;
}): JSX.Element {
  return (
      <SettingsPanel id="appearance" current={category}>
        <section aria-labelledby="appearance-title">
          <h2 className={styles.groupTitle} id="appearance-title">界面与底板</h2>
          <div className={styles.settingGrid}>
            <div className={`${styles.settingTile} ${styles.themeTile}`}>
              <div className={styles.settingTitle}>界面主题</div>
              <SegmentedControl aria-label="界面主题"
                value={config.theme}
                onValueChange={(v) => void safeUpdateConfig({ theme: v as ThemePreference })}
                options={[
                  { value: 'system', label: '跟随系统' },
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
                    aria-label={`${preset.name}，${preset.description}`}
                    onClick={() => void safeUpdateConfig({ backdropPreset: preset.id })}>
                    <span className={styles.presetPreview} style={{ background: theme === 'dark' ? preset.previewDark : preset.previewLight }} />
                    <strong className={styles.presetText}>{preset.name}</strong>
                    {activePreset === preset.id && <Check className={styles.presetCheck} size={14} aria-hidden="true" />}
                  </button>
                  );
                })}
              </div>
            </div>
            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>底板流动效果</span>}
              description={<span className={styles.settingDesc}>
                {backdropPresets[resolveBackdropPreset(config.backdropPreset)].supportsMotion
                  ? '切到后台时自动暂停。'
                  : '当前底板是静态的，切换到动态底板后生效。'}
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
                <div id="dock-prefs-title" className={styles.settingTitle}>程序坞（Dock）</div>
                {isDockCustom && (
                  <Button variant="ghost" size="sm" onClick={resetDockPreferences}>恢复默认</Button>
                )}
              </div>
              <div className={styles.dockSliderGrid}>
                <div className={styles.dockSliderCol}>
                  <div className={styles.dockSliderHead}>
                    <span className={styles.dockSliderLabel}>图标大小</span>
                    <span className={styles.dockSliderValue}>{dockBaseSize} px</span>
                  </div>
                  <GlassSlider
                    size="sm"
                    label="程序坞图标大小"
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
                    <span className={styles.dockSliderLabel}>悬停放大</span>
                    <span className={styles.dockSliderValue}>
                      {dockMagnification <= 1.005 ? '关闭' : `${dockMagnification.toFixed(2)}×`}
                    </span>
                  </div>
                  <GlassSlider
                    size="sm"
                    label="程序坞图标悬停放大倍数"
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
              label={<span className={styles.settingTitle}>关闭窗口时最小化到托盘</span>}
              description={<span className={styles.settingDesc}>打卡计时和通知会继续在后台运行。</span>}
              checked={config.closeToTray}
              onCheckedChange={(checked) => void safeUpdateConfig({ closeToTray: checked })}
            />

            <GlassSwitch className={styles.settingTile} labelSide="left" size="md"
              label={<span className={styles.settingTitle}>开机自动启动</span>}
              description={config.autoLaunchUnavailable && <span className={styles.settingDesc}>无法确认 Windows 启动项状态，切回此窗口可重试</span>}
              disabled={config.autoLaunchUnavailable}
              checked={config.autoLaunch}
              onCheckedChange={(checked) => void safeUpdateConfig({ autoLaunch: checked })}
            />
          </div>
        </section>
      </SettingsPanel>
  );
}
