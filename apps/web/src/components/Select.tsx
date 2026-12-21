import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  description?: string;
  dotColor?: string;
}

interface SelectProps<T extends string | number> {
  id?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  /** `compact` matches the 32px toolbar controls on wider screens. */
  size?: 'default' | 'compact';
}

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  openUp: boolean;
}

export function Select<T extends string | number>({
  id,
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
  disabled = false,
  size = 'default',
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const autoId = useId();
  const triggerId = id ?? `select-${autoId}`;
  const listboxId = `listbox-${autoId}`;

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const selected = options[selectedIndex];

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedHeight = Math.min(options.length * 52 + 12, 280);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    const maxViewportWidth = Math.max(180, window.innerWidth - 16);
    const width = Math.min(Math.max(rect.width, 220), maxViewportWidth);
    const clampedLeft = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - width - 8),
    );

    setMenuPos({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: clampedLeft,
      width,
      openUp,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    setActiveIndex(selectedIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedIndex, options.length]);

  useEffect(() => {
    if (!open) return;
    const activeEl = document.getElementById(`${listboxId}-opt-${activeIndex}`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, listboxId]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (listRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleReposition = () => updatePosition();

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleSelect = (opt: SelectOption<T>) => {
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }

    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        break;
      case 'ArrowDown':
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % options.length);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + options.length) % options.length);
        break;
      case 'Home':
        e.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        e.preventDefault();
        setActiveIndex(options.length - 1);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (options[activeIndex]) {
          handleSelect(options[activeIndex]);
        }
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        break;
    }
  };

  const menu =
    typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {open && menuPos && (
              <motion.ul
                ref={listRef}
                id={listboxId}
                role="listbox"
                aria-labelledby={triggerId}
                initial={{ opacity: 0, y: menuPos.openUp ? 4 : -4, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: menuPos.openUp ? 4 : -4, scale: 0.985 }}
                transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
                style={
                  menuPos.openUp
                    ? {
                        position: 'fixed',
                        bottom: window.innerHeight - menuPos.top,
                        left: menuPos.left,
                        width: menuPos.width,
                        transformOrigin: 'bottom center',
                      }
                    : {
                        position: 'fixed',
                        top: menuPos.top,
                        left: menuPos.left,
                        width: menuPos.width,
                        transformOrigin: 'top center',
                      }
                }
                className="z-[80] max-h-[280px] overflow-y-auto bg-white border border-[#D8DDE4] rounded-md shadow-[0_12px_32px_rgba(17,19,24,0.12)] py-1.5 focus:outline-none"
              >
                {options.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isHighlighted = idx === activeIndex;
                  return (
                    <li
                      key={String(opt.value)}
                      id={`${listboxId}-opt-${idx}`}
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelect(opt)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                      }}
                      className={`mx-1.5 px-3 py-3 sm:py-2 min-h-[44px] sm:min-h-0 rounded-[5px] flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                        isHighlighted ? 'bg-[#F3F4F6]' : 'bg-transparent'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        {opt.dotColor && (
                          <span
                            aria-hidden="true"
                            className="w-2 h-2 rounded-full shrink-0 mt-[5px]"
                            style={{ backgroundColor: opt.dotColor }}
                          />
                        )}
                        <div className="min-w-0">
                          <div
                            className={`text-[13.5px] leading-tight ${
                              isSelected
                                ? 'font-semibold text-[#111318]'
                                : 'font-medium text-[#1F2937]'
                            }`}
                          >
                            {opt.label}
                          </div>
                          {opt.description && (
                            <div className="mt-0.5 text-[12px] leading-snug text-[#6B7280]">
                              {opt.description}
                            </div>
                          )}
                        </div>
                      </div>
                      {isSelected && (
                        <Check
                          className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-[1px]"
                          strokeWidth={2.2}
                        />
                      )}
                    </li>
                  );
                })}
              </motion.ul>
            )}
          </AnimatePresence>,
          document.body,
        )
      : null;

  const hasExplicitWidth = /(?:^|\s)w-\S+/.test(className);

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open ? `${listboxId}-opt-${activeIndex}` : undefined}
        onClick={() => !disabled && setOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`${hasExplicitWidth ? '' : 'w-full '}${
          size === 'compact'
            ? 'h-10 sm:h-8 px-3 sm:px-2.5 text-[15px] sm:text-[12.5px] rounded-lg'
            : 'min-h-[44px] sm:min-h-0 px-3.5 py-2.5 text-[15px] sm:text-[13.5px] rounded-md'
        } text-left bg-white border flex items-center justify-between gap-3 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          open
            ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/15'
            : size === 'compact'
              ? 'border-[#E2E5E9] hover:border-[#CBD2DA]'
              : 'border-[#D1D5DB] hover:border-[#9CA3AF]'
        } focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 ${className}`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          {selected?.dotColor && (
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: selected.dotColor }}
            />
          )}
          <span className="font-medium text-[#111318] truncate">
            {selected?.label ?? ''}
          </span>
        </span>
        <ChevronDown
          className={`w-4 h-4 text-[#6B7280] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-[#111318]' : ''
          }`}
        />
      </button>
      {menu}
    </>
  );
}
