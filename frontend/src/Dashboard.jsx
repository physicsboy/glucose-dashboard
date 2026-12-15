import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Activity,
  Upload,
  Calendar,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  Droplets,
  ChevronLeft,
  ChevronRight,
  Info,
  Utensils,
  Syringe,
  RefreshCw,
  Wifi,
  WifiOff,
  Settings,
  X,
  Clock,
  ArrowUp,
  ArrowUpRight,
  ArrowRight,
  ArrowDownRight,
  ArrowDown,
} from 'lucide-react';

// --- Constants & Clinical Thresholds (mg/dL canonical internal storage) ---
const MGDL_TO_MMOL = 1 / 18.0182;
const MMOL_TO_MGDL = 18.0182;
const VALID_THEMES = ['color', 'contrast', 'trmnl'];

const THRESHOLDS = {
  VERY_LOW: 54,   // < 3.0 mmol/L
  LOW: 70,        // < 3.9 mmol/L
  HIGH: 180,      // > 10.0 mmol/L
  VERY_HIGH: 250, // > 13.9 mmol/L
};

const TREND_META = {
  1: { label: 'Falling rapidly', Icon: ArrowDown, colorClass: 'text-rose-700 bg-rose-50 border-rose-200' },
  2: { label: 'Falling', Icon: ArrowDownRight, colorClass: 'text-amber-700 bg-amber-50 border-amber-200' },
  3: { label: 'Steady', Icon: ArrowRight, colorClass: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
  4: { label: 'Rising', Icon: ArrowUpRight, colorClass: 'text-amber-700 bg-amber-50 border-amber-200' },
  5: { label: 'Rising rapidly', Icon: ArrowUp, colorClass: 'text-rose-700 bg-rose-50 border-rose-200' },
};

function getCapabilities(theme) {
  const isColor = theme === 'color';
  const isTrmnl = theme === 'trmnl';
  const isEink = theme === 'contrast' || isTrmnl;
  return {
    theme,
    isColor,
    isEink,
    isTrmnl,
    isInteractive: !isTrmnl,
    showAnimations: isColor,
  };
}

function normalizeTrendArrow(rawTrend) {
  if (rawTrend == null) return 3;
  if (typeof rawTrend === 'number' && rawTrend >= 1 && rawTrend <= 5) return rawTrend;
  const str = String(rawTrend).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (str.includes('singledown') || str.includes('rapidlyfalling') || str === '1') return 1;
  if (str.includes('fortyfivedown') || str.includes('falling') || str === '2') return 2;
  if (str.includes('flat') || str.includes('steady') || str === '3') return 3;
  if (str.includes('fortyfiveup') || str.includes('rising') || str === '4') return 4;
  if (str.includes('singleup') || str.includes('rapidlyrising') || str === '5') return 5;
  return 3;
}

function parseTimestampFlexible(rawTs) {
  if (rawTs instanceof Date) return rawTs.getTime();
  if (typeof rawTs === 'number') return rawTs > 1e12 ? rawTs : rawTs * 1000;
  if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    const dmy = trimmed.match(
      /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/
    );
    if (dmy) {
      const [, d, mo, y, h, mi, s = '0'] = dmy;
      return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).getTime();
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

// --- Demo Data Generator ---
function generateDemoData(days = 14) {
  const readings = [];
  const insulinDoses = [];
  const events = [];
  const now = new Date();
  now.setMinutes(Math.floor(now.getMinutes() / 15) * 15, 0, 0);

  const totalPoints = days * 96;
  let seed = 42;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = totalPoints; i >= 0; i--) {
    const ts = new Date(now.getTime() - i * 15 * 60 * 1000);
    const hour = ts.getHours() + ts.getMinutes() / 60;
    const dayIdx = Math.floor(i / 96);

    let base = 112;
    if (hour >= 4 && hour <= 7.5) base += 24 * Math.sin(((hour - 4) / 3.5) * Math.PI);
    if (hour >= 7.5 && hour <= 10.5) base += 52 * Math.exp(-Math.pow((hour - 8.7) / 0.85, 2));
    if (hour >= 12.5 && hour <= 15.5) {
      base += (dayIdx % 3 === 0 ? 78 : 44) * Math.exp(-Math.pow((hour - 13.8) / 0.95, 2));
    }
    if (hour >= 18.5 && hour <= 22) {
      base += (dayIdx % 4 === 1 ? 86 : 48) * Math.exp(-Math.pow((hour - 19.8) / 1.05, 2));
    }

    const mgdl = Math.round(Math.max(44, Math.min(315, base + (rand() - 0.5) * 20)));
    readings.push({ timestamp: ts.getTime(), mgdl });

    if (ts.getMinutes() === 0 && (ts.getHours() === 8 || ts.getHours() === 13 || ts.getHours() === 19)) {
      const u = ts.getHours() === 19 ? 6 : 4;
      insulinDoses.push({ timestamp: ts.getTime(), units: u, kind: 'rapid' });
      events.push({ timestamp: ts.getTime(), kind: 'insulin', label: `${u}u Rapid` });
      if (rand() > 0.35) {
        events.push({
          timestamp: ts.getTime(),
          kind: 'carbs',
          label: ts.getHours() === 8 ? '45g Carbs' : ts.getHours() === 13 ? '60g Carbs' : '55g Carbs',
        });
      }
    }
  }

  return {
    readings,
    insulinDoses,
    events,
    patientName: 'Demo Sensor',
    source: 'Demo',
    liveMeta: {
      latestReading: {
        mgdl: readings[readings.length - 1].mgdl,
        timestamp: readings[readings.length - 1].timestamp,
        trendArrow: 3,
      },
    },
  };
}

// --- Client LibreView CSV Parser (Glucose + Insulin) ---
function parseLibreCSV(csvText) {
  const lines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);

  let headerIdx = -1;
  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    if (lines[i].includes('Device Timestamp') && lines[i].includes('Record Type')) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) throw new Error('Could not find LibreView header row.');

  const splitCSVRow = (row) => {
    const res = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === ',' && !inQuotes) {
        res.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    res.push(cur.trim());
    return res;
  };

  const headers = splitCSVRow(lines[headerIdx]);
  const tsCol = headers.findIndex((h) => h.toLowerCase().includes('device timestamp'));
  const typeCol = headers.findIndex((h) => h.toLowerCase().includes('record type'));
  const historicCol = headers.findIndex((h) => h.toLowerCase().includes('historic glucose'));
  const scanCol = headers.findIndex((h) => h.toLowerCase().includes('scan glucose'));
  const rapidCol = headers.findIndex((h) => h.toLowerCase().includes('rapid-acting insulin (units)'));
  const longCol = headers.findIndex((h) => h.toLowerCase().includes('long-acting insulin (units)'));
  const carbsCol = headers.findIndex((h) => h.toLowerCase().includes('carbohydrates (grams)'));

  const sampleGlucoseHeader = headers[historicCol] || headers[scanCol] || '';
  const isMmol = sampleGlucoseHeader.toLowerCase().includes('mmol');

  const readings = [];
  const insulinDoses = [];
  const events = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cols = splitCSVRow(lines[i]);
    const ts = parseTimestampFlexible(cols[tsCol]);
    if (!Number.isFinite(ts)) continue;

    const recType = String(cols[typeCol] ?? '').trim();
    const rawGlucoseStr = (cols[historicCol] || cols[scanCol] || '').trim();
    if (rawGlucoseStr !== '') {
      const gVal = Number(rawGlucoseStr);
      if (Number.isFinite(gVal) && gVal > 0 && (recType === '0' || recType === '1' || recType === '')) {
        readings.push({
          timestamp: ts,
          mgdl: isMmol ? Math.round(gVal * MMOL_TO_MGDL) : Math.round(gVal),
        });
      }
    }

    if (rapidCol !== -1 && cols[rapidCol]) {
      const u = Number(cols[rapidCol]);
      if (Number.isFinite(u) && u > 0) {
        insulinDoses.push({ timestamp: ts, units: u, kind: 'rapid' });
        events.push({ timestamp: ts, kind: 'insulin', label: `${u}u Rapid` });
      }
    }
    if (longCol !== -1 && cols[longCol]) {
      const u = Number(cols[longCol]);
      if (Number.isFinite(u) && u > 0) {
        insulinDoses.push({ timestamp: ts, units: u, kind: 'long' });
        events.push({ timestamp: ts, kind: 'insulin', label: `${u}u Long` });
      }
    }
    if (carbsCol !== -1 && cols[carbsCol]) {
      const g = Number(cols[carbsCol]);
      if (Number.isFinite(g) && g > 0) {
        events.push({ timestamp: ts, kind: 'carbs', label: `${g}g Carbs` });
      }
    }
  }

  readings.sort((a, b) => a.timestamp - b.timestamp);
  insulinDoses.sort((a, b) => a.timestamp - b.timestamp);

  if (readings.length === 0 && insulinDoses.length === 0) {
    throw new Error('No valid glucose readings or insulin doses found in CSV.');
  }

  const latestTs = readings.length ? readings[readings.length - 1].timestamp : insulinDoses[insulinDoses.length - 1].timestamp;
  const latestMgdl = readings.length ? readings[readings.length - 1].mgdl : null;

  return {
    readings,
    insulinDoses,
    events,
    patientName: 'CSV Import',
    source: 'CSV',
    liveMeta: {
      latestReading: {
        mgdl: latestMgdl,
        timestamp: latestTs,
        trendArrow: 3,
      },
    },
  };
}

