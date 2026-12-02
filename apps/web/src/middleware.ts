import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

const PUBLIC_API_PREFIXES = [
  "/api/webhooks/",
  "/api/mt5/",
  "/api/ea/",
  "/api/candles",
  "/api/engine/tick",
];

const STATIC_PATHS = new Set([
  "/favicon.ico",
  "/icon.svg",
  "/icon.png",
  "/apple-icon.png",
  "/apple-touch-icon.png",
  "/dashpredy-logo.png",
  "/dashpredy-logo-192.png",
  "/manifest.webmanifest",
]);

function redirectWithCookies(url: URL, supabaseResponse: NextResponse): NextResponse {
  const redirectRes = NextResponse.redirect(url);
  supabaseResponse.cookies.getAll().forEach((cookie) => {
    redirectRes.cookies.set(cookie);
  });
  return redirectRes;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/auth/") ||
    STATIC_PATHS.has(pathname) ||
    PUBLIC_API_PREFIXES.some((p) => pathname.startsWith(p))
  ) {
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://ohkgmoxxpfivwtjilnke.supabase.co",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      "sb_publishable_fOh19kmJDIpz3Eks0Vvp5Q_CkY-h3hv",
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // If ALREADY signed in and visiting "/" or "/login", keep user inside "/app" automatically!
  if (user && (pathname === "/" || pathname === "/login")) {
    const appUrl = request.nextUrl.clone();
    appUrl.pathname = "/app";
    appUrl.search = "";
    return redirectWithCookies(appUrl, supabaseResponse);
  }

  // Public unauthenticated routes: "/" and "/login"
  if (!user && (pathname === "/" || pathname === "/login")) {
    return supabaseResponse;
  }

  // Protected routes (/app, /admin, private /api/*) require authentication
  if (!user) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { ok: false, error: "Authentication required." },
        { status: 401 }
      );
    }
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("next", pathname);
    return redirectWithCookies(loginUrl, supabaseResponse);
  }

  // Admin-only routes
  if (pathname.startsWith("/admin") || pathname.startsWith("/api/admin")) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();
    const role = profile?.role || "user";
    if (role !== "admin" && role !== "super_admin") {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ ok: false, error: "Admin access required." }, { status: 403 });
      }
      const appUrl = request.nextUrl.clone();
      appUrl.pathname = "/app";
      return redirectWithCookies(appUrl, supabaseResponse);
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: ["/", "/login", "/app/:path*", "/admin/:path*", "/api/:path*"],
};
