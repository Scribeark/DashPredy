import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getAuthContext } from "@/lib/auth";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET() {
  const auth = await getAuthContext();
  if (!auth) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (!auth.isAdmin) {
    return NextResponse.json({ ok: false, error: "Admin clearance required" }, { status: 403 });
  }

  const supabase = await createServerSupabaseClient();

  const [usersRes, accountsRes, customStratRes, modelsRes, approvalsRes] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, email, role, subscription_tier, max_active_bots, created_at")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("broker_accounts")
      .select("id, user_id, label, broker_type, provider_tag, environment, equity, is_active, last_synced_at")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("custom_strategies")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("model_registry")
      .select("*")
      .order("trained_at", { ascending: false }),
    supabase
      .from("trade_approvals")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  return NextResponse.json({
    ok: true,
    actor: auth,
    users: usersRes.data || [],
    brokerAccounts: accountsRes.data || [],
    customStrategies: customStratRes.data || [],
    models: modelsRes.data || [],
    approvals: approvalsRes.data || [],
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuthContext();
  if (!auth) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (!auth.isAdmin) {
    return NextResponse.json({ ok: false, error: "Admin clearance required" }, { status: 403 });
  }

  const supabase = await createServerSupabaseClient();
  const body = await req.json();
  const target = String(body.target || "");

  // 1. Role governance (super_admin ONLY)
  if (target === "user_role") {
    if (!auth.isSuperAdmin) {
      return NextResponse.json(
        { ok: false, error: "Only super_admin can assign or revoke admin roles." },
        { status: 403 }
      );
    }
    const userId = String(body.userId || "");
    const role = String(body.role || "user");
    if (!["user", "admin", "super_admin"].includes(role)) {
      return NextResponse.json({ ok: false, error: "Invalid role" }, { status: 400 });
    }
    const { data, error } = await supabase
      .from("profiles")
      .update({ role, updated_at: new Date().toISOString() })
      .eq("id", userId)
      .select("id, email, role")
      .single();
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, profile: data });
  }

  // 2. Custom Strategy moderation
  if (target === "custom_strategy") {
    const id = String(body.id || "");
    const status = String(body.adminReviewStatus || "approved");
    const notes = String(body.adminNotes || "");
    const { data, error } = await supabase
      .from("custom_strategies")
      .update({
        admin_review_status: status,
        admin_notes: notes,
        is_active: status !== "suspended",
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("*")
      .single();
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, strategy: data });
  }

  // 3. ML Model Promotion / Rollback (super_admin ONLY)
  if (target === "promote_model") {
    if (!auth.isSuperAdmin) {
      return NextResponse.json(
        { ok: false, error: "Only super_admin can promote ML models." },
        { status: 403 }
      );
    }
    const id = String(body.id || "");
    const assetFamily = String(body.assetFamily || "CRYPTO");
    // Archive previous champion for this asset family
    await supabase
      .from("model_registry")
      .update({ status: "archived" })
      .eq("asset_family", assetFamily)
      .eq("status", "champion");
    const { data, error } = await supabase
      .from("model_registry")
      .update({ status: "champion", promoted_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, model: data });
  }

  return NextResponse.json({ ok: false, error: "Unknown governance target" }, { status: 400 });
}
