/** 内部作品详情与分享弹窗：通过 getDetail 直接读取作品，unlisted 仅内部成员可凭 ID / 链接查看。 */
import { useEffect, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Callout } from '@lec-space/ui/callout';
import { CopyButton } from '@lec-space/ui/copy-button';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Tag } from '@lec-space/ui/tag';
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';
import {
  engineDisplayLabel,
  type MiniAppDetail,
  type MiniAppPermissionScope,
} from '@shared/miniapp';
import {
  extensionScopeDescription,
  extensionScopeLabel,
  isSensitiveExtensionScope,
} from '@shared/extension';
import { orbitServerApi } from '@/services/orbitServerApi';
import {
  buildHubAppShareLink,
  hubExtensionKindLabel,
  resolveHubExtensionKind,
} from './hubExtensionUx';
import styles from './Hub.module.css';

export interface MiniAppShareDialogProps {
  appId: string | null;
  onClose: () => void;
  onLaunch?: (detail: MiniAppDetail) => void | Promise<void>;
}

export function MiniAppShareDialog({ appId, onClose, onLaunch }: MiniAppShareDialogProps): JSX.Element {
  return (
    <OrbitModalDialog
      open={Boolean(appId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      title="作品详情与分享"
      description="内部成员可通过作品 ID 或分享链接打开详情；unlisted 不会出现在公开目录中。"
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {appId && <MiniAppDetailContent key={appId} appId={appId} onLaunch={onLaunch} />}
    </OrbitModalDialog>
  );
}

function MiniAppDetailContent({ appId, onLaunch }: {
  appId: string;
  onLaunch?: (detail: MiniAppDetail) => void | Promise<void>;
}): JSX.Element {
  const [detail, setDetail] = useState<MiniAppDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setDetail(null);
    orbitServerApi
      .getMiniApp(appId)
      .then((item) => {
        if (active) setDetail(item);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : '读取作品详情失败');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [appId]);

  if (loading) {
    return <Skeleton variant="text" lines={4} />;
  }
  if (error) {
    return <Callout tone="danger">{error}</Callout>;
  }
  if (!detail) {
    return <Callout tone="info">未找到该作品，可能已下架或 ID 有误。</Callout>;
  }

  const currentVersion = detail.activeVersion ?? detail.latestVersion ?? detail.pendingVersion;
  const manifest = currentVersion?.manifest;
  const extensionKind = manifest
    ? resolveHubExtensionKind(manifest, detail.visibility)
    : detail.type === 'minigame' || detail.engine !== 'web'
      ? 'game'
      : 'tool';
  const isTool = extensionKind === 'tool';
  const isGame = extensionKind === 'game';
  const isExtension = extensionKind === 'extension';
  const isUnlisted = detail.visibility === 'unlisted';
  const shareLink = buildHubAppShareLink(detail.id);
  const ratingLabel = detail.avgRating !== null && detail.avgRating !== undefined
    ? `${detail.avgRating.toFixed(1)} (${detail.ratingCount ?? 0})`
    : '暂无评分';
  const declaredScopes: MiniAppPermissionScope[] = manifest?.permissions?.scopes ?? [];
  const pendingReview = Boolean(detail.pendingVersion && !detail.activeVersion);
  const resolveVisibilityText = () => {
    if (isUnlisted) {
      if (isExtension) {
        return '可见性：unlisted（扩展需人工审核；审核通过后仅内部成员通过 ID 或链接可见，不进入公开目录、搜索与排行榜）';
      }
      if (isTool && detail.publishMode === 'team_direct') {
        return '可见性：unlisted（工具团队直发免审核，仅内部成员通过 ID 或链接可见，不进入公开目录、搜索与排行榜）';
      }
      return '可见性：unlisted（需审核；审核通过后仅内部成员通过 ID 或链接可见，不进入公开目录、搜索与排行榜）';
    }
    return '可见性：公开（需审核后进入公开目录、搜索与排行榜）';
  };

  return (
    <div className={styles.dialogBody}>
      <div className={styles.previewBox}>
        <strong>
          {detail.name}（{detail.id} · v{currentVersion?.version ?? '未发布'}）
        </strong>
        {manifest && <span>类型：{hubExtensionKindLabel(extensionKind)}</span>}
        {detail.description && <span>{detail.description}</span>}
        <span>作者：{detail.ownerName || '工作室成员'}</span>
        <span>版本：v{currentVersion?.version ?? '未发布'}</span>
        <span>{resolveVisibilityText()}</span>
        {pendingReview && <span>审核状态：待审核，审核通过后才可被成员安装或打开。</span>}
        {detail.publishMode === 'team_direct' && (
          <span>发布方式：团队直发（仅工具类扩展由所有者发布时免审核）</span>
        )}
        {isGame && <span>引擎：{engineDisplayLabel(detail.engine)}</span>}
        {isGame && (
          <span>
            {detail.uniquePlayers ?? 0} 人 · {detail.playCount} 局 · 评分：{ratingLabel}
          </span>
        )}
        {isExtension && declaredScopes.length > 0 && (
          <div className={styles.extensionScopes}>
            <strong>能力清单</strong>
            {declaredScopes.map((scope) => (
              <span key={scope} className={styles.extensionScopeRow}>
                {extensionScopeLabel(scope)}
                {isSensitiveExtensionScope(scope) ? '（敏感能力，需单独授权）' : '（普通能力）'}
                ：{extensionScopeDescription(scope)}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className={styles.cardTags}>
        {isUnlisted && <Tag size="sm" tone="warning">unlisted · 团队可见</Tag>}
        {pendingReview && <Tag size="sm" tone="warning">待审核</Tag>}
        {detail.publishMode === 'team_direct' && <Tag size="sm" tone="success">团队直发</Tag>}
        {detail.tags.map((tag) => (
          <Tag key={tag} size="sm" tone="neutral">{tag}</Tag>
        ))}
      </div>

      <div className={styles.pickerRow}>
        <CopyButton value={shareLink} label="复制作品链接" copiedLabel="已复制" />
        <CopyButton value={detail.id} label="复制作品 ID" copiedLabel="已复制" />
        {onLaunch && currentVersion && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => void onLaunch(detail)}
          >
            {isExtension ? '打开扩展' : '打开作品'}
          </Button>
        )}
      </div>

      <Callout tone="info">
        {isExtension
          ? '扩展无论公开还是 unlisted 都需要人工审核；公开扩展审核通过后进入公开目录，unlisted 扩展审核通过后仅内部成员可通过作品 ID 或分享链接查看。'
          : 'unlisted 不会进入公开目录、搜索与排行榜，可通过作品 ID 或分享链接发给内部成员查看详情；公开作品仍需审核。'}
      </Callout>
    </div>
  );
}
