import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

const PLANS = {
  pro: {
    name: "DashPredy Pro Automator",
    usdCents: 3900,
    ngnKobo: 5500000, // ₦55,000
    tier: "pro",
  },
  enterprise: {
    name: "DashPredy Prop Desk",
    usdCents: 8900,
    ngnKobo: 12500000, // ₦125,000
    tier: "enterprise",
  },
} as const;

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const provider = String(body.provider || "paystack").toLowerCase(); // "paystack" | "stripe"
    const planKey = (String(body.plan || "pro").toLowerCase() === "enterprise" ? "enterprise" : "pro") as keyof typeof PLANS;
    const plan = PLANS[planKey];
    const origin = req.nextUrl.origin;

    if (provider === "paystack") {
      const secret = process.env.PAYSTACK_SECRET_KEY;
      if (!secret) {
        return NextResponse.json({
          ok: false,
          setupRequired: true,
          provider: "paystack",
          error:
            "Paystack checkout is wired and ready — add PAYSTACK_SECRET_KEY in Vercel Environment Variables to activate live NGN payments.",
        });
      }

      const res = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: user.email,
          amount: plan.ngnKobo,
          currency: "NGN",
          callback_url: `${origin}/app?billing=success&tier=${plan.tier}`,
          metadata: { user_id: user.id, tier: plan.tier },
        }),
      });
      const json = await res.json();
      if (!json.status) {
        return NextResponse.json({ ok: false, error: json.message || "Paystack init failed" }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        provider: "paystack",
        checkoutUrl: json.data.authorization_url,
        reference: json.data.reference,
      });
    }

    // Stripe USD Checkout
    const stripeKey = process.env.STRIPE_SECRET_KEY;
    if (!stripeKey) {
      return NextResponse.json({
        ok: false,
        setupRequired: true,
        provider: "stripe",
        error:
          "Stripe checkout is wired and ready — add STRIPE_SECRET_KEY in Vercel Environment Variables to activate live USD card billing.",
      });
    }

    const params = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": String(plan.usdCents),
      "line_items[0][price_data][recurring][interval]": "month",
      "line_items[0][price_data][product_data][name]": plan.name,
      "line_items[0][quantity]": "1",
      customer_email: user.email || "",
      "metadata[user_id]": user.id,
      "metadata[tier]": plan.tier,
      success_url: `${origin}/app?billing=success&tier=${plan.tier}`,
      cancel_url: `${origin}/app?billing=cancelled`,
    });

    const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    const stripeJson = await stripeRes.json();
    if (!stripeRes.ok) {
      return NextResponse.json(
        { ok: false, error: stripeJson.error?.message || "Stripe session failed" },
        { status: 400 }
      );
    }
    return NextResponse.json({
      ok: true,
      provider: "stripe",
      checkoutUrl: stripeJson.url,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Billing checkout failed" },
      { status: 500 }
    );
  }
}
