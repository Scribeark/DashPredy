import { createServerSupabaseClient } from "@/lib/supabase/server";

export type UserRole = "user" | "admin" | "super_admin";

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

  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, subscription_tier, theme_preference")
    .eq("id", user.id)
    .maybeSingle();

  const role = (profile?.role as UserRole) || "user";
  return {
    userId: user.id,
    email: user.email || "",
    role,
    subscriptionTier: profile?.subscription_tier || "free",
    themePreference: profile?.theme_preference || "light",
    isAdmin: role === "admin" || role === "super_admin",
    isSuperAdmin: role === "super_admin",
  };
}
