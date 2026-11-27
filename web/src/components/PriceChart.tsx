import { useEffect, useMemo, useRef, useState } from 'react';
import {
  RETAILERS,
  type DealItem,
  type HistoryPoint,
  type ProductHistory,
  type RetailerId,
} from '../../../shared/types';

export interface PriceChartProps {
  history: ProductHistory | null;
  loading: boolean;
  deal: DealItem;
}

type RangeKey = '30d' | '90d' | '1y' | 'All';

const RANGES: ReadonlyArray<{ key: RangeKey; label: string; days: number | null }> = [
  { key: '30d', label: '30d', days: 30 },
  { key: '90d', label: '90d', days: 90 },
  { key: '1y', label: '1y', days: 365 },
  { key: 'All', label: 'All', days: null },
];

const SVG_W = 520;
const SVG_H = 230;
const PAD = { top: 22, right: 14, bottom: 28, left: 54 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;

function formatAud(amount: number): string {
  const isWhole = Math.abs(amount - Math.round(amount)) < 0.005;
  return new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(amount);
}

function parseIsoDateUtc(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return 0;
  return Date.UTC(y, m - 1, d);
}

function formatShortDate(dateStr: string): string {
  const ms = parseIsoDateUtc(dateStr);
  if (!ms) return dateStr;
  return new Intl.DateTimeFormat('en-AU', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(ms));
}

function formatFullDate(dateStr: string): string {
  const ms = parseIsoDateUtc(dateStr);
  if (!ms) return dateStr;
  return new Intl.DateTimeFormat('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(ms));
}

function computeNiceScale(minVal: number, maxVal: number): {
  yMin: number;
  yMax: number;
  ticks: number[];
} {
  const span = Math.max(maxVal - minVal, maxVal * 0.12, 20);
  const rawMin = Math.max(0, minVal - span * 0.12);
  const rawMax = maxVal + span * 0.12;
  const roughStep = (rawMax - rawMin) / 4;

  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(roughStep, 1))));
  const residual = roughStep / magnitude;
  let niceUnit = 1;
  if (residual > 5) niceUnit = 10;
  else if (residual > 2.5) niceUnit = 5;
  else if (residual > 2) niceUnit = 2.5;
  else if (residual > 1) niceUnit = 2;

  const step = Math.max(5, Math.round(niceUnit * magnitude));
  const yMin = Math.max(0, Math.floor(rawMin / step) * step);
  const yMax = Math.ceil(rawMax / step) * step;

  const ticks: number[] = [];
  for (let v = yMin; v <= yMax + step * 0.01; v += step) {
    ticks.push(Math.round(v));
  }
  return { yMin, yMax: ticks[ticks.length - 1] ?? yMax, ticks };
}

