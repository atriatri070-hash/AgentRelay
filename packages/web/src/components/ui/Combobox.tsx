import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, X } from 'lucide-react';

export interface ComboboxOption {
  value: string;
  label?: string;
}

interface ModelComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: Array<string | ComboboxOption>;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  inputClassName?: string;
}

export const ModelCombobox: React.FC<ModelComboboxProps> = ({
  value,
  onChange,
  options,
  placeholder = '输入或选择模型',
  disabled = false,
  ariaLabel,
  className = '',
  inputClassName = '',
}) => {
  const [open, setOpen] = useState(false);
  const [queryMode, setQueryMode] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const normalizedOptions = useMemo<ComboboxOption[]>(() => {
    const seen = new Set<string>();
    const list: ComboboxOption[] = [];
    for (const raw of options) {
      const opt = typeof raw === 'string' ? { value: raw } : raw;
      const trimmed = opt.value.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      list.push({ value: trimmed, label: opt.label });
    }
    return list;
  }, [options]);

  const filteredOptions = useMemo(() => {
    const q = queryMode ? value.trim().toLowerCase() : '';
    if (!q) return normalizedOptions;
    return normalizedOptions.filter(
      (opt) =>
        opt.value.toLowerCase().includes(q) ||
        (opt.label && opt.label.toLowerCase().includes(q)),
    );
  }, [normalizedOptions, value, queryMode]);

  const updatePosition = () => {
    const el = wrapperRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const estimatedHeight = Math.min(Math.max(filteredOptions.length, 1) * 34 + 12, 240);
    const spaceBelow = viewportHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    const width = Math.max(rect.width, 220);
    const finalWidth = Math.min(width, viewportWidth - 16);
    const left = Math.min(Math.max(8, rect.left), viewportWidth - finalWidth - 8);

    setMenuStyle({
      position: 'fixed',
      left,
      width: finalWidth,
      zIndex: 9999,
      ...(openUpward
        ? { bottom: viewportHeight - rect.top + 6 }
        : { top: rect.bottom + 6 }),
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    setHighlightIndex(0);
  }, [open, filteredOptions.length]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
      setQueryMode(false);
    };
    const handleScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };
    const handleResize = () => updatePosition();
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [open, filteredOptions.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      setQueryMode(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (filteredOptions.length > 0) {
        setHighlightIndex((prev) => (prev + 1) % filteredOptions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (open && filteredOptions.length > 0) {
        setHighlightIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
      }
    } else if (e.key === 'Enter' && open && filteredOptions[highlightIndex]) {
      e.preventDefault();
      onChange(filteredOptions[highlightIndex].value);
      setOpen(false);
      setQueryMode(false);
    }
  };

  const hasChoices = normalizedOptions.length > 0;

  return (
    <div ref={wrapperRef} className={`relative flex items-center ${className}`}>
      <input
        ref={inputRef}
        type="text"
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onFocus={() => {
          if (hasChoices) {
            setQueryMode(false);
            setOpen(true);
          }
        }}
        onChange={(e) => {
          onChange(e.target.value);
          if (hasChoices) {
            setQueryMode(true);
            setOpen(true);
          }
        }}
        onKeyDown={handleKeyDown}
        className={`w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] py-1.5 pl-2.5 ${
          value ? 'pr-12' : hasChoices ? 'pr-7' : 'pr-2.5'
        } font-mono text-xs text-[var(--text-primary)] outline-none placeholder:font-sans placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)] disabled:cursor-not-allowed disabled:opacity-50 ${inputClassName}`}
      />

      <div className="absolute right-1.5 flex items-center gap-0.5">
        {value && !disabled && (
          <button
            type="button"
            tabIndex={-1}
            title="清空"
            onClick={() => {
              onChange('');
              setQueryMode(false);
              inputRef.current?.focus();
            }}
            className="rounded p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        )}
        {hasChoices && !disabled && (
          <button
            type="button"
            tabIndex={-1}
            title={open ? '收起可选模型' : '展开可选模型'}
            onClick={() => {
              setQueryMode(false);
              setOpen((prev) => !prev);
            }}
            className="rounded p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${
                open ? 'rotate-180 text-[var(--accent-primary)]' : ''
              }`}
            />
          </button>
        )}
      </div>

      {open &&
        hasChoices &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={menuStyle}
            className="max-h-60 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 shadow-[var(--shadow-panel)]"
          >
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-xs text-[var(--text-muted)]">
                无匹配预设，将使用输入值 <code className="font-mono text-[var(--text-primary)]">{value.trim()}</code>
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = value.trim() === opt.value;
                const isHighlighted = idx === highlightIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onChange(opt.value);
                      setOpen(false);
                      setQueryMode(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left transition ${
                      isSelected
                        ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : isHighlighted
                          ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-xs">{opt.value}</span>
                      {opt.label && opt.label !== opt.value && (
                        <span className="block truncate text-[10px] text-[var(--text-muted)]">
                          {opt.label}
                        </span>
                      )}
                    </span>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                    )}
                  </button>
                );
              })
            )}
          </div>,
          document.body,
        )}
    </div>
  );
};
