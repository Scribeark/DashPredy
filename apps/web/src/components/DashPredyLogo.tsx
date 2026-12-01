"use client";

interface DashPredyLogoProps {
  variant?: "mark" | "full" | "admin";
  size?: "sm" | "md" | "lg";
  subtitle?: string;
  className?: string;
}

const SIZE_MAP = {
  sm: { box: "w-8 h-8", text: "text-sm", sub: "text-[10px]" },
  md: { box: "w-9 h-9", text: "text-base", sub: "text-[10px]" },
  lg: { box: "w-14 h-14", text: "text-xl", sub: "text-xs" },
};

export function DashPredyMark({ className = "w-8 h-8" }: { className?: string }) {
  return (
    <img
      src="/dashpredy-logo-192.png"
      alt="DashPredy"
      width={192}
      height={192}
      draggable={false}
      className={`${className} shrink-0 object-contain drop-shadow-sm select-none`}
    />
  );
}

export default function DashPredyLogo({
  variant = "full",
  size = "md",
  subtitle,
  className = "",
}: DashPredyLogoProps) {
  const s = SIZE_MAP[size];

  if (variant === "mark") {
    return <DashPredyMark className={`${s.box} ${className}`} />;
  }

  return (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <DashPredyMark className={s.box} />
      <div className="leading-none">
        <div className={`font-bold tracking-tight flex items-center gap-1.5 ${s.text}`}>
          <span>
            Dash<span className="text-blue-600 dark:text-sky-400">Predy</span>
          </span>
          {variant === "admin" && (
            <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-indigo-600 text-white">
              Admin
            </span>
          )}
        </div>
        {subtitle && (
          <div className={`${s.sub} font-medium text-[var(--text-subtle)] mt-1`}>
            {subtitle}
          </div>
        )}
      </div>
    </div>
  );
}
