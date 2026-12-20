import type { JSX, ReactNode } from 'react';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { Button } from '@lec-space/ui/plain-button';
import { Trash2 } from '@lec-space/icons';
import { Sparkles } from 'lucide-react';
import type { UpdateCheckResult } from '@shared/ipc';
import type { SettingsCategory } from '@/stores/useOrbitStore';
import { GlobalShortcutSettings } from './GlobalShortcutSettings';
import { SettingsPanel } from './SettingsNavigation';
import styles from './Settings.module.css';

export function StorageSettingsPanel({
  category,
  updateInfo,
  updateControls,
  onOpenChangelog,
  onOpenClearCache,
}: {
  category: SettingsCategory;
  updateInfo: UpdateCheckResult | null;
  updateControls: ReactNode;
  onOpenChangelog: () => void;
  onOpenClearCache: () => void;
}): JSX.Element {
  return (
      <SettingsPanel id="storage" current={category}>
        <GlobalShortcutSettings />

        <Card>
          <div className={styles.footerRow}>
            <div className={styles.footerLeft}>
              <span className={styles.footerLabel}>存储与版本</span>
              <Tag tone="neutral">v{updateInfo?.currentVersion ?? '0.1.0'}</Tag>
              {updateInfo?.checked && (
                <Tag tone={updateInfo.available ? 'brand' : 'success'}>
                  {updateInfo.available ? `发现新版本 v${updateInfo.latestVersion}` : '已是最新版本'}
                </Tag>
              )}
            </div>
            <div className={styles.footerRight}>
              <Button
                variant="default"
                size="sm"
                icon={<Sparkles size={14} />}
                onClick={() => onOpenChangelog()}
              >
                {updateInfo?.available ? `v${updateInfo.latestVersion} 改了啥` : '更新日志'}
              </Button>
              <Button
                variant="default"
                size="sm"
                icon={<Trash2 size={14} />}
                onClick={() => onOpenClearCache()}
              >
                清理缓存
              </Button>
              {updateControls}
            </div>
          </div>
        </Card>
      </SettingsPanel>
  );
}