// --- Normalizer for Proxy Payload ---
function normalizeProxyPayload(payload) {
  const toMgdl = (item) => {
    if (!item) return NaN;
    if (typeof item.ValueInMgPerDl === 'number') return Math.round(item.ValueInMgPerDl);
    const val = Number(item.value ?? item.Value);
    if (!Number.isFinite(val) || val <= 0) return NaN;
    const isMmol = item.GlucoseUnits === 0 || val < 35;
    return isMmol ? Math.round(val * MMOL_TO_MGDL) : Math.round(val);
  };

  const rawHistory = Array.isArray(payload?.history) ? payload.history : [];
  const latestItem = payload?.latest;

  const readingsMap = new Map();
  for (const item of [...rawHistory, ...(latestItem ? [latestItem] : [])]) {
    const ts = parseTimestampFlexible(item?.timestamp ?? item?.Timestamp ?? item?.FactoryTimestamp);
    const mgdl = toMgdl(item);
    if (Number.isFinite(ts) && Number.isFinite(mgdl) && mgdl > 0) {
      readingsMap.set(ts, { timestamp: ts, mgdl });
    }
  }
  const readings = Array.from(readingsMap.values()).sort((a, b) => a.timestamp - b.timestamp);

  const rawInsulin = Array.isArray(payload?.insulinHistory) ? payload.insulinHistory : [];
  const insulinMap = new Map();
  for (const d of rawInsulin) {
    const ts = parseTimestampFlexible(d?.timestamp);
    const units = Number(d?.units);
    if (Number.isFinite(ts) && Number.isFinite(units) && units > 0) {
      insulinMap.set(`${ts}|${d.kind || 'rapid'}|${units}`, {
        timestamp: ts,
        units,
        kind: d.kind || 'rapid',
      });
    }
  }
  const insulinDoses = Array.from(insulinMap.values()).sort((a, b) => a.timestamp - b.timestamp);

  if (readings.length === 0 && insulinDoses.length === 0) {
    throw new Error('Proxy returned no glucose or insulin history yet.');
  }

  const latestTs = latestItem
    ? parseTimestampFlexible(latestItem.timestamp ?? latestItem.Timestamp)
    : readings.length
      ? readings[readings.length - 1].timestamp
      : insulinDoses[insulinDoses.length - 1].timestamp;

  const latestMgdl = latestItem ? toMgdl(latestItem) : readings.length ? readings[readings.length - 1].mgdl : null;

  return {
    readings,
    insulinDoses,
    events: insulinDoses.map((d) => ({
      timestamp: d.timestamp,
      kind: 'insulin',
      label: `${d.units}u ${d.kind === 'long' ? 'Long' : 'Rapid'}`,
    })),
    patientName: 'Live Sensor',
    source: 'Live',
    liveMeta: {
      latestReading: {
        mgdl: latestMgdl,
        timestamp: latestTs,
        trendArrow: normalizeTrendArrow(latestItem?.trend ?? latestItem?.trendType ?? latestItem?.TrendArrow),
      },
      fetchedAt: payload?.fetchedAt ? parseTimestampFlexible(payload.fetchedAt) : Date.now(),
    },
  };
}

// --- Formatting, Stats & Insulin Helpers ---
function formatGlucose(mgdl, unit) {
  if (mgdl == null || Number.isNaN(mgdl)) return '--';
  return unit === 'mmol/L' ? (mgdl * MGDL_TO_MMOL).toFixed(1) : Math.round(mgdl).toString();
}

function formatRelativeAge(ts) {
  if (!ts || !Number.isFinite(ts)) return 'Unknown';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ${diffMin % 60}m ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function rangeStatusLabel(mgdl) {
  if (mgdl == null || Number.isNaN(mgdl)) return 'NO GLUCOSE';
  if (mgdl < THRESHOLDS.VERY_LOW) return 'VERY LOW';
  if (mgdl < THRESHOLDS.LOW) return 'LOW';
  if (mgdl <= THRESHOLDS.HIGH) return 'IN RANGE';
  if (mgdl <= THRESHOLDS.VERY_HIGH) return 'HIGH';
  return 'VERY HIGH';
}

function summarizeInsulinForWindow(doses, startMs, endMs, daysCount) {
  const inWindow = doses.filter((d) => d.timestamp >= startMs && d.timestamp <= endMs);
  const totalUnits = inWindow.reduce((sum, d) => sum + d.units, 0);
  const safeDays = Math.max(1, daysCount);
  return {
    count: inWindow.length,
    totalUnits: Number(Math.round(totalUnits)),
    avgPerDay: Number(Math.round(totalUnits / safeDays)),
    doses: inWindow,
  };
}

function computeStats(readings) {
  if (!readings || readings.length === 0) return null;
  const n = readings.length;
  let sum = 0, veryLow = 0, low = 0, inRange = 0, high = 0, veryHigh = 0;

  for (const r of readings) {
    sum += r.mgdl;
    if (r.mgdl < THRESHOLDS.VERY_LOW) veryLow++;
    else if (r.mgdl < THRESHOLDS.LOW) low++;
    else if (r.mgdl <= THRESHOLDS.HIGH) inRange++;
    else if (r.mgdl <= THRESHOLDS.VERY_HIGH) high++;
    else veryHigh++;
  }

  const mean = sum / n;
  const sd = Math.sqrt(readings.reduce((acc, r) => acc + Math.pow(r.mgdl - mean, 2), 0) / n);
  const cv = (sd / mean) * 100;
  const gmiPercent = 3.31 + 0.02392 * mean;
  const gmiMmolMol = Math.round((gmiPercent - 2.15) * 10.929);

  return {
    count: n,
    mean,
    sd,
    cv,
    gmiPercent,
    gmiMmolMol,
    ranges: {
      veryLow: (veryLow / n) * 100,
      low: (low / n) * 100,
      inRange: (inRange / n) * 100,
      high: (high / n) * 100,
      veryHigh: (veryHigh / n) * 100,
    },
  };
}

function computeAGPBuckets(readings) {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, values: [] }));
  for (const r of readings) {
    buckets[new Date(r.timestamp).getHours()].values.push(r.mgdl);
  }

  const quantile = (sorted, q) => {
    if (sorted.length === 0) return null;
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    return sorted[base + 1] !== undefined
      ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
      : sorted[base];
  };

  return buckets.map((b) => {
    const s = [...b.values].sort((a, c) => a - c);
    return {
      hour: b.hour,
      p05: quantile(s, 0.05),
      p25: quantile(s, 0.25),
      p50: quantile(s, 0.5),
      p75: quantile(s, 0.75),
      p95: quantile(s, 0.95),
    };
  });
}

