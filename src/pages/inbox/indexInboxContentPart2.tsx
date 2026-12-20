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

import { useInboxContentPart1 } from './indexInboxContentPart1';

export function useInboxContentPart2(prev: ReturnType<typeof useInboxContentPart1>) {
  const { auth, canManageAnnouncements, punchNotifications, ackPunchNotification, orbitServerOnline, orbitAnnouncements, orbitNotifications, refreshOrbitCenter, studioMembers, refreshStudioMembers, setActiveTab, openBlogTarget, acceptHubRoomInvite, denyHubRoomInvite, activeChannel, setActiveChannel, unreadOnly, setUnreadOnly, busyActionId, setBusyActionId, profileSeed, setProfileSeed, viewingAnn, setViewingAnn, viewingNotif, setViewingNotif, receiptsOpen, setReceiptsOpen, receiptsLoading, setReceiptsLoading, receiptsData, setReceiptsData, receiptsTab, setReceiptsTab, reminding, setReminding, editorOpen, setEditorOpen, editingId, setEditingId, editorTitle, setEditorTitle, editorPinned, setEditorPinned, editorSaving, setEditorSaving, editorUploadingImg, setEditorUploadingImg, editorError, setEditorError, editorRef, withdrawTarget, setWithdrawTarget, linkOpen, setLinkOpen, linkDraft, setLinkDraft, linkError, setLinkError, editorRange, fileInputRef, receiptRequest, closeReceipts, openReceiptsModal, handleRemindUnread, openEditor, execEditorCmd, rememberSelection, insertLink, handleImageFilePicked, handleSaveAnnouncement, handleDeleteAnnouncement, handleMarkOrbitNotifRead, handleMarkAllRead, handleApprovalDecision, allNotifications, unreadByChannel, visibleNotifications, releaseDetailById, currentMeta, overviewChannels, appChannels, renderReceipts } = prev;
  const resolveInboxPage = () => {
    if (activeChannel === 'announcements') {
      const renderAnnouncements = () => {
        if (orbitAnnouncements.length === 0) {
          return <Card>
            <Empty
              title="暂无工作室公告"
              description={
                canManageAnnouncements
                  ? '点击右上角「发布公告」，可使用富文本编辑并追踪全员已读/未读回执。'
                  : '工作室发布新公告后会第一时间推送到这里。'
              }
            />
          </Card>;
        }
        return orbitAnnouncements.map((ann) => (
          <Card key={ann.id} className={styles.annCard}>
            <div className={styles.annTop} onClick={() => setViewingAnn(ann)}>
              <div className={styles.annTitleRow}>
                {ann.pinned && (
                  <Tag tone="warning">
                    <Pin size={11} style={{ marginRight: 3 }} />
                    置顶
                  </Tag>
                )}
                {!ann.isReadByMe && <Badge dot aria-label="未读" title="未读" />}
                <h3 className={styles.annTitle}>{ann.title}</h3>
              </div>
              <p className={styles.annExcerpt}>{ann.contentText}</p>
            </div>

            <div className={styles.annFooter}>
              <div className={styles.annAuthor}>
                <MemberMention
                  size="small"
                  name={ann.authorName || '工作室'}
                  avatar={ann.authorAvatar}
                  onSelectMember={setProfileSeed}
                />
                <span className={styles.dotSep}>·</span>
                <span>{new Date(ann.createdAt).toLocaleString('zh-CN')}</span>
              </div>

              <div className={styles.annFooterRight}>
                <Button variant="ghost" size="sm"
                  type="button"
                  className={styles.receiptPill}
                  onClick={() => void openReceiptsModal(ann.id)}
                  title="查看全员已读 / 未读明细"
                >
                  <Eye size={13} />
                  <span>
                    {ann.readCount}/{ann.totalCount} 已读
                  </span>
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setViewingAnn(ann)}>
                  阅读全文
                </Button>
                {canManageAnnouncements && (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Pencil size={13} />}
                      onClick={() => openEditor(ann)}
                    >
                      编辑
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      icon={<Trash2 size={13} />}
                      onClick={() => setWithdrawTarget(ann)}
                    >
                      撤回
                    </Button>
                  </>
                )}
              </div>
            </div>
          </Card>
        ));
      };
      return <div className={styles.annList}>
        {renderAnnouncements()}
      </div>;
    }
    if (visibleNotifications.length === 0) {
      return <Card>
        <Empty
          title={`「${currentMeta.name}」暂无消息`}
          description="该应用发版更新、权限申请或实时动态会第一时间推送到这里。"
        />
      </Card>;
    }
    return <div>
      <ul className={styles.list}>
        {visibleNotifications.map((item) => {
          const isDocRequest = item.eventType === NotificationKind.DocEditRequest;
          const isRoomInvite = item.eventType === NotificationKind.HubRoomInvite;
          const roomLabel = isRoomInvite
            ? (typeof item.payload?.roomName === 'string' && item.payload.roomName.trim()) ||
            (typeof item.payload?.roomId === 'string' && item.payload.roomId.trim()) ||
            ''
            : '';
          const inviterName =
            typeof item.payload?.inviterName === 'string'
              ? item.payload.inviterName
              : undefined;
          const inviterUsername =
            typeof item.payload?.inviterUsername === 'string'
              ? item.payload.inviterUsername
              : undefined;
          const inviterAvatar =
            typeof item.payload?.inviterAvatar === 'string'
              ? item.payload.inviterAvatar
              : undefined;
          const pageUrl =
            typeof item.payload?.pageUrl === 'string' ? item.payload.pageUrl : undefined;
          const blogUrl = item.sourceApp === 'lec-blog' ? parseBlogUrl(item.payload?.postUrl ?? item.payload?.blogUrl) : null;
          const authorId = typeof item.payload?.userId === 'string' ? item.payload.userId : '';
          const visual = resolveSourceVisual(item.sourceApp);
          const release =
            releaseDetailById.get(item.id) ??
            parseNotificationReleaseDetail(item, orbitNotifications);
          const displayBody = release.commitTitle || item.body;
          const requesterName =
            typeof item.payload?.requesterName === 'string'
              ? item.payload.requesterName
              : undefined;
          const requesterUsername =
            typeof item.payload?.requesterUsername === 'string'
              ? item.payload.requesterUsername
              : undefined;
          const inlineMentions: MemberMentionHint[] = [];
          if (release.proposer) {
            inlineMentions.push({
              githubLogin: release.proposer.githubLogin,
              handle: release.proposer.handle,
              name: release.proposer.name,
              avatar: release.proposer.avatar,
              roleLabel: release.proposer.roleLabel ?? '需求',
            });
          }
          for (const c of release.contributors) {
            inlineMentions.push({
              githubLogin: c.githubLogin,
              handle: c.handle,
              name: c.name,
              avatar: c.avatar,
              roleLabel: c.roleLabel,
            });
          }
          if (inlineMentions.length === 0 && (inviterName || inviterUsername)) {
            inlineMentions.push({
              handle: inviterUsername,
              name: inviterName,
              avatar: inviterAvatar,
              roleLabel: '邀请人',
            });
          }
          if (inlineMentions.length === 0 && (requesterName || requesterUsername)) {
            inlineMentions.push({
              handle: requesterUsername,
              name: requesterName,
              roleLabel: '申请人',
            });
          }

          const needsPendingAction =
            (isDocRequest || isRoomInvite) && item.actionStatus === ApprovalState.Pending;

          const openNotifDetail = () => {
            setViewingNotif(item);
            if (!item.isRead && !item.legacyPunch && !needsPendingAction) {
              void handleMarkOrbitNotifRead(item.id);
            }
          };
          return (
            <li key={item.id}>
              <OrbitContextMenu avoidNativeView>
                <ContextMenuTrigger render={<Card className={styles.item} />} tabIndex={0} aria-label={item.title}>
                  <span className={`${styles.appIcon} ${styles.appIconLg} ${styles[visual.accentClass]}`}>
                    {visual.icon}
                  </span>
                  <div className={styles.itemMain}>
                    <div
                      role="button"
                      tabIndex={0}
                      className={styles.itemClickable}
                      onClick={openNotifDetail}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          openNotifDetail();
                        }
                      }}
                    >
                      <div className={styles.itemHead}>
                        <span className={styles.itemTitle}>{item.title}</span>
                        {activeChannel === 'ALL' && (
                          <Tag size="sm" tone="brand">
                            {sourceTagLabel(item.sourceApp)}
                          </Tag>
                        )}
                        {roomLabel && <span className={styles.shaPill}>房间 {roomLabel}</span>}
                        {release.isRelease && release.shortSha && (
                          <span className={styles.shaPill}>{release.shortSha}</span>
                        )}
                        {!item.isRead && <Badge dot aria-label="未读" title="未读" />}
                        {item.actionStatus === ApprovalState.Approved && (
                          <Tag size="sm" tone="success">
                            {isRoomInvite ? '已接受' : '已同意'}
                          </Tag>
                        )}
                        {item.actionStatus === ApprovalState.Denied && (
                          <Tag size="sm" tone="danger">
                            {isRoomInvite ? '已婉拒' : '已拒绝'}
                          </Tag>
                        )}
                        {item.actionStatus === ApprovalState.Expired && (
                          <Tag size="sm" tone="neutral">
                            已过期
                          </Tag>
                        )}
                      </div>
                      <p className={styles.itemBody}>{displayBody}</p>
                    </div>
                    <BotMetadata item={item} />
                    <div className={styles.itemMetaRow}>
                      <span className={styles.itemTime}>
                        {new Date(item.createdAt).toLocaleString('zh-CN')}
                      </span>
                      {release.isRelease && release.previousShortSha && release.shortSha && (
                        <span className={styles.itemDiffHint}>
                          {release.previousShortSha} → {release.shortSha}
                        </span>
                      )}
                      {inlineMentions.length > 0 && (
                        <MemberMentionList
                          size="small"
                          maxVisible={3}
                          hints={inlineMentions}
                          onSelectMember={setProfileSeed}
                        />
                      )}
                    </div>
                    <div className={styles.itemActions}>
                      {isRoomInvite && item.actionStatus === ApprovalState.Pending && (
                        <>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Gamepad2 size={14} />}
                            aria-busy={busyActionId === `${item.id}:join`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => {
                              setBusyActionId(`${item.id}:join`);
                              void acceptHubRoomInvite(item).finally(() => setBusyActionId(null));
                            }}
                          >
                            接受并进房
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            icon={<X size={14} />}
                            aria-busy={busyActionId === `${item.id}:deny-invite`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => {
                              setBusyActionId(`${item.id}:deny-invite`);
                              void denyHubRoomInvite(item).finally(() => setBusyActionId(null));
                            }}
                          >
                            婉拒
                          </Button>
                        </>
                      )}
                      {isRoomInvite && item.actionStatus === ApprovalState.Approved && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          disabled={Boolean(busyActionId)}
                          onClick={() => {
                            setBusyActionId(`${item.id}:rejoin`);
                            void acceptHubRoomInvite(item).finally(() => setBusyActionId(null));
                          }}
                        >
                          <Gamepad2 size={13} />
                          <span>重新进房</span>
                        </Button>
                      )}
                      {isDocRequest && item.actionStatus === ApprovalState.Pending && (
                        <>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Check size={14} />}
                            aria-busy={busyActionId === `${item.id}:approve`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => void handleApprovalDecision(item, 'approve')}
                          >
                            同意编辑
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            icon={<X size={14} />}
                            aria-busy={busyActionId === `${item.id}:deny`}
                            disabled={Boolean(busyActionId)}
                            onClick={() => void handleApprovalDecision(item, 'deny')}
                          >
                            拒绝
                          </Button>
                        </>
                      )}
                      {pageUrl && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={() => {
                            if (item.eventType !== NotificationKind.StudioCalendarDocumentReady) {
                              setActiveTab(OrbitNavKey.Doc);
                              return;
                            }
                            void openMeetingDocument(pageUrl).catch(() => notifyToast({ tone: 'error', title: '打开会议文档失败' }));
                          }}
                        >
                          <span>查看文档</span>
                        </Button>
                      )}
                      {blogUrl && authorId.trim() && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={() => openBlogTarget(authorId, blogUrl.href)}
                        >
                          <BookOpen size={13} />
                          <span>前往阅读</span>
                        </Button>
                      )}
                      {release.isRelease && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={openNotifDetail}
                        >
                          <span>查看更新</span>
                        </Button>
                      )}
                      {!item.isRead && !needsPendingAction && (
                        <Button variant="secondary" size="sm"
                          type="button"
                          className="orbit-inline-action"
                          onClick={() => {
                            if (item.legacyPunch) {
                              const rawId = String(item.payload?.legacyId ?? '');
                              if (rawId) void ackPunchNotification(rawId);
                            } else {
                              void handleMarkOrbitNotifRead(item.id);
                            }
                          }}
                        >
                          <Check size={13} />
                          <span>标为已读</span>
                        </Button>
                      )}
                    </div>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent><ContextMenuItem onClick={openNotifDetail}>查看消息详情</ContextMenuItem></ContextMenuContent>
              </OrbitContextMenu>
            </li>
          );
        })}
      </ul>
    </div>;
  };
  return { resolveInboxPage };
}
