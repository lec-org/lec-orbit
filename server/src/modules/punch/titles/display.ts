import { TITLE_CATALOG, toMemberTitleBadge, type MemberTitleBadge, type TitleEvaluationItem } from '../punch-title-catalog.js';

/** 根据成员各称号解锁进度、历史累计次数、请求佩戴 ID 及隐藏列表，纯函数投影展示亮牌与图鉴项。 */
export function projectMemberTitleDisplay(
  statusById: Record<string, { unlocked: boolean; unlockCount?: number; progressText?: string }>,
  requestedEquip: string | null,
  hiddenTitleIds: ReadonlyArray<string>,
): {
  equippedTitleId: string | null;
  hiddenTitleIds: string[];
  displayTitles: MemberTitleBadge[];
  catalog: TitleEvaluationItem[];
} {
  const hiddenSet = new Set(hiddenTitleIds);
  const isHidden = (defId: string, hideable?: boolean): boolean =>
    Boolean(hideable && hiddenSet.has(defId));
  const resolveCount = (defId: string): number => {
    const st = statusById[defId];
    if (typeof st?.unlockCount === 'number') return st.unlockCount;
    return st?.unlocked ? 1 : 0;
  };

  const unlockedNonForced = TITLE_CATALOG.filter(
    (def) => !def.forced && statusById[def.id]?.unlocked && !isHidden(def.id, def.hideable),
  ).sort((a, b) => b.priority - a.priority);

  const validEquipped = requestedEquip
    ? unlockedNonForced.find((def) => def.id === requestedEquip) ?? null
    : null;
  const activePrimary = validEquipped ?? unlockedNonForced[0] ?? null;

  const activeForced = TITLE_CATALOG.filter(
    (def) => def.forced && statusById[def.id]?.unlocked && !isHidden(def.id, def.hideable),
  ).sort((a, b) => b.priority - a.priority);

  const displayTitles: MemberTitleBadge[] = [
    ...(activePrimary ? [toMemberTitleBadge(activePrimary, resolveCount(activePrimary.id))] : []),
    ...activeForced.map((def) => toMemberTitleBadge(def, resolveCount(def.id))),
  ];

  const catalog: TitleEvaluationItem[] = TITLE_CATALOG.map((def) => {
    const st = statusById[def.id] ?? { unlocked: false };
    const hidden = isHidden(def.id, def.hideable);
    return {
      ...toMemberTitleBadge(def, resolveCount(def.id)),
      unlocked: st.unlocked,
      equipped: Boolean(
        !hidden &&
          ((activePrimary && activePrimary.id === def.id) || (def.forced && st.unlocked)),
      ),
      ...(def.hideable ? { hidden } : {}),
      stackRuleText: def.stackRuleText,
      progressText: st.progressText,
    };
  });

  return {
    equippedTitleId: validEquipped?.id ?? null,
    hiddenTitleIds: [...hiddenSet],
    displayTitles,
    catalog,
  };
}

