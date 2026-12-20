import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { PunchReceiptState } from '../../shared/business-enums';
import { openMeetingDocument } from '@/services/meetingDocument';
import { ApprovalState, NotificationKind, OrbitNavKey } from '../../shared/business-enums';
import { GlassButton } from '@lec-space/ui/button';
/** 统一通知与公告中心：左侧「应用图标 + 名称」竖向频道列表，右侧实时消息流 / 审批卡片 / 富文本公告与 IM 全员已读回执。 */
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';
import { SubmitReportDialog } from '@/components/SubmitReportDialog';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type JSX, type ReactNode } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Badge } from '@lec-space/ui/plain-badge';
import { Button, IconButton } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Empty } from '@lec-space/ui/empty';
import { Input } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { activateSwitchOnEnter } from '@/components/ui/switchKeyboard';
import { GlassSwitch } from '@lec-space/ui/switch';
import { Switch } from '@lec-space/ui/plain-switch';
import { Tag } from '@lec-space/ui/tag';
import { BookOpen, Check, Clock3, Trash2 } from '@lec-space/icons';
import {
  ArrowRight,
  ArrowUpRight,
  BellRing,
  Bold,
  CheckCheck,
  Code,
  Code2,
  ExternalLink,
  Eye,
  FileText,
  Gamepad2,
  GitCommitHorizontal,
  GitCompareArrows,
  Globe,
  HardDrive,
  Heading2,
  ImagePlus,
  Inbox,
  Italic,
  Link2,
  List,
  ListOrdered,
  Megaphone,
  Pencil,
  Pin,
  Plus,
  Quote,
  Rocket,
  Rss,
  ShieldCheck,
  Underline,
  Users,
  Bot,
  X,
} from 'lucide-react';
import { parseBotPayload } from '@/services/botPayload';
import { parseBlogUrl } from '@shared/blogUrl';
import { MemberMention, MemberMentionList, type MemberMentionHint } from '@/components/MemberMention';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { getOrbitClient } from '@/services/orbitClient';
import {
  orbitServerApi,
  type OrbitAnnouncement,
  type OrbitAnnouncementReceipts,
  type OrbitNotificationItem,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { getKnownAppDisplayName, parseNotificationReleaseDetail } from './releaseMeta';
import { OrbitAlertDialog, OrbitContextMenu, OrbitGlassPopover } from '@/components/ui';
import { ContextMenuTrigger, ContextMenuItem, ContextMenuContent } from '@lec-space/ui/context-menu';
import { GlassPopoverTrigger, GlassPopoverContent } from '@lec-space/ui/popover';
import { Progress, ProgressTrack, ProgressIndicator } from '@lec-space/ui/progress';
import { Statistic } from '@lec-space/ui/statistic';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Field, FieldLabel, FieldError } from '@lec-space/ui/field';
import { validateAnnouncementLink } from './announcementLink';
import { APP_CHANNELS, type AppChannelMeta, type ChannelKey } from './inboxChannels';
import styles from './Inbox.module.css';

const SOURCE_LABELS: Record<string, string> = {
  'orbit-bot': '推送 Bot',
  'lec-doc': '乐程云文档',
  'lec-blog': '成员博客',
  'lec-punch': '考勤打卡',
  'lecpunch-api': '考勤打卡 API',
  'lecpunch-web': '考勤打卡前端',
  'lec-drive': '云盘素材',
  'lec-oj': '在线判题',
  'lec-oj-judge': '判题评测机',
  'lec-sso': '统一身份',
  'lec-website': '乐程官网',
  'lec-orbit-server': 'Orbit 服务端',
  orbit: 'Orbit 伴程',
  'lec-orbit': 'Orbit 伴程',
};

