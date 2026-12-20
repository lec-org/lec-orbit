import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { useOrbitOverlay } from '@/components/ui';
/**
 * LecPunch 今日专注主屏（自由小组件单屏看板）：
 * - 画布严格锁死在视口内，根据软件窗口大小通过 ResizeObserver 动态计算网格规格（cols × rows）
 * - 支持编辑态拖拽换位、右下角跨格缩放、快捷尺寸切换、小组件库自由增删与官方排版预设
 * - 核心必选组件（专注打卡、本周值日生）支持调位置和大小但不可删除
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button, IconButton } from '@lec-space/ui/plain-button';
import { GlassToolbar } from '@lec-space/ui/toolbar';
import { Card } from '@lec-space/ui/plain-card';
import { Tag } from '@lec-space/ui/tag';
import { PopoverContent } from '@lec-space/ui/plain-popover';
import { OrbitPopover } from '@/components/ui/OrbitOverlayLayer';
import { useUndo } from '@lec-space/ui/undo';
import { RefreshCw, ShieldCheck } from '@lec-space/icons';
import {
  Award,
  Check,
  GripVertical,
  IdCard,
  LayoutGrid,
  Lock,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Wifi,
  X,
} from 'lucide-react';
import {
  formatReadableDuration,
  punchClockSummary,
  getCurrentIsoWeek,
  type TeamActiveMember,
} from '@shared/punch';
import {
  HOME_GRID_GAP,
  HOME_GRID_MAX_ROWS,
  HOME_WIDGET_CATALOG,
  addHomeWidget,
  buildHomeLayoutStorageKey,
  computeGridMetrics,
  createDefaultHomeLayoutDocument,
  moveHomeWidget,
  removeHomeWidget,
  resizeHomeWidget,
  resolveViewportLayout,
  sanitizeHomeLayout,
  sanitizeHomeLayoutDocument,
  type HomeGridMetrics,
  type HomeLayoutDocument,
  type HomeLayoutPreset,
  type HomeWidgetId,
  type HomeWidgetPlacement,
} from '@shared/homeWidgets';
import { dutyWeek, type DutySchedule } from '@shared/duty';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { TitleBadgeList } from '@/components/TitleBadge';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { dutyRefreshFailure } from '@/services/dutySync';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { HomeWidgetContent, type HomeWidgetRenderContext } from './HomeWidgetCards';
import { HomeWidgetDrawer } from './HomeWidgetDrawer';
import styles from './PunchToday.module.css';

interface DragInteraction {
  mode: 'move' | 'resize';
  id: HomeWidgetId;
  pointerId: number;
  captureEl: HTMLElement | null;
  startClientX: number;
  startClientY: number;
  startScrollTop: number;
  cellWidth: number;
  cellHeight: number;
  deltaX: number;
  deltaY: number;
  origin: HomeWidgetPlacement;
  preview: HomeWidgetPlacement;
  valid: boolean;
  /** 操作期间使用的有效行数，防止拖拽中途改变网格行高 */
  rows: number;
  baseItems: HomeWidgetPlacement[];
}

/** 跟随 Orbit 外观配置与系统深浅色解析当前生效主题，避免特效背景硬编码浅底。 */
function useResolvedTheme(preference: 'system' | 'light' | 'dark'): 'light' | 'dark' {
  const [systemDark, setSystemDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  if (preference === 'system') {
    if (systemDark) {
      return 'dark';
    }
    return 'light';
  }
  return preference;
}

function readStoredLayout(storageKey: string): HomeLayoutDocument {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return createDefaultHomeLayoutDocument();
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeHomeLayoutDocument(parsed);
  } catch {
    return createDefaultHomeLayoutDocument();
  }
}

function saveStoredLayout(storageKey: string, doc: HomeLayoutDocument): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(doc));
  } catch {
    // 忽略受限环境下的本地存储异常
  }
}

import { usePunchTodayPagePart1 } from './indexPunchTodayPagePart1';
import { usePunchTodayPagePart2 } from './indexPunchTodayPagePart2';

