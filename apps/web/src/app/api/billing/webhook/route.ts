import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const paystackSig = req.headers.get("x-paystack-signature");
  const stripeSig = req.headers.get("stripe-signature");

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const adminClient =
    supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey) : null;

  try {
    // Paystack Webhook
    if (paystackSig && process.env.PAYSTACK_SECRET_KEY) {
      const hash = crypto
        .createHmac("sha512", process.env.PAYSTACK_SECRET_KEY)
        .update(rawBody)
        .digest("hex");
      if (hash !== paystackSig) {
        return NextResponse.json({ ok: false, error: "Invalid Paystack signature" }, { status: 401 });
      }
      const evt = JSON.parse(rawBody);
      if (evt.event === "charge.success" && adminClient) {
        const userId = evt.data?.metadata?.user_id;
        const tier = evt.data?.metadata?.tier || "pro";
        if (userId) {
          await adminClient
            .from("profiles")
            .update({
              subscription_tier: tier,
              max_active_bots: tier === "enterprise" ? 25 : 6,
              paystack_customer_code: evt.data?.customer?.customer_code || null,
            })
            .eq("id", userId);
        }
      }
      return NextResponse.json({ ok: true, provider: "paystack" });
    }

    // Stripe Webhook
    if (stripeSig) {
      const evt = JSON.parse(rawBody);
      if (evt.type === "checkout.session.completed" && adminClient) {
        const userId = evt.data?.object?.metadata?.user_id;
        const tier = evt.data?.object?.metadata?.tier || "pro";
        if (userId) {
          await adminClient
            .from("profiles")
            .update({
              subscription_tier: tier,
              max_active_bots: tier === "enterprise" ? 25 : 6,
              stripe_customer_id: evt.data?.object?.customer || null,
            })
            .eq("id", userId);
        }
      }
      return NextResponse.json({ ok: true, provider: "stripe" });
    }

    return NextResponse.json({ ok: true, ignored: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Webhook error" },
      { status: 400 }
    );
  }
}
