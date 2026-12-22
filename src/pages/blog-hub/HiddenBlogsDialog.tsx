import { BlogVisibility } from '../../shared/business-enums';
import { useEffect, useState, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Empty } from '@lec-space/ui/empty';
import { Callout } from '@lec-space/ui/callout';
import { Skeleton } from '@lec-space/ui/skeleton';
import { BookOpen, RotateCcw } from '@lec-space/icons';
import { blogApi, type MemberBlogItem } from '@/services/blogApi';
import { notifyToast } from '@/services/orbitToast';
import { useSessionStore } from '@/stores/useOrbitStore';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';
import styles from './BlogHub.module.css';

function memberName(member: MemberBlogItem): string {
  return member.displayName || member.username || member.blogTitle || member.userId;
}

/** 由队长管理入口控制开关，恢复前再次确认成员及重新展示范围。 */
export function HiddenBlogsDialog({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  const myBlog = useSessionStore((state) => state.myBlog);
  const setMyBlog = useSessionStore((state) => state.setMyBlog);
  const refreshMemberBlogs = useSessionStore((state) => state.refreshMemberBlogs);

  const [items, setItems] = useState<MemberBlogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [target, setTarget] = useState<MemberBlogItem | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void blogApi.listHiddenBlogs(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setItems(list);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : '无法读取已下架博客列表');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, retry]);

  async function restore(member: MemberBlogItem): Promise<void> {
    const startEpoch = useSessionStore.getState().authEpoch;
    setRestoringId(member.userId);
    setError(null);
    try {
      await blogApi.adminRestoreBlog(member.userId);
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      setItems((prev) => prev.filter((item) => item.userId !== member.userId));
      if (myBlog?.userId === member.userId) setMyBlog({ ...myBlog, status: BlogVisibility.ACTIVE }, startEpoch);
      notifyToast({ tone: 'success', title: `已恢复 ${memberName(member)} 的博客` });
      void refreshMemberBlogs({ afterWrite: true });
    } catch (err) {
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      setError(err instanceof Error ? err.message : '恢复博客失败');
    } finally {
      if (useSessionStore.getState().authEpoch === startEpoch) setRestoringId(null);
    }
  }

  const resolveHiddenBlogsDialog = () => {
    if (loading) {
      return <div className={styles.postSkeleton} aria-label="正在加载已下架博客" aria-busy="true">
        <Skeleton width="100%" height={48} variant="rect" />
        <Skeleton width="100%" height={48} variant="rect" />
      </div>;
    }
    return <div className={styles.hiddenList}>
      {error && (
        <div className={styles.inlineStatus}>
          <Callout tone="danger">{error}</Callout>
          <Button variant="secondary" size="sm" onClick={() => setRetry((n) => n + 1)}>重试</Button>
        </div>
      )}
      {!error && items.length === 0 ? (
        <Empty icon={<BookOpen size={24} />} title="当前没有已下架的博客" />
      ) : (
        items.map((item) => (
          <div key={item.userId} className={styles.hiddenRow}>
            <Avatar src={item.avatarUrl || undefined} alt={memberName(item)} fallback={(memberName(item)).slice(0, 1)} size="sm" />
            <div className={styles.hiddenInfo}>
              <strong>{item.blogTitle || memberName(item)}</strong>
              <span title={item.blogUrl}>{memberName(item)} · {item.blogUrl}</span>
            </div>
            <Button
              variant="primary"
              size="sm"
              icon={<RotateCcw size={13} />}
              aria-busy={restoringId === item.userId}
              disabled={Boolean(restoringId)}
              onClick={() => setTarget(item)}
            >
              恢复上架
            </Button>
          </div>
        ))
      )}
    </div>;
  };
  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="已下架博客管理"
      size="md"
      dismissible={!restoringId}
      footer={
        <div className={styles.dialogActions}>
          <Button variant="secondary" size="sm" disabled={Boolean(restoringId)} onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </div>
      }
    >
      <OrbitAlertDialog open={Boolean(target)} onOpenChange={(next) => { if (!next) setTarget(null); }}
        title="恢复上架博客" description={`恢复后，${target ? memberName(target) : '该成员'} 的博客和文章将在成员列表和最新动态中重新公开展示。`}
        confirmLabel="恢复上架" confirmVariant="primary" onConfirm={() => target ? restore(target) : undefined} />
      {resolveHiddenBlogsDialog()}
    </OrbitModalDialog>
  );
}
