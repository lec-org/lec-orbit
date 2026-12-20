// AUTO-GENERATED from 24707b1:src/pages/punch-studio/index.tsx by scripts/materialize-legacy.mjs
// 仅用于差分测试（legacy oracle）；拆分验收通过后请删除本文件。
import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { OrbitNavKey } from '../../../src/shared/business-enums';
/**
 * LecPunch 工作室动态页（高密度双栏总览）：
 * - 同屏并排呈现「本周专注排行榜」与「工作室成员名录」，有近期活动时在右侧顶部紧凑展示；
 * - 列表全部采用实面卡片、头像和 content-visibility，杜绝长列表液态玻璃折射卡顿；
 * - 点击任意周榜行或成员卡片均可弹出统一的 MemberProfileDialog 个人名片。
 */
import { useEffect, useMemo, useRef, useState, type JSX, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Empty } from '@lec-space/ui/empty';
import { OrbitSearchField } from '@/components/ui';
import { Avatar } from '@lec-space/ui/avatar';
import { Card } from '@lec-space/ui/plain-card';
import { Select } from '@lec-space/ui/plain-select';
import { Tag } from '@lec-space/ui/tag';
import { Badge } from '@lec-space/ui/plain-badge';
import { Progress, ProgressTrack, ProgressIndicator, Skeleton } from '@lec-space/ui/progress';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { CalendarDays, RefreshCw, Trophy } from '@lec-space/icons';
import { Award, ChevronRight, ShieldCheck, Users } from 'lucide-react';
import type { StudioMemberCard } from '@shared/ipc';
import { formatReadableDuration, type TeamWeeklyRankingItem } from '@shared/punch';
import { BlogSiteLogo } from '@/components/BlogSiteLogo';
import {
  MemberProfileDialog,
  resolvePrimaryStudioRole,
  type MemberProfileSeed,
} from '@/components/MemberProfileDialog';
import { SocialBrandGlyph } from '@/components/SocialBrandGlyph';
import { TitleBadgeList } from '@/components/TitleBadge';
import type { MemberBlogItem } from '@/services/blogApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from '../../../src/pages/punch-studio/PunchStudio.module.css';

interface GradeGroup {
  key: string;
  label: string;
  members: StudioMemberCard[];
}

