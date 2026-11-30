"use client";

import { useState } from "react";
import { Lock, Mail, X } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: () => void;
}

export default function AuthModal({
  open,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    const supabase = createClient();
    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
        if (data.user) {
          await supabase.rpc("provision_user_workspace", {
            p_user_id: data.user.id,
            p_email: data.user.email || email,
          });
        }
        toast.success(
          data.session
            ? "Account created! Provisioned your $100K FTMO Prop Sandbox."
            : "Check your email to confirm your account, then sign in."
        );
        if (data.session) {
          onAuthenticated();
          onClose();
        }
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) throw error;
        if (data.user) {
          await supabase.rpc("provision_user_workspace", {
            p_user_id: data.user.id,
            p_email: data.user.email || email,
          });
        }
        toast.success("Signed in — live Supabase workspace synced.");
        onAuthenticated();
        onClose();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl bg-[#0e1526] border border-slate-800 shadow-2xl p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-100">
              {mode === "signin" ? "Sign in to DashPredy Cloud" : "Create DashPredy Account"}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Syncs broker accounts, TradingView webhooks, and trades to Supabase.
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-200 p-1 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1">
              Email Address
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@domain.com"
                className="w-full h-9 pl-9 pr-3 rounded-md bg-[#090d16] border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full h-9 pl-9 pr-3 rounded-md bg-[#090d16] border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-sky-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full h-9 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs tracking-wide uppercase transition disabled:opacity-50 cursor-pointer"
          >
            {loading ? "Connecting..." : mode === "signin" ? "Sign In" : "Create Account & Provision $100K Sandbox"}
          </button>
        </form>

        <div className="mt-4 pt-3 border-t border-slate-800/80 text-center text-xs text-slate-400">
          {mode === "signin" ? (
            <>
              New to DashPredy?{" "}
              <button
                onClick={() => setMode("signup")}
                className="text-sky-400 hover:underline font-semibold"
              >
                Create free account
              </button>
            </>
          ) : (
            <>
              Already have an account?{" "}
              <button
                onClick={() => setMode("signin")}
                className="text-sky-400 hover:underline font-semibold"
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
