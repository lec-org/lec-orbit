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

export function MailFormattingToolbar({
  editor,
  variables,
  onToggleLinkBar,
  onOpenSlashMenu,
}: {
  editor: Editor | null;
  variables: MailTemplateVariableDef[];
  onToggleLinkBar: () => void;
  onOpenSlashMenu: () => void;
}): JSX.Element {
  return (
    <div className={styles.ttDockToolbar} role="toolbar" aria-label="邮件正文排版工具栏">
      <div className={styles.ttToolGroup}>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('bold') ?? false} aria-pressed={editor?.isActive('bold') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          label="加粗 (Cmd+B)"
        >
          <Bold size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('italic') ?? false} aria-pressed={editor?.isActive('italic') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          label="斜体 (Cmd+I)"
        >
          <Italic size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('underline') ?? false} aria-pressed={editor?.isActive('underline') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
          label="下划线 (Cmd+U)"
        >
          <UnderlineIcon size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('strike') ?? false} aria-pressed={editor?.isActive('strike') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
          label="删除线"
        >
          <Strikethrough size={14} />
        </FormatButton>
      </div>

      <span className={styles.ttToolDivider} />

      <div className={styles.ttToolGroup}>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive({ textAlign: 'left' }) ?? false} aria-pressed={editor?.isActive({ textAlign: 'left' }) ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().setTextAlign('left').run()}
          label="左对齐"
        >
          <AlignLeft size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive({ textAlign: 'center' }) ?? false} aria-pressed={editor?.isActive({ textAlign: 'center' }) ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().setTextAlign('center').run()}
          label="居中对齐"
        >
          <AlignCenter size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive({ textAlign: 'right' }) ?? false} aria-pressed={editor?.isActive({ textAlign: 'right' }) ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().setTextAlign('right').run()}
          label="右对齐"
        >
          <AlignRight size={14} />
        </FormatButton>
      </div>

      <span className={styles.ttToolDivider} />

      <div className={styles.ttToolGroup}>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('bulletList') ?? false} aria-pressed={editor?.isActive('bulletList') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          label="无序列表"
        >
          <List size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('orderedList') ?? false} aria-pressed={editor?.isActive('orderedList') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          label="有序列表"
        >
          <ListOrdered size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('blockquote') ?? false} aria-pressed={editor?.isActive('blockquote') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          label="引用说明"
        >
          <Quote size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          label="插入分割线"
        >
          <Minus size={14} />
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttToolBtn}
          active={editor?.isActive('link') ?? false} aria-pressed={editor?.isActive('link') ?? false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleLinkBar}
          label="为选中文字添加超链接或绑定链接变量"
        >
          <Link2 size={14} />
        </FormatButton>
      </div>

      <div className={styles.ttInsertActions}>
        <FormatButton
          type="button"
          className={styles.ttInsertBlockBtn}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const defaultVar =
              variables.find((v) => v.key !== 'candidateName' && v.key !== 'recipientName') ??
              variables[0];
            editor
              ?.chain()
              .focus()
              .insertContent({
                type: 'mailInfoRow',
                attrs: {
                  label: defaultVar?.label ?? '关键项',
                  varKey: defaultVar?.key ?? '',
                  staticText: '',
                },
              })
              .run();
          }}
          label="在正文当前位置插入【关键信息】块组件（可拖动排序，空值自动隐藏）"
        >
          <Rows3 size={12} />
          <span>信息行</span>
        </FormatButton>
        <FormatButton
          type="button"
          className={styles.ttInsertBlockBtn}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const firstUrlVar = variables.find((v) => v.kind === MailVariableKind.Url);
            editor
              ?.chain()
              .focus()
              .insertContent({
                type: 'mailButton',
                attrs: {
                  label: firstUrlVar ? firstUrlVar.label : '查看详情',
                  urlVar: firstUrlVar?.key ?? '',
                  href: firstUrlVar ? '' : 'https://sso.lecspace.top',
                  align: 'left',
                },
              })
              .run();
          }}
          label="在正文当前位置插入行动按钮块组件"
        >
          <MousePointerClick size={12} />
          <span>按钮</span>
        </FormatButton>
        <Button
          type="button"
          className={styles.ttInsertVarBtn}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onOpenSlashMenu}
        >
          <Variable size={12} />
          <span>变量</span>
        </Button>
      </div>
    </div>
  );
}

/** 格式工具共享可聚焦的图标按钮；同一名称用于读屏和悬浮提示。 */
export function FormatButton({ label, ...props }: Omit<IconButtonProps, 'aria-label'> & { label: string }) {
  return <Tooltip><TooltipTrigger render={<IconButton {...props} aria-label={label} size="sm" />} /><TooltipContent>{label}</TooltipContent></Tooltip>;
}
