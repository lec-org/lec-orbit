import { BlogVisibility } from '../../shared/business-enums';
import { useEffect, useId, useState, type FormEvent, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Field, FieldDescription, FieldLabel, FieldError } from '@lec-space/ui/field';
import { Input, Textarea } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Switch } from '@lec-space/ui/plain-switch';
import { TagsInput } from '@lec-space/ui/tags-input';
import { RefreshCw, Trash2 } from '@lec-space/icons';
import { parseBlogUrl, resolveBlogWriteUrl, validateHostedSlug } from '@shared/blogUrl';
import { blogApi, BlogApiError, type BlogMode } from '@/services/blogApi';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useSessionStore } from '@/stores/useOrbitStore';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';
import styles from './BlogHub.module.css';

interface MyBlogForm {
  hostedSlug: string;
  blogUrl: string;
  blogTitle: string;
  bio: string;
  tags: string[];
  rssUrl: string;
  autoDiscoverRss: boolean;
}

const MODE_OPTIONS = [
  { value: 'HOSTED', label: '工作室托管' },
  { value: 'EXTERNAL', label: '绑定外部博客' },
] as const;

const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 24;
const TAG_COUNT_ERROR = `最多添加 ${MAX_TAGS} 个标签，按 Esc 丢弃多余内容`;
const TAG_LENGTH_ERROR = `每个标签最多 ${MAX_TAG_LENGTH} 字`;

const EMPTY_FORM: MyBlogForm = {
  hostedSlug: '',
  blogUrl: '',
  blogTitle: '',
  bio: '',
  tags: [],
  rssUrl: '',
  autoDiscoverRss: true,
};

