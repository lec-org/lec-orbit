import type { JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Card } from '@lec-space/ui/plain-card';
import { ChevronRight } from 'lucide-react';
import type { StudioMemberCard } from '@shared/ipc';
import { formatReadableDuration, type TeamWeeklyRankingItem } from '@shared/punch';
import { BlogSiteLogo } from '@/components/BlogSiteLogo';
import { resolvePrimaryStudioRole } from '@/components/MemberProfileDialog';
import { SocialBrandGlyph } from '@/components/SocialBrandGlyph';
import type { MemberBlogItem } from '@/services/blogApi';
import { MemberSocialStrip } from './MemberSocialStrip';
import styles from './PunchStudio.module.css';

/** 将秒数格式化为高密度短文案（如 14.5h / 45m），用于成员卡片角标。 */
function formatCompactHours(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  const hours = seconds / 3600;
  if (hours >= 10) return `${hours.toFixed(1)}h`;
  if (hours >= 1) return `${hours.toFixed(1)}h`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

export function PunchStudioMemberCard({
  member,
  online,
  memberRank,
  memberBlog,
  onOpenProfile,
  onOpenBlog,
}: {
  member: StudioMemberCard;
  online: boolean;
  memberRank?: TeamWeeklyRankingItem;
  memberBlog?: MemberBlogItem;
  onOpenProfile: () => void;
  onOpenBlog: (blog: MemberBlogItem) => void;
}): JSX.Element {
              const role = resolvePrimaryStudioRole(member.roles);
              const hasGithub = Boolean(member.social.github);
              const hasFeishu = Boolean(member.social.feishu);
              const hasBlog = Boolean(memberBlog);
  const openMemberProfile = onOpenProfile;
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
                            onOpenBlog(memberBlog);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenBlog(memberBlog);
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
}