function resolveSourceVisual(sourceApp: string): { icon: ReactNode; accentClass: string } {
  const s = sourceApp.trim().toLowerCase();
  if (s === 'lec-website' || s.includes('website')) {
    return { icon: <Globe size={14} />, accentClass: 'iconWebsite' };
  }
  const chMeta = APP_CHANNELS.find((c) => c.id === normalizeSourceChannel(sourceApp));
  return {
    icon: chMeta?.icon ?? <Inbox size={13} />,
    accentClass: chMeta?.accentClass ?? 'iconAll',
  };
}

function normalizeSourceChannel(sourceApp: string): ChannelKey {
  const s = sourceApp.trim().toLowerCase();
  if (s === 'orbit-bot') return s;
  if (s === 'lec-doc' || s.startsWith('lec-doc-') || s.startsWith('lecdoc')) return 'lec-doc';
  if (s === 'lec-blog') return 'lec-blog';
  if (s === 'lec-punch' || s.startsWith('lec-punch-') || s.startsWith('lecpunch')) return 'lec-punch';
  if (s === 'lec-drive' || s.startsWith('lec-drive-') || s.startsWith('lecdrive')) return 'lec-drive';
  if (s === 'lec-oj' || s.startsWith('lec-oj-') || s.startsWith('lecoj')) return 'lec-oj';
  if (s === 'lec-sso' || s.startsWith('lec-sso-') || s.startsWith('lecsso')) return 'lec-sso';
  if (s === 'orbit' || s.startsWith('lec-orbit')) return 'orbit';
  return 'orbit';
}

const BOT_LEVEL_TONE: Record<'info' | 'success' | 'warning' | 'error', 'brand' | 'success' | 'warning' | 'danger'> = {
  info: 'brand',
  success: 'success',
  warning: 'warning',
  error: 'danger',
};

function BotMetadata({ item }: { item: OrbitNotificationItem }) {
  if (item.sourceApp !== 'orbit-bot') return null;
  const { botName, level, url } = parseBotPayload(item.payload);
  return (
    <div className={styles.botMeta}>
      {botName && <Tag className={styles.botName} size="sm">{botName}</Tag>}
      <Tag size="sm" tone={BOT_LEVEL_TONE[level]}>{level}</Tag>
      {url && <Button size="sm" onClick={() => void getOrbitClient().system.openExternal(url)}>打开链接</Button>}
    </div>
  );
}

function sourceTagLabel(sourceApp: string): string {
  return SOURCE_LABELS[sourceApp.trim().toLowerCase()] ?? sourceApp;
}

export function InboxPage(): JSX.Element {
  const scope = useOrbitStore((s) => `${s.authEpoch}:${s.auth.authenticated}:${s.auth.profile?.subject ?? ''}`);
  return <InboxContent key={scope} />;
}

import { useInboxContentPart1 } from './indexInboxContentPart1';
import { useInboxContentPart2 } from './indexInboxContentPart2';