/** 成员名片底部社交与博客标签横向滚动容器（支持触控板横滑、Shift+滚轮、滚条拖拽及左键拖动横滚，拖动时不误触打开名片弹窗）。 */
function MemberSocialStrip({ children }: { children: ReactNode }): JSX.Element {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startScrollLeft: number;
    dragging: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const finishDrag = (pointerId?: number) => {
    const state = dragRef.current;
    if (!state) return;
    if (pointerId !== undefined && state.pointerId !== pointerId) return;
    const el = stripRef.current;
    const wasDragging = state.dragging;
    const capturedPointerId = state.pointerId;
    dragRef.current = null;
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    if (wasDragging) {
      if (el) {
        try {
          if (el.hasPointerCapture(capturedPointerId)) {
            el.releasePointerCapture(capturedPointerId);
          }
        } catch {
          // 忽略已释放的指针捕获
        }
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  };

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
      cleanupListenersRef.current = null;
      dragRef.current = null;
      suppressClickRef.current = false;
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = stripRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    // 若点击落在原生滚动条轨道/滑块区域，交由浏览器原生拖动，避免反向抢占
    const rect = el.getBoundingClientRect();
    if (e.clientY - rect.top > el.clientHeight || e.clientX - rect.left > el.clientWidth) return;
    cleanupListenersRef.current?.();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      dragging: false,
    };
    const onWindowRelease = (ev: PointerEvent) => finishDrag(ev.pointerId);
    const onWindowBlur = () => finishDrag();
    window.addEventListener('pointerup', onWindowRelease, true);
    window.addEventListener('pointercancel', onWindowRelease, true);
    window.addEventListener('blur', onWindowBlur);
    cleanupListenersRef.current = () => {
      window.removeEventListener('pointerup', onWindowRelease, true);
      window.removeEventListener('pointercancel', onWindowRelease, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    const el = stripRef.current;
    if (!state || !el || state.pointerId !== e.pointerId) return;
    // 若鼠标已在标签栏或窗口外松开左键，立即清理残留拖动状态，避免回移误触发横滚或吞掉点击
    if ((e.buttons & 1) === 0) {
      finishDrag(e.pointerId);
      return;
    }
    const dx = e.clientX - state.startX;
    if (!state.dragging && Math.abs(dx) > 4) {
      state.dragging = true;
      suppressClickRef.current = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // 忽略无法捕获指针的场景
      }
    }
    if (state.dragging) {
      el.scrollLeft = state.startScrollLeft - dx;
    }
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    finishDrag(e.pointerId);
  };

  return (
    <div
      ref={stripRef}
      className={styles.memberSocialPills}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClickCapture={(e) => {
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        const el = stripRef.current;
        if (e.target === el && el && el.scrollWidth > el.clientWidth + 1) {
          e.stopPropagation();
        }
      }}
    >
      {children}
    </div>
  );
}

/** 将秒数格式化为高密度短文案（如 14.5h / 45m），用于成员卡片角标。 */
function formatCompactHours(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  const hours = seconds / 3600;
  if (hours >= 10) return `${hours.toFixed(1)}h`;
  if (hours >= 1) return `${hours.toFixed(1)}h`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

export function PunchStudioPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const canManageEvents = hasOrbitPermission(auth, OrbitPermission.PunchMemberManage);
  const ranking = useOrbitStore((s) => s.teamRanking);
  const teamActive = useOrbitStore((s) => s.teamActive);
  const events = useOrbitStore((s) => s.teamEvents);
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const studioMembersLoading = useOrbitStore((s) => s.studioMembersLoading);
  const studioMembersError = useOrbitStore((s) => s.studioMembersError);
  const refreshStudioMembers = useOrbitStore((s) => s.refreshStudioMembers);
  const memberBlogs = useOrbitStore((s) => s.memberBlogs);
  const openBlogTarget = useOrbitStore((s) => s.openBlogTarget);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);
  const setCaptainAdminSection = useOrbitStore((s) => s.setCaptainAdminSection);
  const openTitleCabinet = useOrbitStore((s) => s.openTitleCabinet);

  const [rankFilter, setRankFilter] = useState<'all' | 'qualified'>('all');
  /** 本周专注排行榜年级筛选：默认全部年级（'all'） */
  const [rankGradeFilter, setRankGradeFilter] = useState<string>('all');
  const [memberQuery, setMemberQuery] = useState('');
  /** 默认仅展示当前最新 4 个年级（'recent4'），更早往届收纳进下拉框 */
  const [gradeFilter, setGradeFilter] = useState<string>('recent4');
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);

  useEffect(() => {
    if (
      auth.authenticated &&
      studioMembers.length === 0 &&
      !studioMembersLoading &&
      !studioMembersError
    ) {
      void refreshStudioMembers();
    }
  }, [auth.authenticated, studioMembers.length, studioMembersLoading, studioMembersError, refreshStudioMembers]);

  const activeKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const item of teamActive) {
      if (item.username) set.add(`u:${item.username.trim().toLowerCase()}`);
      if (item.realName) set.add(`n:${item.realName.trim()}`);
      const stripped = item.displayName.replace(/[（(].*[）)]$/, '').trim();
      if (stripped) set.add(`n:${stripped}`);
    }
    return set;
  }, [teamActive]);

  /** 按 handle 与真名建立周榜快查表，便于在成员卡片上直接融合显示本周时长。 */
  const rankingLookup = useMemo(() => {
    const byHandle = new Map<string, TeamWeeklyRankingItem>();
    const byName = new Map<string, TeamWeeklyRankingItem>();
    for (const item of ranking) {
      if (item.username) byHandle.set(item.username.trim().toLowerCase(), item);
      if (item.realName) byName.set(item.realName.trim(), item);
      const stripped = item.displayName.replace(/[（(].*[）)]$/, '').trim();
      if (stripped && !byName.has(stripped)) byName.set(stripped, item);
    }
    return { byHandle, byName };
  }, [ranking]);

  const isMemberActive = (member: { username?: string | null; name?: string | null; realName?: string; displayName?: string }): boolean => {
    if (member.username && activeKeySet.has(`u:${member.username.trim().toLowerCase()}`)) {
      return true;
    }
    const rawName = (member.realName ?? member.name ?? member.displayName ?? '')
      .replace(/[（(].*[）)]$/, '')
      .trim();
    if (rawName && activeKeySet.has(`n:${rawName}`)) {
      return true;
    }
    return false;
  };

  const findMemberRanking = (member: StudioMemberCard): TeamWeeklyRankingItem | undefined => {
    if (member.username) {
      const hit = rankingLookup.byHandle.get(member.username.trim().toLowerCase());
      if (hit) return hit;
    }
    if (member.name) {
      return rankingLookup.byName.get(member.name.trim());
    }
    return undefined;
  };

  /** 解析成员届别：优先 LecSSO enrollYear，缺失时从本周排行榜 teamName（如「2024级」）自动提取。 */
  const resolveMemberEnrollYear = (member: StudioMemberCard): number | null => {
    if (member.enrollYear) return member.enrollYear;
    const hit = findMemberRanking(member);
    const match = hit?.teamName?.match(/(20\d{2})/);
    return match ? Number(match[1]) : null;
  };

  const totalQualifiedCount = useMemo(
    () => ranking.reduce((acc, item) => acc + (item.qualified ? 1 : 0), 0),
    [ranking],
  );

  /** 提取周榜条目的年级键（如 '2025'），用于周榜按届筛选。 */
  const resolveRankingGradeKey = (item: TeamWeeklyRankingItem): string => {
    const match = item.teamName?.match(/(20\d{2})/);
    return match ? match[1]! : 'unknown';
  };

  /** 周榜可选年级列表（按届数倒序，超过 4 个届别时自动将更早届别收进下拉）。 */
  const { recentRankGrades, olderRankGrades } = useMemo(() => {
    const counts = new Map<string, { key: string; label: string; count: number }>();
    for (const item of ranking) {
      const key = resolveRankingGradeKey(item);
      const label = key === 'unknown' ? '其他' : `${key}级`;
      const cur = counts.get(key);
      if (cur) cur.count += 1;
      else counts.set(key, { key, label, count: 1 });
    }
    const sorted = Array.from(counts.values()).sort((a, b) => {
      if (a.key === 'unknown') return 1;
      if (b.key === 'unknown') return -1;
      return Number(b.key) - Number(a.key);
    });
    const numeric = sorted.filter((opt) => opt.key !== 'unknown');
    const unknown = sorted.filter((opt) => opt.key === 'unknown');
    const recent = numeric.slice(0, 4);
    const older = [...numeric.slice(4), ...unknown];
    return {
      recentRankGrades: recent,
      olderRankGrades: older,
    };
  }, [ranking]);

  const gradeFilteredRanking = useMemo(
    () =>
      rankGradeFilter === 'all'
        ? ranking
        : ranking.filter((r) => resolveRankingGradeKey(r) === rankGradeFilter),
    [ranking, rankGradeFilter],
  );

  const qualifiedCount = useMemo(
    () => gradeFilteredRanking.reduce((acc, item) => acc + (item.qualified ? 1 : 0), 0),
    [gradeFilteredRanking],
  );

  const visibleRanking = useMemo(
    () =>
      rankFilter === 'qualified'
        ? gradeFilteredRanking.filter((r) => r.qualified)
        : gradeFilteredRanking,
    [gradeFilteredRanking, rankFilter],
  );

  /** 可供筛选的年级选项列表（按届数倒序），拆分为最新 4 级平铺与往届下拉两组。 */
  const { recentGradeOptions, olderGradeOptions, recentGradeKeys } = useMemo(() => {
    const counts = new Map<string, { key: string; label: string; count: number }>();
    for (const m of studioMembers) {
      const year = resolveMemberEnrollYear(m);
      const key = year ? String(year) : 'unknown';
      const label = year ? `${year}级` : '其他';
      const cur = counts.get(key);
      if (cur) cur.count += 1;
      else counts.set(key, { key, label, count: 1 });
    }
    const sorted = Array.from(counts.values()).sort((a, b) => {
      if (a.key === 'unknown') return 1;
      if (b.key === 'unknown') return -1;
      return Number(b.key) - Number(a.key);
    });
    const numeric = sorted.filter((opt) => opt.key !== 'unknown');
    const unknown = sorted.filter((opt) => opt.key === 'unknown');
    const recent = numeric.slice(0, 4);
    const older = [...numeric.slice(4), ...unknown];
    return {
      recentGradeOptions: recent,
      olderGradeOptions: older,
      recentGradeKeys: new Set(recent.map((opt) => opt.key)),
    };
  }, [studioMembers, rankingLookup]);

  const filteredMemberGroups = useMemo<GradeGroup[]>(() => {
    const keyword = memberQuery.trim().toLowerCase();
    const matched = studioMembers.filter((m) => {
      const year = resolveMemberEnrollYear(m);
      const key = year ? String(year) : 'unknown';
      if (gradeFilter === 'recent4') {
        // 默认未搜索时仅展示当前最新 4 级；输入搜索词时跨全员检索，避免搜不到往届成员
        if (!keyword && recentGradeKeys.size > 0 && !recentGradeKeys.has(key)) return false;
      } else if (gradeFilter !== 'all' && key !== gradeFilter) {
        return false;
      }
      if (!keyword) return true;
      const hay = [
        m.name ?? '',
        m.username ?? '',
        year ? `${year}级` : '',
        m.social.github?.username ?? '',
        m.social.github?.name ?? '',
        m.social.feishu?.name ?? '',
        m.social.feishu?.enName ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(keyword);
    });

    const bucket = new Map<string, GradeGroup>();
    for (const m of matched) {
      const year = resolveMemberEnrollYear(m);
      const key = year ? String(year) : 'unknown';
      const label = year ? `${year} 级` : '其他成员';
      const existing = bucket.get(key);
      if (existing) existing.members.push(m);
      else bucket.set(key, { key, label, members: [m] });
    }

    return Array.from(bucket.values()).sort((a, b) => {
      if (a.key === 'unknown') return 1;
      if (b.key === 'unknown') return -1;
      return Number(b.key) - Number(a.key);
    });
  }, [studioMembers, memberQuery, gradeFilter, recentGradeKeys, rankingLookup]);

  /** 按 userId / username 建立成员博客快查表，用于在成员名片上直接呈现站点 Logo 并直达阅读。 */
  const blogLookup = useMemo(() => {
    const byId = new Map<string, MemberBlogItem>();
    const byHandle = new Map<string, MemberBlogItem>();
    for (const b of memberBlogs) {
      if (b.userId) byId.set(b.userId, b);
      if (b.username) byHandle.set(b.username.trim().toLowerCase(), b);
    }
    return { byId, byHandle };
  }, [memberBlogs]);

  const findMemberBlog = (member: StudioMemberCard): MemberBlogItem | undefined => {
    const byId = blogLookup.byId.get(member.id);
    if (byId) return byId;
    if (member.username) return blogLookup.byHandle.get(member.username.trim().toLowerCase());
    return undefined;
  };

  const openMemberBlog = (blog: MemberBlogItem) => {
    openBlogTarget(blog.userId, blog.blogUrl);
    setActiveTab(OrbitNavKey.Blogs);
  };

  const openCaptainWorkspace = (section: 'attendance' | 'events') => {
    setCaptainAdminSection(section);
    setActiveTab(OrbitNavKey.CaptainAdmin);
  };

  const renderStudioMembers = () => {
    if (studioMembersLoading && studioMembers.length === 0) {
      return <Skeleton aria-label="正在同步工作室成员名片" height={96} />;
    }
    if (filteredMemberGroups.length === 0) {
      return <Empty
        title={memberQuery.trim() ? '未找到匹配的成员' : '暂无工作室成员数据'}
        description={
          memberQuery.trim()
            ? '试试清空搜索词或切换其他届别'
            : '点击右上角「刷新名录」重新同步'
        }
      />;
    }
    return <div className={styles.gradeGroups}>
      {filteredMemberGroups.map((group) => (
        <div key={group.key} className={styles.gradeSection}>
          <div className={styles.gradeHeader}>
            <span className={styles.gradeTitle}>{group.label}</span>
            <span className={styles.gradeCount}>{group.members.length} 人</span>
          </div>
          <div className={styles.memberGrid}>
            {group.members.map((member) => {
              const role = resolvePrimaryStudioRole(member.roles);
              const online = isMemberActive(member);
              const memberRank = findMemberRanking(member);
              const memberBlog = findMemberBlog(member);
              const hasGithub = Boolean(member.social.github);
              const hasFeishu = Boolean(member.social.feishu);
              const hasBlog = Boolean(memberBlog);
              const openMemberProfile = () =>
                setProfileSeed({
                  id: member.id,
                  username: member.username,
                  displayName: member.name || member.username || '工作室成员',
                  realName: member.name ?? undefined,
                  avatar: member.avatar,
                  studioMember: member,
                  ranking: memberRank,
                });
              const renderMemberRank = () => {
                if (memberRank && memberRank.totalDurationSeconds > 0) {
                  return <span
                    className={`${styles.memberWeekHours} ${
                                    memberRank.qualified ? styles.memberWeekQualified : ''
                      }`}
                    title={`本周专注 ${formatReadableDuration(memberRank.totalDurationSeconds)}`}
                  >
                    {formatCompactHours(memberRank.totalDurationSeconds)}
                  </span>;
                }
                return <ChevronRight size={12} className={styles.rowChevron} />;
              };
              return (
                <Card padding="sm" interactive
                  key={member.id}
                  role="button"
                  tabIndex={0}
                  className={styles.memberCard}
                  onClick={openMemberProfile}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openMemberProfile();
                    }
                  }}
                >
                  <div className={styles.memberCardTop}>
                    <div className={styles.avatarAnchor}>
                      <Avatar
                        src={member.avatar ?? undefined} alt={member.name || member.username || '成员'}
                        fallback={Array.from(member.name || member.username || '成员')[0]} size="sm"
                      />
                      {online && (
                        <span className={styles.memberOnlineDot} title="正在工作室专注中" />
                      )}
                    </div>
                    <div className={styles.memberCardMeta}>
                      <div className={styles.memberCardNameRow}>
                        <span className={styles.memberCardName}>
                          {member.name || member.username || '工作室成员'}
                        </span>
                        {role.tone !== 'neutral' && (
                          <span
                            className={`${styles.litePillXs} ${
                                        role.tone === 'warning' ? styles.pillWarning : styles.pillInfo
                              }`}
                          >
                            {role.label}
                          </span>
                        )}
                      </div>
                      <div className={styles.memberCardHandle}>
                        {member.username ? `@${member.username}` : 'LEC 正式成员'}
                      </div>
                    </div>
                  </div>

                  <div className={styles.memberCardFoot}>
                    <MemberSocialStrip>
                      {hasGithub && (
                        <span
                          className={styles.memberSocialPill}
                          title={
                            member.social.github?.username
                              ? `GitHub: @${member.social.github.username}`
                              : '已绑定 GitHub'
                          }
                        >
                          <SocialBrandGlyph target="github" size={11} />
                          {member.social.github?.username && (
                            <span>@{member.social.github.username}</span>
                          )}
                        </span>
                      )}
                      {hasFeishu && (
                        <span className={styles.memberSocialPill} title="已绑定工作室飞书">
                          <SocialBrandGlyph target="feishu" size={11} />
                        </span>
                      )}
                      {hasBlog && memberBlog && (
                        <span
                          role="button"
                          tabIndex={0}
                          className={`${styles.memberSocialPill} ${styles.memberBlogPill}`}
                          title={`访问博客：${memberBlog.blogTitle || memberBlog.blogUrl}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openMemberBlog(memberBlog);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              openMemberBlog(memberBlog);
                            }
                          }}
                        >
                          <BlogSiteLogo blogUrl={memberBlog.blogUrl} size={11} />
                          <span>Blog</span>
                        </span>
                      )}
                    </MemberSocialStrip>
                    {renderMemberRank()}
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      ))}
    </div>;
  };
  const resolvePunchStudioPage = () => {
    if (visibleRanking.length === 0) {
      const resolveEmptyTitle = () => {
        if (rankFilter === 'qualified') {
          if (rankGradeFilter === 'all') {
            return '本周暂无达标成员';
          }
          return '该年级本周暂无达标成员';
        }
        return '暂无本周排行数据';
      };
      return <Empty
        title={
          resolveEmptyTitle()
        }
        description={
          rankFilter === 'qualified'
            ? '切换到「全部」或「全部年级」查看其他成员的累计时长'
            : '登录后将自动同步团队本周专注排行'
        }
      />;
    }
    return <ol className={styles.rankList}>
      {visibleRanking.map((item, idx) => {
        const rankNo = rankGradeFilter === 'all' ? (item.rank ?? idx + 1) : idx + 1;
        const online = isMemberActive(item);
        const resolveRankMedalClass = () => {
          if (rankNo === 1) {
            return styles.rankGold;
          }
          if (rankNo === 2) {
            return styles.rankSilver;
          }
          if (rankNo === 3) {
            return styles.rankBronze;
          }
          return '';
        };
        const rankMedalClass = resolveRankMedalClass();
        return (
          <li key={item.userId} className={styles.rankItem}>
            <Button variant="ghost" size="sm"
              type="button"
              className={styles.rankRowBtn}
              onClick={() =>
                setProfileSeed({
                  id: item.userId,
                  username: item.username,
                  displayName: item.displayName,
                  realName: item.realName,
                  nickname: item.nickname,
                  avatar: item.avatar,
                  teamName: item.teamName,
                  titles: item.titles,
                  ranking: { ...item, rank: rankNo },
                })
              }
            >
              <span className={`${styles.rankIndex} ${rankMedalClass}`}>{rankNo}</span>
              <span className={styles.avatarAnchor}>
                <Avatar src={item.avatar} alt={item.realName || item.displayName}
                  fallback={Array.from(item.realName || item.displayName)[0]} size="sm" />
                {online && <span className={styles.onlineDotSm} title="正在工作室专注中" />}
              </span>
              <strong className={styles.rankName}>{item.displayName}</strong>
              <span className={styles.rankDuration}>{formatReadableDuration(item.totalDurationSeconds)}</span>
              <ChevronRight size={13} className={styles.rowChevron} />
              {(item.teamName || item.titles?.length || item.qualified) ? (
                <span className={styles.rankDetails}>
                  {item.teamName && <span className={styles.rankTeamInline}>{item.teamName}</span>}
                  <TitleBadgeList titles={item.titles} size="xs" maxVisible={1} overflowPopover />
                  {item.qualified && <Tag size="sm" tone="success">达标</Tag>}
                </span>
              ) : null}
            </Button>
          </li>
        );
      })}
    </ol>;
  };
  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.headerLeft}>
          <p className={styles.subheading}>
            点击成员，查看公开资料与社交账号
          </p>
        </div>
        <div className={styles.actions}>
          {auth.authenticated && (
            <Button
              variant="default"
              size="sm"
              icon={<Award size={14} />}
              onClick={() => openTitleCabinet()}
            >
              我的称号
            </Button>
          )}
          <Button
            variant="default"
            size="sm"
            icon={<RefreshCw size={13} />}
            aria-busy={studioMembersLoading} disabled={studioMembersLoading}
            onClick={() => void refreshStudioMembers(true)}
          >
            刷新名录
          </Button>
          {hasOrbitPermission(auth, OrbitPermission.PunchAttendanceManage) && (
            <Button
              variant="default"
              size="sm"
              icon={<ShieldCheck size={14} />}
              onClick={() => openCaptainWorkspace('attendance')}
            >
              考勤管理
            </Button>
          )}
        </div>
        <div className={styles.summary} role="group" aria-label="工作室概况">
          <span>当前在岗 <strong>{teamActive.length}</strong> 人</span>
          <span>本周达标 <strong>{totalQualifiedCount} / {ranking.length}</strong>
            {ranking.length > 0 && (
              <Progress className={styles.summaryProgress} tone="brand" value={totalQualifiedCount} max={ranking.length} aria-label="周榜成员达标比例">
                <ProgressTrack className={styles.progressTrack}><ProgressIndicator /></ProgressTrack>
              </Progress>
            )}
          </span>
          {studioMembers.length > 0 && <span>工作室成员 <strong>{studioMembers.length}</strong> 人</span>}
        </div>
      </div>

      {/* 高密度双栏 Bento 主区：左栏周榜 + 右栏（近期活动 & 成员名录） */}
      <div className={styles.boardGrid}>
        {/* 左栏：本周专注排行榜 */}
        <Card className={`${styles.panel} ${styles.rankingPanel}`}>
          <div className={styles.panelHeadRow}>
            <div className={styles.panelTitleGroup}>
              <div className={styles.panelTitle}>
                <span className={styles.cardTitle}>
                  <Trophy size={15} /> 本周专注排行榜
                </span>
                <Badge tone="neutral" count={visibleRanking.length} showZero />
              </div>
              {ranking.length > 0 && (recentRankGrades.length > 0 || olderRankGrades.length > 0) && (
                <Select
                  size="sm"
                  className={styles.gradeSelect}
                  aria-label="周榜年级筛选"
                  value={rankGradeFilter}
                  onValueChange={value => { if (value) setRankGradeFilter(value); }}
                  options={[{ value: 'all', label: '全部年级' }, ...[...recentRankGrades, ...olderRankGrades].map(opt => ({ value: opt.key, label: opt.label + ' (' + opt.count + ')' }))]}
                />
              )}
            </div>
            <SegmentedControl aria-label="达标筛选" value={rankFilter} onValueChange={setRankFilter}
              options={[{ value: 'all', label: '全部' }, { value: 'qualified', label: `已达标 (${qualifiedCount})` }]} />
          </div>

          {resolvePunchStudioPage()}
        </Card>

        {/* 右栏：近期活动与工作室成员名录 */}
        <div className={styles.rightColumn}>
          {(events.length > 0 || canManageEvents) && (
            <Card className={`${styles.panel} ${styles.eventsPanel}`}>
              <div className={styles.panelHeadRow}>
                <div className={styles.panelTitle}>
                  <span className={styles.cardTitle}>
                    <CalendarDays size={15} /> 近期团队活动
                  </span>
                  <span className={`${styles.litePill} ${styles.pillInfo}`}>{events.length}</span>
                </div>
                {canManageEvents && <Button size="sm" onClick={() => openCaptainWorkspace('events')}>管理活动</Button>}
              </div>
              {events.length === 0 && <p className={styles.eventDesc}>暂无团队活动</p>}
              <ul className={styles.eventList}>
                {events.map((ev) => (
                  <li key={ev.id} className={styles.eventRow}>
                    <strong className={styles.eventTitle} title={ev.title}>{ev.title}</strong>
                    {ev.startTime && <time className={styles.eventDate} dateTime={ev.startTime}>{new Date(ev.startTime).toLocaleDateString('zh-CN')}</time>}
                    {(ev.location || ev.description) && (
                      <p className={styles.eventDesc} title={[ev.location, ev.description].filter(Boolean).join(' · ')}>
                        {[ev.location, ev.description].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className={`${styles.panel} ${styles.membersPanel}`}>
            <div className={styles.panelHeadRow}>
              <div className={styles.panelTitle}>
                <span className={styles.cardTitle}>
                  <Users size={15} /> 工作室成员名片
                </span>
                {studioMembers.length > 0 && (
                  <span className={`${styles.litePill} ${styles.pillNeutral}`}>
                    {studioMembers.length} 人
                  </span>
                )}
              </div>
              <div className={styles.memberSearchWrap}>
                <OrbitSearchField
                  aria-label="搜索工作室成员" value={memberQuery}
                  onValueChange={setMemberQuery}
                  placeholder="搜姓名 / Handle / GitHub…"
                />
              </div>
            </div>

            {studioMembers.length > 0 && (
              <div className={styles.filterBar}>
                <Select aria-label="名录年级筛选" value={gradeFilter}
                  onValueChange={value => { if (value) setGradeFilter(value); }}
                  options={[{ value: 'recent4', label: '当前在读' }, ...[...recentGradeOptions, ...olderGradeOptions].map(opt => ({ value: opt.key, label: opt.label + ' (' + opt.count + ')' })), { value: 'all', label: '全部届别 (' + studioMembers.length + ')' }]} />
              </div>
            )}

            {studioMembersError && (
              <Callout
                tone="danger"
                action={<Button size="sm" onClick={() => void refreshStudioMembers(true)}>重试</Button>}
              >
                {studioMembersError}
              </Callout>
            )}

            {renderStudioMembers()}
          </Card>
        </div>
      </div>

      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </div>
  );
}