/** 由博客壳层控制开关，保存、解绑期间保留当前表单。 */
export function MyBlogDialog({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  const myBlog = useSessionStore((state) => state.myBlog);
  const blogPublicConfig = useSessionStore((state) => state.blogPublicConfig);
  const setMyBlog = useSessionStore((state) => state.setMyBlog);
  const refreshMemberBlogs = useSessionStore((state) => state.refreshMemberBlogs);
  const refreshBlogPublicConfig = useSessionStore((state) => state.refreshBlogPublicConfig);
  const clearBlogTarget = useSessionStore((state) => state.clearBlogTarget);
  const formId = useId();
  const [mode, setMode] = useState<BlogMode>('HOSTED');
  const [form, setForm] = useState<MyBlogForm>(EMPTY_FORM);
  const [tagError, setTagError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | 'sync' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [retry, setRetry] = useState(0);


  useEffect(() => {
    if (!open) return;
    const startEpoch = useSessionStore.getState().authEpoch;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    setError(null);
    setWarning(null);
    setTagError(null);
    setConfirmDelete(false);

    void Promise.all([
      blogApi.getMyBlog(controller.signal),
      refreshBlogPublicConfig(),
    ])
      .then(([detail, config]) => {
        if (controller.signal.aborted || useSessionStore.getState().authEpoch !== startEpoch) return;
        setMyBlog(detail, startEpoch);
        if (detail) {
          const currentMode: BlogMode = detail.blogMode === 'HOSTED' ? 'HOSTED' : 'EXTERNAL';
          setMode(currentMode);
          setForm({
            hostedSlug: detail.hostedSlug ?? '',
            blogUrl: currentMode === 'EXTERNAL' ? detail.blogUrl : '',
            blogTitle: detail.blogTitle,
            bio: detail.bio,
            tags: detail.tags,
            rssUrl: detail.rssUrl ?? '',
            autoDiscoverRss: !detail.rssUrl,
          });
        } else {
          setMode(config ? 'HOSTED' : 'EXTERNAL');
          setForm(EMPTY_FORM);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && useSessionStore.getState().authEpoch === startEpoch) {
          setLoadError(error instanceof Error ? error.message : '无法读取博客配置');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && useSessionStore.getState().authEpoch === startEpoch) setLoading(false);
      });
    return () => controller.abort();
  }, [open, retry, setMyBlog, refreshBlogPublicConfig]);

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    const startEpoch = useSessionStore.getState().authEpoch;
    event.preventDefault();
    if (fieldsDisabled) return;
    // TagsInput 会在失焦时提交标签，超限或过长的草稿仍留在输入框中。
    const input = event.currentTarget.elements.namedItem(`${formId}-tags`);
    const draft = input instanceof HTMLInputElement ? input.value.trim() : '';
    const tags = draft && !form.tags.includes(draft) ? [...form.tags, draft] : form.tags;
    if (tags.length > MAX_TAGS || tags.some((value) => value.length > MAX_TAG_LENGTH)) {
      setTagError(tags.length > MAX_TAGS ? TAG_COUNT_ERROR : TAG_LENGTH_ERROR);
      return;
    }

    if (mode === 'HOSTED') {
      const slug = form.hostedSlug.trim().toLowerCase();
      const slugError = validateHostedSlug(slug);
      if (slugError) {
        setError(slugError);
        return;
      }
      const wasHosted = myBlog?.blogMode === 'HOSTED';
      setBusy('save');
      setError(null);
      setWarning(null);
      try {
        const saved = await blogApi.enableHostedBlog({
          hostedSlug: slug,
          blogTitle: form.blogTitle,
          bio: form.bio,
          tags,
        });
        if (useSessionStore.getState().authEpoch !== startEpoch) return;
        setMyBlog(saved, startEpoch);
        const writeUrl = resolveBlogWriteUrl(blogPublicConfig?.publicUrl, saved.blogUrl);
        notifyToast({
          tone: 'success',
          title: wasHosted ? '托管博客已更新' : '工作室博客已开通',
          description: wasHosted ? undefined : '现在可以打开 Markdown 写作台发布第一篇文章。',
          action: !wasHosted && writeUrl
            ? { label: '去写文章', onClick: () => void getOrbitClient().system.openExternal(writeUrl.href) }
            : undefined,
        });
        onOpenChange(false);
        void refreshMemberBlogs({ afterWrite: true });
      } catch (error) {
        if (useSessionStore.getState().authEpoch !== startEpoch) return;
        setError(error instanceof Error ? error.message : '无法开通或保存托管博客');
      } finally {
        if (useSessionStore.getState().authEpoch === startEpoch) setBusy(null);
      }
      return;
    }

    const blogUrl = parseBlogUrl(form.blogUrl);
    const rssUrl = form.rssUrl.trim();
    if (!blogUrl || (rssUrl && !parseBlogUrl(rssUrl))) {
      setError('博客主页和选填的订阅地址都须使用有效的 HTTP 或 HTTPS 链接。');
      return;
    }
    setBusy('save');
    setError(null);
    setWarning(null);
    try {
      const saved = await blogApi.upsertMyBlog({
        blogUrl: blogUrl.href,
        blogTitle: form.blogTitle,
        bio: form.bio,
        tags,
        rssUrl,
        autoDiscoverRss: form.autoDiscoverRss,
      });
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      setMyBlog(saved, startEpoch);
      notifyToast({ tone: 'success', title: '博客已保存' });
      onOpenChange(false);
      void refreshMemberBlogs({ afterWrite: true });
    } catch (error) {
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      setError(error instanceof Error ? error.message : '无法保存博客配置');
    } finally {
      if (useSessionStore.getState().authEpoch === startEpoch) setBusy(null);
    }
  }

  async function unbind(): Promise<void> {
    const startEpoch = useSessionStore.getState().authEpoch;
    if (!myBlog || fieldsDisabled) return;
    setBusy('delete');
    setError(null);
    setWarning(null);
    try {
      await blogApi.deleteMyBlog();
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      setMyBlog(null, startEpoch);
      clearBlogTarget(myBlog.userId);
      notifyToast({ tone: 'success', title: '博客已解绑' });
      onOpenChange(false);
      void refreshMemberBlogs({ afterWrite: true });
    } catch (error) {
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      setError(error instanceof Error ? error.message : '无法解绑博客');
    } finally {
      if (useSessionStore.getState().authEpoch === startEpoch) setBusy(null);
    }
  }

  async function syncNow(): Promise<void> {
    if (fieldsDisabled) return;
    const startEpoch = useSessionStore.getState().authEpoch;
    setBusy('sync');
    setError(null);
    setWarning(null);
    try {
      await blogApi.syncMyBlog();
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      notifyToast({ tone: 'info', title: '已提交文章同步请求' });
      void blogApi.getMyBlog().then(detail => setMyBlog(detail, startEpoch)).catch(() => undefined);
    } catch (error) {
      if (useSessionStore.getState().authEpoch !== startEpoch) return;
      if (error instanceof BlogApiError && error.status === 429) {
        setWarning(error.message);
      } else {
        setError(error instanceof Error ? error.message : '无法启动文章同步');
      }
    } finally {
      if (useSessionStore.getState().authEpoch === startEpoch) setBusy(null);
    }
  }

  const hidden = myBlog?.status === BlogVisibility.HIDDEN;
  const fieldsDisabled = Boolean(busy) || hidden;
  const hostedBase = parseBlogUrl(blogPublicConfig?.publicUrl)?.href.replace(/\/+$/, '') ?? 'https://blog.lecspace.top';
  const submitLabel = mode === 'HOSTED' && myBlog?.blogMode !== 'HOSTED' ? '开通博客' : '保存';

  const resolveMyBlogDialog = () => {
    if (loading) {
      return <div className={styles.postSkeleton} aria-label="正在读取博客配置" aria-busy="true">
        <Skeleton width="100%" height={40} variant="rect" />
        <Skeleton width="100%" height={40} variant="rect" />
      </div>;
    }
    if (loadError) {
      return <div className={styles.inlineStatus}>
        <Callout tone="danger">{loadError}</Callout>
        <Button variant="secondary" size="sm" onClick={() => setRetry((count) => count + 1)}>重试</Button>
      </div>;
    }
    return <form id={formId} className={styles.form} onSubmit={(event) => void save(event)}>
      {hidden && <Callout tone="warning">博客已被队长下架，当前无法修改、同步或解绑，请联系队长恢复。</Callout>}
      <SegmentedControl<BlogMode>
        fullWidth
        aria-label="博客模式"
        options={MODE_OPTIONS.map((option) => ({ ...option, disabled: fieldsDisabled }))}
        value={mode}
        onValueChange={(value) => {
          if (fieldsDisabled) return;
          setMode(value);
          setError(null);
          setWarning(null);
        }}
      />
      {mode === 'HOSTED' ? (
        <>
          {myBlog?.blogMode === 'EXTERNAL' && (
            <Callout>切换为工作室托管后将停止外部 RSS 同步，你可以直接在工作室 Markdown 写作台发文。</Callout>
          )}
          <Field disabled={fieldsDisabled}>
            <FieldLabel>博客短链</FieldLabel>
            <Input maxLength={32} value={form.hostedSlug}
              onValueChange={(hostedSlug) => setForm({ ...form, hostedSlug })} placeholder="例如 alice" />
            <FieldDescription>{hostedBase}/u/ · 留空自动按用户名生成</FieldDescription>
          </Field>
        </>
      ) : (
        <>
          {myBlog?.blogMode === 'HOSTED' && (
            <Callout tone="warning">切换到外部博客后，托管主页将暂时下线，站内文章和草稿都会保留。随时切回工作室托管即可恢复主页。</Callout>
          )}
          <Field disabled={fieldsDisabled}>
            <FieldLabel required>博客主页 URL</FieldLabel>
            <Input required type="url" maxLength={512} value={form.blogUrl}
              onValueChange={(blogUrl) => setForm({ ...form, blogUrl })} placeholder="https://example.com" />
          </Field>
        </>
      )}
      <Field disabled={fieldsDisabled}>
        <FieldLabel>博客名称</FieldLabel>
        <Input maxLength={128} value={form.blogTitle}
          onValueChange={(blogTitle) => setForm({ ...form, blogTitle })} />
      </Field>
      <Field disabled={fieldsDisabled}>
        <FieldLabel>一句话简介</FieldLabel>
        <Textarea rows={3} maxLength={300} value={form.bio}
          onValueChange={(bio) => setForm({ ...form, bio })} />
      </Field>
      <Field disabled={fieldsDisabled} invalid={Boolean(tagError)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && event.target instanceof HTMLInputElement && event.target.value) {
            // 先让 TagsInput 清空草稿，避免同时关闭整个对话框。
            event.preventDefault();
            event.stopPropagation();
            setTagError(null);
          }
        }}>
        <FieldLabel htmlFor={`${formId}-tags`}>技术标签</FieldLabel>
        <TagsInput
          id={`${formId}-tags`}
          aria-label="技术标签"
          aria-describedby={`${formId}-tag-help${tagError ? ` ${formId}-tag-error` : ''}`}
          value={form.tags}
          disabled={fieldsDisabled}
          invalid={Boolean(tagError)}
          maxTags={MAX_TAGS}
          acceptPasteSplit
          validate={(value) => value.length <= MAX_TAG_LENGTH || TAG_LENGTH_ERROR}
          onInputChange={() => setTagError(null)}
          onReject={(_, reason, message) => {
            if (reason === 'max') setTagError(TAG_COUNT_ERROR);
            if (reason === 'invalid') setTagError(message ?? TAG_LENGTH_ERROR);
          }}
          onValueChange={(tags) => {
            if (tags.length < form.tags.length || !tags.length) setTagError(null);
            setForm((current) => ({ ...current, tags }));
          }}
        />
        <FieldDescription id={`${formId}-tag-help`}>按回车添加或粘贴多个标签，最多 8 个，每个最多 24 字。</FieldDescription>
        <FieldError id={`${formId}-tag-error`}>{tagError}</FieldError>
      </Field>
      {mode === 'EXTERNAL' && (
        <>
          <Field disabled={fieldsDisabled}>
            <FieldLabel>RSS / Atom 地址</FieldLabel>
            <Input type="url" maxLength={512} value={form.rssUrl}
              onValueChange={(rssUrl) => setForm({ ...form, rssUrl })} />
          </Field>
          <Switch label="未填订阅地址时，自动从博客首页查找" disabled={fieldsDisabled || Boolean(form.rssUrl.trim())} checked={form.autoDiscoverRss}
            onCheckedChange={(autoDiscoverRss) => setForm({ ...form, autoDiscoverRss })} />
          {myBlog?.blogMode !== 'HOSTED' && myBlog?.rssUrl && (
            <div className={styles.syncBox}>
              <span>{myBlog.lastSyncedAt ? `上次同步：${new Date(myBlog.lastSyncedAt).toLocaleString('zh-CN')}` : '尚未同步'}</span>
              <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} disabled={hidden || Boolean(busy)}
                aria-busy={busy === 'sync'} onClick={() => void syncNow()}>
                立即同步文章
              </Button>
              {myBlog.syncError && <Callout tone="warning">{myBlog.syncError}</Callout>}
            </div>
          )}
        </>
      )}

      {warning && <Callout tone="warning">{warning}</Callout>}
      {error && <Callout tone="danger">{error}</Callout>}
    </form>;
  };
  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      transitionKey={loading || loadError ? null : mode}
      title={myBlog ? '编辑我的博客' : '开通 / 绑定博客'}
      size="md"
      dismissible={!busy}
      footer={
        <div className={styles.dialogFooter}>
          {myBlog && (
            <Button
              variant="destructive"
              size="sm"
              icon={<Trash2 size={14} />}
              onClick={() => setConfirmDelete(true)}
              disabled={hidden || Boolean(busy) || loading || Boolean(loadError)}
              aria-busy={busy === 'delete'}
            >
              解绑博客
            </Button>
          )}
          <div className={styles.dialogActions}>
            <Button variant="secondary" size="sm" disabled={Boolean(busy)} onClick={() => onOpenChange(false)}>取消</Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              size="sm"
              disabled={hidden || loading || Boolean(loadError) || Boolean(busy)}
              aria-busy={busy === 'save'}
            >
              {submitLabel}
            </Button>
          </div>
        </div>
      }
    >
      <OrbitAlertDialog open={confirmDelete} onOpenChange={setConfirmDelete} title="解绑博客"
        description={myBlog?.blogMode === 'HOSTED' ? '解绑后，博客目录将不再显示托管主页，已有文章会保留。' : '解绑后会删除已同步的文章。'}
        confirmLabel="确认解绑" onConfirm={unbind} />
      {resolveMyBlogDialog()}
    </OrbitModalDialog>
  );
}
