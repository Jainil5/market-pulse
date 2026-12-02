"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type {
  IChartApi,
  ISeriesApi,
  LineWidth,
  MouseEventParams,
  SeriesType,
  Time,
} from "lightweight-charts";

import {
  STUDY_PANE_HEIGHT,
  clampRange,
  containerHeight,
  type ChartSettings,
} from "@/lib/chart";
import { toLine } from "@/lib/indicators";
import { computeStudies, type StudyFormat, type StudySeries } from "@/lib/studies";
import { describeSeries, resample } from "@/lib/timeframes";
import type { Candle } from "@/lib/types";

/**
 * The app's own candle chart, drawn with lightweight-charts from the CSV store.
 *
 * Why not the TradingView widget: this chart has to show the numbers the
 * pipeline computed (our SMA/RSI/MACD/ADX, our session window, our saved layouts)
 * and it has to work when the browser cannot reach s3.tradingview.com. The
 * widgets stay on the stock page for live ticks and drawing tools.
 *
 * What it draws is decided by the study registry (`lib/studies.ts`) rather than a
 * hardcoded list, so adding an indicator means adding one entry there.
 *
 * Two rules keep it safe under cacheComponents and React:
 *  - the library is imported inside an effect, never at module scope, so nothing
 *    here can touch the DOM during a server render;
 *  - the whole series set is rebuilt from scratch on every change (panes cannot
 *    be re-ordered in place), and `chart.remove()` runs on unmount, so nothing
 *    leaks a canvas across navigations.
 */

const UP = "#26a69a";
const DOWN = "#ef5350";
const GRID = "rgba(42, 46, 57, 0.6)";
const AXIS = "#787b86";
const BORDER = "#2a2e39";
const MUTED = "#8d99ae";

/**
 * Compare lines get their own scale, hidden from the axis. A percentage line on
 * the price axis would squash the candles into a strip, and lightweight-charts
 * renders an empty left axis rather than a labelled one when the scale belongs
 * to a second pane series — so the numbers live in the legend instead.
 */
const COMPARE_SCALE = "compare";

/** Shared empty value, so a chart without levels keeps the same prop identity. */
const NO_LEVELS: ChartLevel[] = [];

/**
 * One colour per overlay symbol. Deliberately none of the study colours in
 * lib/studies.ts, so a compare line can never be mistaken for a moving average.
 */
export const OVERLAY_COLORS = [
  "#e91e63",
  "#00bcd4",
  "#8bc34a",
  "#f44336",
  "#5c6bc0",
  "#cddc39",
  "#009688",
  "#ff6e40",
  "#9e9e9e",
  "#7c4dff",
];

export interface ChartOverlay {
  symbol: string;
  /** Sessions the overlay shares with the primary symbol, oldest first. */
  points: { date: string; close: number }[];
}

/** A horizontal price line the caller measured elsewhere, e.g. the volume-profile levels. */
export interface ChartLevel {
  price: number;
  label: string;
  color: string;
}

interface StudyReadout {
  title: string;
  value: number | null;
  color: string | null;
  format: StudyFormat;
}

interface ReadoutRow {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  changePct: number | null;
  volume: number;
  studies: StudyReadout[];
  overlays: { symbol: string; value: number | null }[];
}

function money(value: number) {
  return Number.isFinite(value) ? value.toFixed(2) : "—";
}

function pct(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/** Indian-market shorthand: crore and lakh, signed so OBV can go negative. */
function compact(value: number) {
  const sign = value < 0 ? "-" : "";
  const size = Math.abs(value);
  if (size >= 1e7) return `${sign}${(size / 1e7).toFixed(2)} Cr`;
  if (size >= 1e5) return `${sign}${(size / 1e5).toFixed(2)} L`;
  if (size >= 1e3) return `${sign}${(size / 1e3).toFixed(1)}k`;
  return `${sign}${size < 10 ? size.toFixed(1) : Math.round(size)}`;
}

function formatValue(value: number | null, format: StudyFormat): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (format === "price") return money(value);
  if (format === "index") return value.toFixed(1);
  if (format === "percent") return pct(value);
  return compact(value);
}

