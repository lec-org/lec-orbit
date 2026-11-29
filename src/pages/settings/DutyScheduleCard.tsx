import { useEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  Avatar,
  Button,
  Card,
  Glass,
  Input,
  Message,
  SegmentedControl,
  Tag,
  TextArea,
} from '@lec-space/liquidglass';
import { ArrowDown, ArrowUp, Plus, Trash2, UserPlus } from 'lucide-react';
import {
  currentDutyAnchor,
  dutyWeekDetails,
  findFirstInvalidDutyLine,
  normalizeDutyMemberName,
  parseDutyGroupsText,
  parseDutyGroupsTextStrict,
  serializeDutyGroups,
} from '@shared/duty';
import { orbitServerApi } from '@/services/orbitServerApi';
import { punchApi } from '@/services/punchApi';
import { DutyVersionError, OrbitHttpError } from '@/services/dutySync';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './DutyScheduleCard.module.css';

type EditorMode = 'visual' | 'text';

interface EditableDutyGroup {
  id: string;
  members: string[];
}

interface RosterCandidate {
  name: string;
  avatar?: string;
}

export function DutyScheduleCard(): JSX.Element {
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const refreshStudioMembers = useOrbitStore((s) => s.refreshStudioMembers);

  const nextGroupSeqRef = useRef(1);
  const textModeSnapshotRef = useRef<string | null>(null);
  const createGroup = (members: string[] = []): EditableDutyGroup => ({
    id: `duty-group-${nextGroupSeqRef.current++}`,
    members,
  });

  const [mode, setMode] = useState<EditorMode>('visual');
  const [groups, setGroups] = useState<EditableDutyGroup[]>([]);
  const [draftText, setDraftText] = useState('');
  const [savedText, setSavedText] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<string | null>(null);
  const [message, setMessage] = useState('读取排班中…');
  const [messageTone, setMessageTone] = useState<'info' | 'error'>('info');
  const [blocked, setBlocked] = useState<'access' | 'retry' | null>(null);

  // 可视化分组编辑状态（按稳定 group.id 绑定，移动/删除组绝不串行）
  const [memberInputs, setMemberInputs] = useState<Record<string, string>>({});
  const [pickerGroupId, setPickerGroupId] = useState<string | null>(null);
  const [rankingCandidates, setRankingCandidates] = useState<RosterCandidate[]>([]);
  const [pendingModeSwitch, setPendingModeSwitch] = useState<{
    parsedGroups: string[][];
    pendingInputs: string[];
    emptyGroupCount: number;
  } | null>(null);

  function setStatus(text: string, tone: 'info' | 'error' = 'info') {
    setMessage(text);
    setMessageTone(tone);
  }

  function handleError(error: unknown, fallback: string, loading = false) {
    if (error instanceof OrbitHttpError && (error.status === 401 || error.status === 403)) {
      setGroups([]);
      setDraftText('');
      setSavedText(null);
      setVersion(null);
      setAnchor(null);
      setConflict(false);
      setLatest(null);
      setPendingModeSwitch(null);
      setMemberInputs({});
      setPickerGroupId(null);
      textModeSnapshotRef.current = null;
      setBlocked('access');
      setStatus(error.status === 401 ? '登录已失效，请重新登录。' : '当前账号无权管理排班。', 'error');
    } else {
      if (loading || error instanceof DutyVersionError) setBlocked('retry');
      setStatus(error instanceof DutyVersionError ? error.message : fallback, 'error');
    }
  }

  useEffect(() => {
    let active = true;
    orbitServerApi
      .getEditableDutySchedule()
      .then((result) => {
        if (!active) return;
        const text = serializeDutyGroups(result.groups);
        setGroups(result.groups.map((members) => createGroup(members)));
        setDraftText(text);
        setSavedText(text);
        setAnchor(result.anchor);
        setVersion(result.version);
        setMemberInputs({});
        setPickerGroupId(null);
        setPendingModeSwitch(null);
        textModeSnapshotRef.current = null;
        setStatus('');
        setBlocked(null);
      })
      .catch((error) => {
        if (active) handleError(error, '未能读取排班，请检查服务连接后重试。', true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  // 静默拉取全员目录（LecSSO 工作室花名册 + 本周榜单兜底）
  useEffect(() => {
    void refreshStudioMembers(false);
    let active = true;
    punchApi
      .fetchTeamWeeklyRanking()
      .then((list) => {
        if (!active) return;
        const candidates: RosterCandidate[] = [];
        for (const item of list) {
          const name = (item.realName || item.displayName || '').trim();
          if (!name) continue;
          candidates.push({ name, avatar: item.avatar });
        }
        setRankingCandidates(candidates);
      })
      .catch(() => {
        // 降级为已有目录或手动输入
      });
    return () => {
      active = false;
    };
  }, [refreshStudioMembers]);

  const rosterCandidates = useMemo(() => {
    const seen = new Set<string>();
    const merged: RosterCandidate[] = [];
    const push = (nameRaw: string | null | undefined, avatar?: string | null) => {
      const name = (nameRaw ?? '').trim();
      const key = normalizeDutyMemberName(name);
      if (!name || !key || seen.has(key)) return;
      seen.add(key);
      merged.push({ name, avatar: avatar || undefined });
    };
    for (const member of studioMembers) {
      push(member.name || member.username, member.avatar);
    }
    for (const item of rankingCandidates) {
      push(item.name, item.avatar);
    }
    return merged;
  }, [studioMembers, rankingCandidates]);

  const avatarByName = useMemo(() => {
    const map = new Map<string, string | undefined>();
    for (const c of rosterCandidates) {
      map.set(normalizeDutyMemberName(c.name), c.avatar);
    }
    return map;
  }, [rosterCandidates]);

  // 有效组列表与稳定 group.id -> 有效轮换索引的统一映射（彻底消除空组导致的标签错位）
  const { previewGroups, effectiveIndexByGroupId } = useMemo(() => {
    if (mode === 'text') {
      return {
        previewGroups: parseDutyGroupsText(draftText),
        effectiveIndexByGroupId: new Map<string, number>(),
      };
    }
    const valid: string[][] = [];
    const indexMap = new Map<string, number>();
    for (const group of groups) {
      const cleaned = group.members.map((n) => n.trim()).filter(Boolean);
      if (cleaned.length > 0) {
        indexMap.set(group.id, valid.length);
        valid.push(cleaned);
      }
    }
    return { previewGroups: valid, effectiveIndexByGroupId: indexMap };
  }, [mode, draftText, groups]);

  const previewAnchor = useMemo(
    () => (previewGroups.length > 0 ? anchor || currentDutyAnchor(Date.now()) : null),
    [anchor, previewGroups.length],
  );

  const previewWeek = useMemo(
    () => dutyWeekDetails(Date.now(), { anchor: previewAnchor, groups: previewGroups }),
    [previewAnchor, previewGroups],
  );

  const currentComparableText = useMemo(() => {
    if (mode === 'text') {
      const strict = parseDutyGroupsTextStrict(draftText);
      const hasSeparatorOnlyLine = strict.some((g) => g.length === 0);
      return hasSeparatorOnlyLine ? draftText : serializeDutyGroups(strict);
    }
    return serializeDutyGroups(groups.map((g) => g.members));
  }, [mode, draftText, groups]);

  const isDirty = savedText !== null && savedText !== currentComparableText;
  const isDisabled = savedText === null || busy || blocked !== null;

  function syncVisualGroups(next: EditableDutyGroup[]) {
    setGroups(next);
    setDraftText(serializeDutyGroups(next.map((g) => g.members)));
    if (!conflict) setStatus('');
  }

  function switchMode(nextMode: string) {
    if (isDisabled) return;
    const target = nextMode as EditorMode;
    if (target === mode) return;
    if (target === 'visual') {
      const invalidLine = findFirstInvalidDutyLine(draftText);
      if (invalidLine > 0) {
        setStatus(`第 ${invalidLine} 行仅包含分隔符，请修正后再切换到可视化模式。`, 'error');
        return;
      }
      const strict = parseDutyGroupsTextStrict(draftText);
      const nextSerialized = serializeDutyGroups(strict);
      // 文本内容未发生实质改动时，完整保留原有分组（含空组）与待添加输入框内容
      if (textModeSnapshotRef.current !== null && nextSerialized === textModeSnapshotRef.current) {
        textModeSnapshotRef.current = null;
        setPendingModeSwitch(null);
        setPickerGroupId(null);
        setMode(target);
        return;
      }
      const pendingInputs = Object.values(memberInputs)
        .map((v) => v.trim())
        .filter(Boolean);
      const emptyGroupCount = groups.filter((g) => g.members.length === 0).length;
      if (pendingInputs.length > 0 || emptyGroupCount > 0) {
        setPendingModeSwitch({
          parsedGroups: strict,
          pendingInputs,
          emptyGroupCount,
        });
        return;
      }
      setGroups(strict.map((members) => createGroup(members)));
      setMemberInputs({});
      textModeSnapshotRef.current = null;
      setPendingModeSwitch(null);
    } else {
      const serialized = serializeDutyGroups(groups.map((g) => g.members));
      textModeSnapshotRef.current = serialized;
      setPendingModeSwitch(null);
      setDraftText(serialized);
    }
    setPickerGroupId(null);
    setMode(target);
  }

  function confirmApplyTextToVisual() {
    if (!pendingModeSwitch || busy || blocked !== null) return;
    setGroups(pendingModeSwitch.parsedGroups.map((members) => createGroup(members)));
    setMemberInputs({});
    textModeSnapshotRef.current = null;
    setPendingModeSwitch(null);
    setPickerGroupId(null);
    setMode('visual');
  }

  function discardTextChangesAndKeepVisual() {
    if (!pendingModeSwitch || busy || blocked !== null) return;
    if (textModeSnapshotRef.current !== null) {
      setDraftText(textModeSnapshotRef.current);
    }
    textModeSnapshotRef.current = null;
    setPendingModeSwitch(null);
    setPickerGroupId(null);
    setMode('visual');
  }

  function addGroup() {
    if (isDisabled) return;
    if (groups.length >= 100) {
      setStatus('最多支持 100 个值日小组。', 'error');
      return;
    }
    const created = createGroup([]);
    syncVisualGroups([...groups, created]);
    setPickerGroupId(created.id);
  }

  function removeGroup(groupId: string) {
    if (isDisabled) return;
    syncVisualGroups(groups.filter((g) => g.id !== groupId));
    setMemberInputs((prev) => {
      if (!(groupId in prev)) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    if (pickerGroupId === groupId) setPickerGroupId(null);
  }

  function moveGroup(groupId: string, delta: -1 | 1) {
    if (isDisabled) return;
    const idx = groups.findIndex((g) => g.id === groupId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= groups.length) return;
    const next = [...groups];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    syncVisualGroups(next);
  }

  function addMembersToGroup(groupId: string, rawInput: string) {
    if (isDisabled) return;
    const names = rawInput
      .split(/[、,，]/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (names.length === 0) return;

    const targetGroup = groups.find((g) => g.id === groupId);
    if (!targetGroup) return;

    const existingKeys = new Set(targetGroup.members.map((n) => normalizeDutyMemberName(n)));
    const appended: string[] = [];
    for (const name of names) {
      if (name.length > 80) {
        setStatus(`姓名「${name.slice(0, 12)}…」超过 80 字限制。`, 'error');
        return;
      }
      const key = normalizeDutyMemberName(name);
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      appended.push(name);
    }
    if (targetGroup.members.length + appended.length > 100) {
      setStatus('每组最多 100 名成员。', 'error');
      return;
    }
    if (appended.length === 0) {
      setMemberInputs((prev) => ({ ...prev, [groupId]: '' }));
      return;
    }
    const next = groups.map((g) =>
      g.id === groupId ? { ...g, members: [...g.members, ...appended] } : g,
    );
    syncVisualGroups(next);
    setMemberInputs((prev) => ({ ...prev, [groupId]: '' }));
  }

  function removeMemberFromGroup(groupId: string, memberIdx: number) {
    if (isDisabled) return;
    const next = groups.map((g) =>
      g.id === groupId ? { ...g, members: g.members.filter((_, idx) => idx !== memberIdx) } : g,
    );
    syncVisualGroups(next);
  }

  async function save() {
    if (busy || pendingModeSwitch !== null || conflict || blocked !== null) return;
    let normalizedGroups: string[][];
    if (mode === 'text') {
      const invalidLine = findFirstInvalidDutyLine(draftText);
      if (invalidLine > 0) {
        setStatus(
          `第 ${invalidLine} 行仅包含分隔符，请填写成员姓名或删除该行。`,
          'error',
        );
        return;
      }
      normalizedGroups = parseDutyGroupsTextStrict(draftText);
    } else {
      const pendingByGroup = groups
        .map((g, idx) => ({
          label: `第 ${idx + 1} 组`,
          value: (memberInputs[g.id] ?? '').trim(),
        }))
        .filter((item) => item.value.length > 0);
      if (pendingByGroup.length > 0) {
        const preview = pendingByGroup
          .map((item) => `${item.label}「${item.value}」`)
          .join('、');
        setStatus(
          `输入框中还有未添加的姓名（${preview}），请先点击「添加」或清空后再保存。`,
          'error',
        );
        return;
      }
      normalizedGroups = groups
        .map((g) => g.members.map((name) => name.trim()).filter(Boolean))
        .filter((g) => g.length > 0);
    }

    if (
      normalizedGroups.length > 100 ||
      normalizedGroups.some((g) => !g.length || g.length > 100 || g.some((n) => n.length > 80))
    ) {
      setStatus('最多 100 组，每组需填写 1–100 个姓名，每个姓名不超过 80 字。', 'error');
      return;
    }
    setBusy(true);
    try {
      const nextVersion = await orbitServerApi.saveDutySchedule(normalizedGroups, version);
      if (nextVersion === null) {
        setConflict(true);
        setLatest(null);
        setStatus('排班已在其他设备修改，草稿已保留。请读取最新名单后核对。', 'error');
        return;
      }
      const text = serializeDutyGroups(normalizedGroups);
      setVersion(nextVersion);
      setLatest(null);
      setConflict(false);
      setAnchor(normalizedGroups.length > 0 ? anchor || currentDutyAnchor(Date.now()) : null);
      setGroups(normalizedGroups.map((members) => createGroup(members)));
      setMemberInputs({});
      setPickerGroupId(null);
      setDraftText(text);
      setSavedText(text);
      setStatus(normalizedGroups.length ? `已保存 ${normalizedGroups.length} 组排班` : '已清空排班', 'info');
    } catch (error) {
      handleError(error, '保存失败，草稿已保留，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function compareLatest() {
    setBusy(true);
    try {
      const result = await orbitServerApi.getEditableDutySchedule();
      const text = serializeDutyGroups(result.groups);
      setLatest(text);
      setSavedText(text);
      setAnchor(result.anchor);
      setVersion(result.version);
      setConflict(false);
      setBlocked(null);
      setStatus('已读取最新排班，请核对下方最新名单并编辑草稿后保存。', 'info');
    } catch (error) {
      handleError(error, '读取失败，草稿已保留，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="值日生管理"
      description="每周一按组序自动轮换；支持可视化分组编排与批量文本编辑。清空全部小组后保存可取消排班。"
      extra={
        <SegmentedControl
          items={[
            { value: 'visual', label: '可视化分组', disabled: isDisabled },
            { value: 'text', label: '批量文本', disabled: isDisabled },
          ]}
          value={mode}
          onValueChange={switchMode}
          aria-label="值日生编辑模式"
        />
      }
    >
      <div className={styles.root}>
        <div className={styles.toolbar}>
          <div className={styles.toolbarLeft}>
            <Tag tone="info">共 {previewGroups.length} 个有效小组</Tag>
            {previewWeek.index >= 0 && (
              <Tag tone="success">
                本周预计：第 {previewWeek.index + 1} 组（{previewWeek.dates}）
              </Tag>
            )}
            {isDirty && <Tag tone="warning">未保存更改</Tag>}
          </div>

          <div className={styles.toolbarActions}>
            {mode === 'visual' && (
              <Button
                size="small"
                icon={<Plus size={14} />}
                disabled={isDisabled || groups.length >= 100}
                onClick={addGroup}
              >
                新增小组
              </Button>
            )}
            <Button
              size="small"
              variant="filled"
              disabled={!isDirty || busy || conflict || blocked !== null || pendingModeSwitch !== null}
              loading={busy}
              onClick={() => void save()}
            >
              保存排班
            </Button>
          </div>
        </div>

        {mode === 'visual' ? (
          groups.length === 0 ? (
            <div className={styles.emptyGroupsBox}>
              <span className={styles.emptyGroupsTitle}>暂无值日小组</span>
              <span className={styles.emptyGroupsDesc}>
                点击上方「新增小组」添加第一组值日生，首次保存时第 1 组将值本周。
              </span>
              <Button
                size="small"
                icon={<Plus size={14} />}
                disabled={isDisabled}
                onClick={addGroup}
              >
                新增第 1 组
              </Button>
            </div>
          ) : (
            <div className={styles.groupList}>
              {groups.map((group, groupIdx) => {
                const effectiveIdx = effectiveIndexByGroupId.get(group.id);
                const isEmptyGroup = effectiveIdx === undefined;
                const isThisWeek = !isEmptyGroup && previewWeek.index === effectiveIdx;
                const isNextWeek =
                  !isEmptyGroup && previewGroups.length > 1 && previewWeek.nextIndex === effectiveIdx;
                const groupMemberSet = new Set(group.members.map((n) => normalizeDutyMemberName(n)));
                const inputValue = memberInputs[group.id] ?? '';
                const pickerOpen = pickerGroupId === group.id;
                const displayNumber = isEmptyGroup ? groupIdx + 1 : effectiveIdx + 1;

                return (
                  <Glass
                    key={group.id}
                    className={`${styles.groupCard} ${isThisWeek ? styles.groupCardActive : ''}`}
                  >
                    <div className={styles.groupHead}>
                      <div className={styles.groupMeta}>
                        <span className={styles.groupTitle}>
                          {isEmptyGroup ? `未分配小组 #${groupIdx + 1}` : `第 ${displayNumber} 组`}
                        </span>
                        {isThisWeek && <Tag tone="info">本周生效</Tag>}
                        {isNextWeek && <Tag tone="neutral">下周轮换</Tag>}
                        {isEmptyGroup && <Tag tone="warning">空小组（保存时忽略）</Tag>}
                        <span className={styles.groupCount}>{group.members.length} 人</span>
                      </div>

                      <div className={styles.groupControls}>
                        <Button
                          size="small"
                          icon={<ArrowUp size={13} />}
                          aria-label={`上移第 ${displayNumber} 组`}
                          disabled={isDisabled || groupIdx === 0}
                          onClick={() => moveGroup(group.id, -1)}
                        />
                        <Button
                          size="small"
                          icon={<ArrowDown size={13} />}
                          aria-label={`下移第 ${displayNumber} 组`}
                          disabled={isDisabled || groupIdx === groups.length - 1}
                          onClick={() => moveGroup(group.id, 1)}
                        />
                        <Button
                          size="small"
                          destructive
                          icon={<Trash2 size={13} />}
                          aria-label={`删除第 ${displayNumber} 组`}
                          disabled={isDisabled}
                          onClick={() => removeGroup(group.id)}
                        />
                      </div>
                    </div>

                    <div className={styles.memberTagRow}>
                      {group.members.length === 0 ? (
                        <span className={styles.emptyMemberHint}>
                          空小组在保存时会自动忽略，请添加成员或删除此组
                        </span>
                      ) : (
                        group.members.map((name, memberIdx) => (
                          <Tag
                            key={`${group.id}-${name}-${memberIdx}`}
                            tone={isThisWeek ? 'info' : 'neutral'}
                            icon={
                              <Avatar
                                src={avatarByName.get(normalizeDutyMemberName(name))}
                                name={name}
                                size={18}
                              />
                            }
                            onClose={
                              isDisabled ? undefined : () => removeMemberFromGroup(group.id, memberIdx)
                            }
                            closeLabel={`从第 ${displayNumber} 组移除 ${name}`}
                          >
                            {name}
                          </Tag>
                        ))
                      )}
                    </div>

                    <div className={styles.addMemberBar}>
                      <Input
                        className={styles.memberInput}
                        variant="fill"
                        value={inputValue}
                        disabled={isDisabled}
                        placeholder="输入姓名回车添加（支持顿号/逗号批量输入）"
                        aria-label={`向第 ${displayNumber} 组添加成员`}
                        onValueChange={(value: string) =>
                          setMemberInputs((prev) => ({ ...prev, [group.id]: value }))
                        }
                        onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addMembersToGroup(group.id, inputValue);
                          }
                        }}
                      />
                      <Button
                        size="small"
                        disabled={isDisabled || !inputValue.trim()}
                        onClick={() => addMembersToGroup(group.id, inputValue)}
                      >
                        添加
                      </Button>
                      {rosterCandidates.length > 0 && (
                        <Button
                          size="small"
                          icon={<UserPlus size={13} />}
                          disabled={isDisabled}
                          onClick={() => setPickerGroupId(pickerOpen ? null : group.id)}
                        >
                          {pickerOpen ? '收起花名册' : '从花名册选'}
                        </Button>
                      )}
                    </div>

                    {pickerOpen && rosterCandidates.length > 0 && (
                      <div className={styles.rosterPopover}>
                        <div className={styles.rosterPopoverHeader}>
                          <span>点击成员快速加入第 {displayNumber} 组</span>
                          <Button size="small" onClick={() => setPickerGroupId(null)}>
                            完成
                          </Button>
                        </div>
                        <div className={styles.rosterChips}>
                          {rosterCandidates.map((candidate) => {
                            const exists = groupMemberSet.has(normalizeDutyMemberName(candidate.name));
                            return (
                              <button
                                key={candidate.name}
                                type="button"
                                className={styles.rosterChipBtn}
                                disabled={exists || isDisabled}
                                onClick={() => addMembersToGroup(group.id, candidate.name)}
                              >
                                <Avatar src={candidate.avatar} name={candidate.name} size={18} />
                                <span>{candidate.name}</span>
                                {exists && <span>✓</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </Glass>
                );
              })}
            </div>
          )
        ) : (
          <TextArea
            aria-label="按轮换顺序填写值日小组"
            rows={6}
            value={draftText}
            disabled={isDisabled}
            placeholder={'张三、李四\n王五、赵六'}
            onValueChange={(text: string) => {
              setDraftText(text);
              if (pendingModeSwitch) setPendingModeSwitch(null);
              if (!conflict) setStatus('');
            }}
          />
        )}

        {pendingModeSwitch && mode === 'text' && blocked !== 'access' && (
          <div className={styles.recoveryBanner} role="alert">
            <span className={styles.recoveryText}>
              批量文本已修改，切换回可视化模式将丢弃原可视化草稿中的
              {pendingModeSwitch.pendingInputs.length > 0
                ? `待添加输入（${pendingModeSwitch.pendingInputs.join('、')}）`
                : ''}
              {pendingModeSwitch.pendingInputs.length > 0 && pendingModeSwitch.emptyGroupCount > 0
                ? '与'
                : ''}
              {pendingModeSwitch.emptyGroupCount > 0
                ? ` ${pendingModeSwitch.emptyGroupCount} 个空小组`
                : ''}
              。请选择处理方式：
            </span>
            <div className={styles.toolbarActions}>
              <Button
                size="small"
                variant="filled"
                disabled={busy || blocked !== null}
                onClick={confirmApplyTextToVisual}
              >
                应用批量文本
              </Button>
              <Button
                size="small"
                disabled={busy || blocked !== null}
                onClick={discardTextChangesAndKeepVisual}
              >
                保留原可视化草稿
              </Button>
              <Button
                size="small"
                disabled={busy}
                onClick={() => setPendingModeSwitch(null)}
              >
                留在批量文本
              </Button>
            </div>
          </div>
        )}

        <div className={styles.hintText}>
          修改名单会保留首次排班的起始周。增减或调整小组顺序后，本周值日组可能立即改变。
        </div>

        {(conflict || blocked === 'retry' || message) && (
          <div className={styles.footerRow}>
            {(conflict || (blocked === 'retry' && savedText !== null)) && (
              <div className={styles.recoveryBanner} role="alert">
                <span className={styles.recoveryText}>
                  {conflict
                    ? '排班已在其他设备修改，当前草稿已保留。请先读取最新名单核对后再保存。'
                    : message || '同步版本状态异常，请读取最新名单后重试。'}
                </span>
                <Button
                  size="small"
                  variant="filled"
                  disabled={busy}
                  loading={busy}
                  onClick={() => void compareLatest()}
                >
                  读取最新名单
                </Button>
              </div>
            )}

            {blocked === 'retry' && savedText === null && (
              <div className={styles.recoveryBanner} role="alert">
                <span className={styles.recoveryText}>{message || '未能读取排班，请重试。'}</span>
                <Button
                  size="small"
                  variant="filled"
                  disabled={busy}
                  onClick={() => {
                    setBlocked(null);
                    setStatus('读取排班中…', 'info');
                    setAttempt((n) => n + 1);
                  }}
                >
                  重试
                </Button>
              </div>
            )}

            {message &&
              blocked !== 'retry' &&
              (!conflict || message !== '排班已在其他设备修改，草稿已保留。请读取最新名单后核对。') && (
                <Message tone={messageTone}>{message}</Message>
              )}
          </div>
        )}

        {latest !== null && (
          <div className={styles.latestBox}>
            <strong>服务器最新排班（供核对）：</strong>
            <pre className={styles.latestPre}>{latest || '暂无排班'}</pre>
          </div>
        )}
      </div>
    </Card>
  );
}