export function PunchTodayPage(): JSX.Element {
  const part1 = usePunchTodayPagePart1();
  const part2 = usePunchTodayPagePart2(part1);
  const { auth, config, attendance, networkStatus, teamActive, frenzyActive, weeklyStats, cardGame, points, teamRanking, myTitles, toggleCheckInOut, refreshNetworkStatus, openTitleCabinet, updateConfig, setLoginModalOpen, setActiveTab, scheduleLoaded, scheduleLoading, scheduleLoadError, scheduleDetail, loadScheduleAll, calendarLoaded, calendarLoading, calendarLoadError, calendarEvents, studioEvents, calendarTasks, loadCalendarSnapshot, toggleCalendarTask, resolvedTheme, storageKey, storedLayout, setStoredLayout, editMode, setEditMode, drawerOpen, setDrawerOpen, editSnapshotRef, undoRevision, resetUndo, recordUndo, undo, handleCloseDrawer, boardRef, gridMetrics, setGridMetrics, commitLayout, handleEnterEditMode, handleCancelEditMode, handleFinishEditMode, schedulePreloadKeyRef, calendarPreloadKeyRef, calendarPreloadKey, handleRetrySchedule, handleRetryCalendar, editModeRef, resolvedLayout, dragState, setDragState, dragStateRef, nowMs, setNowMs, schedule, dutyMessage, setDuty, duty, busy, setBusy, punchPending, recheckingEnv, setRecheckingEnv, selectedMember, setSelectedMember, profileSeed, setProfileSeed, memberOpen, setMemberOpen, memberAnchor, setMemberAnchor, clockMs, summary, liveSessionSeconds, todayTotalSeconds, weekTargetSeconds, weekTotalSeconds, weekPercent, subject, handleRecheckEnvironment, handleTogglePunch, openMemberDetail, isDragging, gridMetricsRef, commitLayoutRef, editCanvasRows, startDrag, handleQuickResize, handleRemoveWidget, handleAddWidget, handleApplyPreset, handleResetLayout, todayLabel, activeWidgetIds, renderContext, renderRows, rowHeightPx, totalSlotCount, resolvePunchTodayPage } = { ...part1, ...part2 };
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.headingRow}>
            <h1 className={styles.heading}>今日专注</h1>
            {myTitles && myTitles.displayTitles.length > 0 && (
              <TitleBadgeList
                titles={myTitles.displayTitles}
                size="sm"
                maxVisible={3}
                onBadgeClick={() => openTitleCabinet()}
              />
            )}
            {auth.authenticated && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Award size={13} />}
                onClick={() => openTitleCabinet()}
              >
                称号图鉴
                {myTitles
                  ? ` ${myTitles.catalog.filter((c) => c.unlocked).length}/${myTitles.catalog.length}`
                  : ''}
              </Button>
            )}
            <span className={styles.datePill}>
              {todayLabel} · {getCurrentIsoWeek()}
            </span>
          </div>
        </div>

        <div className={styles.headerActions}>
          {resolvePunchTodayPage()}
        </div>
      </header>

      <div ref={boardRef} className={styles.boardViewport}>
        <div
          className={styles.boardGrid}
          style={{
            gridTemplateColumns: `repeat(${gridMetrics.cols}, minmax(0, 1fr))`,
            gridTemplateRows: `repeat(${renderRows}, ${rowHeightPx}px)`,
            gap: `${HOME_GRID_GAP}px`,
          }}
        >
          {/* 编辑态背景虚线网格槽位：直观呈现当前列数与底部预留延展空槽 */}
          {editMode && (
            <div
              className={styles.gridBackdrop}
              aria-hidden="true"
              style={{
                gridTemplateColumns: `repeat(${gridMetrics.cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${renderRows}, ${rowHeightPx}px)`,
                gap: `${HOME_GRID_GAP}px`,
              }}
            >
              {Array.from({ length: totalSlotCount }).map((_, idx) => (
                <div key={idx} className={styles.gridSlotCell} />
              ))}
            </div>
          )}

          {/* 拖拽移动或跨格缩放时的实时磁吸落点预览框 */}
          {dragState && (
            <div
              className={`${styles.dropPreview} ${
                dragState.valid ? styles.dropPreviewValid : styles.dropPreviewInvalid
              }`}
              style={{
                gridColumn: `${dragState.preview.x + 1} / span ${dragState.preview.w}`,
                gridRow: `${dragState.preview.y + 1} / span ${dragState.preview.h}`,
              }}
            >
              <span className={styles.dropPreviewLabel}>
                {dragState.preview.w} × {dragState.preview.h}
                {!dragState.valid ? ' · 空位不足' : ''}
              </span>
            </div>
          )}

          {/* 渲染每一个小组件卡片 */}
          {resolvedLayout.items.map((item) => {
            const def = HOME_WIDGET_CATALOG[item.id];
            const isDragging = dragState?.id === item.id;
            const moveTransform =
              isDragging && dragState.mode === 'move'
                ? `translate3d(${dragState.deltaX}px, ${dragState.deltaY}px, 0) scale(1.015)`
                : undefined;

            return (
              <Card padding="none"
                key={item.id}
                className={`${styles.widgetCard} ${editMode ? styles.widgetCardEditable : ''} ${
                  isDragging ? styles.widgetCardDragging : ''
                }`}
                style={{
                  gridColumn: `${item.x + 1} / span ${item.w}`,
                  gridRow: `${item.y + 1} / span ${item.h}`,
                  transform: moveTransform,
                }}
                onPointerDown={(e) => startDrag('move', item, e)}
              >
                {editMode && (
                  <div className={styles.widgetEditBar}>
                    <div className={styles.widgetEditLeft}>
                      <GripVertical size={13} className={styles.dragGripIcon} />
                      <span className={styles.widgetEditName}>{def.title}</span>
                      {def.required && (
                        <span className={styles.requiredLockBadge} title="核心必选组件不可删除">
                          <Lock size={10} /> 必选
                        </span>
                      )}
                    </div>

                    <div className={styles.widgetEditRight} data-widget-control="true">
                      {/* 1×1 窄卡片隐藏多档位尺寸按钮，保留标题与删除键，防止窄编辑顶栏拥挤裁切 */}
                      {item.w > 1 && (
                        <SegmentedControl
                          size="sm"
                          shape="pill"
                          className={styles.sizePresetGroup}
                          aria-label={`${def.title}尺寸`}
                          value={`${item.w}×${item.h}`}
                          options={def.sizePresets.filter((p) => p.w <= gridMetrics.cols).map(({ w, h }) => ({
                            value: `${w}×${h}`, label: `${w}×${h}`,
                          }))}
                          onValueChange={(value) => {
                            const preset = def.sizePresets.find(({ w, h }) => value === `${w}×${h}`);
                            if (preset) handleQuickResize(item.id, preset.w, preset.h);
                          }}
                        />
                      )}

                      {!def.required && (
                        <IconButton variant="ghost" size="xs" aria-label={`移除${def.title}`}
                          className={styles.widgetRemoveBtn}
                          title={`移除「${def.title}」`}
                          onClick={() => handleRemoveWidget(item.id)}
                        >
                          <X size={12} />
                        </IconButton>
                      )}
                    </div>
                  </div>
                )}

                <div className={`${styles.widgetInner} ${editMode ? styles.widgetInnerEditing : ''}`}>
                  <HomeWidgetContent placement={item} ctx={renderContext} />
                </div>

                {editMode && (
                  <div
                    role="separator"
                    aria-label={`拖动调整${def.title}尺寸`}
                    data-widget-control="true"
                    className={styles.resizeHandle}
                    title="拖拽调整组件大小"
                    onPointerDown={(e) => startDrag('resize', item, e)}
                  />
                )}
              </Card>
            );
          })}
        </div>
      </div>

      <HomeWidgetDrawer
        open={drawerOpen}
        activeWidgetIds={activeWidgetIds}
        cols={gridMetrics.cols}
        onClose={handleCloseDrawer}
        onAddWidget={handleAddWidget}
        onApplyPreset={handleApplyPreset}
      />

      <OrbitPopover key={storageKey} avoidNativeView open={memberOpen} onOpenChange={setMemberOpen}
        onOpenChangeComplete={open => { if (!open) { setSelectedMember(null); setMemberAnchor(null); } }}>
        {selectedMember && memberAnchor && <PopoverContent anchor={memberAnchor} finalFocus={memberAnchor} side="top" aria-label="成员在岗详情" className={styles.memberPopover}>
          <div className={styles.popoverHeader}>
            <Avatar
              src={selectedMember.avatar ?? undefined}
              alt={selectedMember.realName || selectedMember.displayName} fallback={selectedMember.displayName.slice(0, 1)}
              size="md"
            />
            <div className={styles.popoverTitleWrap}>
              <div className={styles.popoverNameRow}>
                <h3 className={styles.popoverTitle}>{selectedMember.displayName}</h3>
                <span className={styles.popoverLiveBadge}>专注中</span>
              </div>
              <p className={styles.popoverSub}>{selectedMember.teamName || 'LEC 工作室正式成员'}</p>
            </div>
          </div>

          {selectedMember.titles && selectedMember.titles.length > 0 && (
            <div className={styles.popoverTitles}>
              <TitleBadgeList titles={selectedMember.titles} size="xs" maxVisible={4} />
            </div>
          )}

          <div className={styles.popoverRows}>
            <div className={styles.popoverInfoRow}>
              <span>签到时间</span>
              <strong>{new Date(selectedMember.checkedInAt).toLocaleTimeString('zh-CN')}</strong>
            </div>
            {typeof selectedMember.durationSeconds === 'number' && (
              <div className={styles.popoverInfoRow}>
                <span>本次已专注</span>
                <strong>{formatReadableDuration(selectedMember.durationSeconds)}</strong>
              </div>
            )}
          </div>

          <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              variant="secondary"
              size="sm"
              icon={<IdCard size={13} />}
              onClick={() => {
                const target = selectedMember;
                setMemberOpen(false);
                setProfileSeed({
                  id: target.userId,
                  username: target.username,
                  displayName: target.displayName,
                  realName: target.realName,
                  nickname: target.nickname,
                  avatar: target.avatar,
                  teamName: target.teamName,
                  titles: target.titles,
                  active: target,
                });
              }}
            >
              查看个人名片
            </Button>
          </div>
        </PopoverContent>}
      </OrbitPopover>

      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </div>
  );
}
