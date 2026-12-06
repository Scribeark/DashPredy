import { NextResponse } from "next/server";
import { getApexModelRegistry } from "@/lib/apexEnsembleCouncil";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      registry: getApexModelRegistry(),
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    }
  );
}
