import { CalendarItemKind } from '../../shared/business-enums';
import { AttendeeReply } from '../../shared/calendar-enums';
import { CalendarEventSource, CalendarViewKey } from '../../shared/business-enums';
import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { MeetingOccurrenceCard } from './MeetingOccurrenceCard';
import { Card } from '@lec-space/ui/plain-card';
import { useScheduleConfirmation } from './useScheduleConfirmation';
import { GlassDropdownMenuContent, GlassDropdownMenuItem, GlassDropdownMenuTrigger } from '@lec-space/ui/dropdown-menu';
import { GlassPopoverContent, GlassPopoverTrigger } from '@lec-space/ui/popover';
import { OrbitGlassDropdownMenu, OrbitGlassPopover } from '@/components/ui';
/**
 * Orbit 统一「日程课表」工作台（左主画布 + 右侧上下双栏联动布局）：
 * - 左/中主画布：
 *   - 默认「周」视图使用 Orbit 组合式排程器，
 *     将西南石油大学课程、个人/工作室日程、待办任务与节假日融于同一 7 天时间轴画布（同时支持月/日视图）；
 *   - 「节次」模式保留 WakeUp 1–12 节离散作息周视图与本周日程提示条，并依然与右侧联动面板无缝共存；
 * - 右侧可折叠联动双栏（ScheduleRightRail）：
 *   - 右上：官方 `<Calendar />` 迷你月历，点选任意日期即联动主画布日期与课表教学周；
 *   - 右下：三合一联动面板（当日议程 / 全部待办 / 搜索与图层筛选），支持直接勾选与回车速记待办。
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { Button, CloseButton } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Empty } from '@lec-space/ui/empty';
import { calendarDates, OrbitScheduleCalendar, type ScheduleCalendarView, type ScheduleEvent, type ScheduleSlotSelection } from './OrbitScheduleCalendar';
import { GlassButtonGroup, GlassButtonGroupItem } from '@lec-space/ui/button-group';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Slider } from '@lec-space/ui/plain-slider';
import { Tag } from '@lec-space/ui/tag';
import { layoutOverlappingIntervals } from '@shared/overlapLayout';
import {
  Bell,
  BellOff,
  BookOpen,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  EyeOff,
  FolderKanban,
  FolderPlus,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  SlidersHorizontal,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  buildMonthGrid,
  eventCoversDate,
  expandCoursesForDate,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSubscription,
  type CalendarTask,
} from '@shared/calendar';
import {
  addMinutesToTime,
  computeScheduleNowLineTop,
  computeWeekFromStartDate,
  ensureSlotsUpTo,
  formatLocalDate,
  getWeekDayColumns,
  getWeekdayName,
  parseLocalDate,
  type ScheduleCourseWithMeetings,
  type ScheduleMeeting,
} from '@shared/schedule';
import { orbitServerApi } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import {
  CategoryEditorDialog,
  EventTaskEditorDialog,
  type CategoryEditorDraft,
  type ItemEditorDraft,
} from './CalendarItemDialogs';
import { CourseEditorDialog } from './CourseEditorDialog';
import {
  CourseListDialog,
  ScheduleListDialog,
  ScheduleSettingsDialog,
  ShareScheduleDialog,
  TimetableEditorDialog,
} from './ScheduleManageDialogs';
import { ScheduleRightRail } from './ScheduleRightRail';
import { SwpuImportDialog } from './SwpuImportDialog';
import styles from './Schedule.module.css';

const SLOT_ROW_HEIGHT = 56;

interface RenderMeetingCard {
  course: ScheduleCourseWithMeetings;
  meeting: ScheduleMeeting;
}

import { useSchedulePagePart1 } from './indexSchedulePagePart1';
import { useSchedulePagePart2 } from './indexSchedulePagePart2';
import { useSchedulePagePart3 } from './indexSchedulePagePart3';
import { useSchedulePagePart4 } from './indexSchedulePagePart4';

export function SchedulePage(): JSX.Element {
  const part1 = useSchedulePagePart1();
  const part2 = useSchedulePagePart2(part1);
  const part3 = useSchedulePagePart3({ ...part1, ...part2 });
  const part4 = useSchedulePagePart4({ ...part1, ...part2, ...part3 });
  const { confirm, dialog, auth, canManageCalendar, config, studioMembers, refreshStudioMembers, updateConfig, scheduleLoaded, scheduleLoadedSubject, schedules, timetables, activeDetail, viewingWeek, importSuccessNotice, loadSchedules, setViewingWeek, jumpToCurrentWeek, dismissImportSuccessNotice, selectSchedule, createSchedule, updateSchedule, deleteSchedule, clearCourses, upsertCourse, deleteCourses, saveTimetable, calendarLoaded, calendarLoadedSubject, categories, localEvents, studioEvents, studioSyncing, calTasks, subscriptions, subscriptionItems, syncingSubscriptionIds, viewMode, selectedDate, rightRailOpen, searchQuery, showCoursesLayer, showTasksLayer, loadCalendar, syncStudioEvents, setViewMode, setSelectedDate, stepSelectedDate, stepSelectedMonth, jumpToToday, toggleRightRail, setSearchQuery, setShowCoursesLayer, setShowTasksLayer, saveCategory, setCategoryVisible, deleteCategory, upsertEvent, rsvpStudioEvent, deleteEvent, upsertTask, toggleTask, deleteTask, pendingCreateDraft, consumePendingCreateDraft, saveSubscription, refreshSubscription, setSubscriptionVisible, deleteSubscription, importIcsFile, calSubView, setCalSubView, workspaceMode, quickPanelOpen, setQuickPanelOpen, importDialogOpen, setImportDialogOpen, courseEditorOpen, setCourseEditorOpen, editingCourse, setEditingCourse, initialSlot, setInitialSlot, courseListOpen, setCourseListOpen, timetableDialogOpen, setTimetableDialogOpen, settingsDialogOpen, setSettingsDialogOpen, scheduleListOpen, setScheduleListOpen, shareDialogOpen, setShareDialogOpen, itemDialogOpen, setItemDialogOpen, itemDraft, setItemDraft, categoryDialogOpen, setCategoryDialogOpen, categoryDraft, setCategoryDraft, nowMinutes, setNowMinutes, now, todayStr, focusTeachWeek, handleSelectDateSynced, handleJumpTodaySynced, handleStepPeriod, calEvents, eventById, taskById, courseById, categoryColorMap, visibleCatSet, subscriptionById, subscriptionItemById, holidayOffDateSet, holidayWorkDateSet, unifiedEvents, currentActualWeek, weekColumns, slots, meetingsByDay, holidaySet, isDarkTheme, openNewCourse, openEditCourse, openCreateItem, openCategoryDialog, handleDeleteCategoryQuick, handleRefreshSubscriptionQuick, handleDeleteSubscriptionQuick, canManageEvent, openEditEvent, handleRefreshStudioQuick, openEditTask, handleSlotClick, handleQuickAddTask, handleToggleCompact, handleToggleReminder, handleToggleTheme, createMenuItems, renderEventPopover, monthNumber, totalHeight, scheduleNowLineTop, isViewingActualWeek, calendarWeekStartsOn, toolbarHeading, resolveActiveTeachWeekBadge, activeTeachWeekBadge, weekHeaderExtrasMap, rightRailToggleBtn, canStepPrev, canStepNext, resolveSchedulePage } = { ...part1, ...part2, ...part3, ...part4 };
  return (
    <div className={styles.page}>
      {dialog}
      <header className={styles.unifiedToolbar} role="toolbar" aria-label="日程课表工具栏">
        <div className={styles.unifiedToolbarLeft}>
          <Button variant="default" size="sm" onClick={handleJumpTodaySynced}>
            今天
          </Button>
          <GlassButtonGroup size="sm" className={styles.periodNavigation} aria-label="切换周期">
            <GlassButtonGroupItem disabled={!canStepPrev} aria-label="上一周期" onClick={() => handleStepPeriod(-1)}>
              <ChevronLeft size={16} />
            </GlassButtonGroupItem>
            <GlassButtonGroupItem disabled={!canStepNext} aria-label="下一周期" onClick={() => handleStepPeriod(1)}>
              <ChevronRight size={16} />
            </GlassButtonGroupItem>
          </GlassButtonGroup>
        </div>
        <div className={styles.periodTitle}>
          <h2 className={styles.unifiedHeading} title={toolbarHeading}>{toolbarHeading}</h2>
          {activeTeachWeekBadge != null && (
            <Tag tone={workspaceMode === 'schedule' && !isViewingActualWeek ? 'warning' : 'brand'}>
              第 {activeTeachWeekBadge} 周
            </Tag>
          )}
          {searchQuery.trim() && (
            <Tag tone="warning">筛选：{searchQuery.trim()}</Tag>
          )}
        </div>

        <div className={styles.unifiedToolbarRight}>
          <GlassTabs
            aria-label="日程课表视图"
            value={viewMode}
            onValueChange={(next) => {
              if (next === CalendarViewKey.Schedule) {
                setViewMode(CalendarViewKey.Schedule);
              } else if (next === 'day' || next === 'week' || next === 'month') {
                setCalSubView(next);
                setViewMode(next);
              }
            }}
            options={[
              { value: CalendarViewKey.Day, label: '日' },
              { value: CalendarViewKey.Week, label: '周' },
              { value: CalendarViewKey.Month, label: '月' },
              { value: CalendarViewKey.Schedule, label: '节次' },
            ]}
          />
          <OrbitGlassDropdownMenu avoidNativeView>
            <GlassDropdownMenuTrigger data-glass-fill="" className={styles.createGlassTrigger} aria-label="新建日程、待办或导入课表">
              <Plus size={14} aria-hidden="true" />
              <span>新建</span>
            </GlassDropdownMenuTrigger>
            <GlassDropdownMenuContent align="end" className={styles.createGlassMenu}>
              {createMenuItems.map(item => (
                <GlassDropdownMenuItem key={item.label} value={item.label} onSelect={item.onSelect}>
                  {item.icon}
                  <span>{item.label}</span>
                </GlassDropdownMenuItem>
              ))}
            </GlassDropdownMenuContent>
          </OrbitGlassDropdownMenu>
          {activeDetail && (
            <OrbitGlassPopover avoidNativeView open={quickPanelOpen} onOpenChange={setQuickPanelOpen}>
              <GlassPopoverTrigger className={styles.quickPanelGlassTrigger} aria-label="课表快捷设置">
                <SlidersHorizontal size={14} aria-hidden="true" />
              </GlassPopoverTrigger>
              <GlassPopoverContent over="edge" side="bottom" align="end" className={styles.quickPanelGlassContent} aria-label="课表快捷设置">
                <div className={styles.quickPanelInner}>
                  <div className={styles.panelSection}>
                    <div className={styles.panelSectionHead}>
                      <span className={styles.panelSectionTitle}>周数</span>
                      <Button variant="ghost" size="sm"
                        type="button"
                        className={styles.panelLinkBtn}
                        onClick={() => {
                          setQuickPanelOpen(false);
                          setShareDialogOpen(true);
                        }}
                      >
                        分享当前课表 / 导出 .ics
                      </Button>
                    </div>
                    <div className={styles.sliderRow}>
                      <div className={styles.sliderWrap}>
                        <Slider size="sm" label="查看周次" showValue={false}
                          min={1}
                          max={activeDetail.schedule.totalWeeks}
                          value={viewingWeek}
                          onValueChange={(w) => {
                            setViewingWeek(w);
                            if (workspaceMode !== 'schedule') setViewMode(CalendarViewKey.Schedule);
                          }}
                        />
                      </div>
                      <span className={styles.sliderValueBadge}>第 {viewingWeek} 周</span>
                    </div>
                  </div>

                  <div className={styles.panelSection}>
                    <div className={styles.panelSectionHead}>
                      <span className={styles.panelSectionTitle}>切换课表</span>
                      <Button variant="ghost" size="sm"
                        type="button"
                        className={styles.panelLinkBtn}
                        onClick={() => {
                          setQuickPanelOpen(false);
                          setScheduleListOpen(true);
                        }}
                      >
                        新建 / 管理课表
                      </Button>
                    </div>
                    <div className={styles.scheduleCardsRow}>
                      {schedules.map((item) => {
                        const active = item.id === activeDetail.schedule.id;
                        return (
                          <Button variant="ghost" size="sm"
                            key={item.id}
                            type="button"
                            className={`${styles.scheduleTile} ${active ? styles.scheduleTileActive : ''}`}
                            onClick={() => void selectSchedule(item.id)}
                          >
                            <span className={styles.scheduleTileBox}>
                              {active ? <Check size={20} /> : <CalendarDays size={18} />}
                            </span>
                            <span className={styles.scheduleTileName}>{item.name}</span>
                          </Button>
                        );
                      })}
                    </div>
                  </div>

                  <div className={styles.toolGrid}>
                    <Button variant="ghost" size="sm"
                      type="button"
                      className={styles.toolTile}
                      onClick={() => {
                        setQuickPanelOpen(false);
                        setTimetableDialogOpen(true);
                      }}
                    >
                      <Clock3 size={17} />
                      <span>上课时间</span>
                    </Button>
                    <Button variant="ghost" size="sm"
                      type="button"
                      className={styles.toolTile}
                      onClick={() => {
                        setQuickPanelOpen(false);
                        setSettingsDialogOpen(true);
                      }}
                    >
                      <SlidersHorizontal size={17} />
                      <span>课表设置</span>
                    </Button>
                    <Button variant="ghost" size="sm"
                      type="button"
                      className={styles.toolTile}
                      onClick={() => {
                        setQuickPanelOpen(false);
                        setCourseListOpen(true);
                      }}
                    >
                      <FolderKanban size={17} />
                      <span>已添课程 ({activeDetail.courses.length})</span>
                    </Button>
                    <Button variant="ghost" size="sm"
                      type="button"
                      className={`${styles.toolTile} ${
                        activeDetail.schedule.reminderEnabled ? styles.toolTileActive : ''
                      }`}
                      onClick={() => void handleToggleReminder()}
                    >
                      {activeDetail.schedule.reminderEnabled ? (
                        <Bell size={17} />
                      ) : (
                        <BellOff size={17} />
                      )}
                      <span>上课提醒</span>
                    </Button>
                    <Button variant="ghost" size="sm"
                      type="button"
                      className={`${styles.toolTile} ${isDarkTheme ? styles.toolTileActive : ''}`}
                      onClick={handleToggleTheme}
                    >
                      {isDarkTheme ? <Moon size={17} /> : <Sun size={17} />}
                      <span>{isDarkTheme ? '浅色模式' : '夜间模式'}</span>
                    </Button>
                    <Button variant="ghost" size="sm"
                      type="button"
                      className={`${styles.toolTile} ${
                        activeDetail.schedule.compactMode ? styles.toolTileActive : ''
                      }`}
                      onClick={() => void handleToggleCompact()}
                    >
                      <EyeOff size={17} />
                      <span>简洁模式</span>
                    </Button>
                  </div>
                </div>
              </GlassPopoverContent>
            </OrbitGlassPopover>
          )}
          {rightRailToggleBtn}
        </div>
      </header>
      <div className={styles.workspaceSplit}>
        {/* 左侧主画布：展开时预留右侧 300px 空间（单次重排，避免逐帧 width 动画触发全屏折射重绘导致掉帧） */}
        <main
          className={`${styles.mainCanvasPane} ${
            rightRailOpen ? styles.mainCanvasWithRail : ''
          }`}
        >
          <Card padding="none" className={styles.mainBoardCard}>
            <div className={styles.mainBoardBody}>
              {resolveSchedulePage()}
            </div>
          </Card>
        </main>

        {/* 右侧可折叠双栏：定宽内层 + 外层宽度/透明度/位移平滑过渡，收起时内容不挤压变形 */}
        <div
          className={`${styles.rightRailWrap} ${
            !rightRailOpen ? styles.rightRailWrapCollapsed : ''
          }`}
          aria-hidden={!rightRailOpen}
        >
          <ScheduleRightRail
            selectedDate={selectedDate}
            todayStr={todayStr}
            focusTeachWeek={focusTeachWeek}
            activeDetail={activeDetail}
            categories={categories}
            events={calEvents}
            tasks={calTasks}
            subscriptions={subscriptions}
            subscriptionItems={subscriptionItems}
            syncingSubscriptionIds={syncingSubscriptionIds}
            studioSyncing={studioSyncing}
            holidayOffDateSet={holidayOffDateSet}
            searchQuery={searchQuery}
            showCoursesLayer={showCoursesLayer}
            showTasksLayer={showTasksLayer}
            onSelectDate={handleSelectDateSynced}
            onSearchChange={setSearchQuery}
            onToggleCategory={(id, visible) => void setCategoryVisible(id, visible)}
            onEditCategory={(cat) => openCategoryDialog({ editingCategory: cat })}
            onDeleteCategory={cat => confirm('删除日历', `「${cat.name}」将被删除，其中的日程将移入个人日程。`, () => handleDeleteCategoryQuick(cat))}
            onCreateEventInCategory={(categoryId) =>
              openCreateItem(CalendarItemKind.Event, selectedDate, undefined, undefined, categoryId)
            }
            onRefreshStudioEvents={() => void handleRefreshStudioQuick()}
            onToggleSubscription={(id, visible) => void setSubscriptionVisible(id, visible)}
            onRefreshSubscription={(id) => void handleRefreshSubscriptionQuick(id)}
            onEditSubscription={(sub) => openCategoryDialog({ editingSubscription: sub })}
            onDeleteSubscription={sub => confirm('退订日历', `将删除「${sub.name}」及已同步的日程。`, () => handleDeleteSubscriptionQuick(sub))}
            onToggleCoursesLayer={setShowCoursesLayer}
            onToggleTasksLayer={setShowTasksLayer}
            onQuickAddTask={handleQuickAddTask}
            onToggleTask={toggleTask}
            onDeleteTask={async id => confirm('删除待办', '将永久删除这条待办任务。', () => deleteTask(id))}
            onEditTask={openEditTask}
            onEditEvent={openEditEvent}
            onEditCourse={openEditCourse}
            onCreateEventForDate={(dateStr) => openCreateItem(CalendarItemKind.Event, dateStr)}
            onOpenAddCategory={() => openCategoryDialog({ initialTab: 'local' })}
            onOpenManageSchedules={() => setScheduleListOpen(true)}
          />
        </div>
      </div>

      {/* 弹窗集合 */}
      <SwpuImportDialog open={importDialogOpen} onOpenChange={setImportDialogOpen} />

      <EventTaskEditorDialog
        canManageCalendar={canManageCalendar}
        open={itemDialogOpen && (!itemDraft?.editingEvent || canManageEvent(itemDraft.editingEvent))}
        onOpenChange={setItemDialogOpen}
        draft={itemDraft}
        categories={categories}
        studioMembers={studioMembers}
        currentUser={
          auth.profile?.subject
            ? {
                userId: auth.profile.subject,
                displayName: auth.profile.name || auth.profile.username || '我',
                avatar: auth.profile.avatar || '',
              }
            : null
        }
        activeScheduleDetail={activeDetail}
        localEvents={localEvents}
        studioEvents={studioEvents}
        onSaveEvent={upsertEvent}
        onDeleteEvent={deleteEvent}
        onSaveTask={upsertTask}
        onDeleteTask={deleteTask}
        onSwitchToAddCourse={() => openNewCourse()}
      />

      <CategoryEditorDialog
        open={categoryDialogOpen}
        onOpenChange={setCategoryDialogOpen}
        draft={categoryDraft}
        onSaveCategory={async (input) => {
          const saved = await saveCategory(input);
          notifyToast({
            tone: 'success',
            title: input.id ? `已更新日历「${saved.name}」` : `已添加日历「${saved.name}」`,
          });
        }}
        onDeleteCategory={async (categoryId) => {
          const target = categories.find((c) => c.id === categoryId);
          await deleteCategory(categoryId);
          notifyToast({
            tone: 'info',
            title: `已删除日历「${target?.name ?? ''}」`,
            description: '原日程已安全迁回「个人日程」。',
          });
        }}
        onSaveSubscription={async (input) => {
          const res = await saveSubscription(input);
          notifyToast({
            tone: 'success',
            title: input.id
              ? `已更新订阅「${res.subscription.name}」`
              : `已订阅「${res.subscription.name}」（同步 ${res.itemCount} 条）`,
          });
        }}
        onRefreshSubscription={async (subscriptionId) => {
          await handleRefreshSubscriptionQuick(subscriptionId);
        }}
        onDeleteSubscription={async (subscriptionId) => {
          const target = subscriptions.find((s) => s.id === subscriptionId);
          await deleteSubscription(subscriptionId);
          notifyToast({ tone: 'info', title: `已退订「${target?.name ?? ''}」` });
        }}
        onImportIcsFile={async (input) => {
          const res = await importIcsFile(input);
          if (!res.canceled && res.category) {
            notifyToast({
              tone: 'success',
              title: `已导入日历「${res.category.name}」（共 ${res.importedCount ?? 0} 条）`,
            });
          }
          return res;
        }}
      />

      <OrbitModalDialog
        open={Boolean(importSuccessNotice?.open)}
        onOpenChange={(open) => {
          if (!open) dismissImportSuccessNotice();
        }}
        size="sm"
        title="导课成功"
      >
        <div className={styles.dialogContainer}>
          <div className={styles.dialogBody}>
            <p className={styles.hintText} style={{ margin: 0, fontSize: 13.5 }}>
              已导入「{importSuccessNotice?.scheduleName}」（共{' '}
              <strong>{importSuccessNotice?.courseCount ?? 0}</strong> 门课程，
              <strong>{importSuccessNotice?.meetingCount ?? 0}</strong> 条排课）。
              <br />
              当前默认开学第一周第一天为{' '}
              <strong>{importSuccessNotice?.startDate.replace(/-/g, '/')}</strong>
              ，可在课表设置里随时调节。
            </p>
          </div>
          <div className={styles.dialogFooter}>
            <div className={styles.dialogFooterRight}>
              <Button variant="default" onClick={dismissImportSuccessNotice}>
                我知道了
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  dismissImportSuccessNotice();
                  setSettingsDialogOpen(true);
                }}
              >
                设置开学日期
              </Button>
            </div>
          </div>
        </div>
      </OrbitModalDialog>

      {activeDetail && (
        <>
          <CourseEditorDialog
            open={courseEditorOpen}
            onOpenChange={setCourseEditorOpen}
            scheduleId={activeDetail.schedule.id}
            totalWeeks={activeDetail.schedule.totalWeeks}
            maxSections={activeDetail.schedule.maxSections}
            editingCourse={editingCourse}
            initialSlot={initialSlot}
            onSave={upsertCourse}
            onDelete={(courseId) => deleteCourses(activeDetail.schedule.id, [courseId])}
          />

          <CourseListDialog
            open={courseListOpen}
            onOpenChange={setCourseListOpen}
            detail={activeDetail}
            onSelectCourse={openEditCourse}
            onAddCourse={() => openNewCourse()}
            onDeleteCourses={(ids) => deleteCourses(activeDetail.schedule.id, ids)}
            onClearAll={() => clearCourses(activeDetail.schedule.id)}
          />

          <TimetableEditorDialog
            open={timetableDialogOpen}
            onOpenChange={setTimetableDialogOpen}
            timetable={activeDetail.timetable}
            onSave={async (input) => {
              await saveTimetable(input);
            }}
          />

          <ScheduleSettingsDialog
            open={settingsDialogOpen}
            onOpenChange={setSettingsDialogOpen}
            detail={activeDetail}
            timetables={timetables}
            onSave={updateSchedule}
            onOpenTimetable={() => setTimetableDialogOpen(true)}
          />

          <ShareScheduleDialog
            open={shareDialogOpen}
            onOpenChange={setShareDialogOpen}
            detail={activeDetail}
          />
        </>
      )}

      <ScheduleListDialog
        open={scheduleListOpen}
        onOpenChange={setScheduleListOpen}
        schedules={schedules}
        onSelect={selectSchedule}
        onCreate={async (name) => {
          await createSchedule({ name, setActive: true });
        }}
        onDelete={deleteSchedule}
      />
    </div>
  );
}
