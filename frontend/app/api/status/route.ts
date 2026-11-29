import { NextResponse, connection } from "next/server";

import { getFreshness } from "@/lib/csv-store";
import { evaluate } from "@/lib/freshness";

/**
 * Data-store freshness for the shell banner. The layout stays data-free (it
 * would otherwise make every page dynamic), so the browser asks here instead —
 * same pattern as /api/symbols.
 */
export async function GET() {
  await connection();
  try {
    const freshness = await getFreshness();
    return NextResponse.json({ ok: true, freshness, view: evaluate(freshness, new Date()) });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "status failed" },
      { status: 500 },
    );
  }
}
