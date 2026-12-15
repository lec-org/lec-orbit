import { BlogVisibility } from '../../shared/business-enums';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { GlassButton } from '@lec-space/ui/button';
import { GlassButtonGroup } from '@lec-space/ui/button-group';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';
import { Drawer, DrawerBackdrop, DrawerContent, DrawerHeader, DrawerTitle, DrawerClose } from '@lec-space/ui/drawer';
import { Empty } from '@lec-space/ui/empty';
import { Card } from '@lec-space/ui/plain-card';
import { Callout } from '@lec-space/ui/callout';
import { OrbitGlassPopover, OrbitSearchField } from '@/components/ui';
import { Skeleton } from '@lec-space/ui/skeleton';
import { ScrollArea } from '@lec-space/ui/scroll-area';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { GlassToolbarButton } from '@lec-space/ui/toolbar';
import { ArrowLeft, ArrowRight, BookOpen, Copy, ExternalLink, House, Pencil, Plus, RefreshCw, RotateCcw, Trash2, Users } from '@lec-space/icons';
import { parseBlogUrl, resolveBlogWriteUrl } from '@shared/blogUrl';
import { BlogSiteLogo } from '@/components/BlogSiteLogo';
import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { blogApi, hasBlogDevCaptain, hasBlogDevIdentity, type MemberBlogItem } from '@/services/blogApi';
import { getOrbitClient, isDesktopRuntime } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { BlogPostList } from './BlogPostList';
import { HiddenBlogsDialog } from './HiddenBlogsDialog';
import { MyBlogDialog } from './MyBlogDialog';
import { GlassPopoverContent, GlassPopoverTrigger } from '@lec-space/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@lec-space/ui/tooltip';
import styles from './BlogHub.module.css';

/** 博客浏览操作共用上方提示，以免提示浮到原生阅读视口下面。 */
function BrowserAction({ label, children, disabled, onClick }: {
  /** 同时用于按钮读屏名称和悬停提示。 */
  label: string;
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <GlassToolbarButton
          iconOnly
          aria-label={label}
          aria-disabled={disabled || undefined}
          className={styles.browserAction}
          onClick={() => { if (!disabled) onClick(); }}
        />
      }>
        {children}
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function memberName(member: MemberBlogItem): string {
  return member.displayName || member.username || member.blogTitle || member.userId;
}

function MemberStrip({ members, selectedId, loading, onRead }: {
  members: MemberBlogItem[];
  selectedId: string | null;
  loading: boolean;
  onRead: (userId: string, url: string) => void;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const strip = stripRef.current!;
    function scrollHorizontally(event: WheelEvent) {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
      const pageOrPixel = event.deltaMode === 2 ? strip.clientWidth : 1;
      const unit = event.deltaMode === 1 ? 16 : pageOrPixel;
      event.preventDefault();
      strip.scrollLeft += event.deltaY * unit;
    }
    strip.addEventListener('wheel', scrollHorizontally, { passive: false });
    return () => strip.removeEventListener('wheel', scrollHorizontally);
  }, []);

  useLayoutEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedId, members.length]);

  return (
    <div ref={stripRef} className={`${styles.memberStrip} orbit-no-drag`} role="group" aria-label="成员博客导览" aria-busy={loading}>
      {loading && !members.length && [0, 1, 2].map((item) => (
        <div key={item} className={styles.memberSkeleton} aria-hidden="true">
          <Skeleton shape="circle" width={30} height={30} />
          <Skeleton width={76} />
        </div>
      ))}
      {!loading && !members.length && <p className={styles.noMatches}>没有符合条件的成员</p>}
      {members.map((member) => {
        const active = member.userId === selectedId;
        const name = memberName(member);
        const recent = member.hasRecentPost ? '，近 7 天有新文章' : '';
        return (
          <button key={member.userId} type="button" ref={active ? selectedRef : undefined}
            className={styles.memberChip} aria-pressed={active} aria-label={`${name}${recent}`}
            title={`${name} · ${member.blogTitle || member.blogUrl}${recent}`}
            onClick={() => onRead(member.userId, member.blogUrl)}>
            <span className={styles.avatarFrame} data-recent={member.hasRecentPost || undefined}>
              <Avatar className={styles.memberAvatar} src={member.avatarUrl || undefined} alt="" fallback={name.slice(0, 1)} size="sm" shape="circle" />
            </span>
            <span className={styles.memberName}>{name}</span>
            <BlogSiteLogo blogUrl={member.blogUrl} size={13} />
          </button>
        );
      })}
    </div>
  );
}