/** Percent change from the overlay's own first close, so any two listings share an axis. */
function overlayLine(points: ChartOverlay["points"]) {
  const base = points.length ? points[0].close : 0;
  if (!base) return [];
  return points.map((point) => ({
    time: point.date,
    value: ((point.close - base) / base) * 100,
  }));
}

function Legend({ row }: { row: ReadoutRow | null }) {
  if (!row) {
    return <div className="text-[11px] text-[var(--muted-foreground)]">No sessions loaded</div>;
  }
  const tone =
    row.changePct === null
      ? "text-[var(--foreground)]"
      : row.changePct >= 0
        ? "text-[var(--up)]"
        : "text-[var(--down)]";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums">
      <span className="font-semibold text-[var(--foreground)]">{row.date}</span>
      <span className="text-[var(--muted-foreground)]">
        O <span className="text-[var(--foreground)]">{money(row.open)}</span>
      </span>
      <span className="text-[var(--muted-foreground)]">
        H <span className="text-[var(--foreground)]">{money(row.high)}</span>
      </span>
      <span className="text-[var(--muted-foreground)]">
        L <span className="text-[var(--foreground)]">{money(row.low)}</span>
      </span>
      <span className="text-[var(--muted-foreground)]">
        C <span className={tone}>{money(row.close)}</span>
      </span>
      <span className={tone}>{pct(row.changePct)}</span>
      {row.studies.map((study) => (
        <span
          key={study.title}
          style={study.color ? { color: study.color } : undefined}
          className={study.color ? undefined : "text-[var(--muted-foreground)]"}
        >
          {study.title}{" "}
          <span className="text-[var(--foreground)]">
            {formatValue(study.value, study.format)}
          </span>
        </span>
      ))}
      {row.overlays.map((overlay, index) => (
        <span key={overlay.symbol} style={{ color: OVERLAY_COLORS[index % OVERLAY_COLORS.length] }}>
          {overlay.symbol} {pct(overlay.value)}
        </span>
      ))}
    </div>
  );
}