export function PriceChart({ history, loading, deal }: PriceChartProps) {
  const [range, setRange] = useState<RangeKey>('90d');
  const [disabledStores, setDisabledStores] = useState<Set<RetailerId>>(new Set());
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const hitAreaRef = useRef<SVGRectElement | null>(null);

  useEffect(() => {
    setDisabledStores(new Set());
    setHoverIndex(null);
  }, [deal.id]);

  const sortedPoints = useMemo<HistoryPoint[]>(() => {
    if (!history || history.points.length === 0) return [];
    return [...history.points].sort((a, b) => a.date.localeCompare(b.date));
  }, [history]);

  const isMultiDay = !loading && sortedPoints.length > 1;

  // Stores with at least one price in history, or current verified stores on Day 1
  const storePills = useMemo(() => {
    if (sortedPoints.length > 1) {
      return RETAILERS.filter((r) =>
        sortedPoints.some((pt) => typeof pt.prices[r.id] === 'number')
      );
    }
    const verifiedIds = new Set(
      deal.offers
        .filter((o) => !o.isSearchFallback && o.price !== null)
        .map((o) => o.retailerId)
    );
    return RETAILERS.filter((r) => verifiedIds.has(r.id));
  }, [sortedPoints, deal.offers]);

  const filteredPoints = useMemo<HistoryPoint[]>(() => {
    if (sortedPoints.length === 0) return [];
    const selectedRange = RANGES.find((r) => r.key === range);
    if (!selectedRange || selectedRange.days === null) return sortedPoints;

    const latestMs = parseIsoDateUtc(sortedPoints[sortedPoints.length - 1].date);
    if (!latestMs) return sortedPoints;
    const cutoffMs = latestMs - selectedRange.days * 86_400_000;
    return sortedPoints.filter((pt) => parseIsoDateUtc(pt.date) >= cutoffMs);
  }, [sortedPoints, range]);

  const enabledStores = useMemo(
    () => storePills.filter((s) => !disabledStores.has(s.id)),
    [storePills, disabledStores]
  );

  const toggleStore = (id: RetailerId) => {
    setDisabledStores((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const rrpValue = history && history.rrp > 0 ? history.rrp : deal.rrp;

  const chartData = useMemo(() => {
    if (filteredPoints.length === 0) return null;

    const values: number[] = [];
    if (rrpValue > 0) values.push(rrpValue);

    for (const pt of filteredPoints) {
      for (const store of enabledStores) {
        const price = pt.prices[store.id];
        if (typeof price === 'number') {
          values.push(price);
        }
      }
    }

    if (values.length === 0) {
      values.push(deal.bestPrice, Math.max(deal.rrp, deal.bestPrice));
    }

    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const { yMin, yMax, ticks } = computeNiceScale(minVal, maxVal);
    const yRange = Math.max(1, yMax - yMin);

    const xAt = (idx: number) =>
      filteredPoints.length > 1
        ? PAD.left + (idx / (filteredPoints.length - 1)) * PLOT_W
        : PAD.left + PLOT_W / 2;

    const yAt = (price: number) => PAD.top + (1 - (price - yMin) / yRange) * PLOT_H;

    const series = enabledStores.map((store) => {
      let path = '';
      let inSeg = false;
      const isolatedDots: Array<{ x: number; y: number; key: string }> = [];

      for (let i = 0; i < filteredPoints.length; i++) {
        const price = filteredPoints[i].prices[store.id];
        if (typeof price === 'number') {
          const x = xAt(i);
          const y = yAt(price);
          if (!inSeg) {
            path += `${path ? ' ' : ''}M ${x.toFixed(1)} ${y.toFixed(1)}`;
            inSeg = true;
          } else {
            path += ` H ${x.toFixed(1)} V ${y.toFixed(1)}`;
          }

          const prevHas = i > 0 && typeof filteredPoints[i - 1].prices[store.id] === 'number';
          const nextHas =
            i < filteredPoints.length - 1 &&
            typeof filteredPoints[i + 1].prices[store.id] === 'number';
          if (!prevHas && !nextHas) {
            isolatedDots.push({ x, y, key: `${store.id}-${i}` });
          }
        } else {
          inSeg = false;
        }
      }

      return { store, path, isolatedDots };
    });

    // Select up to 5 evenly spaced X-axis ticks
    const xTickIndices: number[] = [];
    const total = filteredPoints.length;
    if (total === 1) {
      xTickIndices.push(0);
    } else {
      const tickCount = Math.min(5, total);
      for (let t = 0; t < tickCount; t++) {
        const idx = Math.round((t * (total - 1)) / (tickCount - 1));
        if (!xTickIndices.includes(idx)) xTickIndices.push(idx);
      }
    }

    return { yMin, yMax, ticks, xAt, yAt, series, xTickIndices };
  }, [filteredPoints, enabledStores, rrpValue, deal.bestPrice, deal.rrp]);

  const handlePointerMove = (clientX: number) => {
    if (!hitAreaRef.current || filteredPoints.length === 0) return;
    const rect = hitAreaRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx =
      filteredPoints.length > 1 ? Math.round(ratio * (filteredPoints.length - 1)) : 0;
    setHoverIndex(idx);
  };

  if (loading && !history) {
    return (
      <div className="chart-card">
        <div className="chart-state-box">Loading price trend history...</div>
      </div>
    );
  }

  // Day-1 graceful empty state
  if (!isMultiDay) {
    const safeRrp = deal.rrp > 0 ? deal.rrp : deal.bestPrice;
    const maxBar = Math.max(safeRrp, deal.bestPrice, 1);
    const rrpPct = Math.round((safeRrp / maxBar) * 100);
    const bestPct = Math.max(8, Math.round((deal.bestPrice / maxBar) * 100));

    return (
      <div className="chart-card">
        {storePills.length > 0 && (
          <div className="chart-store-toggles" aria-label="Tracked stores">
            {storePills.map((store) => (
              <span key={store.id} className="chart-store-pill">
                <span
                  className="chart-store-dot"
                  style={{ backgroundColor: store.color }}
                  aria-hidden="true"
                />
                <span>{store.label}</span>
              </span>
            ))}
          </div>
        )}

        <div className="chart-day1-frame">
          <div className="chart-day1-bars">
            <div className="chart-day1-bar-row">
              <div className="chart-day1-bar-meta">
                <span className="chart-day1-bar-label">RRP</span>
                <span className="chart-day1-bar-value">{formatAud(safeRrp)}</span>
              </div>
              <div className="chart-day1-track">
                <div
                  className="chart-day1-fill chart-day1-fill--rrp"
                  style={{ width: `${rrpPct}%` }}
                />
              </div>
            </div>

            <div className="chart-day1-bar-row">
              <div className="chart-day1-bar-meta">
                <span className="chart-day1-bar-label">Current Best</span>
                <span className="chart-day1-bar-value chart-day1-bar-value--best">
                  {formatAud(deal.bestPrice)}
                </span>
              </div>
              <div className="chart-day1-track">
                <div
                  className="chart-day1-fill chart-day1-fill--best"
                  style={{ width: `${bestPct}%` }}
                />
              </div>
            </div>
          </div>

          <p className="chart-day1-note">
            Day 1 of tracking — multi-day trend lines build automatically after each daily 6:00 AM
            AEST update.
          </p>
        </div>
      </div>
    );
  }

  const activePoint =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < filteredPoints.length
      ? filteredPoints[hoverIndex]
      : null;

  const crosshairX =
    hoverIndex !== null && chartData ? chartData.xAt(hoverIndex) : null;
  const tooltipOnLeft =
    crosshairX !== null ? crosshairX / SVG_W > 0.56 : false;

  return (
    <div className="chart-card">
      <div className="chart-controls">
        <div className="chart-range-pills" role="group" aria-label="Chart date range">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={`chart-range-btn${range === r.key ? ' chart-range-btn--active' : ''}`}
              onClick={() => {
                setRange(r.key);
                setHoverIndex(null);
              }}
              aria-pressed={range === r.key}
            >
              {r.label}
            </button>
          ))}
        </div>

        <div className="chart-store-toggles" role="group" aria-label="Toggle stores on chart">
          {storePills.map((store) => {
            const enabled = !disabledStores.has(store.id);
            return (
              <button
                key={store.id}
                type="button"
                className={`chart-store-pill${enabled ? '' : ' chart-store-pill--off'}`}
                onClick={() => toggleStore(store.id)}
                aria-pressed={enabled}
              >
                <span
                  className="chart-store-dot"
                  style={{ backgroundColor: store.color }}
                  aria-hidden="true"
                />
                <span>{store.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {!chartData ? (
        <div className="chart-state-box">
          No price points recorded in the selected range. Try a wider timeframe.
        </div>
      ) : (
        <div className="chart-svg-wrap">
          <svg
            className="chart-svg"
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            role="img"
            aria-label={`Price trend chart for ${deal.title}`}
          >
            {/* Horizontal grid lines + Y-axis labels */}
            {chartData.ticks.map((tick) => {
              const y = chartData.yAt(tick);
              return (
                <g key={tick}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={SVG_W - PAD.right}
                    y2={y}
                    className="chart-grid-line"
                  />
                  <text
                    x={PAD.left - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="chart-axis-text"
                  >
                    {formatAud(tick)}
                  </text>
                </g>
              );
            })}

            {/* Dashed RRP reference line */}
            {rrpValue > 0 && (
              <g>
                <line
                  x1={PAD.left}
                  y1={chartData.yAt(rrpValue)}
                  x2={SVG_W - PAD.right}
                  y2={chartData.yAt(rrpValue)}
                  className="chart-rrp-line"
                />
                <text
                  x={SVG_W - PAD.right}
                  y={Math.max(12, chartData.yAt(rrpValue) - 5)}
                  textAnchor="end"
                  className="chart-rrp-label"
                >
                  RRP {formatAud(rrpValue)}
                </text>
              </g>
            )}

            {/* Step-line paths per enabled store */}
            {chartData.series.map(({ store, path, isolatedDots }) => (
              <g key={store.id}>
                {path && (
                  <path
                    d={path}
                    fill="none"
                    stroke={store.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {isolatedDots.map((dot) => (
                  <circle
                    key={dot.key}
                    cx={dot.x}
                    cy={dot.y}
                    r={3}
                    fill={store.color}
                  />
                ))}
              </g>
            ))}

            {/* X-axis date ticks */}
            {chartData.xTickIndices.map((idx, i) => {
              const x = chartData.xAt(idx);
              const anchor =
                chartData.xTickIndices.length === 1
                  ? 'middle'
                  : i === 0
                    ? 'start'
                    : i === chartData.xTickIndices.length - 1
                      ? 'end'
                      : 'middle';
              return (
                <text
                  key={filteredPoints[idx].date}
                  x={x}
                  y={SVG_H - 6}
                  textAnchor={anchor}
                  className="chart-axis-text"
                >
                  {formatShortDate(filteredPoints[idx].date)}
                </text>
              );
            })}

            {/* Hover crosshair & active points */}
            {activePoint && crosshairX !== null && (
              <g>
                <line
                  x1={crosshairX}
                  y1={PAD.top}
                  x2={crosshairX}
                  y2={PAD.top + PLOT_H}
                  className="chart-crosshair"
                />
                {enabledStores.map((store) => {
                  const price = activePoint.prices[store.id];
                  if (typeof price !== 'number') return null;
                  return (
                    <circle
                      key={store.id}
                      cx={crosshairX}
                      cy={chartData.yAt(price)}
                      r={4.2}
                      fill={store.color}
                      stroke="var(--bg-color)"
                      strokeWidth={1.5}
                      pointerEvents="none"
                    />
                  );
                })}
              </g>
            )}

            {/* Interactive pointer capture layer */}
            <rect
              ref={hitAreaRef}
              x={PAD.left}
              y={PAD.top}
              width={PLOT_W}
              height={PLOT_H}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onPointerMove={(e) => handlePointerMove(e.clientX)}
              onPointerDown={(e) => handlePointerMove(e.clientX)}
              onPointerLeave={() => setHoverIndex(null)}
            />
          </svg>

          {activePoint && crosshairX !== null && (
            <div
              className="chart-tooltip"
              style={
                tooltipOnLeft
                  ? { right: `${Math.min(82, ((SVG_W - crosshairX) / SVG_W) * 100 + 3)}%` }
                  : { left: `${Math.min(72, (crosshairX / SVG_W) * 100 + 3)}%` }
              }
            >
              <div className="chart-tooltip-date">{formatFullDate(activePoint.date)}</div>
              {enabledStores.some((s) => typeof activePoint.prices[s.id] === 'number') ? (
                enabledStores.map((store) => {
                  const price = activePoint.prices[store.id];
                  if (typeof price !== 'number') return null;
                  return (
                    <div key={store.id} className="chart-tooltip-row">
                      <span className="chart-tooltip-store">
                        <span
                          className="chart-store-dot"
                          style={{ backgroundColor: store.color }}
                          aria-hidden="true"
                        />
                        <span>{store.label}</span>
                      </span>
                      <span className="chart-tooltip-price">{formatAud(price)}</span>
                    </div>
                  );
                })
              ) : (
                <div className="chart-tooltip-row">
                  <span className="chart-tooltip-store">Best tracked</span>
                  <span className="chart-tooltip-price">
                    {formatAud(activePoint.bestPrice)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default PriceChart;
