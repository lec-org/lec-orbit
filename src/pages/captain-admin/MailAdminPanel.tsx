import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 招新发信与官方邮件中心协调壳（轻量容器，只负责三大独立子视图的切换与模板列表同步）：
 * - 「发信」：MailComposeView —— 极简发信工作台（单人 / 批量一体 + 动态关键信息 + 实时预览）；
 * - 「模板管理」：MailTemplatesView —— 独立维护模板库（新建 / 编辑 / 复制 / 删除 / 恢复系统默认）；
 * - 「发件箱记录」：MailOutboxView —— 投递审计、失败重投与取消。
 */
import { OrbitAlertDialog } from '@/components/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';

import { RefreshCw } from '@lec-space/icons';
import { Mail } from 'lucide-react';
import { getOrbitEndpoints } from '@shared/env';
import {
  clearLocalDraftTemplates,
  deleteOrResetLocalTemplateFallback,
  listLocalDraftTemplates,
  loadLocalTemplatesFallback,
  removeLocalDraftTemplate,
  saveLocalTemplateFallback,
  SYSTEM_MAIL_TEMPLATES,
  type MailTemplateDefinition,
  type SaveMailTemplatePayload,
} from '@shared/mailTemplates';
import { useMailStatus } from './useMailStatus';
import { invalidateAdminCache, permissionDenied } from '@/services/queryCache';
import { OrbitHttpError } from '@/services/dutySync';
import {
  orbitServerApi, type OrbitMailStatusCounts,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { selectAccountScope, useOrbitStore } from '@/stores/useOrbitStore';
import { MailComposeView } from './MailComposeView';
import { MailOutboxView } from './MailOutboxView';
import { MailTemplatesView } from './MailTemplatesView';
import styles from './CaptainAdmin.module.css';

type MailTopView = 'compose' | 'templates' | 'outbox';

const PROVIDER_LABEL: Record<string, string> = {
  'dry-run': '预演模式（不真发）',
  smtp: '阿里云 DirectMail SMTP',
  'aliyun-dm': '阿里云 DirectMail OpenAPI',
};

interface MailAdminPanelProps {
  /** 当进入「所见即所得模板画板」时通知外层隐藏二级导航，进入全宽沉浸态。 */
  onImmersiveChange?: (immersive: boolean) => void;
}

export function MailAdminPanel(props: MailAdminPanelProps) {
  const allowed = useOrbitStore(s => hasOrbitPermission(s.auth, OrbitPermission.MailManage));
  const scope = useOrbitStore(selectAccountScope);
  return allowed ? <MailAdminPanelContent key={scope} {...props} /> : null;
}

function MailAdminPanelContent({ onImmersiveChange }: MailAdminPanelProps): JSX.Element {
  const userSubject = useOrbitStore((s) => s.auth.profile?.subject ?? 'guest');
  const draftScope = useMemo(() => {
    const apiBase = getOrbitEndpoints().orbitApiBase;
    return `${apiBase}::${userSubject}`;
  }, [userSubject]);

  const [topView, setTopView] = useState<MailTopView>('templates');
  const [isTemplateEditorOpen, setIsTemplateEditorOpen] = useState(false);
  const { status: cachedStatus, read: readMailStatus } = useMailStatus();
  const [statusFailed, setStatusFailed] = useState(false);
  const status = statusFailed ? null : cachedStatus;
  const readOnly = status?.readOnly === true;
  const [counts, setCounts] = useState<OrbitMailStatusCounts | null>(null);
  const [loadingInit, setLoadingInit] = useState(true);
  const [serviceNotice, setServiceNotice] = useState<string | null>(null);
  const [pendingLocalDrafts, setPendingLocalDrafts] = useState<MailTemplateDefinition[]>([]);
  const [migratingDrafts, setMigratingDrafts] = useState(false);

  // 模板库数据（服务端优先；仅当明确探测到线上服务端未部署 MailModule（状态接口 404）时才启用本地持久化草稿）
  const [templates, setTemplates] = useState<MailTemplateDefinition[]>(() => [
    ...SYSTEM_MAIL_TEMPLATES,
  ]);
  const [isLocalTemplateFallback, setIsLocalTemplateFallback] = useState(false);
  const [selectedTemplateCode, setSelectedTemplateCode] = useState<string>('recruit-offer');
  const [editingTemplateCode, setEditingTemplateCode] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const mounted = useRef(false);

  const loadAll = useCallback(async (force = false, changed = false) => {
    if (!mounted.current) {
      if (changed) await readMailStatus(true, true).catch(() => undefined);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoadingInit(true);
    setServiceNotice(null);

    const [statusResult, templatesResult] = await Promise.allSettled([
      readMailStatus(force, changed),
      orbitServerApi.listMailTemplates(),
    ]);
    // 丢弃过期慢响应，防止切号或连点刷新时覆写最新状态
    if (seq !== loadSeqRef.current) return;

    const statusIs404 =
      statusResult.status === 'rejected' &&
      statusResult.reason instanceof OrbitHttpError &&
      statusResult.reason.status === 404;

    const templatesDenied = templatesResult.status === 'rejected' && permissionDenied(templatesResult.reason);
    if (templatesDenied) invalidateAdminCache('mail/status');
    setStatusFailed(statusResult.status === 'rejected');
    if (statusResult.status === 'fulfilled') {
      setCounts(templatesDenied ? null : statusResult.value.counts);
    } else {
      if (permissionDenied(statusResult.reason)) setCounts(null);
      const err = statusResult.reason;
      if (statusIs404) {
        setServiceNotice(
          '当前连接的线上服务端尚未升级 MailModule，模板编辑暂存本机、可完整预览排版；升级后将提示一键同步至云端。',
        );
      } else if (err instanceof OrbitHttpError && err.status === 403) {
        setServiceNotice('当前账号没有邮件管理权限。');
      } else {
        setServiceNotice(
          err instanceof Error ? err.message : '暂未连接到邮件服务，请检查网络或重新登录后重试。',
        );
      }
    }

    if (templatesResult.status === 'fulfilled' && templatesResult.value.length > 0) {
      const hasRichSchema = typeof templatesResult.value[0].bodyTemplate === 'string';
      if (hasRichSchema) {
        setTemplates(templatesResult.value);
        setIsLocalTemplateFallback(false);
        // 服务端已上线：检查本机是否留有未同步的离线草稿，提供迁移选项而非静默覆盖丢弃
        setPendingLocalDrafts(listLocalDraftTemplates(draftScope));
      } else {
        setTemplates(loadLocalTemplatesFallback(draftScope));
        setIsLocalTemplateFallback(true);
        setPendingLocalDrafts([]);
      }
    } else if (statusIs404) {
      // 仅确认服务端路由 404 未升级时才进入本地草稿降级态，避免把 401/403/5xx 误判为离线模式
      setTemplates(loadLocalTemplatesFallback(draftScope));
      setIsLocalTemplateFallback(true);
      setPendingLocalDrafts([]);
    } else {
      setIsLocalTemplateFallback(false);
      setPendingLocalDrafts([]);
    }

    setLoadingInit(false);
  }, [draftScope, readMailStatus]);

  const [overwriteConfirmDrafts, setOverwriteConfirmDrafts] = useState<MailTemplateDefinition[] | null>(
    null,
  );

  const executeMigrateLocalDrafts = async () => {
    if (pendingLocalDrafts.length === 0 || migratingDrafts) return;
    const scope = selectAccountScope(useOrbitStore.getState());
    const current = () => mounted.current && scope === selectAccountScope(useOrbitStore.getState());
    const remoteCodes = new Set(templates.map((t) => t.code));
    setMigratingDrafts(true);
    let synced = 0;
    const remaining: MailTemplateDefinition[] = [];
    let lastError: unknown = null;
    try {
      for (const draft of pendingLocalDrafts) {
        const payload: SaveMailTemplatePayload = {
          code: draft.code,
          name: draft.name,
          description: draft.description,
          defaultTag: draft.defaultTag,
          bannerTheme: draft.bannerTheme,
          bannerSubtitle: draft.bannerSubtitle,
          bannerSlogan: draft.bannerSlogan,
          subjectTemplate: draft.subjectTemplate,
          bodyTemplate: draft.bodyTemplate,
          infoRows: draft.infoRows,
          signature: draft.signature,
          disclaimer: draft.disclaimer,
          variables: draft.variables,
        };
        try {
          if (!current()) return;
          if (remoteCodes.has(draft.code)) {
            await orbitServerApi.updateMailTemplate(draft.code, payload);
          } else {
            await orbitServerApi.createMailTemplate(payload);
          }
          if (!current()) return;
          remoteCodes.add(draft.code);
          // 每成功一条立即从本地暂存剔除，防止部分失败重试时对已成功项报 409 冲突
          removeLocalDraftTemplate(draft.code, draftScope);
          synced += 1;
        } catch (itemErr) {
          if (!current()) return;
          remaining.push(draft);
          lastError = itemErr;
        }
      }
      setPendingLocalDrafts(remaining);
      if (remaining.length === 0) {
        notifyToast({ tone: 'success', title: `已将 ${synced} 份本地模板草稿同步至云端` });
      } else {
        notifyToast({
          tone: 'error',
          title: `已同步 ${synced} 份，仍有 ${remaining.length} 份失败`,
          description: lastError instanceof Error ? lastError.message : '请稍后重试剩余草稿',
        });
      }
      await loadAll(true, synced > 0);
    } finally {
      if (current()) setMigratingDrafts(false);
    }
  };

  const handleMigrateLocalDrafts = async () => {
    if (pendingLocalDrafts.length === 0 || migratingDrafts) return;
    const remoteCodes = new Set(templates.map((t) => t.code));
    const conflicting = pendingLocalDrafts.filter((d) => remoteCodes.has(d.code));
    if (conflicting.length > 0) {
      setOverwriteConfirmDrafts(conflicting);
      return;
    }
    await executeMigrateLocalDrafts();
  };

  useEffect(() => {
    mounted.current = true;
    void loadAll();
    return () => {
      mounted.current = false;
      loadSeqRef.current += 1;
    };
  }, [loadAll]);

  // 确保发信页选中的模板始终存在于当前模板库
  useEffect(() => {
    if (templates.length > 0 && !templates.some((t) => t.code === selectedTemplateCode)) {
      setSelectedTemplateCode(templates[0].code);
    }
  }, [templates, selectedTemplateCode]);

  const handleSaveTemplate = async (
    mode: 'create' | 'update',
    code: string,
    payload: SaveMailTemplatePayload,
  ): Promise<MailTemplateDefinition> => {
    if (!isLocalTemplateFallback) {
      const saved =
        mode === 'create'
          ? await orbitServerApi.createMailTemplate(payload)
          : await orbitServerApi.updateMailTemplate(code, payload);
      void readMailStatus(true, true).catch(() => undefined);
      const latest = await orbitServerApi.listMailTemplates();
      setTemplates(latest.length > 0 ? latest : [...SYSTEM_MAIL_TEMPLATES]);
      return saved;
    }

    const savedLocal = saveLocalTemplateFallback(code, payload, draftScope);
    setTemplates(loadLocalTemplatesFallback(draftScope));
    return savedLocal;
  };

  const handleDeleteOrResetTemplate = async (code: string): Promise<void> => {
    if (!isLocalTemplateFallback) {
      await orbitServerApi.deleteOrResetMailTemplate(code);
      void readMailStatus(true, true).catch(() => undefined);
      const latest = await orbitServerApi.listMailTemplates();
      setTemplates(latest.length > 0 ? latest : [...SYSTEM_MAIL_TEMPLATES]);
      return;
    }

    deleteOrResetLocalTemplateFallback(code, draftScope);
    setTemplates(loadLocalTemplatesFallback(draftScope));
  };

  const handleEditTemplateFromCompose = (code: string) => {
    if (readOnly) return;
    setEditingTemplateCode(code);
    setTopView('templates');
  };

  const handleUseTemplateForCompose = (code: string) => {
    if (readOnly) return;
    setSelectedTemplateCode(code);
    setEditingTemplateCode(null);
    setTopView('compose');
  };

  const handleTemplateEditorOpenChange = useCallback(
    (open: boolean) => {
      setIsTemplateEditorOpen(open);
      onImmersiveChange?.(open);
    },
    [onImmersiveChange],
  );

  const hideTopChrome = topView === 'templates' && isTemplateEditorOpen;

  const resolveMailAdminPanel = () => {
    if (status) {
      return PROVIDER_LABEL[status.provider] ?? status.provider;
    }
    if (loadingInit) {
      return '连接中…';
    }
    if (isLocalTemplateFallback) {
      return '本地预览模式';
    }
    return '服务不可用';
  };
  const resolveTone = () => {
    if (!status) {
      if (loadingInit) {
        return 'neutral';
      }
      if (isLocalTemplateFallback) {
        return 'neutral';
      }
      return 'danger';
    }
    if (status.provider === 'dry-run') {
      return 'warning';
    }
    if (status.configured) {
      return 'success';
    }
    return 'danger';
  };
  return (
    <div className={styles.mailWrap}>
      {/* 非画板编辑态：将标题、三视图切换与通道状态压进同一行，最大化首屏内容高度 */}
      {!hideTopChrome && (
        <>
          <div className={styles.statusBar}>
            <div className={styles.statusGroup}>
              <span className={styles.mailCompactTitle}>招新发信</span>
              <GlassTabs aria-label="邮件管理区"
                value={readOnly ? 'templates' : topView}
                onValueChange={(v) => {
                  const next = v as MailTopView;
                  setTopView(next);
                  if (next !== 'templates') {
                    setEditingTemplateCode(null);
                    handleTemplateEditorOpenChange(false);
                  }
                }}
                options={[
                  { value: 'templates', label: `模板管理 (${templates.length})` },
                  { value: 'compose', label: '发信' },
                  {
                    value: 'outbox',
                    label: counts ? `发件箱记录 (${counts.total})` : '发件箱记录',
                  },
                ].filter((item) => !readOnly || item.value === 'templates')}
              />

              <Tag
                tone={
                  resolveTone()
                }
                icon={<Mail size={13} />}
              >
                {resolveMailAdminPanel()}
              </Tag>

              {status && (
                <span className={styles.statusMeta}>
                  {status.fromAddress} · 24h 已发 {status.sentLast24Hours}
                </span>
              )}
            </div>

            <Button
              variant="default"
              size="sm"
              icon={<RefreshCw size={13} />}
              aria-busy={loadingInit}
              disabled={migratingDrafts || loadingInit}
              onClick={() => void loadAll(true)}
            >
              刷新
            </Button>
          </div>

          {serviceNotice && <Callout tone="info">{serviceNotice}</Callout>}
          {readOnly && <Callout tone="info">受控测试账号仅可查看及预览邮件模板。发信和发件箱不可用。</Callout>}
          {!readOnly && !isLocalTemplateFallback && pendingLocalDrafts.length > 0 && (
            <Callout
              tone="info"
              action={<Button size="sm" disabled={migratingDrafts} onClick={() => void handleMigrateLocalDrafts()}>{migratingDrafts ? '同步中…' : `同步 ${pendingLocalDrafts.length} 份本地草稿至云端`}</Button>}
            >
              检测到本机尚有 {pendingLocalDrafts.length} 份离线期间编辑的模板草稿（
              {pendingLocalDrafts.map((d) => d.name).join('、')}
              ），云端服务已恢复连通，可一键上传同步，或
              <Button
                type="button"
                className={styles.linkBtn}
                style={{ marginLeft: 4 }}
                disabled={migratingDrafts}
                onClick={() => {
                  if (migratingDrafts) return;
                  clearLocalDraftTemplates(draftScope);
                  setPendingLocalDrafts([]);
                  notifyToast({ tone: 'info', title: '已忽略并清理本地暂存草稿' });
                }}
              >
                忽略并清理
              </Button>
              。
            </Callout>
          )}
        </>
      )}

      {!readOnly && topView === 'compose' && templates.length > 0 && (
        <MailComposeView
          templates={templates}
          selectedTemplateCode={selectedTemplateCode}
          onEditTemplate={handleEditTemplateFromCompose}
          onManageTemplates={() => {
            setEditingTemplateCode(null);
            setTopView('templates');
          }}
          serviceStatus={status}
          onSentSuccess={() => void loadAll(true, true)}
        />
      )}

      {(readOnly || topView === 'templates') && (
        <MailTemplatesView
          templates={templates}
          editingCode={readOnly ? null : editingTemplateCode}
          readOnly={readOnly}
          isLocalFallback={isLocalTemplateFallback}
          onStartEdit={setEditingTemplateCode}
          onEditorOpenChange={handleTemplateEditorOpenChange}
          onUseForCompose={handleUseTemplateForCompose}
          onSaveTemplate={handleSaveTemplate}
          onDeleteOrResetTemplate={handleDeleteOrResetTemplate}
        />
      )}

      {!readOnly && topView === 'outbox' && (
        <MailOutboxView isLocalFallback={isLocalTemplateFallback} onCountsUpdated={setCounts} />
      )}

      <OrbitAlertDialog open={!readOnly && Boolean(overwriteConfirmDrafts)} busy={migratingDrafts}
        title="确认覆盖云端同名模板" confirmLabel="确认覆盖并同步"
        description={'以下本地草稿在云端已存在同名模板：' + (overwriteConfirmDrafts ?? []).map(d => '「' + d.name + '」(' + d.code + ')').join('、') + '。继续同步将会覆盖云端版本。'}
        onOpenChange={(open) => { if (!open && !migratingDrafts) setOverwriteConfirmDrafts(null); }}
        onConfirm={() => { setOverwriteConfirmDrafts(null); void executeMigrateLocalDrafts(); }} />
    </div>
  );
}
