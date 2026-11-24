import { connection } from "next/server";

import { getStocks } from "@/lib/csv-store";

/**
 * The stock master as JSON, for client widgets (global search). `connection()`
 * forces request-time evaluation: under cacheComponents a route handler without
 * it would be prerendered and would keep serving whatever CSV existed at build.
 */
export async function GET() {
  await connection();
  const stocks = await getStocks();
  return Response.json(
    {
      count: stocks.length,
      symbols: stocks.map((s) => ({
        symbol: s.symbol,
        company_name: s.company_name,
        sector: s.sector,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
