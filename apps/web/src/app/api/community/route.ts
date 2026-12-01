import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getAuthContext } from "@/lib/auth";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET() {
  const auth = await getAuthContext();
  if (!auth) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const supabase = await createServerSupabaseClient();

  if (!auth.isAdmin) {
    return NextResponse.json({
      ok: true,
      isAdmin: false,
      self: {
        email: auth.email,
        role: auth.role,
        communityAccess: auth.communityAccess,
        canTrade: auth.canTrade,
      },
      members: [],
    });
  }

  const [membersRes, brokersRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, role, community_access, created_at")
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("broker_accounts")
      .select("user_id, broker_type, environment, is_active, perm_bot_auto_trade")
      .eq("is_active", true),
  ]);

  const brokerMap = new Map<string, number>();
  for (const b of brokersRes.data || []) {
    brokerMap.set(b.user_id, (brokerMap.get(b.user_id) || 0) + 1);
  }

  const members = (membersRes.data || []).map((m) => ({
    ...m,
    connectedBrokersCount: brokerMap.get(m.id) || 0,
  }));

  return NextResponse.json({
    ok: true,
    isAdmin: true,
    isSuperAdmin: auth.isSuperAdmin,
    self: {
      email: auth.email,
      role: auth.role,
      communityAccess: auth.communityAccess,
      canTrade: auth.canTrade,
    },
    members,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuthContext();
  if (!auth || !auth.isAdmin) {
    return NextResponse.json({ ok: false, error: "Admin permissions required." }, { status: 403 });
  }

  const supabase = await createServerSupabaseClient();
  const body = await req.json();
  const memberId = String(body.memberId || "");
  if (!memberId) return NextResponse.json({ ok: false, error: "Missing memberId" }, { status: 400 });

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (["viewer", "trader", "suspended"].includes(String(body.communityAccess))) {
    patch.community_access = String(body.communityAccess);
  }
  if (auth.isSuperAdmin && ["user", "admin"].includes(String(body.role))) {
    patch.role = String(body.role);
  }

  const { data, error } = await supabase
    .from("profiles")
    .update(patch)
    .eq("id", memberId)
    .select("id, email, role, community_access")
    .single();

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, member: data });
}
