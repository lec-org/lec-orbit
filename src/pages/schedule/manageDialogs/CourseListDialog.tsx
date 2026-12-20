import { Field, FieldLabel } from '@lec-space/ui/field';
import { useScheduleConfirmation } from '../useScheduleConfirmation';
/**
 * 课程表配套管理弹窗集合（完整对标 WakeUp 拆解清单）：
 * 1. CourseListDialog（已添课程汇总、批量编辑删除、清空当前课表、添加课程）
 * 2. TimetableEditorDialog（编辑时间表、固定上课时长 45 分钟联动、24 小时制、增删节次与西柚预设还原）
 * 3. ScheduleSettingsDialog（课表数据、开学日期、每周起始日、当前周联动、节假日、节数/周数、课前提醒）
 * 4. ScheduleListDialog（多课表新建、切换、删除管理）
 * 5. ShareScheduleDialog（导出标准 .ics 日历 + 一键复制 Orbit 分享文本）
 */
import { useEffect, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Checkbox } from '@lec-space/ui/plain-checkbox';
import { DatePicker } from '@lec-space/ui/date-picker';
import { OrbitModalDialog } from '@/components/ui';
import { Input } from '@lec-space/ui/input';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Select } from '@lec-space/ui/plain-select';
import { Stepper } from '@lec-space/ui/stepper';
import { Switch } from '@lec-space/ui/plain-switch';
import { Tag } from '@lec-space/ui/tag';
import { TimeInput } from '@lec-space/ui/time-input';
import { Calendar, Check, Copy, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  SWPU_CHENGDU_DEFAULT_SLOTS,
  addMinutesToTime,
  applyFixedDurationToSlot,
  computeStartDateFromWeek,
  computeWeekFromStartDate,
  getWeekdayName,
  type ScheduleCourseWithMeetings,
  type ScheduleDetail,
  type ScheduleSummary,
  type ScheduleTimetable,
  type TimetableSlot,
} from '@shared/schedule';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import styles from '../Schedule.module.css';

// ── 1. 已添课程管理弹窗 ────────────────────────────────────────────────────


interface CourseListDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: ScheduleDetail;
  onSelectCourse: (course: ScheduleCourseWithMeetings) => void;
  onAddCourse: () => void;
  onDeleteCourses: (courseIds: string[]) => Promise<void>;
  onClearAll: () => Promise<void>;
}

export function CourseListDialog({
  open,
  onOpenChange,
  detail,
  onSelectCourse,
  onAddCourse,
  onDeleteCourses,
  onClearAll,
}: CourseListDialogProps): JSX.Element {
  const { confirm, dialog } = useScheduleConfirmation();
  const [editMode, setEditMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    if (!open) {
      setEditMode(false);
      setSelectedIds([]);
      setDeleting(false);
      setClearing(false);
    }
  }, [open]);

  const handleDeleteSelected = async () => {
    if (deleting || selectedIds.length === 0) return;
    setDeleting(true);
    try {
      await onDeleteCourses(selectedIds);
      setSelectedIds([]);
      setEditMode(false);
      notifyToast({ tone: 'info', title: '已删除所选课程' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '删除课程失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleClearAll = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await onClearAll();
      notifyToast({ tone: 'info', title: '已清空当前课表' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '清空课表失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setClearing(false);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id],
    );
  };

  return (
    <OrbitModalDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={`已添课程 · 共 ${detail.courses.length} 门`}
      description={`当前课表「${detail.schedule.name}」，点击任意课程可查看或修改上课时间段。`}
    >
      <div className={styles.dialogContainer}>
        <div className={styles.dialogBody}>
        <div className={styles.inlineRow} style={{ justifyContent: 'space-between' }}>
          <Tag tone="neutral">
            共 {detail.courses.length} 门课程 · {detail.schedule.meetingCount} 条排课
          </Tag>
          <div className={styles.inlineRow}>
            {editMode && selectedIds.length > 0 && (
              <Button
                size="sm"
                variant="destructive"
                aria-busy={deleting} disabled={deleting}
                icon={<Trash2 size={13} />}
                onClick={() => confirm('删除所选课程', `将永久删除选中的 ${selectedIds.length} 门课程及排课记录。`, handleDeleteSelected)}
              >
                删除所选 ({selectedIds.length})
              </Button>
            )}
            <Button
              variant="default"
              size="sm"
              onClick={() => {
                setEditMode((v) => !v);
                setSelectedIds([]);
              }}
            >
              {editMode ? '完成编辑' : '编辑'}
            </Button>
          </div>
        </div>

        <div className={styles.previewList} style={{ maxHeight: 340 }}>
          {detail.courses.map((course) => {
            const checked = selectedIds.includes(course.id);
            return (
              <div
                key={course.id}
                className={styles.courseDirItem}
                onClick={() => {
                  if (editMode) {
                    toggleSelect(course.id);
                  } else {
                    onOpenChange(false);
                    onSelectCourse(course);
                  }
                }}
              >
                <div className={styles.previewItemLeft}>
                  {editMode && (
                    <span onClick={(e) => e.stopPropagation()}>
                      <Checkbox checked={checked} onCheckedChange={() => toggleSelect(course.id)} />
                    </span>
                  )}
                  <span className={styles.colorDot} style={{ backgroundColor: course.color }} />
                  <div style={{ minWidth: 0 }}>
                    <div className={styles.previewItemTitle}>{course.name}</div>
                    <div className={styles.previewItemSub}>
                      {course.meetings
                        .map(
                          (m) =>
                            `${getWeekdayName(m.dayOfWeek)} ${m.startSection}-${m.endSection}节 ${m.location || ''}`,
                        )
                        .join(' · ')}
                    </div>
                  </div>
                </div>
                {course.credit != null && <Tag tone="neutral">{course.credit} 学分</Tag>}
              </div>
            );
          })}
          {detail.courses.length === 0 && (
            <Callout tone="info">当前课表暂无课程，可点击下方「添加课程」或从西柚教务一键导入。</Callout>
          )}
        </div>

        </div>
        <div className={styles.dialogFooter}>
          <Button variant="destructive" disabled={detail.courses.length === 0 || deleting || clearing}
            onClick={() => confirm('清空当前课表', `「${detail.schedule.name}」的全部课程及排课记录将永久删除。`, handleClearAll)}>清空当前课表</Button>
          <div className={styles.dialogFooterRight}>
            <Button
              variant="primary"
              icon={<Plus size={14} />}
              onClick={() => {
                onOpenChange(false);
                onAddCourse();
              }}
            >
              添加课程
            </Button>
          </div>
        </div>
      </div>
      {dialog}
    </OrbitModalDialog>
  );
}

// ── 2. 编辑时间表弹窗 ──────────────────────────────────────────────────────

