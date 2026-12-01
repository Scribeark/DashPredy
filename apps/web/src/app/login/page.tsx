"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Script from "next/script";
import { useRouter, useSearchParams } from "next/navigation";
import { Activity, ArrowLeft, Lock, Mail, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";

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
            auto_select?: boolean;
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
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/app";
  const supabase = createClient();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [gsiReady, setGsiReady] = useState(false);

  const googleBtnRef = useRef<HTMLDivElement | null>(null);
  const rawNonceRef = useRef<string>("");

  const routeAfterAuth = useCallback(
    async (userId: string, userEmail: string) => {
      try {
        await supabase.rpc("provision_user_workspace", {
          p_user_id: userId,
          p_email: userEmail,
        });
      } catch {}

      if (nextPath === "/app") {
        const { data: profile } = await supabase
          .from("profiles")
          .select("role")
          .eq("id", userId)
          .maybeSingle();
        if (profile?.role === "super_admin" || profile?.role === "admin") {
          toast.success("Signed in with Super-Admin clearance");
          router.push("/admin");
          router.refresh();
          return;
        }
      }
      toast.success("Welcome to DashPredy");
      router.push(nextPath);
      router.refresh();
    },
    [nextPath, router, supabase]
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
            await routeAfterAuth(data.user.id, data.user.email || "");
          }
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Google sign-in failed");
        } finally {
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
  }, [routeAfterAuth, supabase.auth]);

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
        options: { redirectTo },
      });
      if (error) throw error;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Google sign-in failed");
      setGoogleBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(
              nextPath
            )}`,
          },
        });
        if (error) throw error;
        if (data.user && data.session) {
          await routeAfterAuth(data.user.id, data.user.email || email);
        } else {
          toast.info("Check your inbox to confirm your email address, then sign in.");
        }
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (data.user) {
          await routeAfterAuth(data.user.id, data.user.email || email);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Authentication failed");
    } finally {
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
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Home
          </Link>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full glass-pill text-blue-600 dark:text-sky-300">
            <ShieldCheck className="w-3.5 h-3.5" />
            Protected Access
          </span>
        </div>

        <div className="glass-panel rounded-3xl p-7 sm:p-8 space-y-6 shadow-2xl shadow-slate-900/10 dark:shadow-black/40">
          <div className="space-y-2 text-center">
            <div className="mx-auto w-11 h-11 rounded-2xl bg-gradient-to-br from-blue-600 to-sky-500 flex items-center justify-center shadow-lg shadow-blue-600/25">
              <Activity className="w-5 h-5 text-white" />
            </div>
            <h1 className="text-xl font-bold tracking-tight">
              {mode === "signin" ? "Sign in to DashPredy" : "Create your DashPredy workspace"}
            </h1>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Sign in is required before accessing AI bots, broker connections, or admin governance.
            </p>
          </div>

          {/* Direct Google Identity Services Button (Zero Supabase Subdomain Shown) */}
          <div className="flex flex-col items-center gap-2">
            <div ref={googleBtnRef} className="min-h-[44px] flex items-center justify-center" />
            {!gsiReady && (
              <button
                type="button"
                onClick={fallbackGoogleRedirect}
                disabled={googleBusy}
                className="w-full h-11 rounded-full bg-white dark:bg-white/[0.08] border border-slate-200 dark:border-white/[0.12] text-slate-900 dark:text-white font-semibold text-sm flex items-center justify-center gap-2.5 transition cursor-pointer shadow-sm"
              >
                {googleBusy ? "Connecting to Google..." : "Continue with Google"}
              </button>
            )}
            {googleBusy && gsiReady && (
              <span className="text-xs text-blue-600 dark:text-sky-400 font-medium">
                Verifying your Google account...
              </span>
            )}
          </div>

          <div className="relative flex items-center">
            <div className="flex-1 border-t border-[var(--border)]" />
            <span className="px-3 text-[11px] text-[var(--text-muted)] uppercase tracking-wider">
              or email
            </span>
            <div className="flex-1 border-t border-[var(--border)]" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@domain.com"
                  className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm transition cursor-pointer disabled:opacity-50 shadow-md shadow-blue-600/20"
            >
              {loading
                ? "Authenticating..."
                : mode === "signin"
                ? "Sign In"
                : "Create Account"}
            </button>
          </form>

          <div className="text-center text-xs text-[var(--text-muted)]">
            {mode === "signin" ? (
              <>
                New to DashPredy?{" "}
                <button
                  type="button"
                  onClick={() => setMode("signup")}
                  className="text-blue-600 dark:text-sky-400 font-semibold hover:underline cursor-pointer"
                >
                  Create a free workspace
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => setMode("signin")}
                  className="text-blue-600 dark:text-sky-400 font-semibold hover:underline cursor-pointer"
                >
                  Sign in
                </button>
              </>
            )}
          </div>
        </div>

        <p className="text-center text-[11px] text-[var(--text-muted)]">
          Non-custodial architecture · Trade-only API keys · Protected by DashPredy Auth.
        </p>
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
