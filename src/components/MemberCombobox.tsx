import { useOrbitOverlay } from '@/components/ui/useOrbitOverlay';
/** 可搜索成员下拉选择器（替代原生 select，支持按真名 / Handle / 届别即时过滤与键盘导航）。 */
import { useEffect, useId, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import styles from './MemberCombobox.module.css';

export interface MemberComboboxOption {
  id: string;
  name: string;
  username?: string;
  enrollYear?: number;
  avatar?: string | null;
  /** 额外搜索词，例如中文姓名的拼音首字母。 */
  searchAlias?: string;
}

interface MemberComboboxProps {
  label: string;
  placeholder?: string;
  value: string;
  options: readonly MemberComboboxOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
  /** 排班的未提交输入由小组持有，以便保留批量文本和切换模式前的草稿。 */
  draft?: { text: string; onEdit: (text: string) => void; onSubmit: (text: string) => void };
}

export function MemberCombobox({
  label,
  placeholder = '搜索成员姓名、Handle 或届别…',
  value,
  options,
  disabled = false,
  onChange,
  draft,
}: MemberComboboxProps): JSX.Element {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const query = draft?.text ?? search;
  const listId = useId();
  useOrbitOverlay(open && !disabled);
  const [activeIndex, setActiveIndex] = useState(0);

  const selected = useMemo(
    () => options.find((opt) => opt.id === value) ?? null,
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const hay = [
        opt.name,
        opt.searchAlias ?? '',
        opt.username ?? '',
        opt.enrollYear ? `${opt.enrollYear}级` : '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (disabled) {
      setOpen(false);
      setSearch('');
    }
  }, [disabled]);

  useEffect(() => {
    if (!open || disabled) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch('');
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open, disabled]);

  const handleSelect = (opt: MemberComboboxOption) => {
    if (disabled) return;
    onChange(opt.id);
    setOpen(false);
    setSearch('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && draft && query.trim() && (/[、,，]/.test(query) || !filtered.length)) {
      e.preventDefault();
      draft.onSubmit(query);
      setOpen(false);
      return;
    }
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      setOpen(true);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((idx) => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((idx) =>
        filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (e.key === 'Enter' && open && filtered[activeIndex]) {
      e.preventDefault();
      handleSelect(filtered[activeIndex]!);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setSearch('');
    }
  };

  const renderMemberOptions = () => {
    if (filtered.length === 0) {
      return <div className={styles.empty}>{draft && query.trim() ? '按回车添加输入的姓名' : '未找到匹配的队友'}</div>;
    }
    return filtered.map((opt, idx) => {
      const isSelected = opt.id === value;
      const isHighlighted = idx === activeIndex;
      return (
        <button
          key={opt.id}
          type="button"
          role="option"
          aria-selected={isSelected}
          className={`${styles.option} ${isHighlighted ? styles.optionActive : ''} ${
                    isSelected ? styles.optionSelected : ''
            }`}
          onMouseEnter={() => setActiveIndex(idx)}
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={() => handleSelect(opt)}
          id={listId + '-' + idx}
          tabIndex={-1}
        >
          <span className={styles.miniAvatar} aria-hidden="true">
            {opt.avatar ? (
              <img src={opt.avatar} alt="" className={styles.miniAvatarImg} />
            ) : (
              Array.from(opt.name)[0]?.toLocaleUpperCase() || '?'
            )}
          </span>
          <span className={styles.optionMain}>
            <span className={styles.optionName}>{opt.name}</span>
            {opt.username && <span className={styles.optionHandle}>@{opt.username}</span>}
          </span>
          {opt.enrollYear ? (
            <span className={styles.gradeTag}>{opt.enrollYear}级</span>
          ) : null}
          {isSelected && <Check size={13} className={styles.checkIcon} />}
        </button>
      );
    });
  };
  const renderClearSelection = () => {
    if (value && !disabled) {
      return <button
        type="button"
        className={styles.clearBtn}
        aria-label="清除已选成员"
        onClick={(e) => {
          e.stopPropagation();
          onChange('');
          setSearch('');
          setOpen(true);
          inputRef.current?.focus();
        }}
      >
        <X size={13} />
      </button>;
    }
    return <ChevronDown size={14} className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`} />;
  };
  const resolveMemberCombobox = () => {
    if (!open && selected) {
      return <div className={styles.selectedDisplay}>
        <span className={styles.miniAvatar} aria-hidden="true">
          {selected.avatar ? (
            <img src={selected.avatar} alt="" className={styles.miniAvatarImg} />
          ) : (
            Array.from(selected.name)[0]?.toLocaleUpperCase() || '?'
          )}
        </span>
        <span className={styles.selectedName}>{selected.name}</span>
        {selected.enrollYear ? (
          <span className={styles.gradeTag}>{selected.enrollYear}级</span>
        ) : null}
        {selected.username ? (
          <span className={styles.handleText}>@{selected.username}</span>
        ) : null}
      </div>;
    }
    // 从已选姓名切回搜索时，点击回调里还没有 input；只在主动展开挂载时补焦点。
    return <input
      ref={inputRef}
      autoFocus={open && !disabled}
      type="text"
      role="combobox"
      aria-label={label}
      aria-expanded={open}
      aria-autocomplete="list"
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && filtered[activeIndex] ? listId + '-' + activeIndex : undefined}
      className={styles.input}
      value={query}
      disabled={disabled}
      placeholder={selected ? `已选：${selected.name}（输入重新搜索）` : placeholder}
      onFocus={() => {
        if (!disabled) setOpen(true);
      }}
      onChange={(e) => {
        if (disabled) return;
        if (draft) draft.onEdit(e.target.value);
        else setSearch(e.target.value);
        if (!open) setOpen(true);
      }}
      onKeyDown={handleKeyDown}
    />;
  };
  return (
    <div ref={wrapRef} className={styles.field} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <span className={styles.label}>{label}</span>
      <div
        className={`${styles.control} ${open && !disabled ? styles.controlOpen : ''}`}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (disabled) return;
          setOpen(true);
          inputRef.current?.focus();
        }}
      >
        <Search size={13} className={styles.searchIcon} aria-hidden="true" />
        {resolveMemberCombobox()}
        {renderClearSelection()}
      </div>

      {open && !disabled && (
        <div id={listId} className={styles.dropdown} role="listbox" aria-label={label}>
          {renderMemberOptions()}
        </div>
      )}
    </div>
  );
}
