import { createServerSupabaseClient } from "@/lib/supabase/server";

export type UserRole = "user" | "admin" | "super_admin";

export const OWNER_EMAILS = (process.env.OWNER_EMAILS || "mabinuoridare@gmail.com")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export function isOwnerEmail(email?: string | null): boolean {
  if (!email) return false;
  return OWNER_EMAILS.includes(email.trim().toLowerCase());
}

export interface AuthContext {
  userId: string;
  email: string;
  role: UserRole;
  subscriptionTier: string;
  themePreference: string;
  isAdmin: boolean;
  isSuperAdmin: boolean;
}

export async function getAuthContext(): Promise<AuthContext | null> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || !isOwnerEmail(user.email)) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, subscription_tier, theme_preference")
    .eq("id", user.id)
    .maybeSingle();

  const role = (profile?.role as UserRole) || "super_admin";
  return {
    userId: user.id,
    email: user.email || "",
    role,
    subscriptionTier: profile?.subscription_tier || "enterprise",
    themePreference: profile?.theme_preference || "light",
    isAdmin: true,
    isSuperAdmin: true,
  };
}
