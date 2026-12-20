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

import { MailEditorHandle, SlashPopupState, CLOSED_SLASH, insertSlashVariable, detectVariableTrigger, VariableSlashPopover } from './MailRichEditorHelpers';

interface MailSubjectChipEditorProps {
  templateIdentity: string;
  value: string;
  variables: MailTemplateVariableDef[];
  onChange: (nextSubjectTemplate: string) => void;
  onFocusEditor: () => void;
  onClickVariable: (varKey: string) => void;
  onRequestCreateVariable?: () => void;
}

export const MailSubjectChipEditor = forwardRef<MailEditorHandle, MailSubjectChipEditorProps>(
  function MailSubjectChipEditor(
    {
      templateIdentity,
      value,
      variables,
      onChange,
      onFocusEditor,
      onClickVariable,
      onRequestCreateVariable,
    },
    ref,
  ): JSX.Element {
    const variablesRef = useRef(variables);
    variablesRef.current = variables;
    const onClickVarRef = useRef(onClickVariable);
    onClickVarRef.current = onClickVariable;
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [slash, setSlash] = useState<SlashPopupState>(CLOSED_SLASH);
    const slashRef = useRef(slash);
    slashRef.current = slash;

    const listenersRef = useRef<Set<() => void>>(new Set());
    const versionRef = useRef(0);
    const blurTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (blurTimerRef.current !== null) {
          window.clearTimeout(blurTimerRef.current);
          blurTimerRef.current = null;
        }
      };
    }, []);

    const varExt = useMemo(
      () =>
        createMailVariableExtension({
          variablesRef,
          onClickVariableRef: onClickVarRef,
          subscribe: (listener) => {
            listenersRef.current.add(listener);
            return () => {
              listenersRef.current.delete(listener);
            };
          },
          getVersion: () => versionRef.current,
        }),
      [],
    );

    const editor = useEditor({
      extensions: [
        StarterKit.configure({
          heading: false,
          bulletList: false,
          orderedList: false,
          blockquote: false,
          codeBlock: false,
          horizontalRule: false,
          hardBreak: false,
          bold: false,
          italic: false,
          strike: false,
          code: false,
          link: false,
          underline: false,
        }),
        Placeholder.configure({
          placeholder: '输入邮件主题，敲 { 或 / 可插入变量芯片…',
        }),
        varExt,
      ],
      content: subjectTemplateToEditorHtml(value),
      editorProps: {
        attributes: {
          class: styles.ttSubjectProse,
        },
        handleKeyDown: (_view, event) => {
          const curSlash = slashRef.current;
          if (curSlash.open) {
            const q = curSlash.query.trim().toLowerCase();
            const list = variablesRef.current.filter(
              (v) =>
                !q ||
                v.label.toLowerCase().includes(q) ||
                v.key.toLowerCase().includes(q) ||
                v.sample.toLowerCase().includes(q),
            );
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setSlash((p) => ({ ...p, activeIndex: p.activeIndex + 1 }));
              return true;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setSlash((p) => ({
                ...p,
                activeIndex: p.activeIndex <= 0 ? Math.max(0, list.length - 1) : p.activeIndex - 1,
              }));
              return true;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              setSlash(CLOSED_SLASH);
              return true;
            }
            if (event.key === 'Enter' && list.length > 0) {
              event.preventDefault();
              const picked = list[curSlash.activeIndex % list.length];
              if (picked) {
                insertSlashVariable(editor, curSlash.triggerFrom, picked.key);
                setSlash(CLOSED_SLASH);
              }
              return true;
            }
          }
          // 主题栏禁止回车换行
          if (event.key === 'Enter') {
            event.preventDefault();
            return true;
          }
          return false;
        },
      },
      onFocus: () => {
        onFocusEditor();
      },
      onBlur: () => {
        if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = window.setTimeout(() => {
          blurTimerRef.current = null;
          setSlash(CLOSED_SLASH);
        }, 120);
      },
      onUpdate: ({ editor: ed }) => {
        onChange(editorHtmlToSubjectTemplate(ed.getHTML()));
        const trigger = detectVariableTrigger(ed);
        if (trigger && containerRef.current) {
          const coords = ed.view.coordsAtPos(ed.state.selection.from);
          const rect = containerRef.current.getBoundingClientRect();
          setSlash((prev) => ({
            open: true,
            triggerFrom: trigger.from,
            query: trigger.query,
            x: Math.max(0, Math.min(coords.left - rect.left, rect.width - 240)),
            y: coords.bottom - rect.top + 6,
            activeIndex: prev.query === trigger.query ? prev.activeIndex : 0,
          }));
        } else {
          setSlash(CLOSED_SLASH);
        }
      },
    });

    // 仅在切换模板时重载编辑器内容
    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      editor.commands.setContent(subjectTemplateToEditorHtml(value), { emitUpdate: false });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [templateIdentity, editor]);

    // 当变量中文名或示例值被修改时，递增版本号通知所有芯片视图实时刷新
    const varsFingerprint = variables.map((v) => `${v.key}:${v.label}:${v.sample}`).join('|');
    useEffect(() => {
      versionRef.current += 1;
      for (const listener of listenersRef.current) {
        listener();
      }
      if (editor && !editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta('refreshVarLabels', true));
      }
    }, [varsFingerprint, editor]);

    useImperativeHandle(ref, () => ({
      insertVariable: (varKey: string) => {
        if (!editor) return;
        editor
          .chain()
          .focus()
          .insertContent({ type: 'mailVariable', attrs: { varKey } })
          .run();
      },
      focus: () => {
        editor?.commands.focus();
      },
      openSlashMenu: () => {
        editor?.commands.focus();
      },
      toggleLinkBar: () => {},
    }));

    const handlePickSlashVar = (varKey: string) => {
      insertSlashVariable(editor, slash.triggerFrom, varKey);
      setSlash(CLOSED_SLASH);
    };

    return (
      <div ref={containerRef} className={styles.ttSubjectBox}>
        <EditorContent editor={editor} />
        <VariableSlashPopover
          popup={slash}
          variables={variables}
          onPick={handlePickSlashVar}
          onClose={() => setSlash(CLOSED_SLASH)}
          onCreateNew={
            onRequestCreateVariable
              ? () => {
                  setSlash(CLOSED_SLASH);
                  onRequestCreateVariable();
                }
              : undefined
          }
        />
      </div>
    );
  },
);

// ── 2. 连续块级 WYSIWYG 邮件正文编辑器（带基础排版与左/中/右对齐工具栏） ──