// --- Unified Trace Chart (Supports Color Hover, E-Ink Interactive Scrubbing, and TRMNL Static) ---
function UnifiedTraceChart({
  readings,
  insulinDoses = [],
  events = [],
  unit,
  caps,
  showInsulinMarkers = false,
  isSingleDay = false,
  height = 240,
}) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const svgRef = useRef(null);

  if (!readings || readings.length === 0) {
    return (
      <div
        className={`h-44 flex items-center justify-center text-sm font-medium ${
          caps.isEink ? 'border-2 border-black bg-white text-black' : 'rounded-xl border border-slate-200 bg-slate-50 text-slate-500'
        }`}
      >
        No glucose readings in this window.
      </div>
    );
  }

  const width = 840;
  const pad = { top: 20, right: 22, bottom: 34, left: 50 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const yMax = 300;
  const yMin = 40;
  const yToPx = (mgdl) => {
    const clamped = Math.max(yMin, Math.min(yMax, mgdl));
    return pad.top + plotH - ((clamped - yMin) / (yMax - yMin)) * plotH;
  };

  const minTs = readings[0].timestamp;
  const maxTs = readings[readings.length - 1].timestamp;
  const spanTs = Math.max(1, maxTs - minTs);
  const xToPx = (ts) => pad.left + ((ts - minTs) / spanTs) * plotW;

  const segments = [];
  let current = [readings[0]];
  for (let i = 1; i < readings.length; i++) {
    if ((readings[i].timestamp - readings[i - 1].timestamp) / 60000 > 45) {
      segments.push(current);
      current = [readings[i]];
    } else {
      current.push(readings[i]);
    }
  }
  segments.push(current);

  const yTicks = unit === 'mmol/L'
    ? [3.9, 7.0, 10.0, 14.0].map((m) => ({ mgdl: m * MMOL_TO_MGDL, label: m.toFixed(1) }))
    : [70, 120, 180, 250].map((m) => ({ mgdl: m, label: String(m) }));

  const xTicks = Array.from({ length: 5 }, (_, i) => {
    const ts = minTs + (spanTs * i) / 4;
    const d = new Date(ts);
    return {
      x: xToPx(ts),
      label: isSingleDay
        ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString([], { month: 'short', day: 'numeric' }),
    };
  });

  const canScrub = caps.isInteractive; // enabled for both 'color' and interactive 'contrast' tablets; off for 'trmnl'

  const handlePointerMove = (e) => {
    if (!canScrub || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const clientX = e.touches?.[0]?.clientX ?? e.clientX;
    if (clientX == null) return;
    const relX = ((clientX - rect.left) / rect.width) * width;
    const targetTs = minTs + ((relX - pad.left) / plotW) * spanTs;

    let best = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < readings.length; i++) {
      const diff = Math.abs(readings[i].timestamp - targetTs);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    }
    setHoverIdx(best);
  };

  const hoveredPoint = canScrub && hoverIdx != null ? readings[hoverIdx] : null;
  const visibleDoses = showInsulinMarkers
    ? insulinDoses.filter((d) => d.timestamp >= minTs && d.timestamp <= maxTs)
    : [];

  const colorDot = (mgdl) => {
    if (mgdl < THRESHOLDS.VERY_LOW) return '#be123c';
    if (mgdl < THRESHOLDS.LOW) return '#e11d48';
    if (mgdl <= THRESHOLDS.HIGH) return '#059669';
    if (mgdl <= THRESHOLDS.VERY_HIGH) return '#d97706';
    return '#ea580c';
  };

  return (
    <div className="relative select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        className={`w-full h-auto block ${canScrub ? 'cursor-crosshair' : ''}`}
        onMouseMove={handlePointerMove}
        onMouseLeave={() => canScrub && setHoverIdx(null)}
        onTouchStart={handlePointerMove}
        onTouchMove={handlePointerMove}
      >
        {caps.isEink && (
          <defs>
            <pattern id="contrast-target-hatch" width="8" height="8" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="8" stroke="#d4d4d8" strokeWidth="1.5" />
            </pattern>
          </defs>
        )}

        {caps.isEink && (
          <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="#ffffff" stroke="#000000" strokeWidth="1.5" />
        )}

        {/* Target range band */}
        <rect
          x={pad.left}
          y={yToPx(THRESHOLDS.HIGH)}
          width={plotW}
          height={yToPx(THRESHOLDS.LOW) - yToPx(THRESHOLDS.HIGH)}
          fill={caps.isColor ? '#10b981' : 'url(#contrast-target-hatch)'}
          fillOpacity={caps.isColor ? '0.09' : '1'}
        />

        {yTicks.map((t, i) => {
          const y = yToPx(t.mgdl);
          const isBound = Math.abs(t.mgdl - THRESHOLDS.LOW) < 2 || Math.abs(t.mgdl - THRESHOLDS.HIGH) < 2;
          return (
            <g key={i}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke={caps.isEink ? '#000000' : isBound ? '#10b981' : '#e2e8f0'}
                strokeWidth={isBound ? 1.4 : 0.8}
                strokeDasharray={isBound ? '5 4' : caps.isEink ? '2 4' : undefined}
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                className={caps.isEink ? 'fill-black text-[12px] font-mono font-bold' : 'fill-slate-400 text-[11px] font-mono'}
              >
                {t.label}
              </text>
            </g>
          );
        })}

        {xTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={t.x}
              x2={t.x}
              y1={pad.top + plotH}
              y2={pad.top + plotH + 5}
              stroke={caps.isEink ? '#000000' : '#cbd5e1'}
              strokeWidth={caps.isEink ? 1.5 : 1}
            />
            <text
              x={t.x}
              y={height - 8}
              textAnchor="middle"
              className={caps.isEink ? 'fill-black text-[12px] font-mono font-semibold' : 'fill-slate-500 text-[11px]'}
            >
              {t.label}
            </text>
          </g>
        ))}

        {/* Insulin markers */}
        {visibleDoses.map((d, idx) => {
          const x = xToPx(d.timestamp);
          const badgeY = pad.top + plotH - 12;
          return (
            <g key={idx}>
              <line
                x1={x}
                x2={x}
                y1={pad.top + 4}
                y2={badgeY}
                stroke={caps.isEink ? '#000000' : '#0284c7'}
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <rect
                x={x - 14}
                y={badgeY - 9}
                width="28"
                height="16"
                rx={caps.isEink ? 0 : 4}
                fill={caps.isEink ? '#000000' : '#e0f2fe'}
                stroke={caps.isEink ? 'none' : '#0284c7'}
                strokeWidth="1"
              />
              <text
                x={x}
                y={badgeY + 2}
                textAnchor="middle"
                fill={caps.isEink ? '#ffffff' : '#0369a1'}
                className="text-[10px] font-mono font-bold"
              >
                {d.units}u
              </text>
            </g>
          );
        })}

        {/* Optional carb markers on 1D color view */}
        {caps.isColor &&
          isSingleDay &&
          events
            .filter((ev) => ev.kind === 'carbs')
            .map((ev, idx) => {
              const x = xToPx(ev.timestamp);
              if (x < pad.left || x > width - pad.right) return null;
              return (
                <g key={idx} transform={`translate(${x}, ${pad.top + 12})`}>
                  <circle r="8" fill="#fef3c7" stroke="#d97706" strokeWidth="1.2" />
                  <text y="3.5" textAnchor="middle" className="text-[9px] font-bold" fill="#b45309">
                    C
                  </text>
                </g>
              );
            })}

        {/* Trace curve */}
        {segments.map((seg, idx) => {
          const d = seg
            .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xToPx(p.timestamp).toFixed(1)} ${yToPx(p.mgdl).toFixed(1)}`)
            .join(' ');
          return (
            <path
              key={idx}
              d={d}
              fill="none"
              stroke={caps.isEink ? '#000000' : '#0f766e'}
              strokeWidth={caps.isEink ? 2.8 : isSingleDay ? 2.4 : 1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}

        {/* Hover / scrub cursor (available in color & interactive contrast) */}
        {hoveredPoint && (
          <g>
            <line
              x1={xToPx(hoveredPoint.timestamp)}
              x2={xToPx(hoveredPoint.timestamp)}
              y1={pad.top}
              y2={pad.top + plotH}
              stroke={caps.isEink ? '#000000' : '#64748b'}
              strokeWidth={caps.isEink ? 1.5 : 1}
              strokeDasharray="3 3"
            />
            <circle
              cx={xToPx(hoveredPoint.timestamp)}
              cy={yToPx(hoveredPoint.mgdl)}
              r="5.5"
              fill={caps.isEink ? '#ffffff' : colorDot(hoveredPoint.mgdl)}
              stroke={caps.isEink ? '#000000' : '#ffffff'}
              strokeWidth="2.5"
            />
          </g>
        )}
      </svg>

      {hoveredPoint && (
        <div
          className={
            caps.isEink
              ? 'pointer-events-none absolute top-2 right-6 bg-white text-black px-3 py-2 border-2 border-black text-xs font-mono'
              : 'pointer-events-none absolute top-2 right-6 bg-slate-900/95 text-white px-3 py-2 rounded-lg shadow-lg text-xs border border-slate-700'
          }
        >
          <div className={caps.isEink ? 'text-neutral-700' : 'text-slate-400'}>
            {new Date(hoveredPoint.timestamp).toLocaleString([], {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
          <div className="text-base font-bold font-mono flex items-baseline gap-1.5">
            <span>{formatGlucose(hoveredPoint.mgdl, unit)}</span>
            <span className="text-xs font-normal">{unit}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// --- 24-Hour AGP Chart ---
function UnifiedAGPChart({ buckets, unit, caps }) {
  const width = 840;
  const height = 220;
  const pad = { top: 18, right: 22, bottom: 32, left: 50 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const yMax = 300;
  const yMin = 40;
  const yToPx = (mgdl) => {
    const clamped = Math.max(yMin, Math.min(yMax, mgdl));
    return pad.top + plotH - ((clamped - yMin) / (yMax - yMin)) * plotH;
  };
  const xToPx = (hour) => pad.left + (hour / 23) * plotW;

  const valid = buckets.filter((b) => b.p50 != null);
  if (valid.length < 4) {
    return (
      <div
        className={`h-44 flex items-center justify-center text-sm font-medium ${
          caps.isEink ? 'border-2 border-black bg-white text-black' : 'rounded-xl border border-slate-200 bg-slate-50 text-slate-400'
        }`}
      >
        Accumulating more hours of data for 24-hour modal day profile.
      </div>
    );
  }

  const buildBandPath = (upperKey, lowerKey) => {
    const topPts = valid.map((b) => `${xToPx(b.hour).toFixed(1)},${yToPx(b[upperKey]).toFixed(1)}`);
    const botPts = [...valid].reverse().map((b) => `${xToPx(b.hour).toFixed(1)},${yToPx(b[lowerKey]).toFixed(1)}`);
    return `M ${topPts.join(' L ')} L ${botPts.join(' L ')} Z`;
  };

  const medianPath = valid
    .map((b, i) => `${i === 0 ? 'M' : 'L'} ${xToPx(b.hour).toFixed(1)} ${yToPx(b.p50).toFixed(1)}`)
    .join(' ');

  const yTicks = unit === 'mmol/L'
    ? [3.9, 7.0, 10.0, 14.0].map((m) => ({ mgdl: m * MMOL_TO_MGDL, label: m.toFixed(1) }))
    : [70, 120, 180, 250].map((m) => ({ mgdl: m, label: String(m) }));

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto block">
      {caps.isEink && (
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="#ffffff" stroke="#000000" strokeWidth="1.5" />
      )}
      {caps.isColor && (
        <rect
          x={pad.left}
          y={yToPx(THRESHOLDS.HIGH)}
          width={plotW}
          height={yToPx(THRESHOLDS.LOW) - yToPx(THRESHOLDS.HIGH)}
          fill="#10b981"
          fillOpacity="0.07"
        />
      )}

      {yTicks.map((t, i) => {
        const y = yToPx(t.mgdl);
        const isBound = Math.abs(t.mgdl - THRESHOLDS.LOW) < 2 || Math.abs(t.mgdl - THRESHOLDS.HIGH) < 2;
        return (
          <g key={i}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y}
              y2={y}
              stroke={caps.isEink ? '#000000' : isBound ? '#10b981' : '#e2e8f0'}
              strokeDasharray={isBound ? '5 4' : caps.isEink ? '2 4' : undefined}
            />
            <text
              x={pad.left - 8}
              y={y + 4}
              textAnchor="end"
              className={caps.isEink ? 'fill-black text-[12px] font-mono font-bold' : 'fill-slate-400 text-[11px] font-mono'}
            >
              {t.label}
            </text>
          </g>
        );
      })}

      <path
        d={buildBandPath('p95', 'p05')}
        fill={caps.isEink ? '#f4f4f5' : '#0284c7'}
        fillOpacity={caps.isEink ? '1' : '0.12'}
        stroke={caps.isEink ? '#52525b' : 'none'}
        strokeWidth={caps.isEink ? '1' : '0'}
        strokeDasharray={caps.isEink ? '3 3' : undefined}
      />
      <path
        d={buildBandPath('p75', 'p25')}
        fill={caps.isEink ? '#d4d4d8' : '#0284c7'}
        fillOpacity={caps.isEink ? '1' : '0.26'}
        stroke={caps.isEink ? '#000000' : 'none'}
        strokeWidth={caps.isEink ? '1.2' : '0'}
      />
      <path
        d={medianPath}
        fill="none"
        stroke={caps.isEink ? '#000000' : '#0369a1'}
        strokeWidth={caps.isEink ? 3 : 2.6}
        strokeLinecap="round"
      />

      {[0, 4, 8, 12, 16, 20, 23].map((h) => (
        <text
          key={h}
          x={xToPx(h)}
          y={height - 10}
          textAnchor="middle"
          className={caps.isEink ? 'fill-black text-[12px] font-mono font-semibold' : 'fill-slate-500 text-[11px]'}
        >
          {String(h).padStart(2, '0')}:00
        </text>
      ))}
    </svg>
  );
}

// --- Connection & Theme Settings Modal ---
function SettingsModal({ isOpen, onClose, config, theme, onChangeTheme, onSave, onImportCSV, onLoadDemo, mode }) {
  const [proxyUrl, setProxyUrl] = useState(config.proxyUrl);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [pollMinutes, setPollMinutes] = useState(config.pollMinutes);
  const [selectedTheme, setSelectedTheme] = useState(theme);
  const fileRef = useRef(null);

  useEffect(() => {
    setProxyUrl(config.proxyUrl);
    setApiKey(config.apiKey);
    setPollMinutes(config.pollMinutes);
    setSelectedTheme(theme);
  }, [config, theme, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    onChangeTheme(selectedTheme);
    onSave({
      proxyUrl: proxyUrl.trim() || '/api/glucose',
      apiKey: apiKey.trim(),
      pollMinutes: Number(pollMinutes) || 5,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-white text-black border-2 border-black max-w-lg w-full p-6 space-y-5">
        <div className="flex items-center justify-between border-b-2 border-black pb-3">
          <h2 className="text-base font-bold uppercase tracking-wide">Display Theme &amp; Proxy Settings</h2>
          <button onClick={onClose} className="p-1 border border-black hover:bg-black hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold uppercase mb-1">Display Theme (?theme=...)</label>
            <select
              value={selectedTheme}
              onChange={(e) => setSelectedTheme(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border-2 border-black bg-white"
            >
              <option value="color">Color (Desktop / Tablet / Mobile — Interactive)</option>
              <option value="contrast">E-Ink Tablet (High-Contrast + Interactive Scrubbing)</option>
              <option value="trmnl">TRMNL / Standalone Monitor (Static Glance)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase mb-1">Backend Endpoint URL</label>
            <input
              type="text"
              required
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="/api/glucose or https://your-domain/api/glucose"
              className="w-full px-3 py-2 text-sm font-mono border-2 border-black bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase mb-1">Dashboard API Key</label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="DASHBOARD_API_KEY from backend .env"
              className="w-full px-3 py-2 text-sm font-mono border-2 border-black bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase mb-1">Refresh Interval</label>
            <select
              value={pollMinutes}
              onChange={(e) => setPollMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm font-mono border-2 border-black bg-white"
            >
              <option value={1}>Every 1 minute</option>
              <option value={5}>Every 5 minutes (Recommended)</option>
              <option value={10}>Every 10 minutes</option>
              <option value={15}>Every 15 minutes</option>
            </select>
          </div>

          <div className="pt-2 border-t border-neutral-300 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border-2 border-black hover:bg-black hover:text-white"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Import CSV</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onLoadDemo();
                  onClose();
                }}
                className={`px-3 py-1.5 text-xs font-bold border-2 border-black ${
                  mode === 'demo' ? 'bg-black text-white' : 'hover:bg-black hover:text-white'
                }`}
              >
                Demo Data
              </button>
              <input ref={fileRef} type="file" accept=".csv" onChange={onImportCSV} className="hidden" />
            </div>

            <button
              type="submit"
              className="px-4 py-2 text-xs font-bold uppercase bg-black text-white border-2 border-black"
            >
              Save &amp; Apply
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// --- Main Multi-Theme Dashboard ---
export default function Dashboard() {
  const [theme, setTheme] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const qTheme = params.get('theme');
      if (qTheme) {
        const thm = VALID_THEMES.includes(qTheme) ? qTheme : 'color';
        localStorage.setItem('libre_theme', thm);
        return thm;
      }
      const saved = localStorage.getItem('libre_theme');
      if (saved && VALID_THEMES.includes(saved)) return saved;
    } catch {}
    return 'color';
  });

  const caps = useMemo(() => getCapabilities(theme), [theme]);

  const [activePage, setActivePage] = useState('glance'); // 'glance' | 'stats' | 'charts'
  const [unit, setUnit] = useState('mmol/L');
  const [mode, setMode] = useState('live');
  const [dataset, setDataset] = useState({
    readings: [],
    insulinDoses: [],
    events: [],
    patientName: 'Connecting...',
    source: 'Live',
  });

  const [rangeDays, setRangeDays] = useState(14);
  const [selectedDayOffset, setSelectedDayOffset] = useState(0);
  const [glanceHours, setGlanceHours] = useState(6);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const [config, setConfig] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const qKey = params.get('key');
      const saved = JSON.parse(localStorage.getItem('libre_eink_cfg') || '{}');
      return {
        proxyUrl: saved.proxyUrl || '/api/glucose',
        apiKey: qKey || saved.apiKey || '',
        pollMinutes: saved.pollMinutes || 5,
      };
    } catch {
      return { proxyUrl: '/api/glucose', apiKey: '', pollMinutes: 5 };
    }
  });

  const [status, setStatus] = useState({ loading: false, error: null, info: null });

  const updateTheme = (nextTheme) => {
    const thm = !VALID_THEMES.includes(nextTheme) ? 'color': nextTheme;
    console.log({thm})
    setTheme(thm);
    try {
      localStorage.setItem('libre_theme', thm);
    } catch {}
  };

  const saveConfig = (next) => {
    setConfig(next);
    try {
      localStorage.setItem('libre_eink_cfg', JSON.stringify(next));
    } catch {}
  };

  const fetchLive = useCallback(
    async (overrideCfg) => {
      const cfg = overrideCfg || config;
      setStatus((prev) => ({ ...prev, loading: true, error: null }));

      try {
        const headers = { Accept: 'application/json' };
        if (cfg.apiKey) headers['x-api-key'] = cfg.apiKey;

        const res = await fetch(cfg.proxyUrl, { headers });
        if (!res.ok) {
          throw new Error(res.status === 401 ? 'Unauthorized — check API key in Settings.' : `HTTP ${res.status}`);
        }
        const json = await res.json();
        const normalized = normalizeProxyPayload(json);
        setDataset(normalized);
        setMode('live');
        setStatus({ loading: false, error: null, info: null });
      } catch (err) {
        setStatus((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : 'Unable to reach backend proxy.',
        }));
      }
    },
    [config]
  );

  useEffect(() => {
    if (mode !== 'live') return;
    fetchLive();

    const intervalMs = Math.max(1, config.pollMinutes) * 60 * 1000;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') fetchLive();
    }, intervalMs);

    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchLive();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [mode, config.pollMinutes, fetchLive]);

  const handleImportCSV = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const csvText = await file.text();
    const importUrl = config.proxyUrl.replace(/\/api\/glucose\/?$/, '/api/import-csv');

    try {
      const headers = { 'Content-Type': 'text/csv' };
      if (config.apiKey) headers['x-api-key'] = config.apiKey;

      const res = await fetch(importUrl, { method: 'POST', headers, body: csvText });
      if (res.ok) {
        const savedJson = await res.json();
        const normalized = normalizeProxyPayload(savedJson);
        setDataset(normalized);
        setMode('live');
        setStatus({
          loading: false,
          error: null,
          info: `Saved ${savedJson.importedGlucose} glucose readings and ${savedJson.importedInsulin} insulin doses to JSON history.`,
        });
        setIsSettingsOpen(false);
        return;
      }
    } catch {}

    try {
      const parsed = parseLibreCSV(csvText);
      setDataset(parsed);
      setMode('csv');
      setStatus({
        loading: false,
        error: null,
        info: `Loaded ${parsed.readings.length} glucose readings and ${parsed.insulinDoses.length} insulin doses from CSV.`,
      });
      setIsSettingsOpen(false);
    } catch (err) {
      setStatus({ loading: false, error: err.message, info: null });
    }
  };

  const anchorTs = useMemo(() => {
    const lastG = dataset.readings.length ? dataset.readings[dataset.readings.length - 1].timestamp : 0;
    const lastI = dataset.insulinDoses.length ? dataset.insulinDoses[dataset.insulinDoses.length - 1].timestamp : 0;
    return Math.max(lastG, lastI, Date.now());
  }, [dataset.readings, dataset.insulinDoses]);

  const insulinSummary = useMemo(() => {
    const dayMs = 24 * 60 * 60 * 1000;
    const targetDayEnd = new Date(anchorTs - selectedDayOffset * dayMs);
    targetDayEnd.setHours(23, 59, 59, 999);
    const targetDayStart = new Date(targetDayEnd);
    targetDayStart.setHours(0, 0, 0, 0);

    return {
      day: summarizeInsulinForWindow(dataset.insulinDoses, targetDayStart.getTime(), targetDayEnd.getTime(), 1),
      week: summarizeInsulinForWindow(dataset.insulinDoses, anchorTs - 7 * dayMs, anchorTs, 7),
      month: summarizeInsulinForWindow(dataset.insulinDoses, anchorTs - 30 * dayMs, anchorTs, 30),
    };
  }, [dataset.insulinDoses, anchorTs, selectedDayOffset]);

  const glanceReadings = useMemo(() => {
    if (!dataset.readings.length) return [];
    return dataset.readings.filter((r) => r.timestamp >= anchorTs - glanceHours * 60 * 60 * 1000);
  }, [dataset.readings, glanceHours, anchorTs]);

  const { filteredReadings, filteredInsulin, filteredEvents, periodLabel } = useMemo(() => {
    const all = dataset.readings;
    const dayMs = 24 * 60 * 60 * 1000;

    if (rangeDays === 1) {
      const end = new Date(anchorTs - selectedDayOffset * dayMs);
      end.setHours(23, 59, 59, 999);
      const start = new Date(end);
      start.setHours(0, 0, 0, 0);
      const startMs = start.getTime();
      const endMs = end.getTime();
      return {
        filteredReadings: all.filter((p) => p.timestamp >= startMs && p.timestamp <= endMs),
        filteredInsulin: dataset.insulinDoses.filter((d) => d.timestamp >= startMs && d.timestamp <= endMs),
        filteredEvents: dataset.events.filter((e) => e.timestamp >= startMs && e.timestamp <= endMs),
        periodLabel: start.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
      };
    }

    const cutoff = anchorTs - rangeDays * dayMs;
    const r = all.filter((p) => p.timestamp >= cutoff);
    const ins = dataset.insulinDoses.filter((d) => d.timestamp >= cutoff);
    const ev = dataset.events.filter((e) => e.timestamp >= cutoff);
    const startStr = new Date(r[0]?.timestamp ?? cutoff).toLocaleDateString([], { month: 'short', day: 'numeric' });
    const endStr = new Date(anchorTs).toLocaleDateString([], { month: 'short', day: 'numeric' });
    return {
      filteredReadings: r,
      filteredInsulin: ins,
      filteredEvents: ev,
      periodLabel: `${startStr} – ${endStr}`,
    };
  }, [dataset.readings, dataset.insulinDoses, dataset.events, rangeDays, selectedDayOffset, anchorTs]);

  const stats = useMemo(() => computeStats(filteredReadings), [filteredReadings]);
  const agpBuckets = useMemo(() => computeAGPBuckets(filteredReadings), [filteredReadings]);

  const activePeriodInsulin = useMemo(() => {
    const totalUnits = filteredInsulin.reduce((sum, d) => sum + d.units, 0);
    const days = rangeDays === 1 ? 1 : rangeDays;
    return {
      count: filteredInsulin.length,
      totalUnits: Number(totalUnits.toFixed(1)),
      avgPerDay: Number((totalUnits / days).toFixed(1)),
    };
  }, [filteredInsulin, rangeDays]);

  const latestPoint = dataset.liveMeta?.latestReading || (dataset.readings.length
    ? {
        mgdl: dataset.readings[dataset.readings.length - 1].mgdl,
        timestamp: dataset.readings[dataset.readings.length - 1].timestamp,
        trendArrow: 3,
      }
    : null);

  const activeTrend = latestPoint ? TREND_META[latestPoint.trendArrow] || TREND_META[3] : TREND_META[3];
  const TrendIcon = activeTrend.Icon;

  // Shell & card styling per theme
  const shellClass = caps.isEink
    ? 'min-h-screen bg-white text-black font-sans selection:bg-black selection:text-white'
    : 'min-h-screen bg-slate-50 text-slate-900 pb-12';

  const cardClass = caps.isEink
    ? 'border-2 border-black bg-white p-5'
    : 'bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs';

  // =========================================================
  // STANDALONE MONITOR MODE (?theme=trmnl) — Zero-Interaction
  // =========================================================
  if (caps.isTrmnl) {
    return (
      <div className={shellClass}>
        <main className="max-w-4xl mx-auto px-4 py-5 space-y-4">
          <div className="border-2 border-black p-5 flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider">
                Glucose ({unit}) · {latestPoint ? formatRelativeAge(latestPoint.timestamp) : '--'}
              </div>
              <div className="flex items-baseline gap-3 mt-1">
                <span className="text-7xl sm:text-8xl font-bold font-mono leading-none">
                  {latestPoint?.mgdl != null ? formatGlucose(latestPoint.mgdl, unit) : '--'}
                </span>
                <span className="text-lg font-bold font-mono">{unit}</span>
              </div>
              <div className="mt-2 flex items-center gap-3 text-sm font-bold">
                <span className="px-2 py-0.5 border-2 border-black">{rangeStatusLabel(latestPoint?.mgdl)}</span>
                <span>TIR: {stats ? `${Math.round(stats.ranges.inRange)}%` : '--'}</span>
              </div>
            </div>

            <div className="border-2 border-black p-4 flex flex-col items-center justify-center min-w-28">
              <TrendIcon className="w-14 h-14 stroke-[2.5]" />
              <span className="text-xs font-bold uppercase mt-1">{activeTrend.label}</span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="border-2 border-black p-3">
              <div className="text-[11px] font-bold uppercase">Today Insulin</div>
              <div className="text-2xl font-bold font-mono mt-0.5">{insulinSummary.day.totalUnits}u</div>
            </div>
            <div className="border-2 border-black p-3">
              <div className="text-[11px] font-bold uppercase">7D Insulin Avg</div>
              <div className="text-2xl font-bold font-mono mt-0.5">{insulinSummary.week.avgPerDay}u/d</div>
            </div>
            <div className="border-2 border-black p-3">
              <div className="text-[11px] font-bold uppercase">30D Insulin Avg</div>
              <div className="text-2xl font-bold font-mono mt-0.5">{insulinSummary.month.avgPerDay}u/d</div>
            </div>
          </div>

          <div className="border-2 border-black p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase">Last 6 Hours + Insulin</span>
              <span className="text-xs font-mono">{dataset.readings.length} pts</span>
            </div>
            <UnifiedTraceChart
              readings={glanceReadings}
              insulinDoses={dataset.insulinDoses}
              unit={unit}
              caps={caps}
              showInsulinMarkers={true}
              isSingleDay={true}
              height={220}
            />
          </div>
        </main>
      </div>
    );
  }

  // =========================================================
  // INTERACTIVE MODES (?theme=color OR ?theme=contrast)
  // =========================================================
  return (
    <div className={shellClass}>
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        config={config}
        theme={theme}
        onChangeTheme={updateTheme}
        onSave={(next) => {
          saveConfig(next);
          fetchLive(next);
        }}
        onImportCSV={handleImportCSV}
        onLoadDemo={() => {
          setDataset(generateDemoData(14));
          setMode('demo');
          setStatus({ loading: false, error: null, info: null });
        }}
        mode={mode}
      />

      {/* Top Header */}
      <header
        className={
          caps.isEink
            ? 'border-b-2 border-black px-4 py-3 bg-white'
            : 'bg-white border-b border-slate-200 sticky top-0 z-20'
        }
      >
        <div className="max-w-6xl mx-auto px-2 sm:px-4 py-1 flex flex-wrap items-center justify-between gap-3">
          {/* Page Navigation */}
          <nav className="flex items-center gap-1.5">
            {[
              { id: 'glance', label: caps.isEink ? '1. Desk Glance' : 'Overview' },
              { id: 'stats', label: caps.isEink ? '2. Stats & Insulin' : 'Stats & Insulin' },
              { id: 'charts', label: caps.isEink ? '3. Grouped Charts' : 'Charts & AGP' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActivePage(tab.id)}
                className={
                  caps.isEink
                    ? `px-3 py-1.5 text-xs sm:text-sm font-bold border-2 border-black ${
                        activePage === tab.id ? 'bg-black text-white' : 'bg-white text-black hover:bg-neutral-100'
                      }`
                    : `px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition ${
                        activePage === tab.id ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`
                }
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {/* Controls: Unit Toggle, Refresh, Settings */}
          <div className="flex items-center gap-2">
            <div
              className={
                caps.isEink
                  ? 'inline-flex border-2 border-black text-xs font-bold'
                  : 'inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 text-xs font-semibold'
              }
            >
              {['mmol/L', 'mg/dL'].map((u) => (
                <button
                  key={u}
                  onClick={() => setUnit(u)}
                  className={
                    caps.isEink
                      ? `px-2.5 py-1 ${unit === u ? 'bg-black text-white' : 'bg-white text-black'}`
                      : `px-2.5 py-1 rounded-md ${unit === u ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'}`
                  }
                >
                  {u}
                </button>
              ))}
            </div>

            <button
              onClick={() => fetchLive()}
              className={
                caps.isEink
                  ? 'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold border-2 border-black bg-white hover:bg-black hover:text-white'
                  : 'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-lg'
              }
            >
              <RefreshCw className={`w-3.5 h-3.5 ${caps.showAnimations && status.loading ? 'animate-spin' : ''}`} />
              <span>{status.loading ? 'Syncing' : 'Refresh'}</span>
            </button>

            <button
              onClick={() => setIsSettingsOpen(true)}
              title="Theme & Proxy Settings"
              className={
                caps.isEink
                  ? 'p-1.5 border-2 border-black bg-white hover:bg-black hover:text-white'
                  : 'p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {status.error && (
          <div
            className={
              caps.isEink
                ? 'border-2 border-black bg-neutral-100 p-3 text-sm font-bold flex items-center justify-between'
                : 'bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between'
            }
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{status.error}</span>
            </div>
            <button onClick={() => setIsSettingsOpen(true)} className="text-xs font-bold underline ml-4">
              Settings
            </button>
          </div>
        )}

        {status.info && !status.error && (
          <div
            className={
              caps.isEink
                ? 'border-2 border-black bg-white p-3 text-xs font-mono font-bold flex items-center justify-between'
                : 'bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs flex items-center justify-between'
            }
          >
            <span>{status.info}</span>
            <button onClick={() => setStatus((s) => ({ ...s, info: null }))} className="font-bold underline ml-4">
              Dismiss
            </button>
          </div>
        )}

        {/* =========================================================
            TAB 1: GLANCE / OVERVIEW
           ========================================================= */}
        {activePage === 'glance' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className={`${cardClass} md:col-span-2 flex items-center justify-between gap-4`}>
                <div>
                  <div className={caps.isEink ? 'text-xs font-bold uppercase' : 'text-xs font-semibold uppercase tracking-wider text-slate-400'}>
                    Current Glucose ({unit})
                  </div>
                  <div className="flex items-baseline gap-3 mt-1">
                    <span className="text-6xl sm:text-7xl font-bold font-mono tracking-tight leading-none">
                      {latestPoint?.mgdl != null ? formatGlucose(latestPoint.mgdl, unit) : '--'}
                    </span>
                    <span className={caps.isEink ? 'text-base font-bold font-mono' : 'text-sm font-medium text-slate-500'}>
                      {unit}
                    </span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5 text-xs font-semibold">
                    <span
                      className={
                        caps.isEink
                          ? 'px-2.5 py-0.5 border-2 border-black font-bold'
                          : 'px-2.5 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-200'
                      }
                    >
                      {rangeStatusLabel(latestPoint?.mgdl)}
                    </span>
                    <span className={caps.isEink ? 'font-mono' : 'inline-flex items-center gap-1 text-slate-500'}>
                      {caps.isColor && <Clock className="w-3.5 h-3.5" />}
                      Updated: {latestPoint ? formatRelativeAge(latestPoint.timestamp) : '--'}
                    </span>
                  </div>
                </div>

                <div
                  className={
                    caps.isEink
                      ? 'border-2 border-black p-4 flex flex-col items-center justify-center min-w-28'
                      : `w-24 h-24 rounded-2xl border flex flex-col items-center justify-center ${activeTrend.colorClass}`
                  }
                >
                  <TrendIcon className={caps.isEink ? 'w-12 h-12 stroke-[2.5]' : 'w-8 h-8'} />
                  <span className="text-[11px] font-bold uppercase mt-1 text-center">{activeTrend.label}</span>
                </div>
              </div>

              <div className={`${cardClass} flex flex-col justify-between space-y-3`}>
                <div>
                  <div className={caps.isEink ? 'text-xs font-bold uppercase' : 'text-xs font-semibold uppercase text-slate-400'}>
                    Today&apos;s Insulin
                  </div>
                  <div className="text-3xl font-bold font-mono mt-0.5">{insulinSummary.day.totalUnits} u</div>
                  <div className={caps.isEink ? 'text-xs font-mono' : 'text-xs text-slate-500'}>
                    {insulinSummary.day.count} doses
                  </div>
                </div>
                <div className={caps.isEink ? 'border-t-2 border-black pt-3' : 'border-t border-slate-100 pt-3'}>
                  <div className={caps.isEink ? 'text-xs font-bold uppercase' : 'text-xs font-semibold uppercase text-slate-400'}>
                    7D Insulin Avg / Day
                  </div>
                  <div className="text-2xl font-bold font-mono mt-0.5">{insulinSummary.week.avgPerDay} u/d</div>
                </div>
                <div className={caps.isEink ? 'border-t-2 border-black pt-2 text-xs font-mono' : 'border-t border-slate-100 pt-2 text-xs text-slate-400 flex items-center gap-1.5'}>
                  {caps.isColor && (
                    <span
                      className={`w-2 h-2 rounded-full ${
                        status.error ? 'bg-rose-500' : `bg-emerald-500 ${caps.showAnimations ? 'animate-pulse' : ''}`
                      }`}
                    />
                  )}
                  <span>
                    {dataset.readings.length} glucose · {dataset.insulinDoses.length} doses · Theme: {theme}
                  </span>
                </div>
              </div>
            </div>

            <div className={cardClass}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className={caps.isEink ? 'text-sm font-bold uppercase' : 'text-sm font-bold text-slate-900'}>
                  Recent Trace &amp; Insulin Doses
                </h2>
                <div
                  className={
                    caps.isEink
                      ? 'inline-flex border-2 border-black text-xs font-bold'
                      : 'inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 text-xs font-semibold'
                  }
                >
                  {[3, 6, 12, 24].map((hrs) => (
                    <button
                      key={hrs}
                      onClick={() => setGlanceHours(hrs)}
                      className={
                        caps.isEink
                          ? `px-2.5 py-1 ${glanceHours === hrs ? 'bg-black text-white' : 'bg-white text-black'}`
                          : `px-2.5 py-1 rounded-md ${glanceHours === hrs ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'}`
                      }
                    >
                      {hrs}H
                    </button>
                  ))}
                </div>
              </div>
              <UnifiedTraceChart
                readings={glanceReadings}
                insulinDoses={dataset.insulinDoses}
                events={dataset.events}
                unit={unit}
                caps={caps}
                showInsulinMarkers={true}
                isSingleDay={true}
                height={240}
              />
            </div>
          </div>
        )}

        {/* =========================================================
            TAB 2: STATS, TIME IN RANGES & INSULIN TOTALS/AVERAGES
           ========================================================= */}
        {activePage === 'stats' && (
          <div className="space-y-6">
            <div className={cardClass + ' flex flex-wrap items-center justify-between gap-3 py-3.5'}>
              <div className="flex items-center gap-2 text-sm font-semibold">
                {caps.isColor && <Calendar className="w-4 h-4 text-slate-400" />}
                <span>
                  {periodLabel} · Insulin: {activePeriodInsulin.totalUnits}u ({activePeriodInsulin.avgPerDay} u/day)
                </span>
              </div>
              <div
                className={
                  caps.isEink
                    ? 'inline-flex border-2 border-black text-xs font-bold'
                    : 'inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 text-xs font-semibold'
                }
              >
                {[1, 7, 14, 30].map((d) => (
                  <button
                    key={d}
                    onClick={() => {
                      setRangeDays(d);
                      setSelectedDayOffset(0);
                    }}
                    className={
                      caps.isEink
                        ? `px-3 py-1 ${rangeDays === d ? 'bg-black text-white' : 'bg-white text-black'}`
                        : `px-3 py-1 rounded-md ${rangeDays === d ? 'bg-teal-600 text-white' : 'text-slate-600'}`
                    }
                  >
                    {d}D
                  </button>
                ))}
              </div>
            </div>

            {/* Insulin Day / Week / Month Totals & Daily Averages */}
            <div className={cardClass + ' space-y-3'}>
              <div className="flex items-center justify-between">
                <h2 className={caps.isEink ? 'text-sm font-bold uppercase' : 'text-sm font-bold text-slate-900'}>
                  Insulin Dosages (Day / Week / Month)
                </h2>
                <span className={caps.isEink ? 'text-xs font-mono' : 'text-xs text-slate-400'}>
                  Total units &amp; average units/day
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                  { title: 'Selected Day (1D)', data: insulinSummary.day },
                  { title: 'Past Week (7D)', data: insulinSummary.week },
                  { title: 'Past Month (30D)', data: insulinSummary.month },
                ].map((box) => (
                  <div
                    key={box.title}
                    className={caps.isEink ? 'border-2 border-black p-4' : 'p-4 rounded-xl bg-slate-50 border border-slate-200/80'}
                  >
                    <div className={caps.isEink ? 'text-xs font-bold uppercase' : 'text-xs font-semibold text-slate-500'}>
                      {box.title}
                    </div>
                    <div className="text-3xl font-bold font-mono mt-1">{box.data.totalUnits} u</div>
                    <div className={caps.isEink ? 'text-xs font-mono mt-1' : 'text-xs text-slate-600 mt-1'}>
                      Avg/day: <span className="font-mono font-semibold">{box.data.avgPerDay} u/d</span> ({box.data.count} doses)
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {stats && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className={cardClass}>
                    <div className="flex items-center justify-between text-xs font-medium text-slate-500 mb-2">
                      <span className={caps.isEink ? 'font-bold uppercase text-black' : ''}>AVERAGE GLUCOSE</span>
                      {caps.isColor && <Droplets className="w-4 h-4 text-teal-600" />}
                    </div>
                    <div className="text-3xl font-bold font-mono">{formatGlucose(stats.mean, unit)}</div>
                    <div className="mt-1 text-xs font-mono text-slate-500">SD: ±{formatGlucose(stats.sd, unit)} {unit}</div>
                  </div>

                  <div className={cardClass}>
                    <div className="flex items-center justify-between text-xs font-medium text-slate-500 mb-2">
                      <span className={caps.isEink ? 'font-bold uppercase text-black' : ''}>TIME IN RANGE</span>
                      {caps.isColor && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                    </div>
                    <div className={caps.isEink ? 'text-3xl font-bold font-mono' : 'text-3xl font-bold font-mono text-emerald-600'}>
                      {Math.round(stats.ranges.inRange)}%
                    </div>
                    <div className="mt-1 text-xs text-slate-500">Goal &gt;70%</div>
                  </div>

                  <div className={cardClass}>
                    <div className="flex items-center justify-between text-xs font-medium text-slate-500 mb-2">
                      <span className={caps.isEink ? 'font-bold uppercase text-black' : ''}>GMI (EST. HbA1c)</span>
                      {caps.isColor && <TrendingUp className="w-4 h-4 text-sky-600" />}
                    </div>
                    <div className="text-3xl font-bold font-mono">{stats.gmiPercent.toFixed(1)}%</div>
                    <div className="mt-1 text-xs font-mono text-slate-500">{stats.gmiMmolMol} mmol/mol</div>
                  </div>

                  <div className={cardClass}>
                    <div className="flex items-center justify-between text-xs font-medium text-slate-500 mb-2">
                      <span className={caps.isEink ? 'font-bold uppercase text-black' : ''}>VARIABILITY (CV)</span>
                      {caps.isColor && <Activity className="w-4 h-4 text-indigo-600" />}
                    </div>
                    <div className="text-3xl font-bold font-mono">{stats.cv.toFixed(1)}%</div>
                    <div className="mt-1 text-xs text-slate-500">Target ≤36%</div>
                  </div>
                </div>

                <div className={cardClass + ' space-y-4'}>
                  <div className="flex items-center justify-between">
                    <h2 className={caps.isEink ? 'text-sm font-bold uppercase' : 'text-sm font-bold text-slate-900'}>
                      Time in Range Breakdown
                    </h2>
                    <span className="text-xs font-mono text-slate-500">
                      Target: {unit === 'mmol/L' ? '3.9–10.0 mmol/L' : '70–180 mg/dL'}
                    </span>
                  </div>

                  <div
                    className={
                      caps.isEink
                        ? 'h-8 w-full border-2 border-black flex overflow-hidden'
                        : 'h-7 w-full rounded-xl overflow-hidden flex bg-slate-100 border border-slate-200/80'
                    }
                  >
                    {stats.ranges.veryLow > 0.3 && (
                      <div
                        style={{ width: `${stats.ranges.veryLow}%` }}
                        className={caps.isEink ? 'bg-black h-full border-r border-white' : 'bg-rose-800 h-full'}
                      />
                    )}
                    {stats.ranges.low > 0.3 && (
                      <div
                        style={{ width: `${stats.ranges.low}%` }}
                        className={caps.isEink ? 'bg-neutral-600 h-full border-r border-white' : 'bg-rose-500 h-full'}
                      />
                    )}
                    {stats.ranges.inRange > 0.3 && (
                      <div
                        style={{ width: `${stats.ranges.inRange}%` }}
                        className={caps.isEink ? 'bg-white h-full border-r-2 border-black' : 'bg-emerald-500 h-full'}
                      />
                    )}
                    {stats.ranges.high > 0.3 && (
                      <div
                        style={{ width: `${stats.ranges.high}%` }}
                        className={caps.isEink ? 'bg-neutral-300 h-full border-r border-black' : 'bg-amber-400 h-full'}
                      />
                    )}
                    {stats.ranges.veryHigh > 0.3 && (
                      <div
                        style={{ width: `${stats.ranges.veryHigh}%` }}
                        className={caps.isEink ? 'bg-neutral-800 h-full' : 'bg-orange-600 h-full'}
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                    {[
                      { label: 'Very High', range: unit === 'mmol/L' ? '>13.9' : '>250', pct: stats.ranges.veryHigh, colorClass: caps.isEink ? 'bg-neutral-800 border border-black' : 'bg-orange-600' },
                      { label: 'High', range: unit === 'mmol/L' ? '10.1–13.9' : '181–250', pct: stats.ranges.high, colorClass: caps.isEink ? 'bg-neutral-300 border border-black' : 'bg-amber-400' },
                      { label: 'In Range', range: unit === 'mmol/L' ? '3.9–10.0' : '70–180', pct: stats.ranges.inRange, colorClass: caps.isEink ? 'bg-white border border-black' : 'bg-emerald-500' },
                      { label: 'Low', range: unit === 'mmol/L' ? '3.0–3.8' : '54–69', pct: stats.ranges.low, colorClass: caps.isEink ? 'bg-neutral-600 border border-black' : 'bg-rose-500' },
                      { label: 'Very Low', range: unit === 'mmol/L' ? '<3.0' : '<54', pct: stats.ranges.veryLow, colorClass: caps.isEink ? 'bg-black border border-black' : 'bg-rose-800' },
                    ].map((tier) => {
                      const mins = Math.round((tier.pct / 100) * 1440);
                      return (
                        <div
                          key={tier.label}
                          className={caps.isEink ? 'border-2 border-black p-3' : 'p-2.5 rounded-xl bg-slate-50 border border-slate-200/70'}
                        >
                          <div className="flex items-center gap-1.5 font-semibold">
                            <span className={`w-2.5 h-2.5 inline-block ${tier.colorClass}`} />
                            <span>{tier.label}</span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 mt-0.5">{tier.range} {unit}</div>
                          <div className="text-base font-bold font-mono mt-2">{tier.pct.toFixed(1)}%</div>
                          <div className="text-[11px] text-slate-500">{Math.floor(mins / 60)}h {mins % 60}m</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* =========================================================
            TAB 3: GROUPED CHARTS (Continuous Trace + 24h AGP)
           ========================================================= */}
        {activePage === 'charts' && (
          <div className="space-y-6">
            <div className={cardClass + ' flex flex-wrap items-center justify-between gap-3 py-3.5'}>
              <span className="text-sm font-semibold">
                {periodLabel} · Insulin: {activePeriodInsulin.totalUnits}u ({activePeriodInsulin.avgPerDay} u/day)
              </span>

              <div className="flex items-center gap-2">
                {rangeDays === 1 && (
                  <div className={caps.isEink ? 'inline-flex border-2 border-black' : 'inline-flex rounded-lg border border-slate-200 bg-slate-50'}>
                    <button
                      onClick={() => setSelectedDayOffset((d) => d + 1)}
                      className="p-1.5"
                      title="Previous Day"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setSelectedDayOffset((d) => Math.max(0, d - 1))}
                      disabled={selectedDayOffset === 0}
                      className="p-1.5 disabled:opacity-40"
                      title="Next Day"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                <div
                  className={
                    caps.isEink
                      ? 'inline-flex border-2 border-black text-xs font-bold'
                      : 'inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 text-xs font-semibold'
                  }
                >
                  {[1, 7, 14, 30].map((d) => (
                    <button
                      key={d}
                      onClick={() => {
                        setRangeDays(d);
                        setSelectedDayOffset(0);
                      }}
                      className={
                        caps.isEink
                          ? `px-3 py-1 ${rangeDays === d ? 'bg-black text-white' : 'bg-white text-black'}`
                          : `px-3 py-1 rounded-md ${rangeDays === d ? 'bg-teal-600 text-white' : 'text-slate-600'}`
                      }
                    >
                      {d}D
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className={cardClass}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className={caps.isEink ? 'text-sm font-bold uppercase' : 'text-sm font-bold text-slate-900'}>
                  {rangeDays === 1 ? 'Daily Glucose Trace & Insulin Timing' : 'Continuous Glucose Trace'}
                </h2>
                {caps.isColor && rangeDays === 1 && (
                  <div className="flex items-center gap-3 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <Utensils className="w-3.5 h-3.5 text-amber-600" /> Carbs (C)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Syringe className="w-3.5 h-3.5 text-sky-600" /> Insulin
                    </span>
                  </div>
                )}
              </div>
              <UnifiedTraceChart
                readings={filteredReadings}
                insulinDoses={filteredInsulin}
                events={filteredEvents}
                unit={unit}
                caps={caps}
                showInsulinMarkers={rangeDays === 1}
                isSingleDay={rangeDays === 1}
                height={230}
              />
            </div>

            <div className={cardClass}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className={caps.isEink ? 'text-sm font-bold uppercase' : 'text-sm font-bold text-slate-900'}>
                  24-Hour Modal Day (Ambulatory Glucose Profile)
                </h2>
                <span className="text-xs text-slate-500">Median (50%), 25–75% IQR, 5–95%</span>
              </div>
              <UnifiedAGPChart buckets={agpBuckets} unit={unit} caps={caps} />
            </div>
          </div>
        )}

        {caps.isColor && (
          <div className="flex items-center gap-2 text-xs text-slate-400 px-1">
            <Info className="w-4 h-4 shrink-0" />
            <span>
              Supports `?theme=color`, `?theme=contrast`, and `?theme=trmnl` (plus optional `?key=...`). For personal tracking only — not for clinical dosing decisions.
            </span>
          </div>
        )}
      </main>
    </div>
  );
}