function InboxContent(): JSX.Element {
  const part1 = useInboxContentPart1();
  const part2 = useInboxContentPart2(part1);
  const { auth, canManageAnnouncements, punchNotifications, ackPunchNotification, orbitServerOnline, orbitAnnouncements, orbitNotifications, refreshOrbitCenter, studioMembers, refreshStudioMembers, setActiveTab, openBlogTarget, acceptHubRoomInvite, denyHubRoomInvite, activeChannel, setActiveChannel, unreadOnly, setUnreadOnly, busyActionId, setBusyActionId, profileSeed, setProfileSeed, viewingAnn, setViewingAnn, viewingNotif, setViewingNotif, receiptsOpen, setReceiptsOpen, receiptsLoading, setReceiptsLoading, receiptsData, setReceiptsData, receiptsTab, setReceiptsTab, reminding, setReminding, editorOpen, setEditorOpen, editingId, setEditingId, editorTitle, setEditorTitle, editorPinned, setEditorPinned, editorSaving, setEditorSaving, editorUploadingImg, setEditorUploadingImg, editorError, setEditorError, editorRef, withdrawTarget, setWithdrawTarget, linkOpen, setLinkOpen, linkDraft, setLinkDraft, linkError, setLinkError, editorRange, fileInputRef, receiptRequest, closeReceipts, openReceiptsModal, handleRemindUnread, openEditor, execEditorCmd, rememberSelection, insertLink, handleImageFilePicked, handleSaveAnnouncement, handleDeleteAnnouncement, handleMarkOrbitNotifRead, handleMarkAllRead, handleApprovalDecision, allNotifications, unreadByChannel, visibleNotifications, releaseDetailById, currentMeta, overviewChannels, appChannels, renderReceipts, resolveInboxPage } = { ...part1, ...part2 };
  return (
    <div className={styles.splitPage}>
      {/* 左侧竖向「应用 Icon + 名称」频道列表 */}
      <aside className={styles.channelRail} aria-label="通知应用频道">
        <div className={styles.railHeader}>
          <h2 className={styles.railTitle}>通知中心</h2>
        </div>

        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>总览</div>
          {overviewChannels.map((ch) => {
            const count = unreadByChannel[ch.id];
            return (
              <Button variant="ghost" size="sm"
                key={ch.id}
                type="button"
                className={`${styles.channelItem} ${
                  activeChannel === ch.id ? styles.channelItemActive : ''
                }`}
                onClick={() => setActiveChannel(ch.id)}
              >
                <span className={`${styles.appIcon} ${styles[ch.accentClass]}`}>{ch.icon}</span>
                <span className={styles.channelText}>
                  <span className={styles.channelName}>{ch.name}</span>
                  <span className={styles.channelSub}>{ch.subtitle}</span>
                </span>
                {count > 0 && <Badge count={count} />}
              </Button>
            );
          })}
        </div>

        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>接入应用</div>
          {appChannels.map((ch) => {
            const count = unreadByChannel[ch.id];
            return (
              <Button variant="ghost" size="sm"
                key={ch.id}
                type="button"
                className={`${styles.channelItem} ${
                  activeChannel === ch.id ? styles.channelItemActive : ''
                }`}
                onClick={() => setActiveChannel(ch.id)}
              >
                <span className={`${styles.appIcon} ${styles[ch.accentClass]}`}>{ch.icon}</span>
                <span className={styles.channelText}>
                  <span className={styles.channelName}>{ch.name}</span>
                  <span className={styles.channelSub}>{ch.subtitle}</span>
                </span>
                {count > 0 && <Badge count={count} />}
              </Button>
            );
          })}
        </div>
      </aside>

      {/* 右侧内容区 */}
      <section className={styles.mainPane}>
        <header className={styles.paneHeader}>
          <div className={styles.paneTitleGroup}>
            <span className={`${styles.appIcon} ${styles.appIconLg} ${styles[currentMeta.accentClass]}`}>
              {currentMeta.icon}
            </span>
            <div>
              <h1 className={styles.heading}>{currentMeta.name}</h1>
              <p className={styles.subheading}>{currentMeta.subtitle}</p>
            </div>
          </div>

          <div className={styles.headerActions} onKeyDownCapture={activateSwitchOnEnter}>
            {auth.authenticated && <SubmitReportDialog />}
            {activeChannel === 'announcements' ? (
              canManageAnnouncements && (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Plus size={14} />}
                  onClick={() => openEditor()}
                >
                  发布公告
                </Button>
              )
            ) : (
              <>
                <GlassSwitch className={styles.unreadToggle} label="仅未读" labelSide="left" size="sm"
                  checked={unreadOnly} onCheckedChange={setUnreadOnly} />
                {orbitNotifications.some((n) => !n.isRead) && (
                  <GlassButton
                    material="tinted"
                    size="sm"
                    iconPosition="start" icon={<CheckCheck size={14} />}
                    onClick={() => void handleMarkAllRead()}
                  >
                    全部已读
                  </GlassButton>
                )}
              </>
            )}
          </div>
        </header>

        {!orbitServerOnline && (
          <Callout tone="info">
            Orbit 实时通知服务暂未连接，当前优先展示已同步的本地考勤消息。
          </Callout>
        )}

        <div className={styles.paneBody}>
          {resolveInboxPage()}
        </div>
      </section>

      {/* 通知 / 发布更新详情弹窗 */}
      {(() => {
        const detail = viewingNotif
          ? parseNotificationReleaseDetail(viewingNotif, orbitNotifications)
          : null;
        const visual = viewingNotif ? resolveSourceVisual(viewingNotif.sourceApp) : null;
        const renderNotificationDetail = () => {
          if (!detail || !viewingNotif) return null;
          if (detail.isRelease) {
            const renderReleaseCommits = () => {
              if (detail.commits.length > 0) {
                return <ul className={styles.commitList}>
                  {detail.commits.map((c, idx) => (
                    <li key={`${c.sha || idx}`} className={styles.commitItem}>
                      <div className={styles.commitHead}>
                        {c.shortSha && <span className={styles.shaPill}>{c.shortSha}</span>}
                        <span className={styles.commitMsg}>{c.message.split('\n')[0]}</span>
                        {c.url && (
                          <Button variant="ghost" size="sm"
                            type="button"
                            className={styles.commitLinkBtn}
                            onClick={() => void getOrbitClient().system.openExternal(c.url!)}
                          >
                            查看 <ArrowUpRight size={12} />
                          </Button>
                        )}
                      </div>
                      {(c.authorLogin || c.author || c.committedAt) && (
                        <div className={styles.commitSub}>
                          {(c.authorLogin || c.author) && (
                            <MemberMention
                              size="small"
                              githubLogin={c.authorLogin}
                              name={c.author}
                              avatar={c.authorAvatar}
                              onSelectMember={setProfileSeed}
                            />
                          )}
                          {c.committedAt && (
                            <span>{new Date(c.committedAt).toLocaleString('zh-CN')}</span>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>;
              }
              if (detail.commitTitle) {
                return <div className={styles.changelogBox}>
                  <div className={styles.changelogTitle}>{detail.commitTitle}</div>
                  {detail.commitBody && (
                    <pre className={styles.changelogPre}>{detail.commitBody}</pre>
                  )}
                </div>;
              }
              return <div className={styles.changelogEmpty}>
                <p>{viewingNotif.body}</p>
                <span>
                  该次历史发布未附带提交正文，点击下方「查看本次 Commit」或「对比版本 Diff」可在 GitHub 查看完整代码改动与提交说明。
                </span>
              </div>;
            };
            return <>
              <div className={styles.releaseHero}>
                <div className={styles.releaseHeroTop}>
                  <div className={styles.releaseTitle}>{viewingNotif.title}</div>
                  <Tag tone="success">
                    <Rocket size={11} style={{ marginRight: 3 }} />
                    {detail.environment}
                  </Tag>
                </div>

                {detail.shortSha && (
                  <div className={styles.versionFlowRow}>
                    {detail.previousShortSha ? (
                      <>
                        <span className={styles.shaChipMuted}>{detail.previousShortSha}</span>
                        <ArrowRight size={13} className={styles.flowArrow} />
                        <span className={styles.shaChipActive}>{detail.shortSha}</span>
                      </>
                    ) : (
                      <span className={styles.shaChipActive}>Commit {detail.shortSha}</span>
                    )}
                    {detail.buildNumber && (
                      <Tag tone="neutral">构建 #{detail.buildNumber}</Tag>
                    )}
                    {(detail.authorLogin || detail.author) && (
                      <MemberMention
                        size="small"
                        githubLogin={detail.authorLogin}
                        name={detail.author}
                        avatar={detail.authorAvatar}
                        roleLabel="主提交"
                        onSelectMember={setProfileSeed}
                      />
                    )}
                    {typeof detail.filesChanged === 'number' && detail.filesChanged > 0 && (
                      <span className={styles.diffStatText}>
                        改动 {detail.filesChanged} 个文件
                        {typeof detail.additions === 'number' && (
                          <span className={styles.diffAdd}> +{detail.additions}</span>
                        )}
                        {typeof detail.deletions === 'number' && (
                          <span className={styles.diffDel}> -{detail.deletions}</span>
                        )}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {(detail.proposer || detail.contributors.length > 0) && (
                <div className={styles.detailSection}>
                  <div className={styles.detailSectionTitle}>
                    <Users size={14} /> 参与成员与贡献者
                  </div>
                  <div className={styles.contributorBox}>
                    <MemberMentionList
                      size="md"
                      maxVisible={12}
                      hints={[
                        ...(detail.proposer
                          ? [
                            {
                              githubLogin: detail.proposer.githubLogin,
                              handle: detail.proposer.handle,
                              name: detail.proposer.name,
                              avatar: detail.proposer.avatar,
                              roleLabel: detail.proposer.roleLabel ?? '需求提出',
                            },
                          ]
                          : []),
                        ...detail.contributors.map((c) => ({
                          githubLogin: c.githubLogin,
                          handle: c.handle,
                          name: c.name,
                          avatar: c.avatar,
                          roleLabel:
                            c.roleLabel ??
                            (c.commits && c.commits > 1 ? `${c.commits} 次提交` : '代码贡献'),
                        })),
                      ]}
                      onSelectMember={setProfileSeed}
                    />
                    <span className={styles.contributorHint}>
                      已按 LecSSO 绑定的 GitHub 账号自动关联工作室成员，点击可查看个人名片
                    </span>
                  </div>
                </div>
              )}

              <div className={styles.detailSection}>
                <div className={styles.detailSectionTitle}>
                  <GitCommitHorizontal size={14} /> 更新内容
                </div>
                {renderReleaseCommits()}
              </div>

              <div className={styles.detailMetaGrid}>
                <div className={styles.metaCell}>
                  <span>应用标识</span>
                  <strong>{detail.appName}</strong>
                </div>
                {detail.version && (
                  <div className={styles.metaCell}>
                    <span>镜像版本</span>
                    <strong className={styles.monoText}>{detail.version}</strong>
                  </div>
                )}
                {detail.repo && (
                  <div className={styles.metaCell}>
                    <span>代码仓库</span>
                    <strong className={styles.monoText}>{detail.repo}</strong>
                  </div>
                )}
                {detail.triggeredBy && (
                  <div className={styles.metaCell}>
                    <span>触发方式</span>
                    <strong>{detail.triggeredBy}</strong>
                  </div>
                )}
              </div>

              <div className={styles.detailActionBar}>
                {detail.inAppTab && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const tab = detail.inAppTab!;
                      setViewingNotif(null);
                      setActiveTab(tab);
                    }}
                  >
                    在 Orbit 内打开
                  </Button>
                )}
                {detail.appUrl && (
                  <Button
                    variant={detail.inAppTab ? 'secondary' : 'primary'}
                    size="sm"
                    icon={<ExternalLink size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.appUrl!)}
                  >
                    访问线上应用
                  </Button>
                )}
                {detail.compareUrl && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<GitCompareArrows size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.compareUrl!)}
                  >
                    对比版本 Diff
                  </Button>
                )}
                {detail.commitUrl && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<GitCommitHorizontal size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.commitUrl!)}
                  >
                    查看本次 Commit
                  </Button>
                )}
                {detail.devtronUrl && hasOrbitPermission(auth, OrbitPermission.CapsulePublish) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<ArrowUpRight size={13} />}
                    onClick={() => void getOrbitClient().system.openExternal(detail.devtronUrl!)}
                  >
                    Devtron 控制台
                  </Button>
                )}
              </div>
            </>;
          }
          return <div className={styles.changelogBox}>
            <div className={styles.changelogTitle}>{viewingNotif.title}</div>
            <BotMetadata item={viewingNotif} />
            <p className={styles.itemBody} style={{ marginTop: 6 }}>
              {viewingNotif.body}
            </p>
          </div>;
        };
        const resolveOrbitModalDialogTitle = () => {
          if (viewingNotif && detail) {
            return <span className={styles.detailTitleWrap}>
              {visual && (
                <span className={`${styles.appIcon} ${styles.appIconSm} ${styles[visual.accentClass]}`}>
                  {visual.icon}
                </span>
              )}
              <span>{detail.isRelease ? `${getKnownAppDisplayName(detail.appName)} 发布详情` : viewingNotif.title}</span>
            </span>;
          }
          return '消息详情';
        };
        return (
          <OrbitModalDialog
            open={Boolean(viewingNotif && detail)}
            onOpenChange={(open) => !open && setViewingNotif(null)}
            size="md"
            title={
              resolveOrbitModalDialogTitle()
            }
            description={
              viewingNotif
                ? `${sourceTagLabel(viewingNotif.sourceApp)} · ${new Date(viewingNotif.createdAt).toLocaleString('zh-CN')}`
                : undefined
            }
            footer={
              <div className={styles.detailFooter}>
                <Button variant="primary" size="sm" onClick={() => setViewingNotif(null)}>
                  关闭
                </Button>
              </div>
            }
          >
            {viewingNotif && detail && (
              <div className={styles.detailBody}>
                {renderNotificationDetail()}

                {viewingNotif.payload && Object.keys(viewingNotif.payload).length > 0 && (
                  <details className={styles.rawPayloadDetails}>
                    <summary>查看原始推送数据（开发者排障）</summary>
                    <pre className={styles.rawPayloadPre}>
                      {JSON.stringify(viewingNotif.payload, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </OrbitModalDialog>
        );
      })()}

      {/* 公告阅读全文弹窗 */}
      <OrbitModalDialog
        open={Boolean(viewingAnn)}
        onOpenChange={(open) => !open && setViewingAnn(null)}
        size="lg"
        title={viewingAnn?.title ?? '公告详情'}
        description={
          viewingAnn
            ? `${viewingAnn.authorName} 发布于 ${new Date(viewingAnn.createdAt).toLocaleString('zh-CN')}`
            : undefined
        }
      >
        {viewingAnn && (
          <div className={styles.annDetailWrap}>
            <div
              className={styles.richContent}
              dangerouslySetInnerHTML={{ __html: viewingAnn.contentHtml }}
            />
            <div className={styles.annDetailFooter}>
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.receiptPill}
                onClick={() => void openReceiptsModal(viewingAnn.id)}
              >
                <Eye size={13} />
                <span>
                  {viewingAnn.readCount}/{viewingAnn.totalCount} 人已读 · 点击查看明细
                </span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => setViewingAnn(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </OrbitModalDialog>

      {/* IM 风格全员已读/未读清单弹窗（所有成员可见） */}
      <OrbitModalDialog
        open={receiptsOpen}
        transitionKey={receiptsTab}
        onOpenChange={(open) => { if (!open) closeReceipts(); }}
        size="md"
        title="公告阅读回执"
        description={
          receiptsData
            ? `共 ${receiptsData.totalCount} 位工作室成员 · ${receiptsData.readCount} 人已读，${receiptsData.unreadCount} 人未读`
            : '正在加载成员阅读回执…'
        }
      >
        {renderReceipts()}
      </OrbitModalDialog>

      {/* 富文本公告编辑器弹窗 */}
      <OrbitModalDialog
        open={canManageAnnouncements && editorOpen}
        onOpenChange={setEditorOpen}
        size="lg"
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Megaphone size={16} />
            {editingId ? '编辑工作室公告' : '发布工作室公告'}
          </span>
        }
        description="支持富文本排版与配图（直传统一 RustFS），发布后实时推送给全体成员并开启已读追踪。"
      >
        <div className={styles.editorWrap}>
          <Input
            placeholder="输入公告标题（例如：第 12 周工作室例会与考核安排）"
            value={editorTitle}
            onValueChange={setEditorTitle}
            disabled={editorSaving}
          />

          <div className={styles.editorToolbar}>
            <IconButton size="sm" aria-label="小标题" title="小标题" onClick={() => execEditorCmd('formatBlock', 'h2')}>
              <Heading2 size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="加粗" title="加粗" onClick={() => execEditorCmd('bold')}>
              <Bold size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="斜体" title="斜体" onClick={() => execEditorCmd('italic')}>
              <Italic size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="下划线" title="下划线" onClick={() => execEditorCmd('underline')}>
              <Underline size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="无序列表" title="无序列表" onClick={() => execEditorCmd('insertUnorderedList')}>
              <List size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="有序列表" title="有序列表" onClick={() => execEditorCmd('insertOrderedList')}>
              <ListOrdered size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="引用块" title="引用块" onClick={() => execEditorCmd('formatBlock', 'blockquote')}>
              <Quote size={15} />
            </IconButton>
            <IconButton size="sm" aria-label="代码块" title="代码块" onClick={() => execEditorCmd('formatBlock', 'pre')}>
              <Code size={15} />
            </IconButton>
            <OrbitGlassPopover avoidNativeView open={linkOpen} onOpenChange={(open) => {
              if (open) { rememberSelection(); setLinkDraft(''); setLinkError(''); }
              setLinkOpen(open);
            }}>
              <GlassPopoverTrigger className={styles.linkGlassTrigger} aria-label="插入链接">
                <Link2 size={15} aria-hidden="true" />
              </GlassPopoverTrigger>
              <GlassPopoverContent over="edge" side="bottom" align="start" className={styles.linkGlassContent} aria-label="插入链接">
                <form className={styles.linkForm} onSubmit={(event) => { event.preventDefault(); insertLink(); }}>
                  <Field invalid={Boolean(linkError)}>
                    <FieldLabel>链接地址</FieldLabel>
                    <Input value={linkDraft} placeholder="https://…" onValueChange={(value) => {
                      setLinkDraft(value); setLinkError('');
                    }} />
                    <FieldError>{linkError}</FieldError>
                  </Field>
                  <Button type="submit" variant="primary" size="sm">插入链接</Button>
                </form>
              </GlassPopoverContent>
            </OrbitGlassPopover>
            <Button variant="ghost" size="sm"
              type="button"
              className={styles.toolBtn}
              title="上传并插入图片"
              disabled={editorUploadingImg}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={15} />
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(e) => void handleImageFilePicked(e)}
            />
            <label className={styles.pinSwitch}>
              <span>置顶</span>
              <Switch aria-label="置顶公告" checked={editorPinned} onCheckedChange={setEditorPinned} />
            </label>
          </div>

          <div
            ref={editorRef}
            className={`${styles.editorSurface} ${styles.richContent}`}
            onBlur={rememberSelection}
            contentEditable
            suppressContentEditableWarning
            data-placeholder="在这里撰写公告正文，支持直接格式化与插入图片…"
          />

          {editorError && <Callout tone="danger">{editorError}</Callout>}

          <div className={styles.editorFooter}>
            <Button variant="secondary" size="sm" onClick={() => setEditorOpen(false)} disabled={editorSaving}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={editorSaving}
              onClick={() => void handleSaveAnnouncement()}
            >
              {editingId ? '保存修改' : '发布并推送全员'}
            </Button>
          </div>
        </div>
      </OrbitModalDialog>

      <OrbitAlertDialog requireSlideToConfirm open={canManageAnnouncements && Boolean(withdrawTarget)} title={'撤回《' + (withdrawTarget?.title ?? '') + '》'}
        description="撤回后所有成员将不可见且无法恢复。" confirmLabel="撤回公告"
        onOpenChange={(open) => { if (!open) setWithdrawTarget(null); }}
        onConfirm={async () => { if (withdrawTarget) await handleDeleteAnnouncement(withdrawTarget.id); }} />

      {/* 工作室成员个人名片弹窗（点击任意 @成员 胶囊弹出） */}
      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </div>
  );
}
