"use client";

import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatINR, formatVolume } from "@/lib/format";
import type { Candle } from "@/lib/types";

const UP = "#26a69a";
const DOWN = "#ef5350";
const GRID = "rgba(42, 46, 57, 0.6)";
const AXIS = "#787b86";

/**
 * Offline fallback for TradingView's advanced chart: the pipeline's own daily
 * candles, styled to match so the two surfaces look continuous. Only rendered
 * when the browser cannot reach s3.tradingview.com.
 */
export function StockChart({
  candles,
  height = 460,
  tone = "up",
}: {
  candles: Candle[];
  height?: number;
  tone?: "up" | "down";
}) {
  const color = tone === "up" ? UP : DOWN;
  const data = candles.map((candle) => ({
    date: candle.trading_date.slice(5),
    close: Number(candle.close),
    volume: Number(candle.volume),
  }));

  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="miCloseFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.28} />
              <stop offset="95%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={GRID} />
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: AXIS }} minTickGap={28} tickLine={false} />
          <YAxis
            yAxisId="price"
            domain={["auto", "auto"]}
            tickFormatter={(value: number) => `₹${Math.round(value)}`}
            tick={{ fontSize: 11, fill: AXIS }}
            width={70}
            tickLine={false}
          />
          <YAxis
            yAxisId="volume"
            orientation="right"
            tickFormatter={(value: number) => formatVolume(value)}
            tick={{ fontSize: 10, fill: AXIS }}
            width={54}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            formatter={(value, name) =>
              name === "close" ? [formatINR(Number(value)), "Close"] : [formatVolume(Number(value)), "Volume"]
            }
            contentStyle={{
              background: "#1e222d",
              border: "1px solid #2a2e39",
              borderRadius: 6,
              fontSize: 12,
              color: "#d1d4dc",
            }}
            labelStyle={{ color: AXIS }}
          />
          <Area
            yAxisId="price"
            type="monotone"
            dataKey="close"
            stroke={color}
            strokeWidth={1.6}
            fill="url(#miCloseFill)"
          />
          <Bar yAxisId="volume" dataKey="volume" fill={GRID} opacity={0.5} stackId="v" />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
