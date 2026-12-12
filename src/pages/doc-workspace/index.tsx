/** LecDoc 原生一体化工作区宿主：全屏无缝承载本地 LecDoc 前端包、WebContentsView 坐标同步、弹窗避让与编辑权申请弹窗。 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Field, FieldLabel } from '@lec-space/ui/field';
import { Textarea } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './DocWorkspace.module.css';

function extractDocPageKey(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const match = u.pathname.match(/\/(?:p|wiki)\/([^/?#]+)/);
    if (!match?.[1]) return null;
    const segment = decodeURIComponent(match[1]);
    const hyphenIdx = segment.lastIndexOf('-');
    return hyphenIdx > 0 ? segment.slice(hyphenIdx + 1) : segment;
  } catch {
    return null;
  }
}

export function DocWorkspacePage(): JSX.Element {
  const docState = useOrbitStore((s) => s.docState);
  const setDocState = useOrbitStore((s) => s.setDocState);
  const hostRef = useRef<HTMLDivElement>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [reqOpen, setReqOpen] = useState(false);
  const [reqReason, setReqReason] = useState('');
  const [reqOverridePageKey, setReqOverridePageKey] = useState<string | null>(null);
  const [reqOverrideTitle, setReqOverrideTitle] = useState<string | null>(null);
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [reqError, setReqError] = useState<string | null>(null);

  const currentPageKey = useMemo(
    () => docState.pageContext?.pageId || docState.pageContext?.pageSlug || extractDocPageKey(docState.url),
    [docState.pageContext?.pageId, docState.pageContext?.pageSlug, docState.url],
  );
  const activeRequestPageKey = reqOverridePageKey || currentPageKey;
  const activeRequestTitle = reqOverrideTitle || docState.pageContext?.pageTitle || docState.title || '当前文档';

  useEffect(() => {
    const off = getOrbitClient().doc.onEditRequestTriggered((payload) => {
      setReqOverridePageKey(payload.pageId || payload.pageSlug || null);
      setReqOverrideTitle(payload.pageTitle || null);
      if (payload.reason) setReqReason(payload.reason);
      setReqError(null);
      setReqOpen(true);
    });
    return () => off();
  }, []);


  useEffect(() => {
    const orbit = getOrbitClient();
    let disposed = false;
    const measureAndSync = (activate: boolean) => {
      const el = hostRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const bounds = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      };
      if (activate) {
        // 主进程可能先推送就绪状态，再返回激活时的准备快照。
        const previous = useOrbitStore.getState().docState;
        void orbit.doc.activate(bounds).then((snapshot) => {
          if (!disposed && useOrbitStore.getState().docState === previous) setDocState(snapshot);
        });
      } else {
        void orbit.doc.setBounds(bounds);
      }
    };

    measureAndSync(true);
    const observer = new ResizeObserver(() => measureAndSync(false));
    if (hostRef.current) observer.observe(hostRef.current);
    const onResize = () => measureAndSync(false);
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener('resize', onResize);
      void orbit.doc.deactivate();
    };
  }, [setDocState]);

  const refreshDoc = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await getOrbitClient().doc.reload();
    } catch {
      notifyToast({ tone: 'danger', title: '云文档刷新失败，请稍后重试' });
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmitEditRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeRequestPageKey) {
      setReqError('请先打开具体文档页面再申请编辑权限。');
      return;
    }
    setReqSubmitting(true);
    setReqError(null);
    try {
      const res = await orbitServerApi.createDocEditRequest(
        activeRequestPageKey,
        reqReason.trim() || '申请协作编辑该文档',
      );
      setReqOpen(false);
      setReqReason('');
      setReqOverridePageKey(null);
      setReqOverrideTitle(null);
      notifyToast({
        tone: 'success',
        title: '编辑权限申请已发出',
        description: res.description,
      });
    } catch (err) {
      setReqError(err instanceof Error ? err.message : '提交编辑权限申请失败，请稍后重试。');
    } finally {
      setReqSubmitting(false);
    }
  };

  return (
    <div className={styles.wrapper}>
      {/* 提示条独占一行，原生视图只使用下方剩余空间的实测坐标。 */}
      {!docState.capsulePreparing && (docState.capsuleUpdateReady || docState.capsuleUpdatingMessage) && (
        <div className={styles.updateBar} role="status">
          <span>{docState.capsuleUpdatingMessage || '云文档已更新，刷新后生效'}</span>
          <Button variant="secondary" size="sm" type="button" disabled={refreshing} onClick={refreshDoc}>
            {docState.capsuleRecovery ? '重试' : '立即刷新'}
          </Button>
        </div>
      )}
      <div ref={hostRef} className={styles.viewport}>
        {docState.capsulePreparing && !docState.overlayHidden && (
          <div className={styles.placeholder} role="status">
            <p className={styles.placeholderTitle}>正在准备云文档…</p>
          </div>
        )}
        {(!isDesktopRuntime() || docState.overlayHidden) && (
          <div className={styles.placeholder}>
            <p className={styles.placeholderTitle}>
              {docState.overlayHidden
                ? '文档视图已临时避让当前弹窗'
                : 'LecDoc 仅在 Electron 桌面运行时通过 WebContentsView 内嵌渲染'}
            </p>
            <p className={styles.placeholderSub}>
              {docState.overlayHidden
                ? '关闭弹窗后自动恢复原浏览位置'
                : `目标地址：${docState.url}`}
            </p>
          </div>
        )}
      </div>

      <OrbitModalDialog
        open={reqOpen}
        dismissible={!reqSubmitting}
        onOpenChange={(open) => {
          setReqOpen(open);
          if (!open) {
            setReqOverridePageKey(null);
            setReqOverrideTitle(null);
          }
        }}
        size="sm"
        title="申请云文档编辑权限"
        description={`将向《${activeRequestTitle}》作者的 Orbit 推送实时审批卡片，对方同意后立即生效。`}
      >
        <form onSubmit={handleSubmitEditRequest} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Field disabled={reqSubmitting}>
            <FieldLabel>申请理由（选填）</FieldLabel>
            <Textarea
              placeholder="简述申请编辑的理由（选填）"
              value={reqReason}
              onValueChange={setReqReason}
            />
          </Field>
          {reqError && <Callout tone="danger">{reqError}</Callout>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button variant="secondary" size="sm" type="button" disabled={reqSubmitting} onClick={() => setReqOpen(false)}>
              取消
            </Button>
            <Button variant="primary" size="sm" type="submit" disabled={reqSubmitting} aria-busy={reqSubmitting}>
              发送给作者审批
            </Button>
          </div>
        </form>
      </OrbitModalDialog>
    </div>
  );
}
