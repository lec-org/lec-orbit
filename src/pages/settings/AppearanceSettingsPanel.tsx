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
  );
}
