import { AttendeeReply, BusyBlockKind } from '../shared/calendar-enums';
import { OrbitNavKey } from '../shared/business-enums';
import { CopyButton } from '@lec-space/ui/copy-button';
import { Statistic } from '@lec-space/ui/statistic';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Callout } from '@lec-space/ui/callout';
/** 工作室成员个人信息卡弹窗：聚合 LecSSO 公开资料、第三方绑定（GitHub / 飞书）、在岗状态、本周考勤排名与双人日程对比视图。 */
import { OrbitModalDialog } from '@/components/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import {
  ArrowUpRight,
  CalendarDays,
  CalendarPlus,
  Clock,
  Flame,
  Settings,
} from 'lucide-react';
import {
  DEFAULT_STUDIO_CALENDAR_ID,
  eventCoversDate,
  expandCoursesForDate,
} from '@shared/calendar';
import {
  findCommonFreeSlots,
  formatMinutesToHm,
  hasConflictInRange,
  parseHmToMinutes,
  sliceFreeBusyEventForDate,
} from '@shared/freeBusy';
import type { StudioMemberCard } from '@shared/ipc';
import {
  formatReadableDuration,
  type MemberTitleBadge,
  type TeamActiveMember,
  type TeamWeeklyRankingItem,
} from '@shared/punch';
import { formatLocalDate } from '@shared/schedule';
import { BlogSiteLogo } from '@/components/BlogSiteLogo';
import { SocialBrandGlyph } from '@/components/SocialBrandGlyph';
import { TitleBadgeList } from '@/components/TitleBadge';
import { AttendeeTimelinePanel } from '@/pages/schedule/AttendeeTimelinePanel';
import { getOrbitClient } from '@/services/orbitClient';
import {
  orbitServerApi,
  type FreeBusyBlockDTO,
  type MemberFreeBusyTimelineDTO,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { isStudioCaptain } from '@shared/permissions';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import styles from './MemberProfileDialog.module.css';

/** 可从成员名录、本周排行榜或今日在岗伙伴任一卡片传入的定位种子。 */

export interface MemberProfileSeed {
  id?: string;
  username?: string | null;
  displayName?: string;
  realName?: string;
  nickname?: string;
  avatar?: string | null;
  teamName?: string;
  titles?: MemberTitleBadge[];
  studioMember?: StudioMemberCard;
  ranking?: TeamWeeklyRankingItem;
  active?: TeamActiveMember;
}

export const ROLE_LABELS: Record<string, { label: string; tone: 'info' | 'warning' | 'neutral' }> = {
  'studio-admin': { label: '超管', tone: 'info' },
  maintainer: { label: '维护者', tone: 'info' },
  'release-ops': { label: '发布运维', tone: 'info' },
  'economy-admin': { label: '财务专员', tone: 'info' },
  captain: { label: '工作室队长', tone: 'info' },
  'lec-captain': { label: '工作室队长', tone: 'info' },
  admin: { label: '管理员', tone: 'info' },
  'senior-captain': { label: '往届队长', tone: 'warning' },
  member: { label: '正式成员', tone: 'neutral' },
};

/** 从角色列表中提炼展示优先级最高的角色徽章。 */
export function resolvePrimaryStudioRole(roles: readonly string[]): {
  label: string;
  tone: 'info' | 'warning' | 'neutral';
} {
  const lowered = roles.map((r) => r.toLowerCase());
  for (const key of ['studio-admin', 'captain', 'lec-captain', 'maintainer', 'release-ops', 'economy-admin', 'admin', 'senior-captain', 'member']) {
    if (lowered.includes(key)) {
      return ROLE_LABELS[key]!;
    }
  }
  return { label: '工作室成员', tone: 'neutral' };
}

/** 根据 username（优先）或真名匹配 LecSSO 成员名片与 LecPunch 数据。 */
export function matchStudioMember(
  seed: MemberProfileSeed,
  members: readonly StudioMemberCard[],
): StudioMemberCard | undefined {
  if (seed.studioMember) return seed.studioMember;
  const targetHandle = seed.username?.trim().toLowerCase();
  if (targetHandle) {
    const byHandle = members.find((m) => m.username?.toLowerCase() === targetHandle);
    if (byHandle) return byHandle;
  }
  if (seed.id) {
    const byId = members.find((m) => m.id === seed.id);
    if (byId) return byId;
  }
  const targetName = (seed.realName || seed.displayName || '').trim();
  if (targetName) {
    const exact = members.find((m) => m.name && m.name.trim() === targetName);
    if (exact) return exact;
    const stripped = targetName.replace(/[（(].*[）)]$/, '').trim();
    if (stripped) {
      return members.find((m) => m.name && m.name.trim() === stripped);
    }
  }
  return undefined;
}

export function matchByMember<T extends { username?: string; realName?: string; displayName: string }>(
  member: StudioMemberCard | undefined,
  seed: MemberProfileSeed,
  list: readonly T[],
): T | undefined {
  const targetHandle = (member?.username || seed.username || '').trim().toLowerCase();
  if (targetHandle) {
    const byHandle = list.find((item) => item.username?.trim().toLowerCase() === targetHandle);
    if (byHandle) return byHandle;
  }
  const targetName = (member?.name || seed.realName || '').trim();
  if (targetName) {
    // 只给缺少账号的旧记录按姓名兜底，不能借用另一账号的在岗或周榜数据。
    const byRealName = list.find((item) =>
      (!targetHandle || !item.username?.trim()) &&
      (item.realName?.trim() === targetName ||
        item.displayName.replace(/[（(].*[）)]$/, '').trim() === targetName),
    );
    if (byRealName) return byRealName;
  }
  return undefined;
}

export function SmallSocialAvatar({
  avatar,
  target,
  alt,
}: {
  avatar: string | null;
  target: 'github' | 'feishu';
  alt: string;
}): JSX.Element {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [avatar]);

  if (avatar && !failed) {
    return (
      <span className={styles.socialAvatarWrap}>
        <img
          src={avatar}
          alt={alt}
          className={styles.socialAvatarImg}
          onError={() => setFailed(true)}
        />
        <span className={styles.socialCorner} aria-hidden="true">
          <SocialBrandGlyph target={target} size={11} />
        </span>
      </span>
    );
  }
  return (
    <span className={styles.socialIconCircle} aria-hidden="true">
      <SocialBrandGlyph target={target} size={18} />
    </span>
  );
}

export interface MemberProfileDialogProps {
  seed: MemberProfileSeed | null;
  onClose: () => void;
}

export function computeNextHalfHourRange(): { startTime: string; endTime: string } {
  const now = new Date();
  const total = now.getHours() * 60 + now.getMinutes();
  const nextHalf = Math.min(22 * 60, Math.ceil((total + 1) / 30) * 30);
  const startMin = Math.max(8 * 60, nextHalf);
  const endMin = Math.min(23 * 60 + 30, startMin + 60);
  return {
    startTime: formatMinutesToHm(startMin),
    endTime: formatMinutesToHm(endMin),
  };
}
