"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Search, X } from "lucide-react";

/* ============================================================================
   1. TactileSwitch — Spring-animated on/off toggle button (Linear / Apple feel)
   ============================================================================ */
export interface TactileSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  description?: string;
  size?: "sm" | "md";
  color?: "blue" | "emerald" | "amber" | "rose";
  disabled?: boolean;
  className?: string;
}

const SWITCH_COLORS = {
  blue: "bg-blue-600 shadow-[0_0_14px_rgba(37,99,235,0.45)]",
  emerald: "bg-emerald-500 shadow-[0_0_14px_rgba(16,185,129,0.45)]",
  amber: "bg-amber-500 shadow-[0_0_14px_rgba(245,158,11,0.45)]",
  rose: "bg-rose-500 shadow-[0_0_14px_rgba(244,63,94,0.45)]",
};

export function TactileSwitch({
  checked,
  onChange,
  label,
  description,
  size = "md",
  color = "blue",
  disabled = false,
  className = "",
}: TactileSwitchProps) {
  const trackCls = size === "sm" ? "w-9 h-5 p-0.5" : "w-11 h-6 p-0.5";
  const thumbCls = size === "sm" ? "w-4 h-4" : "w-5 h-5";
  const travel = size === "sm" ? 16 : 20;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`group inline-flex items-center gap-2.5 text-left select-none transition active:scale-[0.98] ${
        disabled ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
      } ${className}`}
    >
      <span
        className={`relative inline-flex shrink-0 items-center rounded-full border transition-colors duration-200 ${trackCls} ${
          checked
            ? `${SWITCH_COLORS[color]} border-transparent`
            : "bg-slate-300/70 dark:bg-slate-700/75 border-black/10 dark:border-white/10"
        }`}
      >
        <motion.span
          animate={{ x: checked ? travel : 0 }}
          transition={{ type: "spring", stiffness: 540, damping: 32 }}
          className={`block rounded-full bg-white shadow-md ${thumbCls}`}
        />
      </span>
      {(label || description) && (
        <span className="min-w-0">
          {label && (
            <span className="block text-xs font-semibold text-[var(--text-primary)] leading-tight">
              {label}
            </span>
          )}
          {description && (
            <span className="block text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">
              {description}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

/* ============================================================================
   2. SegmentedControl — Animated spring sliding pill for 2–4 crisp states
   ============================================================================ */
export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  dotColor?: string;
  badge?: string;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: SegmentOption<T>[];
  size?: "xs" | "sm" | "md";
  fullWidth?: boolean;
  tone?: "blue" | "emerald" | "rose" | "neutral";
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  size = "sm",
  fullWidth = false,
  tone = "blue",
  className = "",
}: SegmentedControlProps<T>) {
  const layoutId = useId();
  const padCls =
    size === "xs"
      ? "px-2 py-1 text-[11px]"
      : size === "sm"
      ? "px-2.5 py-1.5 text-xs"
      : "px-3.5 py-2 text-xs";

  const pillBg =
    tone === "emerald"
      ? "bg-emerald-600 text-white shadow-sm shadow-emerald-600/25"
      : tone === "rose"
      ? "bg-rose-600 text-white shadow-sm shadow-rose-600/25"
      : tone === "neutral"
      ? "bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 shadow-sm"
      : "bg-blue-600 text-white shadow-sm shadow-blue-600/25";

  return (
    <div
      role="radiogroup"
      className={`inline-flex items-center rounded-xl p-0.5 bg-black/[0.045] dark:bg-white/[0.055] border border-[var(--border)] max-w-full min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
        fullWidth ? "w-full flex" : ""
      } ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <motion.button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            whileTap={{ scale: 0.96 }}
            onClick={() => onChange(opt.value)}
            className={`relative rounded-[10px] font-semibold transition-colors cursor-pointer select-none inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${padCls} ${
              fullWidth ? "flex-1 min-w-0" : ""
            } ${
              active
                ? "text-white dark:text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {active && (
              <motion.span
                layoutId={`seg-${layoutId}`}
                transition={{ type: "spring", stiffness: 520, damping: 36 }}
                className={`absolute inset-0 rounded-[10px] ${pillBg}`}
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5 min-w-0">
              {opt.dotColor && (
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    active ? "bg-white" : opt.dotColor
                  }`}
                />
              )}
              <span className="truncate">{opt.label}</span>
              {opt.badge && (
                <span
                  className={`text-[9px] font-mono px-1 py-0.2 rounded ${
                    active ? "bg-white/20 text-white" : "bg-black/10 dark:bg-white/10"
                  }`}
                >
                  {opt.badge}
                </span>
              )}
            </span>
          </motion.button>
        );
      })}
    </div>
  );
}

/* ============================================================================
   3. PremiumSelect — Portaled Glass Popover Selector (Zero native white popup!)
   ============================================================================ */
export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  subtitle?: string;
  group?: string;
  badge?: string;
  badgeTone?: "blue" | "emerald" | "amber" | "rose" | "neutral";
  dotColor?: string;
}

export interface PremiumSelectProps<T extends string = string> {
  value: T;
  onChange: (value: T) => void;
  options: SelectOption<T>[];
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  size?: "xs" | "sm" | "md";
  align?: "left" | "right";
  menuWidth?: number;
  disabled?: boolean;
  className?: string;
  prefixIcon?: React.ReactNode;
}

const BADGE_TONES = {
  blue: "bg-blue-500/15 text-blue-600 dark:text-sky-300",
  emerald: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  rose: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  neutral: "bg-slate-500/15 text-[var(--text-muted)]",
};

export function PremiumSelect<T extends string = string>({
  value,
  onChange,
  options,
  placeholder = "Select...",
  searchable,
  searchPlaceholder = "Search...",
  size = "sm",
  align = "left",
  menuWidth,
  disabled = false,
  className = "",
  prefixIcon,
}: PremiumSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [mounted, setMounted] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  }>({ top: 0, left: 0, width: 220, openUp: false });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const showSearch = searchable ?? options.length > 6;

  useEffect(() => {
    setMounted(true);
  }, []);

  const selected = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.subtitle && o.subtitle.toLowerCase().includes(q)) ||
        (o.group && o.group.toLowerCase().includes(q)) ||
        (o.badge && o.badge.toLowerCase().includes(q))
    );
  }, [options, query]);

  const grouped = useMemo(() => {
    const groups: { name: string | null; items: SelectOption<T>[] }[] = [];
    const map = new Map<string, SelectOption<T>[]>();
    for (const opt of filtered) {
      const g = opt.group || "__default__";
      if (!map.has(g)) {
        const list: SelectOption<T>[] = [];
        map.set(g, list);
        groups.push({ name: g === "__default__" ? null : g, items: list });
      }
      map.get(g)!.push(opt);
    }
    return groups;
  }, [filtered]);

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const desiredW = Math.max(menuWidth || 0, rect.width, showSearch ? 260 : 190);
    const clampedW = Math.min(desiredW, window.innerWidth - 20);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 270 && rect.top > 280;
    let left = align === "right" ? rect.right - clampedW : rect.left;
    if (left + clampedW > window.innerWidth - 10) left = window.innerWidth - clampedW - 10;
    if (left < 10) left = 10;
    setCoords({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left,
      width: clampedW,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    updatePosition();
    if (showSearch) {
      setTimeout(() => inputRef.current?.focus(), 30);
    }
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScrollOrResize = () => updatePosition();

    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const triggerH =
    size === "xs"
      ? "h-8 px-2.5 text-[11px] rounded-lg"
      : size === "sm"
      ? "h-9 px-3 text-xs rounded-xl"
      : "h-10 px-3.5 text-xs rounded-xl";

  return (
    <>
      <motion.button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        whileTap={disabled ? undefined : { scale: 0.985 }}
        onClick={() => !disabled && setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`inline-flex items-center justify-between gap-2 bg-[var(--input-bg)] border transition select-none text-left ${triggerH} ${
          open
            ? "border-blue-500/70 ring-2 ring-blue-500/20"
            : "border-[var(--border)] hover:border-[var(--border-strong)]"
        } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} ${className}`}
      >
        <span className="flex items-center gap-2 min-w-0 truncate">
          {prefixIcon}
          {selected?.dotColor && (
            <span className={`w-2 h-2 rounded-full shrink-0 ${selected.dotColor}`} />
          )}
          <span className="truncate font-medium text-[var(--text-primary)]">
            {selected ? selected.label : placeholder}
          </span>
          {selected?.badge && (
            <span
              className={`shrink-0 text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md ${
                BADGE_TONES[selected.badgeTone || "neutral"]
              }`}
            >
              {selected.badge}
            </span>
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${
            open ? "rotate-180 text-blue-500" : ""
          }`}
        />
      </motion.button>

      {mounted &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                ref={menuRef}
                role="listbox"
                initial={{ opacity: 0, y: coords.openUp ? 6 : -6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: coords.openUp ? 4 : -4, scale: 0.97 }}
                transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}
                style={{
                  position: "fixed",
                  top: coords.openUp ? undefined : coords.top,
                  bottom: coords.openUp ? window.innerHeight - coords.top : undefined,
                  left: coords.left,
                  width: coords.width,
                  zIndex: 9999,
                }}
                className="rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-solid)]/95 dark:bg-[#0d1424]/95 backdrop-blur-2xl shadow-2xl shadow-slate-950/30 overflow-hidden"
              >
                {showSearch && (
                  <div className="p-2 border-b border-[var(--border)] flex items-center gap-2">
                    <Search className="w-3.5 h-3.5 text-[var(--text-subtle)] shrink-0 ml-1" />
                    <input
                      ref={inputRef}
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={searchPlaceholder}
                      className="w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-subtle)] outline-none"
                    />
                    {query && (
                      <button
                        type="button"
                        onClick={() => setQuery("")}
                        className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 text-[var(--text-muted)] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                )}

                <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
                  {filtered.length === 0 ? (
                    <div className="px-3 py-5 text-center text-xs text-[var(--text-muted)]">
                      No matching options
                    </div>
                  ) : (
                    grouped.map((g, gi) => (
                      <div key={g.name || `g-${gi}`}>
                        {g.name && (
                          <div className="px-2.5 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-subtle)]">
                            {g.name}
                          </div>
                        )}
                        {g.items.map((opt) => {
                          const isSelected = opt.value === value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              onClick={() => {
                                onChange(opt.value);
                                setOpen(false);
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left transition cursor-pointer ${
                                isSelected
                                  ? "bg-blue-600/15 text-blue-600 dark:text-sky-300"
                                  : "text-[var(--text-primary)] hover:bg-black/[0.045] dark:hover:bg-white/[0.06]"
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                {opt.dotColor && (
                                  <span
                                    className={`w-2 h-2 rounded-full shrink-0 ${opt.dotColor}`}
                                  />
                                )}
                                <span className="min-w-0">
                                  <span className="block text-xs font-semibold truncate">
                                    {opt.label}
                                  </span>
                                  {opt.subtitle && (
                                    <span className="block text-[10px] text-[var(--text-muted)] truncate">
                                      {opt.subtitle}
                                    </span>
                                  )}
                                </span>
                              </span>
                              <span className="flex items-center gap-1.5 shrink-0">
                                {opt.badge && (
                                  <span
                                    className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md ${
                                      BADGE_TONES[opt.badgeTone || "neutral"]
                                    }`}
                                  >
                                    {opt.badge}
                                  </span>
                                )}
                                {isSelected && <Check className="w-3.5 h-3.5 text-blue-500" />}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}

/* ============================================================================
   4. AnimatedSection & TactileButton — Smooth page/card transitions & press
   ============================================================================ */
export function AnimatedSection({
  children,
  className = "",
  sectionKey,
}: {
  children: React.ReactNode;
  className?: string;
  sectionKey?: string;
}) {
  return (
    <motion.div
      key={sectionKey}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function TactileButton({
  children,
  className = "",
  onClick,
  disabled,
  type = "button",
  title,
}: {
  children: React.ReactNode;
  className?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  type?: "button" | "submit" | "reset";
  title?: string;
}) {
  return (
    <motion.button
      type={type}
      title={title}
      disabled={disabled}
      onClick={onClick}
      whileHover={disabled ? undefined : { y: -1 }}
      whileTap={disabled ? undefined : { scale: 0.965 }}
      transition={{ type: "spring", stiffness: 520, damping: 32 }}
      className={className}
    >
      {children}
    </motion.button>
  );
}
