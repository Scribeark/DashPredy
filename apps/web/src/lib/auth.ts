import { createServerSupabaseClient } from "@/lib/supabase/server";

export type UserRole = "user" | "admin" | "super_admin";
export type CommunityAccess = "viewer" | "trader" | "suspended";

export const FOUNDER_EMAILS = (process.env.OWNER_EMAILS || "mabinuoridare@gmail.com")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export function isFounderEmail(email?: string | null): boolean {
  if (!email) return false;
  return FOUNDER_EMAILS.includes(email.trim().toLowerCase());
}

// Keep alias for backward compatibility
export const isOwnerEmail = isFounderEmail;

export interface AuthContext {
  userId: string;
  email: string;
  role: UserRole;
  communityAccess: CommunityAccess;
  subscriptionTier: string;
  themePreference: string;
  isFounder: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  canTrade: boolean;
}

export async function getAuthContext(): Promise<AuthContext | null> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, community_access, subscription_tier, theme_preference")
    .eq("id", user.id)
    .maybeSingle();

  const founder = isFounderEmail(user.email);
  const role: UserRole = founder
    ? "super_admin"
    : ((profile?.role as UserRole) || "user");
  const communityAccess: CommunityAccess = founder
    ? "trader"
    : ((profile?.community_access as CommunityAccess) || "trader");

  if (communityAccess === "suspended" && !founder) {
    return null;
  }

  return {
    userId: user.id,
    email: user.email || "",
    role,
    communityAccess,
    subscriptionTier: profile?.subscription_tier || (founder ? "enterprise" : "free"),
    themePreference: profile?.theme_preference || "light",
    isFounder: founder,
    isAdmin: role === "admin" || role === "super_admin",
    isSuperAdmin: role === "super_admin",
    canTrade: founder || communityAccess === "trader",
  };
}