export function CandleChart({
  candles,
  settings,
  overlays = [],
  levels = NO_LEVELS,
  height = 420,
  className,
}: {
  candles: Candle[];
  settings: ChartSettings;
  overlays?: ChartOverlay[];
  /** Price lines on the price pane, labelled (POC / VAH / VAL). */
  levels?: ChartLevel[];
  height?: number;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const lwcRef = useRef<typeof import("lightweight-charts") | null>(null);
  const seriesRef = useRef<ISeriesApi<SeriesType>[]>([]);
  const rowsRef = useRef<Map<string, ReadoutRow>>(new Map());
  const lastRowRef = useRef<ReadoutRow | null>(null);
  const frameRef = useRef("");

  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [row, setRow] = useState<ReadoutRow | null>(null);

  // Daily rows -> the requested timeframe, then the visible window. Studies run
  // over `series` (all bars at this timeframe) and are trimmed to `view`, so a
  // 1M chart still shows an SMA 50 that had 50 sessions to form.
  const series = useMemo(() => resample(candles, settings.timeframe), [candles, settings.timeframe]);
  const view = useMemo(() => clampRange(series.candles, settings.range), [series, settings.range]);
  const computed = useMemo(
    () => computeStudies(series.candles, view, settings.studies),
    [series, view, settings.studies],
  );
  const overlayLists = useMemo(
    () => overlays.filter((overlay) => overlay.points.length > 1),
    [overlays],
  );

  // Mount: load the library and create the chart once.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let chart: IChartApi | null = null;

    const onCrosshair = (param: MouseEventParams<Time>) => {
      if (!param.point || !param.time) {
        setRow(lastRowRef.current);
        return;
      }
      setRow(rowsRef.current.get(String(param.time)) ?? lastRowRef.current);
    };

    void import("lightweight-charts")
      .then((lwc) => {
        if (disposed) return;
        chart = lwc.createChart(host, {
          autoSize: true,
          layout: {
            background: { type: lwc.ColorType.Solid, color: "transparent" },
            textColor: AXIS,
            attributionLogo: false,
            panes: { separatorColor: BORDER, separatorHoverColor: "#363a45" },
          },
          grid: { vertLines: { color: GRID }, horzLines: { color: GRID } },
          crosshair: {
            mode: lwc.CrosshairMode.Normal,
            vertLine: { color: "#5d6475", labelBackgroundColor: "#363a45" },
            horzLine: { color: "#5d6475", labelBackgroundColor: "#363a45" },
          },
          rightPriceScale: { borderColor: BORDER },
          timeScale: { borderColor: BORDER, rightOffset: 4, minBarSpacing: 0.4 },
        });
        chart.subscribeCrosshairMove(onCrosshair);
        lwcRef.current = lwc;
        chartRef.current = chart;
        setReady(true);
      })
      .catch(() => {
        if (!disposed) setFailed("The charting library could not load in this browser.");
      });

    return () => {
      disposed = true;
      chart?.remove();
      chartRef.current = null;
      lwcRef.current = null;
      seriesRef.current = [];
      frameRef.current = "";
      setReady(false);
    };
  }, []);

  // Rebuild: any change to data or settings redraws every series.
  useEffect(() => {
    const chart = chartRef.current;
    const lwc = lwcRef.current;
    if (!ready || !chart || !lwc) return;

    const dates = view.map((candle) => candle.trading_date);

    /** One legend entry per series that asked to be in it. */
    const legendSeries: { series: StudySeries; studyTitle: string }[] = [];
    for (const study of computed) {
      for (const line of study.series) {
        if (!line.legend) continue;
        legendSeries.push({
          series: line,
          studyTitle: study.series.length > 1 ? line.title : study.def.short,
        });
      }
    }

    // Readout rows, so the legend can show the exact session under the crosshair.
    const rows = new Map<string, ReadoutRow>();
    view.forEach((candle, index) => {
      const previous = index > 0 ? view[index - 1].close : 0;
      rows.set(candle.trading_date, {
        date: candle.trading_date,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        changePct: previous ? ((candle.close - previous) / previous) * 100 : null,
        volume: candle.volume,
        studies: legendSeries.map(({ series: line, studyTitle }) => ({
          title: studyTitle,
          value: line.values[index] ?? null,
          color: line.color ?? (line.bars ? null : MUTED),
          format: line.format,
        })),
        overlays: overlayLists.map((overlay) => {
          const point = overlay.points.find((item) => item.date === candle.trading_date);
          const base = overlay.points.length ? overlay.points[0].close : 0;
          return {
            symbol: overlay.symbol,
            value: point && base ? ((point.close - base) / base) * 100 : null,
          };
        }),
      });
    });
    rowsRef.current = rows;
    const lastRow = rows.get(dates[dates.length - 1] ?? "") ?? null;
    lastRowRef.current = lastRow;
    setRow(lastRow);

    const heldRange = chart.timeScale().getVisibleLogicalRange();
    seriesRef.current.forEach((seriesApi) => chart.removeSeries(seriesApi));
    seriesRef.current = [];
    if (view.length === 0) return;

    const created: ISeriesApi<SeriesType>[] = [];

    const ohlc = view.map((candle) => ({
      time: candle.trading_date,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
    }));
    const closesOnly = view.map((candle) => ({ time: candle.trading_date, value: candle.close }));

    if (settings.type === "candles") {
      const seriesApi = chart.addSeries(
        lwc.CandlestickSeries,
        { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN },
        0,
      );
      seriesApi.setData(ohlc);
      created.push(seriesApi);
    } else if (settings.type === "bars") {
      const seriesApi = chart.addSeries(lwc.BarSeries, { upColor: UP, downColor: DOWN }, 0);
      seriesApi.setData(ohlc);
      created.push(seriesApi);
    } else if (settings.type === "area") {
      const seriesApi = chart.addSeries(
        lwc.AreaSeries,
        {
          lineColor: UP,
          topColor: "rgba(38, 166, 154, 0.35)",
          bottomColor: "rgba(38, 166, 154, 0.02)",
          lineWidth: 2,
        },
        0,
      );
      seriesApi.setData(closesOnly);
      created.push(seriesApi);
    } else {
      const seriesApi = chart.addSeries(lwc.LineSeries, { color: UP, lineWidth: 2 }, 0);
      seriesApi.setData(closesOnly);
      created.push(seriesApi);
    }
    const [priceSeries] = created;

    const line = (
      pane: number,
      data: { time: string; value: number }[],
      color: string,
      width: LineWidth = 1,
    ) => {
      const seriesApi = chart.addSeries(
        lwc.LineSeries,
        { color, lineWidth: width, priceLineVisible: false },
        pane,
      );
      seriesApi.setData(data);
      created.push(seriesApi);
      return seriesApi;
    };

    /** Histogram series, coloured bar by bar from the study's own rule. */
    const bars = (pane: number, barsOf: StudySeries) => {
      const colors = barsOf.bars;
      const seriesApi = chart.addSeries(
        lwc.HistogramSeries,
        {
          priceLineVisible: false,
          lastValueVisible: false,
          // Share the axis formatting with the number the pipeline stores.
          ...(barsOf.format === "volume" ? { priceFormat: { type: "volume" as const } } : {}),
        },
        pane,
      );
      seriesApi.setData(
        view
          .map((candle, index) => {
            const value = barsOf.values[index];
            if (value === null || !Number.isFinite(value)) return null;
            const positive =
              colors?.by === "direction" ? candle.close >= candle.open : value >= 0;
            return {
              time: candle.trading_date,
              value,
              color: positive ? colors?.up ?? UP : colors?.down ?? DOWN,
            };
          })
          .filter((point): point is { time: string; value: number; color: string } => point !== null),
      );
      created.push(seriesApi);
      return seriesApi;
    };

    /**
     * Compare lines are percent change from the first session in view, drawn on
     * their own hidden scale. Putting them on the price scale would squash the
     * candles into a strip at the top of the pane; the values are read from the
     * legend instead of an axis.
     */
    const compareLine = (data: { time: string; value: number }[], color: string) => {
      const seriesApi = chart.addSeries(
        lwc.LineSeries,
        {
          color,
          lineWidth: 1,
          priceScaleId: COMPARE_SCALE,
          priceLineVisible: false,
          lastValueVisible: false,
        },
        0,
      );
      seriesApi.setData(data);
      created.push(seriesApi);
    };

    const markTone = (tone: "up" | "down" | "neutral") =>
      tone === "up"
        ? "rgba(38,166,154,0.55)"
        : tone === "down"
          ? "rgba(239,83,80,0.55)"
          : "rgba(120,123,134,0.6)";

    // Overlays go on the price pane, panes stack below in registry order.
    let pane = 1;
    for (const study of computed) {
      if (study.def.place === "overlay") {
        for (const seriesLine of study.series) {
          if (!seriesLine.color) continue;
          line(0, toLine(dates, seriesLine.values), seriesLine.color, seriesLine.width ?? 1);
        }
        continue;
      }
      const target = pane;
      pane += 1;
      let anchored: ISeriesApi<SeriesType> | null = null;
      for (const seriesLine of study.series) {
        if (seriesLine.bars) {
          bars(target, seriesLine);
        } else if (seriesLine.color) {
          anchored = line(target, toLine(dates, seriesLine.values), seriesLine.color, seriesLine.width ?? 1);
        }
      }
      if (!anchored) continue;
      for (const mark of study.def.marks ?? []) {
        anchored.createPriceLine({
          price: mark.value,
          color: markTone(mark.tone),
          lineWidth: 1,
          lineStyle: lwc.LineStyle.Dotted,
          axisLabelVisible: true,
          title: mark.label,
        });
      }
      if (study.def.zero) {
        anchored.createPriceLine({
          price: 0,
          color: "rgba(120,123,134,0.6)",
          lineWidth: 1,
          lineStyle: lwc.LineStyle.Dashed,
          axisLabelVisible: false,
          title: "",
        });
      }
      anchored.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.12 } });
    }

    overlayLists.forEach((overlay, index) => {
      compareLine(overlayLine(overlay.points), OVERLAY_COLORS[index % OVERLAY_COLORS.length]);
    });

    if (priceSeries) {
      const last = view[view.length - 1];
      priceSeries.createPriceLine({
        price: last.close,
        color: last.close >= last.open ? UP : DOWN,
        lineWidth: 1,
        lineStyle: lwc.LineStyle.Dashed,
        axisLabelVisible: true,
        title: "",
      });
      // Profile levels are measured over this same window, so every one of them is a
      // price the candles actually reached. They share the price pane rather than a
      // scale of their own because they *are* prices.
      for (const level of levels) {
        if (!Number.isFinite(level.price)) continue;
        priceSeries.createPriceLine({
          price: level.price,
          color: level.color,
          lineWidth: 1,
          lineStyle: lwc.LineStyle.Solid,
          axisLabelVisible: true,
          title: level.label,
        });
      }
      priceSeries.priceScale().applyOptions({
        mode: settings.log ? lwc.PriceScaleMode.Logarithmic : lwc.PriceScaleMode.Normal,
        scaleMargins: overlayLists.length > 0 ? { top: 0.06, bottom: 0.52 } : { top: 0.08, bottom: 0.08 },
      });
    }
    if (overlayLists.length > 0) {
      chart.panes()[0].priceScale(COMPARE_SCALE).applyOptions({
        visible: false,
        scaleMargins: { top: 0.55, bottom: 0.04 },
      });
    }

    seriesRef.current = created;

    // Panes share the container by weight, not by pixel: the price pane gets the
    // height the caller asked for and each study pane gets STUDY_PANE_HEIGHT,
    // because the container itself was sized with containerHeight(). setHeight()
    // alone is ignored while the panes are still being laid out.
    const panes = chart.panes();
    if (panes.length > 1) {
      panes[0].setStretchFactor(Math.max(1, height / STUDY_PANE_HEIGHT));
      for (let index = 1; index < panes.length; index += 1) {
        panes[index].setStretchFactor(1);
      }
    }

    const frame = `${settings.timeframe}|${settings.range}|${dates[0]}|${dates[dates.length - 1]}`;
    if (frame === frameRef.current && heldRange) chart.timeScale().setVisibleLogicalRange(heldRange);
    else {
      chart.timeScale().fitContent();
      frameRef.current = frame;
    }
  }, [ready, view, computed, settings, overlayLists, levels, height]);

  const total = containerHeight(height, settings.studies);

  return (
    <div className={className}>
      <div className="mb-2 min-h-[18px]">
        <Legend row={row} />
      </div>
      {failed && <p className="mb-2 text-xs text-[var(--down)]">{failed}</p>}
      <div className="relative" style={{ height: total }}>
        <div ref={hostRef} className="absolute inset-0" />
        {!failed && view.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-[var(--muted-foreground)]">
            No sessions in the store for this symbol — run jobs.update_prices, then jobs.update_status.
          </div>
        )}
      </div>
      {!failed && view.length > 0 && settings.timeframe !== "1d" && (
        <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">{describeSeries(series)}</p>
      )}
    </div>
  );
}
