/**
 * 首页小组件库 & 官方预设排版右侧抽屉：
 * 仅在编辑布局态打开，支持一键套用预设排版、向画布添加新小组件，并清晰标注必选核心组件。
 */
import type { JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from '@lec-space/ui/drawer';
import { LayoutGrid, Lock, Plus, Sparkles, X } from 'lucide-react';
import {
  HOME_LAYOUT_PRESETS,
  HOME_WIDGET_LIST,
  type HomeLayoutPreset,
  type HomeWidgetId,
} from '@shared/homeWidgets';
import styles from './PunchToday.module.css';

/** 受控组件库；可选组件与布局操作由当前编辑会话决定。 */
interface HomeWidgetDrawerProps {
  open: boolean;
  activeWidgetIds: ReadonlySet<HomeWidgetId>;
  cols: number;
  onClose: () => void;
  onAddWidget: (id: HomeWidgetId) => void;
  onApplyPreset: (preset: HomeLayoutPreset) => void;
}

const CATEGORY_LABEL: Record<'core' | 'studio' | 'schedule', string> = {
  core: '考勤核心',
  studio: '工作室氛围',
  schedule: '课表与日程',
};

export function HomeWidgetDrawer({
  open,
  activeWidgetIds,
  cols,
  onClose,
  onAddWidget,
  onApplyPreset,
}: HomeWidgetDrawerProps): JSX.Element | null {
  return (
    <Drawer open={open} onOpenChange={(next) => { if (!next) onClose(); }} side="right">
      <DrawerBackdrop className={styles.drawerBackdrop} />
      <DrawerContent className={styles.drawerPanel}>
        <div className={styles.drawerHeader}>
          <div>
            <DrawerTitle className={styles.drawerTitle}>
              <LayoutGrid size={16} /> 小组件库
            </DrawerTitle>
            <p className={styles.drawerSub}>
              当前看板有 {cols} 列
            </p>
          </div>
          <Button variant="secondary" size="sm" icon={<X size={14} />} onClick={onClose}>
            关闭
          </Button>
        </div>

        <div className={styles.drawerBody}>
          <section className={styles.drawerSection}>
            <div className={styles.drawerSectionHead}>
              <Sparkles size={14} /> 推荐排版方案
            </div>
            <div className={styles.presetList}>
              {HOME_LAYOUT_PRESETS.map((preset) => (
                <Button variant="ghost" size="sm"
                  key={preset.id}
                  type="button"
                  className={styles.presetCard}
                  onClick={() => onApplyPreset(preset)}
                >
                  <div className={styles.presetCardTitle}>{preset.name}</div>
                  <div className={styles.presetCardDesc}>{preset.description}</div>
                </Button>
              ))}
            </div>
          </section>

          <section className={styles.drawerSection}>
            <div className={styles.drawerSectionHead}>全部小组件（{HOME_WIDGET_LIST.length}）</div>
            <div className={styles.catalogList}>
              {HOME_WIDGET_LIST.map((def) => {
                const added = activeWidgetIds.has(def.id);
                return (
                  <div key={def.id} className={styles.catalogItem}>
                    <div className={styles.catalogItemTop}>
                      <div className={styles.catalogItemTitleRow}>
                        <span className={styles.catalogItemTitle}>{def.title}</span>
                        <Tag tone="neutral">{CATEGORY_LABEL[def.category]}</Tag>
                        {def.required && (
                          <Tag tone="brand" icon={<Lock size={11} />}>
                            必选
                          </Tag>
                        )}
                      </div>
                      {added ? (
                        <Tag tone="success">已添加</Tag>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          icon={<Plus size={13} />}
                          onClick={() => onAddWidget(def.id)}
                        >
                          添加
                        </Button>
                      )}
                    </div>
                    <p className={styles.catalogItemDesc}>{def.description}</p>
                    <div className={styles.catalogItemSize}>
                      默认 {def.defaultW}×{def.defaultH} 格 · 可调 {def.minW}×{def.minH} 至{' '}
                      {def.maxW}×{def.maxH}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
