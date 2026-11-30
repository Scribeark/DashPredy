"use client";

import { useRef, useState } from "react";
import { OctagonAlert } from "lucide-react";

interface HoldKillSwitchProps {
  onConfirm: () => Promise<void> | void;
  locked?: boolean;
  compact?: boolean;
}

export default function HoldKillSwitch({
  onConfirm,
  locked = false,
  compact = false,
}: HoldKillSwitchProps) {
  const [progress, setProgress] = useState(0);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);

  const startHold = () => {
    if (locked) return;
    startRef.current = Date.now();
    timerRef.current = window.setInterval(() => {
      const pct = Math.min(100, ((Date.now() - startRef.current) / 1500) * 100);
      setProgress(pct);
      if (pct >= 100) {
        stopHold();
        onConfirm();
      }
    }, 30);
  };

  const stopHold = () => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setProgress(0);
  };

  return (
    <button
      type="button"
      onMouseDown={startHold}
      onMouseUp={stopHold}
      onMouseLeave={stopHold}
      onTouchStart={startHold}
      onTouchEnd={stopHold}
      disabled={locked}
      className={`relative overflow-hidden select-none rounded-md border font-semibold transition flex items-center justify-center gap-1.5 ${
        compact ? "h-8 px-2.5 text-[11px]" : "h-10 px-4 text-xs w-full"
      } ${
        locked
          ? "bg-rose-950/70 border-rose-700/60 text-rose-300 cursor-not-allowed"
          : "bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/40 text-rose-400 cursor-pointer"
      }`}
      title="Hold for 1.5s to flatten all positions and lock trading"
    >
      <span
        className="absolute inset-y-0 left-0 bg-rose-600/45 transition-none"
        style={{ width: `${progress}%` }}
      />
      <OctagonAlert className="w-3.5 h-3.5 relative z-10" />
      <span className="relative z-10 tracking-wide uppercase">
        {locked
          ? "LOCKED"
          : progress > 0
          ? `HOLD (${Math.ceil(((100 - progress) / 100) * 1.5)}s)`
          : compact
          ? "FLATTEN"
          : "HOLD 1.5s TO FLATTEN & LOCK"}
      </span>
    </button>
  );
}
