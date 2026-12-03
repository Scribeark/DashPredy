"use client";

import { useEffect, useRef, useState } from "react";

interface TooltipState {
  text: string;
  x: number;
  y: number;
  placement: "top" | "bottom";
}

const HOVER_DELAY_MS = 450;

function extractTooltipText(target: HTMLElement): string | null {
  const tip = target.getAttribute("data-tip");
  if (tip && tip.trim()) return tip.trim();

  const aria = target.getAttribute("aria-label");
  if (aria && aria.trim()) return aria.trim();

  // Stash native `title` to avoid duplicate browser tooltip popping over our pill
  const nativeTitle = target.getAttribute("title");
  if (nativeTitle && nativeTitle.trim()) {
    target.setAttribute("data-orig-title", nativeTitle.trim());
    target.removeAttribute("title");
    return nativeTitle.trim();
  }
  const origTitle = target.getAttribute("data-orig-title");
  if (origTitle && origTitle.trim()) return origTitle.trim();

  // Fallback for plain buttons/tabs/switches: concise readable label
  const tag = target.tagName.toLowerCase();
  const role = target.getAttribute("role");
  if (tag === "button" || role === "switch" || role === "radio" || role === "tab") {
    const raw = (target.innerText || target.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    if (raw && raw.length >= 2 && raw.length <= 64) {
      return raw;
    }
  }

  return null;
}

function findTooltipHost(start: EventTarget | null): HTMLElement | null {
  if (!(start instanceof HTMLElement)) return null;
  return start.closest(
    '[data-tip], button, a, [role="switch"], [role="radio"], [role="tab"], [title], [data-orig-title]'
  ) as HTMLElement | null;
}

/**
 * Lightweight, delayed global hover tooltip.
 * Waits ~450ms of sustained hover over any button, control, or annotated card
 * before displaying a tiny frosted label defining the button or control.
 */
export default function GlobalHoverTooltip() {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const timerRef = useRef<number | null>(null);
  const activeHostRef = useRef<HTMLElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    const clearPending = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hide = () => {
      clearPending();
      activeHostRef.current = null;
      setTooltip(null);
    };

    const onMouseOver = (e: MouseEvent) => {
      const host = findTooltipHost(e.target);
      if (!host) {
        if (activeHostRef.current) hide();
        return;
      }
      if (host === activeHostRef.current) return;

      clearPending();
      setTooltip(null);
      activeHostRef.current = host;
      pointerRef.current = { x: e.clientX, y: e.clientY };

      const text = extractTooltipText(host);
      if (!text) return;

      timerRef.current = window.setTimeout(() => {
        if (activeHostRef.current !== host) return;
        const rect = host.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const clampedX = Math.max(
          130,
          Math.min(window.innerWidth - 130, centerX || pointerRef.current.x)
        );
        const showBelow = rect.top < 56;
        const y = showBelow ? rect.bottom + 8 : rect.top - 8;
        setTooltip({
          text,
          x: clampedX,
          y: Math.max(12, Math.min(window.innerHeight - 40, y)),
          placement: showBelow ? "bottom" : "top",
        });
      }, HOVER_DELAY_MS);
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!activeHostRef.current) return;
      const related = e.relatedTarget as Node | null;
      if (related && activeHostRef.current.contains(related)) return;
      hide();
    };

    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("keydown", hide, true);
    window.addEventListener("scroll", hide, true);

    return () => {
      clearPending();
      document.removeEventListener("mouseover", onMouseOver, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("keydown", hide, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  if (!tooltip) return null;

  return (
    <div
      role="tooltip"
      className={`fixed z-[9999] pointer-events-none -translate-x-1/2 ${
        tooltip.placement === "top" ? "-translate-y-full" : ""
      } px-2.5 py-1 rounded-lg bg-slate-900/92 dark:bg-slate-100/95 text-white dark:text-slate-900 text-[11px] font-medium leading-snug max-w-[250px] text-center shadow-lg border border-white/15 dark:border-slate-900/15 backdrop-blur-md transition-opacity duration-150`}
      style={{ left: tooltip.x, top: tooltip.y }}
    >
      {tooltip.text}
    </div>
  );
}
