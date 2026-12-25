import type { CalendarCategory, CalendarEvent, CalendarSubscription, CalendarSubscriptionItem, CalendarTask } from '@shared/calendar';
import type { ScheduleCourseWithMeetings, ScheduleDetail } from '@shared/schedule';

export type RightRailTab = 'agenda' | 'tasks' | 'layers';

export interface ScheduleRightRailProps {
  /** 当前选中日期（YYYY-MM-DD） */
  selectedDate: string;
  /** 今日日期（YYYY-MM-DD） */
  todayStr: string;
  /** 当前焦点日期对应的教学周（若处于学期范围内） */
  focusTeachWeek: number | null;
  /** 当前激活课表详情 */
  activeDetail: ScheduleDetail | null;
  /** 自定义日历分类列表 */
  categories: CalendarCategory[];
  /** 全部本地日程 */
  events: CalendarEvent[];
  /** 全部本地待办任务 */
  tasks: CalendarTask[];
  /** 订阅日历列表（含默认中国法定节假日与调休） */
  subscriptions: CalendarSubscription[];
  /** 订阅日历缓存事件列表 */
  subscriptionItems: CalendarSubscriptionItem[];
  /** 正在网络刷新的订阅 ID */
  syncingSubscriptionIds: string[];
  /** 工作室共享日程是否正在网络同步 */
  studioSyncing?: boolean;
  /** 当日是否法定放假/调休集合（用于课表展开跳过） */
  holidayOffDateSet: ReadonlySet<string>;
  /** 搜索关键词（同时过滤主画布） */
  searchQuery: string;
  /** 图层显隐开关 */
  showCoursesLayer: boolean;
  showTasksLayer: boolean;
  /** 回调 */
  onSelectDate: (dateStr: string) => void;
  onSearchChange: (q: string) => void;
  onToggleCategory: (categoryId: string, visible: boolean) => void;
  onEditCategory: (category: CalendarCategory) => void;
  onDeleteCategory: (category: CalendarCategory) => void;
  onCreateEventInCategory: (categoryId: string) => void;
  onRefreshStudioEvents?: () => void;
  onToggleSubscription: (subscriptionId: string, visible: boolean) => void;
  onRefreshSubscription: (subscriptionId: string) => void;
  onEditSubscription: (subscription: CalendarSubscription) => void;
  onDeleteSubscription: (subscription: CalendarSubscription) => void;
  onToggleCoursesLayer: (visible: boolean) => void;
  onToggleTasksLayer: (visible: boolean) => void;
  onQuickAddTask: (title: string, dueDate: string | null) => Promise<void>;
  onToggleTask: (taskId: string, completed: boolean) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
  onEditTask: (task: CalendarTask) => void;
  onEditEvent: (ev: CalendarEvent) => void;
  onEditCourse: (course: ScheduleCourseWithMeetings) => void;
  onCreateEventForDate: (dateStr: string) => void;
  onOpenAddCategory: () => void;
  onOpenManageSchedules: () => void;
}

export type AgendaEntry =
  | {
      kind: 'course';
      key: string;
      sortTime: string;
      title: string;
      timeRange: string;
      meta: string;
      color: string;
      course: ScheduleCourseWithMeetings;
    }
  | {
      kind: 'event';
      key: string;
      sortTime: string;
      title: string;
      timeRange: string;
      meta: string;
      color: string;
      allDay: boolean;
      event: CalendarEvent;
    }
  | {
      kind: 'subscription';
      key: string;
      sortTime: string;
      title: string;
      timeRange: string;
      meta: string;
      color: string;
      allDay: boolean;
      subscription: CalendarSubscription;
    };