function viewError(error: unknown): void {
  notifyToast({ tone: 'error', title: '无法操作博客视图', description: error instanceof Error ? error.message : undefined });
}

export function BlogHubPage(): JSX.Element {
  const epoch = useOrbitStore(state => state.authEpoch);
  // 身份变化时一并关闭上个账号的表单和待确认操作。
  return <BlogWorkspace key={epoch} />;
}

function BlogWorkspace(): JSX.Element {
  const auth = useOrbitStore((state) => state.auth);
  const memberBlogs = useOrbitStore((state) => state.memberBlogs);
  const myBlog = useOrbitStore((state) => state.myBlog);
  const blogPublicConfig = useOrbitStore((state) => state.blogPublicConfig);
  const blogState = useOrbitStore((state) => state.blogState);
  const blogsLoading = useOrbitStore((state) => state.blogsLoading);
  const blogsError = useOrbitStore((state) => state.blogsError);
  const selectedBlogUserId = useOrbitStore((state) => state.selectedBlogUserId);
  const pendingBlogUrl = useOrbitStore((state) => state.pendingBlogUrl);
  const refreshMemberBlogs = useOrbitStore((state) => state.refreshMemberBlogs);
  const refreshBlogPublicConfig = useOrbitStore((state) => state.refreshBlogPublicConfig);
  const setBlogState = useOrbitStore((state) => state.setBlogState);
  const setMyBlog = useOrbitStore((state) => state.setMyBlog);
  const openBlogTarget = useOrbitStore((state) => state.openBlogTarget);
  const consumeBlogUrl = useOrbitStore((state) => state.consumeBlogUrl);
  const clearBlogTarget = useOrbitStore((state) => state.clearBlogTarget);
  const setLoginModalOpen = useOrbitStore((state) => state.setLoginModalOpen);

  const [mode, setMode] = useState<'browse' | 'recent'>('browse');
  const [query, setQuery] = useState('');
  const [selectedTag, setTag] = useState<string | null>(null);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [hiddenManageOpen, setHiddenManageOpen] = useState(false);
  const [postsAuthor, setPostsAuthor] = useState<MemberBlogItem | null>(null);
  const [hideTarget, setHideTarget] = useState<MemberBlogItem | null>(null);

  const hostRef = useRef<HTMLDivElement>(null);
  const desktop = isDesktopRuntime();
  const canAccess = auth.authenticated || hasBlogDevIdentity();
  const canHide = hasOrbitPermission(auth, OrbitPermission.PunchMemberManage) || (!auth.authenticated && hasBlogDevCaptain());
  const canEmbed = desktop && canAccess && mode === 'browse' && selectedBlogUserId !== null;
  const orbit = getOrbitClient();

  useEffect(() => {
    if (!canAccess) return;
    if (!auth.authenticated) void refreshMemberBlogs();
    void refreshBlogPublicConfig();
  }, [canAccess, auth.authenticated, auth.profile?.subject, refreshMemberBlogs, refreshBlogPublicConfig]);

  useEffect(() => {
    if (pendingBlogUrl) setMode('browse');
  }, [pendingBlogUrl]);

  // 进入博客页且尚未选中成员时，默认打开第一位已绑定博客的成员，避免大片空白占位
  useEffect(() => {
    if (canAccess && mode === 'browse' && !selectedBlogUserId && !pendingBlogUrl && memberBlogs.length > 0) {
      const first = memberBlogs[0]!;
      openBlogTarget(first.userId, first.blogUrl);
    }
  }, [canAccess, mode, selectedBlogUserId, pendingBlogUrl, memberBlogs, openBlogTarget]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!canEmbed || !host) return;

    const measure = () => {
      const rect = host.getBoundingClientRect();
      return {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      };
    };
    const savedTarget = consumeBlogUrl();
    void orbit.blog.activate(measure(), savedTarget ?? undefined).catch(viewError);
    const syncBounds = () => { void orbit.blog.setBounds(measure()).catch(viewError); };
    const observer = new ResizeObserver(syncBounds);
    observer.observe(host);
    window.addEventListener('resize', syncBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
      void orbit.blog.deactivate().catch(viewError);
    };
  }, [canEmbed, consumeBlogUrl, orbit]);

  useLayoutEffect(() => {
    if (!canAccess || mode !== 'browse' || !pendingBlogUrl) return;
    const target = consumeBlogUrl();
    if (!target) return;
    if (canEmbed) {
      void orbit.blog.navigate(target).catch(viewError);
    } else if (!desktop) {
      setBlogState({ ...useOrbitStore.getState().blogState, url: target });
    }
  }, [canAccess, canEmbed, consumeBlogUrl, desktop, mode, orbit, pendingBlogUrl, setBlogState]);

  const selected = memberBlogs.find((member) => member.userId === selectedBlogUserId);
  const current = parseBlogUrl(pendingBlogUrl || blogState.url || selected?.blogUrl);
  const tags = Array.from(new Set(memberBlogs.flatMap((member) => member.tags))).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const tag = selectedTag && tags.includes(selectedTag) ? selectedTag : null;
  const term = query.trim().toLocaleLowerCase();
  const visibleMembers = memberBlogs.filter((member) =>
    (!tag || member.tags.includes(tag)) &&
    (!term || [member.displayName, member.username, member.blogTitle, member.blogUrl, member.bio].some((value) => value.toLocaleLowerCase().includes(term))),
  );
  const ownBlogPresent = Boolean(myBlog || memberBlogs.some((member) => member.userId === auth.profile?.subject));
  const ownHosted = myBlog?.blogMode === 'HOSTED' && myBlog.status !== BlogVisibility.HIDDEN;
  const writeUrl = ownHosted ? resolveBlogWriteUrl(blogPublicConfig?.publicUrl, myBlog.blogUrl) : null;

  function readPost(userId: string, url: string): void {
    setPostsAuthor(null);
    setMode('browse');
    openBlogTarget(userId, url);
  }

  async function copyUrl(): Promise<void> {
    if (!current) return;
    const startEpoch = useOrbitStore.getState().authEpoch;
    try {
      await orbit.system.copyText(current.href);
      if (useOrbitStore.getState().authEpoch !== startEpoch) return;
      notifyToast({ tone: 'success', title: '已复制博客链接' });
    } catch (error) {
      if (useOrbitStore.getState().authEpoch === startEpoch) viewError(error);
    }
  }

  function openExternal(): void {
    if (!current) return;
    const action = desktop ? orbit.blog.openExternal() : orbit.system.openExternal(current.href);
    void action.catch(viewError);
  }

  async function hideBlog(): Promise<void> {
    if (!canHide || !hideTarget) return;
    const startEpoch = useOrbitStore.getState().authEpoch;
    try {
      await blogApi.adminHideBlog(hideTarget.userId);
    } catch (error) {
      if (useOrbitStore.getState().authEpoch !== startEpoch) return;
      throw error;
    }
    if (useOrbitStore.getState().authEpoch !== startEpoch) return;
    clearBlogTarget(hideTarget.userId);
    if (myBlog?.userId === hideTarget.userId) setMyBlog({ ...myBlog, status: BlogVisibility.HIDDEN }, startEpoch);
    notifyToast({ tone: 'success', title: '博客已下架' });
    void refreshMemberBlogs({ afterWrite: true });
  }

  const resolveBlogWorkspace = () => {
    if (!canAccess) {
      return <Card className={styles.centered}>
        <Empty icon={<Users size={30} />} title="登录后查看成员博客">
          <Button variant="primary" size="sm" onClick={() => setLoginModalOpen(true)}>使用 LecSSO 登录</Button>
        </Empty>
      </Card>;
    }
    const renderBlogFeed = () => {
      if (mode === 'recent') {
        return <ScrollArea className={styles.postScroll}>
          <div className={styles.recentFeed}>
            <BlogPostList onRead={readPost} />
          </div>
        </ScrollArea>;
      }
      const renderSelectedBlogFeed = () => {
        if (!selectedBlogUserId && blogsLoading) {
          return <Skeleton width="70%" aria-label="正在读取成员博客" />;
        }
        if (!selectedBlogUserId) {
          return <Empty icon={<BookOpen size={30} />}
            title={memberBlogs.length ? '选择一位成员开始浏览' : '还没有成员绑定博客'}
            description={memberBlogs.length ? '选择上方的成员即可阅读博客。' : '点击「开通 / 绑定博客」添加你的个人站点。'} />;
        }
        if (blogState.overlayHidden && desktop) {
          return <Empty title="浏览已暂停" description="关闭弹层即可回到原来的页面。" />;
        }
        if (!desktop) {
          return <Empty icon={<ExternalLink size={25} />} title="在浏览器中阅读博客">
            <Button size="sm" variant="secondary" icon={<ExternalLink size={15} />} disabled={!current}
              onClick={openExternal}>打开博客</Button>
          </Empty>;
        }
        if (blogState.loadError) {
          return <Empty icon={<BookOpen size={26} />} title={blogState.loadError}>
            <div className={styles.emptyActions}>
              <Button size="sm" variant="secondary" icon={<RefreshCw size={15} />}
                onClick={() => void orbit.blog.reload().catch(viewError)}>重试</Button>
              <Button size="sm" variant="secondary" icon={<ExternalLink size={15} />}
                disabled={!current} onClick={openExternal}>在浏览器打开</Button>
            </div>
          </Empty>;
        }
        return !blogState.mounted && (
          <Skeleton width="70%" aria-label="正在打开博客" />
        );
      };
      return <div className={styles.browserPane}>
        {selectedBlogUserId && (
          <div className={`${styles.toolbar} orbit-no-drag`} role="toolbar" aria-label="博客浏览工具栏">
            <GlassButtonGroup size="sm" aria-label="页面导航">
              <BrowserAction label="后退" disabled={!desktop || !blogState.canGoBack}
                onClick={() => void orbit.blog.goBack().catch(viewError)}><ArrowLeft size={16} /></BrowserAction>
              <BrowserAction label="前进" disabled={!desktop || !blogState.canGoForward}
                onClick={() => void orbit.blog.goForward().catch(viewError)}><ArrowRight size={16} /></BrowserAction>
              <BrowserAction label="刷新博客" disabled={!desktop || !current || blogState.loading}
                onClick={() => void orbit.blog.reload().catch(viewError)}><RefreshCw size={16} /></BrowserAction>
              <BrowserAction label="回到博客首页" disabled={!selected}
                onClick={() => selected && readPost(selected.userId, selected.blogUrl)}><House size={16} /></BrowserAction>
            </GlassButtonGroup>
            <div className={styles.siteMeta}>
              {selected && <Avatar size="sm" shape="circle" src={selected.avatarUrl || undefined} alt={memberName(selected)}
                fallback={<BlogSiteLogo blogUrl={selected.blogUrl} size={16} />} />}
              <div className={styles.siteLabels}>
                <strong title={selected?.blogTitle || blogState.title}>
                  {selected?.blogTitle || (selected ? memberName(selected) : blogState.title || current?.hostname)}
                </strong>
                <span title={current?.href}>
                  {selected && selected.blogTitle ? `${memberName(selected)} · ` : ''}{current?.host}
                </span>
              </div>
            </div>

            <div className={styles.trailingActions}>
              <GlassButtonGroup size="sm" aria-label="分享链接">
                <BrowserAction label="复制当前链接" disabled={!current} onClick={() => void copyUrl()}><Copy size={16} /></BrowserAction>
                <BrowserAction label="在系统浏览器打开" disabled={!current} onClick={openExternal}><ExternalLink size={16} /></BrowserAction>
              </GlassButtonGroup>
              {selected && (selected.rssUrl || selected.latestPostAt || selected.blogMode === 'HOSTED') && (
                <GlassButton size="sm" icon={<BookOpen size={15} />} iconPosition="start" aria-label="Ta 的文章"
                  onClick={() => setPostsAuthor(selected)}>
                  <span className={styles.postsLabel}>Ta 的文章</span>
                </GlassButton>
              )}
              {canHide && selected && (
                <Tooltip>
                  <TooltipTrigger render={
                    <GlassButton size="sm" icon={<Trash2 size={15} />} aria-label="下架该博客"
                      className={styles.dangerAction} onClick={() => setHideTarget(selected)} />
                  } />
                  <TooltipContent side="top">下架该博客</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        )}
        <div ref={hostRef} className={styles.viewport} aria-label="博客阅读视口">
          {renderSelectedBlogFeed()}
        </div>
      </div>;
    };
    return <>
      <div className={`${styles.controlBar} orbit-no-drag`}>
        <div className={styles.filters}>
          <SegmentedControl<'browse' | 'recent'>
            aria-label="博客视图" size="md" shape="pill" value={mode}
            options={[{ value: 'browse', label: '博客浏览' }, { value: 'recent', label: '最新动态' }]}
            onValueChange={(next) => { setTagFilterOpen(false); setQuery(''); setMode(next); }}
          />
          {mode === 'browse' && (
            <OrbitSearchField
              size="sm"
              className={styles.search}
              value={query}
              onValueChange={setQuery}
              placeholder="搜成员 / 博客…"
              aria-label="搜索成员或博客"
            />
          )}
          {mode === 'browse' && tags.length > 0 && (
            <OrbitGlassPopover avoidNativeView open={tagFilterOpen} onOpenChange={setTagFilterOpen}>
              <GlassPopoverTrigger className={styles.filterButton}
                aria-label={tag ? `按技术标签筛选，当前标签 ${tag}` : '按技术标签筛选'}>
                <span className={styles.filterLabel}>{tag ?? '全部标签'}</span>
              </GlassPopoverTrigger>
              <GlassPopoverContent over="edge" side="bottom" align="start" aria-label="技术标签">
                <div className={styles.filterOptions}>
                  {[null, ...tags].map((value) => (
                    <Button key={value ?? ''} variant={tag === value ? 'primary' : 'secondary'} size="sm" aria-pressed={tag === value}
                      onClick={() => { setTag(value); setTagFilterOpen(false); }}>{value ?? '全部标签'}</Button>
                  ))}
                </div>
              </GlassPopoverContent>
            </OrbitGlassPopover>
          )}
        </div>
        <div className={styles.headerControls}>
          {canHide && (
            <GlassButton size="sm" icon={<RotateCcw size={14} />} iconPosition="start"
              onClick={() => setHiddenManageOpen(true)}>
              下架管理
            </GlassButton>
          )}
          {writeUrl && (
            <GlassButton size="sm" icon={<ExternalLink size={14} />} iconPosition="start"
              onClick={() => void orbit.system.openExternal(writeUrl.href).catch(viewError)}>
              写文章
            </GlassButton>
          )}
          <GlassButton material="tinted" size="sm" className={styles.primaryAction}
            icon={ownBlogPresent ? <Pencil size={15} /> : <Plus size={15} />} iconPosition="start"
            onClick={() => setConfigOpen(true)}>
            {ownBlogPresent ? '编辑我的博客' : '开通 / 绑定博客'}
          </GlassButton>
        </div>
      </div>
      {blogsError && (
        <div className={styles.inlineStatus}>
          <Callout tone="warning">{blogsError}</Callout>
          <Button variant="secondary" size="sm" onClick={() => void refreshMemberBlogs()}>重试</Button>
        </div>
      )}
      {mode === 'browse' && (blogsLoading || memberBlogs.length > 0) && (
        <MemberStrip members={visibleMembers} selectedId={selectedBlogUserId} loading={blogsLoading && !memberBlogs.length} onRead={readPost} />
      )}
      {renderBlogFeed()}
    </>;
  };
  return (
    <section className={styles.page} aria-label="成员博客">
      {resolveBlogWorkspace()}

      <MyBlogDialog open={configOpen && canAccess} onOpenChange={setConfigOpen} />
      <HiddenBlogsDialog open={hiddenManageOpen && canHide} onOpenChange={setHiddenManageOpen} />
      <Drawer open={Boolean(postsAuthor)} onOpenChange={(next) => { if (!next) setPostsAuthor(null); }} side="right">
        <DrawerBackdrop />
        <DrawerContent className={styles.postsDrawer}>
          <DrawerHeader className={styles.drawerHeader}>
            <DrawerTitle className={styles.drawerTitle}>{postsAuthor ? `${memberName(postsAuthor)}的文章` : '成员文章'}</DrawerTitle>
            <DrawerClose variant="icon" aria-label="关闭文章抽屉" />
          </DrawerHeader>
          {postsAuthor && <ScrollArea key={postsAuthor.userId} className={styles.postScroll}>
            <BlogPostList authorId={postsAuthor.userId} onRead={readPost} />
          </ScrollArea>}
        </DrawerContent>
      </Drawer>
      <OrbitAlertDialog requireSlideToConfirm open={canHide && Boolean(hideTarget)} onOpenChange={(next) => { if (!next) setHideTarget(null); }}
        title="下架成员博客" description={`下架后，${hideTarget?.blogTitle || (hideTarget && memberName(hideTarget)) || '该成员'}的博客和文章将从成员列表及最新动态中隐藏。`}
        confirmLabel="确认下架" onConfirm={hideBlog} />
    </section>
  );
}
