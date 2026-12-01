"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Script from "next/script";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronDown, Lock, Mail } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import DashPredyLogo from "@/components/DashPredyLogo";

const GOOGLE_CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
  "271388394005-m0locj85v9db6fqmio39okl5hb47ipaq.apps.googleusercontent.com";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (cfg: {
            client_id: string;
            callback: (res: { credential: string }) => void;
            nonce?: string;
            use_fedcm_for_prompt?: boolean;
          }) => void;
          renderButton: (
            el: HTMLElement,
            opts: Record<string, string | number | boolean>
          ) => void;
        };
      };
    };
  }
}

async function generateNoncePair(): Promise<{ rawNonce: string; hashedNonce: string }> {
  const rawNonce = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))
  );
  const encoded = new TextEncoder().encode(rawNonce);
  const hashBuf = await crypto.subtle.digest("SHA-256", encoded);
  const hashedNonce = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return { rawNonce, hashedNonce };
}

function LoginForm() {
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("next") || "/app";
  const nextPath = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/app";
  const supabase = createClient();

  const [showEmailLogin, setShowEmailLogin] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [gsiReady, setGsiReady] = useState(false);

  const googleBtnRef = useRef<HTMLDivElement | null>(null);
  const rawNonceRef = useRef<string>("");

  const finishAuth = useCallback(
    async (userId: string, userEmail: string) => {
      try {
        await supabase.rpc("provision_user_workspace", {
          p_user_id: userId,
          p_email: userEmail,
        });
      } catch {}
      // Hard navigation flushes stale Next.js router cache so session state stays rock-solid
      window.location.assign(nextPath);
    },
    [nextPath, supabase]
  );

  const initGoogleButton = useCallback(async () => {
    if (!window.google?.accounts?.id || !googleBtnRef.current) return;
    const { rawNonce, hashedNonce } = await generateNoncePair();
    rawNonceRef.current = rawNonce;

    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      nonce: hashedNonce,
      use_fedcm_for_prompt: true,
      callback: async (response) => {
        setGoogleBusy(true);
        try {
          const { data, error } = await supabase.auth.signInWithIdToken({
            provider: "google",
            token: response.credential,
            nonce: rawNonceRef.current,
          });
          if (error) throw error;
          if (data.user) {
            await finishAuth(data.user.id, data.user.email || "");
          }
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Google sign-in failed");
          setGoogleBusy(false);
        }
      },
    });

    googleBtnRef.current.innerHTML = "";
    window.google.accounts.id.renderButton(googleBtnRef.current, {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "continue_with",
      shape: "pill",
      width: 340,
      logo_alignment: "center",
    });
    setGsiReady(true);
  }, [finishAuth, supabase.auth]);

  useEffect(() => {
    if (window.google?.accounts?.id) {
      initGoogleButton();
    }
  }, [initGoogleButton]);

  const fallbackGoogleRedirect = async () => {
    setGoogleBusy(true);
    try {
      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(
        nextPath
      )}`;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo, queryParams: { prompt: "select_account" } },
      });
      if (error) throw error;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Google sign-in failed");
      setGoogleBusy(false);
    }
  };

  const handlePasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (data.user) {
        await finishAuth(data.user.id, data.user.email || email);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Sign-in failed");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh relative flex flex-col justify-center items-center px-4 py-12 bg-[var(--canvas)] text-[var(--text-primary)] overflow-hidden">
      <Script
        src="https://accounts.google.com/gsi/client"
        strategy="afterInteractive"
        onLoad={() => initGoogleButton()}
      />

      <div
        className="pointer-events-none fixed inset-0 opacity-70"
        style={{
          background:
            "radial-gradient(ellipse 60% 45% at 50% 0%, rgba(37,99,235,0.14), rgba(14,165,233,0.06) 50%, transparent 80%)",
        }}
      />

      <div className="relative z-10 w-full max-w-md space-y-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </Link>

        <div className="glass-panel rounded-3xl p-8 space-y-6 shadow-2xl shadow-slate-900/10 dark:shadow-black/40">
          <div className="space-y-2 text-center">
            <div className="flex justify-center">
              <DashPredyLogo variant="mark" size="lg" />
            </div>
            <h1 className="text-xl font-bold tracking-tight pt-1">Sign in to DashPredy</h1>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Continue with Google for instant, verified access with no email confirmation delays.
            </p>
          </div>

          {/* Primary Google Sign-In */}
          <div className="flex flex-col items-center gap-2.5 pt-1">
            <div ref={googleBtnRef} className="min-h-[44px] flex items-center justify-center" />
            {!gsiReady && (
              <button
                type="button"
                onClick={fallbackGoogleRedirect}
                disabled={googleBusy}
                className="w-full h-11 rounded-full bg-white dark:bg-white/[0.08] border border-slate-200 dark:border-white/[0.12] text-slate-900 dark:text-white font-semibold text-sm flex items-center justify-center gap-2.5 transition cursor-pointer shadow-sm"
              >
                {googleBusy ? "Signing in..." : "Continue with Google"}
              </button>
            )}
            {googleBusy && (
              <span className="text-xs text-blue-600 dark:text-sky-400 font-medium">
                Opening your workspace...
              </span>
            )}
          </div>

          {/* Collapsible Password Fallback (Zero Signup Confirmation Spam) */}
          <div className="pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setShowEmailLogin((v) => !v)}
              className="w-full flex items-center justify-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer py-1"
            >
              <span>Sign in with password instead</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${
                  showEmailLogin ? "rotate-180" : ""
                }`}
              />
            </button>

            {showEmailLogin && (
              <form onSubmit={handlePasswordSignIn} className="space-y-3.5 pt-4">
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Email address"
                    className="w-full h-10 pl-10 pr-3.5 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full h-10 pl-10 pr-3.5 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs transition cursor-pointer disabled:opacity-50"
                >
                  {loading ? "Signing in..." : "Sign In"}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[var(--canvas)]" />}>
      <LoginForm />
    </Suspense>
  );
}
