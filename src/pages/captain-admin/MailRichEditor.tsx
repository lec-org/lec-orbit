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

interface SlashPopupState {
  open: boolean;
  triggerFrom: number;
  query: string;
  x: number;
  y: number;
  activeIndex: number;
}

interface LinkPopoverState {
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

const CLOSED_LINK_POPOVER: LinkPopoverState = {
  open: false,
  isEditingExisting: false,
  from: 0,
  to: 0,
  text: '',
  href: '',
  x: 0,
  y: 0,
};

const CLOSED_SLASH: SlashPopupState = {
  open: false,
  triggerFrom: 0,
  query: '',
  x: 0,
  y: 0,
  activeIndex: 0,
};

function insertSlashVariable(editor: Editor | null, from: number, key: string): void {
  if (!editor || editor.isDestroyed) return;
  const to = editor.state.selection.from;
  if (from < 0 || from > to) return;
  editor.chain().focus().deleteRange({ from, to })
    .insertContent({ type: 'mailVariable', attrs: { varKey: key } }).run();
}

/** 扫描当前光标前文本，识别是否正处于 `{xxx` 或 `/xxx` 变量触发态。 */
function detectVariableTrigger(editor: Editor): { from: number; query: string } | null {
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

function VariableSlashPopover({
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
          placeholder: '输入邮件主题，键入 { 或 / 插入变量',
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

interface MailBodyRichEditorProps {
  templateIdentity: string;
  value: string;
  legacyInfoRows?: MailTemplateInfoRowDef[];
  variables: MailTemplateVariableDef[];
  onChange: (nextBodyHtml: string) => void;
  onFocusEditor: () => void;
  onClickVariable: (varKey: string) => void;
  onRequestCreateVariable?: () => void;
  /** 供外层画板把排版工具栏置顶到信纸外部（避免打断头封与正文的视觉连续性）。 */
  onEditorReady?: (editor: Editor | null) => void;
  onEditorStateTick?: () => void;
}

export const MailBodyRichEditor = forwardRef<MailEditorHandle, MailBodyRichEditorProps>(
  function MailBodyRichEditor(
    {
      templateIdentity,
      value,
      legacyInfoRows,
      variables,
      onChange,
      onFocusEditor,
      onClickVariable,
      onRequestCreateVariable,
      onEditorReady,
      onEditorStateTick,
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

    const [linkPopover, setLinkPopover] = useState<LinkPopoverState>(CLOSED_LINK_POPOVER);
    useOrbitOverlay(linkPopover.open);
    const linkPopoverRef = useRef<HTMLDivElement | null>(null);

    // 点击外部或按 Escape 自动关闭链接悬浮气泡
    useEffect(() => {
      if (!linkPopover.open) return;
      const handlePointerDown = (event: PointerEvent) => {
        if (
          linkPopoverRef.current &&
          !linkPopoverRef.current.contains(event.target as globalThis.Node)
        ) {
          setLinkPopover(CLOSED_LINK_POPOVER);
        }
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setLinkPopover(CLOSED_LINK_POPOVER);
        }
      };
      document.addEventListener('pointerdown', handlePointerDown, true);
      document.addEventListener('keydown', handleKeyDown, true);
      return () => {
        document.removeEventListener('pointerdown', handlePointerDown, true);
        document.removeEventListener('keydown', handleKeyDown, true);
      };
    }, [linkPopover.open]);

    const bodyListenersRef = useRef<Set<() => void>>(new Set());
    const bodyVersionRef = useRef(0);
    const bodyBlurTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (bodyBlurTimerRef.current !== null) {
          window.clearTimeout(bodyBlurTimerRef.current);
          bodyBlurTimerRef.current = null;
        }
      };
    }, []);

    const { varExt, infoRowExt, buttonExt } = useMemo(() => {
      const bridge = {
        variablesRef,
        onClickVariableRef: onClickVarRef,
        subscribe: (listener: () => void) => {
          bodyListenersRef.current.add(listener);
          return () => {
            bodyListenersRef.current.delete(listener);
          };
        },
        getVersion: () => bodyVersionRef.current,
      };
      return {
        varExt: createMailVariableExtension(bridge),
        infoRowExt: createMailInfoRowExtension(bridge),
        buttonExt: createMailButtonExtension(bridge),
      };
    }, []);

    const editor = useEditor({
      extensions: [
        StarterKit.configure({
          heading: { levels: [2, 3] },
          codeBlock: false,
          code: false,
          link: false,
          underline: false,
        }),
        Underline,
        TextAlign.configure({
          types: ['heading', 'paragraph'],
          alignments: ['left', 'center', 'right'],
        }),
        Link.configure({
          openOnClick: false,
          autolink: false,
          isAllowedUri: (url) => isValidMailLink(url),
          HTMLAttributes: {
            rel: 'noopener noreferrer',
          },
        }),
        Placeholder.configure({
          placeholder: '输入邮件正文，按 Enter 分段，键入 { 或 / 插入变量',
        }),
        varExt,
        infoRowExt,
        buttonExt,
      ],
      content: bodyTemplateToEditorHtml(value, legacyInfoRows),
      editorProps: {
        attributes: {
          class: styles.ttBodyProse,
        },
        handleClick: (view, pos, event) => {
          // 点击正文里的已有超链接时，原地在其正下方浮出编辑气泡（像飞书文档 / Notion）
          const target = event.target as HTMLElement | null;
          const anchor = target?.closest('a');
          if (!anchor || !containerRef.current) return false;

          const state = view.state;
          const linkMarkType = state.schema.marks.link;
          if (!linkMarkType) return false;

          const $pos = state.doc.resolve(pos);
          const parentStart = $pos.start();
          let rangeFrom = pos;
          let rangeTo = pos;
          let foundHref = anchor.getAttribute('href') ?? '';

          $pos.parent.forEach((child, offset) => {
            const childFrom = parentStart + offset;
            const childTo = childFrom + child.nodeSize;
            const linkMark = child.marks.find((m) => m.type === linkMarkType);
            if (linkMark && pos >= childFrom && pos <= childTo) {
              rangeFrom = childFrom;
              rangeTo = childTo;
              foundHref = String(linkMark.attrs.href ?? foundHref);
            }
          });

          const selectedText = state.doc.textBetween(rangeFrom, rangeTo, ' ');
          const anchorRect = anchor.getBoundingClientRect();
          const containerRect = containerRef.current.getBoundingClientRect();

          setSlash(CLOSED_SLASH);
          setLinkPopover({
            open: true,
            isEditingExisting: true,
            from: rangeFrom,
            to: rangeTo,
            text: selectedText,
            href: foundHref,
            x: Math.max(8, Math.min(anchorRect.left - containerRect.left, containerRect.width - 320)),
            y: anchorRect.bottom - containerRect.top + 8,
          });
          return true;
        },
        handleKeyDown: (view, event) => {
          const curSlash = slashRef.current;
          if (!curSlash.open) return false;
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
          if ((event.key === 'Enter' || event.key === 'Tab') && list.length > 0) {
            event.preventDefault();
            const picked = list[curSlash.activeIndex % list.length];
            if (picked) {
                insertSlashVariable(editor, curSlash.triggerFrom, picked.key);
              setSlash(CLOSED_SLASH);
            }
            return true;
          }
          return false;
        },
      },
      onFocus: () => {
        onFocusEditor();
      },
      onSelectionUpdate: () => {
        onEditorStateTick?.();
      },
      onTransaction: () => {
        onEditorStateTick?.();
      },
      onBlur: () => {
        if (bodyBlurTimerRef.current !== null) window.clearTimeout(bodyBlurTimerRef.current);
        bodyBlurTimerRef.current = window.setTimeout(() => {
          bodyBlurTimerRef.current = null;
          setSlash(CLOSED_SLASH);
        }, 140);
      },
      onUpdate: ({ editor: ed }) => {
        onChange(ed.getHTML());
        const trigger = detectVariableTrigger(ed);
        if (trigger && containerRef.current) {
          const coords = ed.view.coordsAtPos(ed.state.selection.from);
          const rect = containerRef.current.getBoundingClientRect();
          setSlash((prev) => ({
            open: true,
            triggerFrom: trigger.from,
            query: trigger.query,
            x: Math.max(0, Math.min(coords.left - rect.left, rect.width - 260)),
            y: coords.bottom - rect.top + 6,
            activeIndex: prev.query === trigger.query ? prev.activeIndex : 0,
          }));
        } else {
          setSlash(CLOSED_SLASH);
        }
      },
    });

    useEffect(() => {
      onEditorReady?.(editor ?? null);
      return () => onEditorReady?.(null);
    }, [editor, onEditorReady]);

    useEffect(() => {
      if (!editor || editor.isDestroyed) return;
      editor.commands.setContent(bodyTemplateToEditorHtml(value, legacyInfoRows), {
        emitUpdate: false,
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [templateIdentity, editor]);

    // 变量中文名或示例值变化时递增版本号，驱动正文芯片视图实时刷新
    const varsFingerprint = variables.map((v) => `${v.key}:${v.label}:${v.sample}`).join('|');
    useEffect(() => {
      bodyVersionRef.current += 1;
      for (const listener of bodyListenersRef.current) {
        listener();
      }
      if (editor && !editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta('refreshVarLabels', true));
      }
    }, [varsFingerprint, editor]);

    const handleOpenSlashButton = () => {
      if (!editor || !containerRef.current) return;
      editor.commands.focus();
      const coords = editor.view.coordsAtPos(editor.state.selection.from);
      const rect = containerRef.current.getBoundingClientRect();
      setSlash({
        open: true,
        triggerFrom: editor.state.selection.from,
        query: '',
        x: Math.max(0, Math.min(coords.left - rect.left, rect.width - 260)),
        y: Math.max(8, coords.bottom - rect.top + 6),
        activeIndex: 0,
      });
    };

    const handleToggleLinkBar = () => {
      if (!editor || !containerRef.current) return;
      if (linkPopover.open) {
        setLinkPopover(CLOSED_LINK_POPOVER);
        return;
      }

      editor.commands.focus();
      const isExisting = editor.isActive('link');
      if (isExisting) {
        editor.chain().extendMarkRange('link').run();
      }
      const { from, to } = editor.state.selection;
      const selectedText = editor.state.doc.textBetween(from, to, ' ');
      const existingHref = String(editor.getAttributes('link').href ?? '');
      const coords = editor.view.coordsAtPos(from);
      const rect = containerRef.current.getBoundingClientRect();

      setSlash(CLOSED_SLASH);
      setLinkPopover({
        open: true,
        isEditingExisting: isExisting,
        from,
        to,
        text: selectedText,
        href: existingHref,
        x: Math.max(8, Math.min(coords.left - rect.left, rect.width - 320)),
        y: Math.max(8, coords.bottom - rect.top + 8),
      });
    };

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
      openSlashMenu: handleOpenSlashButton,
      toggleLinkBar: handleToggleLinkBar,
    }));

    const handlePickSlashVar = (varKey: string) => {
      insertSlashVariable(editor, slash.triggerFrom, varKey);
      setSlash(CLOSED_SLASH);
    };

    const handleApplyLink = (nextText: string, nextHref: string) => {
      if (!editor || editor.isDestroyed) return;
      const href = nextHref.trim();
      if (href && !isValidMailLink(href)) {
        notifyToast({ tone: 'error', title: '请填写完整的 HTTP(S) 链接或含变量的模板链接' });
        return;
      }
      const label = nextText.trim() || href;
      const { from, to } = linkPopover;

      if (!href) {
        editor
          .chain()
          .focus()
          .setTextSelection({ from, to })
          .unsetLink()
          .run();
      } else {
        editor
          .chain()
          .focus()
          .setTextSelection({ from, to })
          .insertContent({
            type: 'text',
            text: label,
            marks: [{ type: 'link', attrs: { href } }],
          })
          .run();
      }
      setLinkPopover(CLOSED_LINK_POPOVER);
    };

    const handleUnlink = () => {
      if (!editor || editor.isDestroyed) return;
      const { from, to } = linkPopover;
      editor.chain().focus().setTextSelection({ from, to }).unsetLink().run();
      setLinkPopover(CLOSED_LINK_POPOVER);
    };

    const urlVars = variables.filter((v) => v.kind === MailVariableKind.Url);

    return (
      <div ref={containerRef} className={styles.ttBodyWrap}>
        <EditorContent editor={editor} />

        {/* 光标/链接正下方的悬浮链接编辑气泡（绝不再把填写条硬塞在头封下方） */}
        {linkPopover.open && (
          <div
            ref={linkPopoverRef}
            className={styles.ttLinkPopover}
            style={{ top: linkPopover.y, left: linkPopover.x }}
          >
            <div className={styles.ttSlashHeader}>
              <span>{linkPopover.isEditingExisting ? '编辑超链接' : '插入超链接'}</span>
              <FormatButton
                type="button"
                className={styles.ttPopoverCloseBtn}
                onClick={() => setLinkPopover(CLOSED_LINK_POPOVER)}
                label="关闭"
              >
                <X size={12} />
              </FormatButton>
            </div>
            <div className={styles.ttLinkPopoverBody}>
              <label className={styles.ttLinkField}>
                <span>显示文字</span>
                <Input
                  type="text"
                  className={styles.ttLinkPopoverInput}
                  placeholder="例如：录用确认链接"
                  value={linkPopover.text}
                  onChange={(e) => setLinkPopover((p) => ({ ...p, text: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleApplyLink(linkPopover.text, linkPopover.href);
                    }
                  }}
                />
              </label>
              <label className={styles.ttLinkField}>
                <span>链接地址（支持固定 URL 或绑定变量）</span>
                <Input
                  type="text"
                  className={styles.ttLinkPopoverInput}
                  placeholder="https://... 或 {{confirmUrl}}"
                  value={linkPopover.href}
                  onChange={(e) => setLinkPopover((p) => ({ ...p, href: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleApplyLink(linkPopover.text, linkPopover.href);
                    }
                  }}
                />
              </label>

              {urlVars.length > 0 && (
                <div className={styles.ttLinkVarRow}>
                  {urlVars.map((uv) => (
                    <Button
                      key={uv.key}
                      type="button"
                      className={`${styles.ttLinkVarChip} ${
                        linkPopover.href === `{{${uv.key}}}` ? styles.ttLinkVarChipActive : ''
                      }`}
                      onClick={() =>
                        setLinkPopover((p) => ({
                          ...p,
                          text: p.text.trim() ? p.text : uv.label,
                          href: `{{${uv.key}}}`,
                        }))
                      }
                    >
                      <span className={styles.ttVarDot} />
                      <span>绑定「{uv.label}」</span>
                    </Button>
                  ))}
                </div>
              )}

              <div className={styles.ttLinkPopoverFooter}>
                {linkPopover.isEditingExisting && (
                  <Button
                    type="button"
                    className={styles.ttUnlinkBtn}
                    onClick={handleUnlink}
                  >
                    <Unlink size={12} />
                    <span>移除链接</span>
                  </Button>
                )}
                <Button
                  type="button"
                  className={styles.ttLinkConfirmBtn}
                  onClick={() => handleApplyLink(linkPopover.text, linkPopover.href)}
                >
                  应用
                </Button>
              </div>
            </div>
          </div>
        )}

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

/**
 * 独立顶置富文本排版工具栏（固定在信纸画板外最顶部，不割裂头封与正文）。
 */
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
          label="在光标处插入信息行。可拖动排序，内容为空时自动隐藏。"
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
          label="在光标处插入链接按钮"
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
function FormatButton({ label, ...props }: Omit<IconButtonProps, 'aria-label'> & { label: string }) {
  return <Tooltip><TooltipTrigger render={<IconButton {...props} aria-label={label} size="sm" />} /><TooltipContent>{label}</TooltipContent></Tooltip>;
}
