import { MailVariableKind } from '../../shared/business-enums';
import { useOrbitOverlay } from '@/components/ui';
import { Button, IconButton, type IconButtonProps } from '@lec-space/ui/plain-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@lec-space/ui/tooltip';
import { Input } from '@lec-space/ui/input';
/**
 * 基于 TipTap (ProseMirror) 的连续所见即所得邮件正文与单行主题编辑器：
 * - 正文支持连续自然分段、加粗/斜体/下划线/删除线、左/中/右对齐、无序/有序列表、引用、分割线、超链接（可绑定链接变量）；
 * - 主题与正文全程使用原子变量芯片节点（不露 {{key}} 源码），输入 `{` 或 `/` 在光标正下方弹出变量快选菜单；
 * - 对外暴露 `insertVariable(key)` 句柄，供右侧变量面板一键精准插入到当前光标处。
 */
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type JSX,
} from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TextAlign from '@tiptap/extension-text-align';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  MousePointerClick,
  Plus,
  Quote,
  Rows3,
  Strikethrough,
  Underline as UnderlineIcon,
  Unlink,
  Variable,
  X,
} from 'lucide-react';
import {
  bodyTemplateToEditorHtml,
  editorHtmlToSubjectTemplate,
  isValidMailLink,
  subjectTemplateToEditorHtml,
  type MailTemplateInfoRowDef,
  type MailTemplateVariableDef,
} from '@shared/mailTemplates';
import {
  createMailButtonExtension,
  createMailInfoRowExtension,
} from './mailBlockExtensions';
import { createMailVariableExtension } from './mailVariableExtension';
import { notifyToast } from '@/services/orbitToast';
import styles from './CaptainAdmin.module.css';


export interface MailEditorHandle {
  insertVariable: (varKey: string) => void;
  focus: () => void;
  openSlashMenu: () => void;
  toggleLinkBar: () => void;
}

export interface SlashPopupState {
  open: boolean;
  triggerFrom: number;
  query: string;
  x: number;
  y: number;
  activeIndex: number;
}

export interface LinkPopoverState {
  open: boolean;
  /** 是否正在编辑已有链接（决定是否显示“移除链接”按钮）。 */
  isEditingExisting: boolean;
  from: number;
  to: number;
  text: string;
  href: string;
  x: number;
  y: number;
}

export const CLOSED_LINK_POPOVER: LinkPopoverState = {
  open: false,
  isEditingExisting: false,
  from: 0,
  to: 0,
  text: '',
  href: '',
  x: 0,
  y: 0,
};

export const CLOSED_SLASH: SlashPopupState = {
  open: false,
  triggerFrom: 0,
  query: '',
  x: 0,
  y: 0,
  activeIndex: 0,
};

export function insertSlashVariable(editor: Editor | null, from: number, key: string): void {
  if (!editor || editor.isDestroyed) return;
  const to = editor.state.selection.from;
  if (from < 0 || from > to) return;
  editor.chain().focus().deleteRange({ from, to })
    .insertContent({ type: 'mailVariable', attrs: { varKey: key } }).run();
}

/** 扫描当前光标前文本，识别是否正处于 `{xxx` 或 `/xxx` 变量触发态。 */
export function detectVariableTrigger(editor: Editor): { from: number; query: string } | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const match = textBefore.match(/(?:^|[\s，。；：、！？(（])([{/@])([a-zA-Z0-9_\u4e00-\u9fa5]{0,20})$/);
  if (!match) return null;
  const triggerLen = match[1].length + match[2].length;
  return {
    from: selection.from - triggerLen,
    query: match[2],
  };
}

export function VariableSlashPopover({
  popup,
  variables,
  onPick,
  onClose,
  onCreateNew,
}: {
  popup: SlashPopupState;
  variables: MailTemplateVariableDef[];
  onPick: (varKey: string) => void;
  onClose: () => void;
  onCreateNew?: () => void;
}) {
  useOrbitOverlay(popup.open);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!popup.open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as globalThis.Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [popup.open, onClose]);

  if (!popup.open) return null;

  const q = popup.query.trim().toLowerCase();
  const filtered = variables.filter(
    (v) =>
      !q ||
      v.label.toLowerCase().includes(q) ||
      v.key.toLowerCase().includes(q) ||
      v.sample.toLowerCase().includes(q),
  );

  const resolveVariableSlashPopover = () => {
    if (filtered.length === 0) {
      return <div className={styles.ttSlashEmpty}>未匹配到变量</div>;
    }
    return filtered.map((v, idx) => (
      <Button
        key={v.key}
        type="button"
        className={`${styles.ttSlashItem} ${
                idx === popup.activeIndex % Math.max(1, filtered.length)
            ? styles.ttSlashItemActive
            : ''
          }`}
        onClick={() => onPick(v.key)}
      >
        <span className={styles.ttSlashItemMain}>
          <span className={styles.ttVarDot} />
          <span>{v.label}</span>
          {v.required && <span className={styles.requiredMark}>*</span>}
        </span>
        <span className={styles.ttSlashItemSample}>{v.sample || v.key}</span>
      </Button>
    ));
  };
  return (
    <div
      ref={menuRef}
      className={styles.ttSlashMenu}
      style={{ top: popup.y, left: popup.x }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className={styles.ttSlashHeader}>
        <span>插入变量{popup.query ? ` · “${popup.query}”` : ''}</span>
        <span className={styles.ttSlashKbd}>↑↓ 选 · Enter 插入</span>
      </div>
      <div className={styles.ttSlashList}>
        {resolveVariableSlashPopover()}
      </div>
      {onCreateNew && (
        <Button type="button" className={styles.ttSlashCreateBtn} onClick={onCreateNew}>
          <Plus size={12} />
          <span>新建模板变量</span>
        </Button>
      )}
    </div>
  );
}

// ── 1. 单行原子芯片主题编辑器 ──

