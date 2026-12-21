import { MailDeliveryState } from '../../shared/business-enums';
import { Tag } from '@lec-space/ui/tag';
import { Input } from '@lec-space/ui/input';
import { Empty } from '@lec-space/ui/empty';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
/**
 * 独立视图 3：发件箱记录与详情审计（状态筛选、邮箱检索、投递正文查看、失败重投与取消）。
 */
import { OrbitModalDialog } from '@/components/ui';
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';

import { RefreshCw } from '@lec-space/icons';
import { Eye, RotateCcw, XCircle } from 'lucide-react';
import {
  orbitServerApi,
  type OrbitMailMessageDetail,
  type OrbitMailMessageSummary,
  type OrbitMailStatus,
  type OrbitMailStatusCounts,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import styles from './CaptainAdmin.module.css';

const STATUS_LABEL: Record<OrbitMailStatus, string> = {
  pending: '排队中',
  sending: '发送中',
  sent: '已发送',
  failed: '等待重试',
  dead: '已停止重试',
  cancelled: '已取消',
};

const STATUS_TONE: Record<
  OrbitMailStatus,
  'brand' | 'warning' | 'success' | 'danger' | 'neutral'
> = {
  pending: 'brand',
  sending: 'brand',
  sent: 'success',
  failed: 'warning',
  dead: 'danger',
  cancelled: 'neutral',
};

interface MailOutboxViewProps {
  isLocalFallback?: boolean;
  onCountsUpdated?: (counts: OrbitMailStatusCounts) => void;
}

const OUTBOX_IFRAME_CSP_HEAD =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: http: data:;" />` +
  `<style>a { pointer-events: none; cursor: default; }</style>`;

function injectOutboxPreviewCsp(html: string): string {
  if (/<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${OUTBOX_IFRAME_CSP_HEAD}`);
  }
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${OUTBOX_IFRAME_CSP_HEAD}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${OUTBOX_IFRAME_CSP_HEAD}</head><body>${html}</body></html>`;
}

export function MailOutboxView({
  isLocalFallback = false,
  onCountsUpdated,
}: MailOutboxViewProps): JSX.Element {

  const PAGE_SIZE = 50;
  const [messages, setMessages] = useState<OrbitMailMessageSummary[]>([]);
  const [counts, setCounts] = useState<OrbitMailStatusCounts | null>(null);
  const [statusFilter, setStatusFilter] = useState<OrbitMailStatus | 'all'>('all');
  const [searchEmail, setSearchEmail] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [pageOffset, setPageOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const detailReqSeqRef = useRef(0);
  const [detailDialog, setDetailDialog] = useState<{
    open: boolean;
    loading: boolean;
    detail: OrbitMailMessageDetail | null;
  }>({ open: false, loading: false, detail: null });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchEmail.trim());
      setPageOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchEmail]);

  useEffect(() => {
    setPageOffset(0);
  }, [statusFilter]);

const loadMessages = useCallback(async () => {
    if (isLocalFallback) {
      setMessages([]);
      setLoading(false);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await orbitServerApi.listMailMessages({
        status: statusFilter === 'all' ? undefined : statusFilter,
        toEmail: debouncedSearch || undefined,
        limit: PAGE_SIZE,
        offset: pageOffset,
      });
      if (seq !== reqSeqRef.current) return;
      setMessages(res.items);
      setCounts(res.counts);
      onCountsUpdated?.(res.counts);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      notifyToast({
        tone: 'error',
        title: '加载发件箱记录失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [isLocalFallback, statusFilter, debouncedSearch, pageOffset, onCountsUpdated]);

  useEffect(() => {
    void loadMessages();
    return () => { reqSeqRef.current += 1; };
  }, [loadMessages]);

  useEffect(() => () => { detailReqSeqRef.current += 1; }, []);

  const handleOpenDetail = async (id: string) => {
    const seq = ++detailReqSeqRef.current;
    setDetailDialog({ open: true, loading: true, detail: null });
    try {
      const detail = await orbitServerApi.getMailMessage(id);
      if (seq !== detailReqSeqRef.current) return;
      setDetailDialog({ open: true, loading: false, detail });
    } catch (err) {
      if (seq !== detailReqSeqRef.current) return;
      setDetailDialog({ open: false, loading: false, detail: null });
      notifyToast({
        tone: 'error',
        title: '读取邮件详情失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  const handleRetry = async (id: string) => {
    if (busyActionId) return;
    setBusyActionId(id);
    try {
      await orbitServerApi.retryMailMessage(id);
      notifyToast({ tone: 'success', title: '已重新加入发信队列' });
      void loadMessages();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '重投失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCancel = async (id: string) => {
    if (busyActionId) return;
    setBusyActionId(id);
    try {
      await orbitServerApi.cancelMailMessage(id);
      notifyToast({ tone: 'info', title: '已取消该邮件投递' });
      void loadMessages();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '取消发送邮件失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const renderOutbox = () => {
    if (isLocalFallback) {
      return <Empty title="本地预览模式下无法查看发件箱" />;
    }
    if (messages.length === 0) {
      return <Empty
        title={loading ? '正在加载发件箱…' : '暂无发信记录'}
      />;
    }
    return <div className={styles.messageList}>
      {messages.map((msg) => (
        <div key={msg.id} className={styles.messageItem}>
          <div className={styles.messageMain}>
            <div className={styles.messageTop}>
              <Tag tone={STATUS_TONE[msg.status]}>{STATUS_LABEL[msg.status]}</Tag>
              <span className={styles.messageSubject}>{msg.subject}</span>
            </div>
            <div className={styles.messageMeta}>
              <span>
                收件人：{msg.toName ? `${msg.toName} <${msg.toEmail}>` : msg.toEmail}
              </span>
              <span>模板：{msg.templateId}</span>
              <span>
                尝试：{msg.attempts}/{msg.maxAttempts}
              </span>
              <span>操作人：{msg.createdByName || msg.source}</span>
              <span>{new Date(msg.createdAt).toLocaleString('zh-CN')}</span>
            </div>
            {msg.lastError && (
              <div className={styles.messageError}>错误：{msg.lastError}</div>
            )}
          </div>

          <div className={styles.actionRow}>
            <Button
              variant="default"
              size="sm"
              icon={<Eye size={13} />}
              onClick={() => void handleOpenDetail(msg.id)}
            >
              详情
            </Button>
            {(msg.retryable ?? (msg.status === MailDeliveryState.Failed || msg.status === 'dead')) && (
              <Button
                variant="primary"
                size="sm"
                icon={<RotateCcw size={13} />}
                aria-busy={busyActionId === msg.id}
                disabled={Boolean(busyActionId) || busyActionId === msg.id}
                onClick={() => void handleRetry(msg.id)}
              >
                重投
              </Button>
            )}
            {(msg.status === MailDeliveryState.Pending || msg.status === 'failed') && (
              <Button
                variant="default"
                size="sm"
                icon={<XCircle size={13} />}
                aria-busy={busyActionId === msg.id}
                disabled={Boolean(busyActionId) || busyActionId === msg.id}
                onClick={() => void handleCancel(msg.id)}
              >
                取消发送
              </Button>
            )}
          </div>
        </div>
      ))}
      {(pageOffset > 0 || messages.length === PAGE_SIZE) && (
        <div
          className={styles.actionRow}
          style={{ justifyContent: 'space-between', paddingTop: 10 }}
        >
          <span style={{ fontSize: 12, color: 'var(--orbit-text-muted)' }}>
            第 {Math.floor(pageOffset / PAGE_SIZE) + 1} 页（本页 {messages.length} 条）
          </span>
          <div className={styles.actionRow}>
            <Button
              variant="default"
              size="sm"
              disabled={pageOffset === 0 || loading}
              onClick={() => setPageOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
            >
              上一页
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={messages.length < PAGE_SIZE || loading}
              onClick={() => setPageOffset((prev) => prev + PAGE_SIZE)}
            >
              下一页
            </Button>
          </div>
        </div>
      )}
    </div>;
  };
  return (
    <>
      <Card
        title="发件箱投递记录"
        action={
          <Button
            variant="default"
            size="sm"
            icon={<RefreshCw size={13} />}
            aria-busy={loading} disabled={loading}
            onClick={() => void loadMessages()}
          >
            刷新列表
          </Button>
        }
      >
        <div className={styles.formStack}>
          <div className={styles.filterRow}>
            {(['all', 'pending', 'sent', 'failed', 'dead', 'cancelled'] as const).map((st) => (
              <Button
                key={st}
                type="button"
                className={`${styles.filterChip} ${statusFilter === st ? styles.filterChipActive : ''}`}
                onClick={() => setStatusFilter(st)}
              >
                {(function resolveMailOutboxView() {
                  if (st === 'all') {
                    return `全部${counts ? ` (${counts.total})` : ''}`;
                  }
                  return `${STATUS_LABEL[st]}${counts ? ` (${counts[st]})` : ''}`;
                })()}
              </Button>
            ))}

            <div style={{ flex: 1, minWidth: 180 }}>
              <Input
                aria-label="搜索发件箱"
                placeholder="按收件人邮箱筛选…"
                value={searchEmail}
                onValueChange={setSearchEmail}
              />
            </div>
          </div>

          {renderOutbox()}
        </div>
      </Card>

      <OrbitModalDialog
        open={detailDialog.open}
        onOpenChange={(open) => {
          if (!open) detailReqSeqRef.current += 1;
          setDetailDialog((prev) => ({ ...prev, open }));
        }}
        title={detailDialog.detail?.subject || '邮件投递详情'}
      >
        <div className={styles.dialogBody}>
          {detailDialog.loading || !detailDialog.detail ? (
            <Empty title="正在加载邮件正文…" />
          ) : (
            <>
              <div className={styles.parseSummaryRow}>
                <Tag tone={STATUS_TONE[detailDialog.detail.status]}>
                  {STATUS_LABEL[detailDialog.detail.status]}
                </Tag>
                <Tag tone="neutral">{detailDialog.detail.templateId}</Tag>
                <Tag tone="brand">{detailDialog.detail.provider || '排队中'}</Tag>
              </div>
              <div className={styles.messageMeta}>
                <span>收件人：{detailDialog.detail.toEmail}</span>
                <span>幂等键：{detailDialog.detail.idempotencyKey}</span>
                {detailDialog.detail.providerMessageId && (
                  <span>回执 ID：{detailDialog.detail.providerMessageId}</span>
                )}
              </div>
              {detailDialog.detail.lastError && (
                <div className={styles.messageError}>
                  最近错误：{detailDialog.detail.lastError}
                </div>
              )}
              <iframe
                title="历史邮件正文"
                className={styles.previewCanvasIframe}
                sandbox=""
                referrerPolicy="no-referrer"
                srcDoc={injectOutboxPreviewCsp(detailDialog.detail.htmlBody)}
              />
            </>
          )}
        </div>
      </OrbitModalDialog>
    </>
  );
}
