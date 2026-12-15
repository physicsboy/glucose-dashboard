import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LibreLinkClient } from 'libre-link-unofficial-api';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4000);
const GLUCOSE_STORE_PATH = path.join(__dirname, 'glucose-history.json');
const INSULIN_STORE_PATH = path.join(__dirname, 'insulin-history.json');
const FRONTEND_DIST = path.resolve(__dirname, '../frontend/dist');
const MAX_GLUCOSE_DAYS = 90;
const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const MMOL_TO_MGDL = 18.0182;
const API_KEY = process.env.DASHBOARD_API_KEY || '';

const app = express();

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  : null;

app.use(
  cors({
    origin: allowedOrigins && allowedOrigins.length > 0 ? allowedOrigins : true,
  })
);
app.use(express.json({ limit: '25mb' }));
app.use(express.text({ type: ['text/csv', 'application/csv'], limit: '25mb' }));

function requireApiKey(req, res, next) {
  if (!API_KEY) return next();
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const headerKey = req.headers['x-api-key'] || bearer || req.query.key;
  if (headerKey !== API_KEY) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
  }
  next();
}

const client = new LibreLinkClient({
  email: process.env.LIBRE_LINK_EMAIL,
  password: process.env.LIBRE_LINK_PASSWORD,
  patientId: process.env.LIBRE_LINK_PATIENT_ID || undefined,
  lluVersion: process.env.LIBRE_LINK_UP_VERSION || '4.16.0',
  cache: true,
});

let loggedIn = false;
let syncInFlight = null;

// --- Atomic JSON Store Helpers ---
async function writeJsonAtomic(filePath, data) {
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

async function readGlucoseStore() {
  try {
    const raw = await fs.readFile(GLUCOSE_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      latest: parsed.latest ?? null,
      history: Array.isArray(parsed.history) ? parsed.history : [],
      updatedAt: parsed.updatedAt ?? null,
    };
  } catch (err) {
    if (err.code === 'ENOENT') return { latest: null, history: [], updatedAt: null };
    throw err;
  }
}

async function readInsulinStore() {
  try {
    const raw = await fs.readFile(INSULIN_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      doses: Array.isArray(parsed.doses) ? parsed.doses : [],
      updatedAt: parsed.updatedAt ?? null,
    };
  } catch (err) {
    if (err.code === 'ENOENT') return { doses: [], updatedAt: null };
    throw err;
  }
}

function parseTimestampFlexible(rawTs) {
  if (rawTs instanceof Date) return rawTs.getTime();
  if (typeof rawTs === 'number') return rawTs > 1e12 ? rawTs : rawTs * 1000;
  if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    // Handle DD-MM-YYYY HH:mm or DD/MM/YYYY HH:mm (LibreView UK format)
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

function normalizeGlucoseEntry(item) {
  if (!item) return null;
  const raw = item._raw && typeof item._raw === 'object' ? item._raw : item;
  const rawTs =
    item.timestamp ??
    raw.Timestamp ??
    raw.FactoryTimestamp ??
    item.Timestamp ??
    item.FactoryTimestamp;

  const ts = parseTimestampFlexible(rawTs);
  if (!Number.isFinite(ts)) return null;

  let mgdl = NaN;
  if (typeof raw.ValueInMgPerDl === 'number' && Number.isFinite(raw.ValueInMgPerDl)) {
    mgdl = raw.ValueInMgPerDl;
  } else if (typeof item.value === 'number' && Number.isFinite(item.value)) {
    mgdl = raw.GlucoseUnits === 0 && item.value < 35 ? item.value * MMOL_TO_MGDL : item.value;
  } else if (typeof raw.Value === 'number' && Number.isFinite(raw.Value)) {
    mgdl = raw.GlucoseUnits === 0 || raw.Value < 35 ? raw.Value * MMOL_TO_MGDL : raw.Value;
  }

  mgdl = Math.round(mgdl);
  if (!Number.isFinite(mgdl) || mgdl <= 0) return null;

  return {
    timestamp: new Date(ts).toISOString(),
    value: mgdl,
    trendType: item.trend ?? item.trendType ?? raw.TrendArrow ?? null,
    isHigh: Boolean(item.isHigh ?? raw.isHigh ?? raw.IsHigh),
    isLow: Boolean(item.isLow ?? raw.isLow ?? raw.IsLow),
  };
}

function mergeGlucoseReadings(existingHistory, incomingItems, maxDays = MAX_GLUCOSE_DAYS) {
  const byMinute = new Map();
  const cutoffMs = Date.now() - maxDays * 24 * 60 * 60 * 1000;

  for (const item of [...existingHistory, ...incomingItems]) {
    const norm = normalizeGlucoseEntry(item);
    if (!norm) continue;
    const ms = new Date(norm.timestamp).getTime();
    if (ms < cutoffMs) continue;
    byMinute.set(Math.floor(ms / 60000), norm);
  }

  return Array.from(byMinute.values()).sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
}

function mergeInsulinDoses(existingDoses, incomingDoses) {
  const map = new Map();
  for (const d of [...existingDoses, ...incomingDoses]) {
    if (!d) continue;
    const ts = parseTimestampFlexible(d.timestamp);
    const units = Number(d.units);
    if (!Number.isFinite(ts) || !Number.isFinite(units) || units <= 0) continue;
    const iso = new Date(ts).toISOString();
    const kind = d.kind || 'rapid';
    const key = `${iso}|${kind}|${units}`;
    map.set(key, {
      timestamp: iso,
      units,
      kind,
      device: d.device || d['Serial Number'] || 'LibreView',
    });
  }

  return Array.from(map.values()).sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
}

// --- LibreView CSV Parser (Glucose + Insulin) ---
function splitCSVRow(row) {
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
}

function parseLibreViewCSVServer(csvText) {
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
  if (headerIdx === -1) {
    throw new Error('Could not find LibreView header row ("Device Timestamp", "Record Type").');
  }

  const headers = splitCSVRow(lines[headerIdx]);
  const tsCol = headers.findIndex((h) => h.toLowerCase().includes('device timestamp'));
  const typeCol = headers.findIndex((h) => h.toLowerCase().includes('record type'));
  const historicCol = headers.findIndex((h) => h.toLowerCase().includes('historic glucose'));
  const scanCol = headers.findIndex((h) => h.toLowerCase().includes('scan glucose'));
  const rapidCol = headers.findIndex((h) => h.toLowerCase().includes('rapid-acting insulin (units)'));
  const longCol = headers.findIndex((h) => h.toLowerCase().includes('long-acting insulin (units)'));
  const serialCol = headers.findIndex((h) => h.toLowerCase().includes('serial number'));

  const sampleGlucoseHeader = headers[historicCol] || headers[scanCol] || '';
  const isMmol = sampleGlucoseHeader.toLowerCase().includes('mmol');

  const glucoseReadings = [];
  const insulinDoses = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cols = splitCSVRow(lines[i]);
    const ts = parseTimestampFlexible(cols[tsCol]);
    if (!Number.isFinite(ts)) continue;

    const recType = String(cols[typeCol] ?? '').trim();
    const rawGlucoseStr = (cols[historicCol] || cols[scanCol] || '').trim();
    if (rawGlucoseStr !== '') {
      const gVal = Number(rawGlucoseStr);
      if (Number.isFinite(gVal) && gVal > 0 && (recType === '0' || recType === '1' || recType === '')) {
        const mgdl = Math.round(isMmol ? gVal * MMOL_TO_MGDL : gVal);
        glucoseReadings.push({
          timestamp: new Date(ts).toISOString(),
          value: mgdl,
        });
      }
    }

    if (rapidCol !== -1 && cols[rapidCol]) {
      const u = Number(cols[rapidCol]);
      if (Number.isFinite(u) && u > 0) {
        insulinDoses.push({
          timestamp: new Date(ts).toISOString(),
          units: u,
          kind: 'rapid',
          device: cols[serialCol] || 'LibreView',
        });
      }
    }

    if (longCol !== -1 && cols[longCol]) {
      const u = Number(cols[longCol]);
      if (Number.isFinite(u) && u > 0) {
        insulinDoses.push({
          timestamp: new Date(ts).toISOString(),
          units: u,
          kind: 'long',
          device: cols[serialCol] || 'LibreView',
        });
      }
    }
  }

  return { glucoseReadings, insulinDoses };
}

// --- LibreLinkUp Sync ---
function collectCandidates(latestRaw, historyRaw, connectionsRaw) {
  const candidates = [];
  if (Array.isArray(historyRaw)) candidates.push(...historyRaw);
  else if (historyRaw && typeof historyRaw === 'object') {
    if (Array.isArray(historyRaw.graphData)) candidates.push(...historyRaw.graphData);
    if (Array.isArray(historyRaw.data)) candidates.push(...historyRaw.data);
  }
  if (Array.isArray(connectionsRaw)) {
    for (const conn of connectionsRaw) {
      if (conn?.glucoseMeasurement) candidates.push(conn.glucoseMeasurement);
      if (conn?.glucoseItem) candidates.push(conn.glucoseItem);
      if (Array.isArray(conn?.graphData)) candidates.push(...conn.graphData);
    }
  }
  if (latestRaw) candidates.push(latestRaw);
  return candidates;
}

async function syncFromLibreLinkUp() {
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    try {
      if (!loggedIn) {
        await client.login();
        loggedIn = true;
      }

      const [latestRaw, historyRaw, connectionsRaw] = await Promise.all([
        client.read().catch(() => null),
        client.history().catch(() => []),
        typeof client.fetchConnections === 'function'
          ? client.fetchConnections().catch(() => [])
          : Promise.resolve([]),
      ]);

      const latest = normalizeGlucoseEntry(latestRaw);
      const store = await readGlucoseStore();
      const candidates = collectCandidates(latestRaw, historyRaw, connectionsRaw);
      const mergedHistory = mergeGlucoseReadings(store.history, candidates);

      const updatedStore = {
        latest: latest || mergedHistory[mergedHistory.length - 1] || store.latest,
        history: mergedHistory,
        updatedAt: new Date().toISOString(),
      };

      await writeJsonAtomic(GLUCOSE_STORE_PATH, updatedStore);
      return updatedStore;
    } catch (err) {
      loggedIn = false;
      throw err;
    } finally {
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}

// --- API Routes ---
app.get('/api/health', async (_req, res) => {
  const [gStore, iStore] = await Promise.all([readGlucoseStore(), readInsulinStore()]);
  res.json({
    ok: true,
    authRequired: Boolean(API_KEY),
    glucoseReadings: gStore.history.length,
    insulinDoses: iStore.doses.length,
    updatedAt: gStore.updatedAt,
  });
});

app.get('/api/glucose', requireApiKey, async (req, res) => {
  try {
    const force = req.query.force === '1' || req.query.force === 'true';
    const gStore = await readGlucoseStore();
    const iStore = await readInsulinStore();
    const ageMs = gStore.updatedAt ? Date.now() - new Date(gStore.updatedAt).getTime() : Infinity;

    const activeGlucose =
      !force && gStore.history.length > 0 && ageMs < 4 * 60_000
        ? gStore
        : await syncFromLibreLinkUp();

    res.json({
      latest: activeGlucose.latest,
      history: activeGlucose.history,
      insulinHistory: iStore.doses,
      fetchedAt: activeGlucose.updatedAt || new Date().toISOString(),
    });
  } catch (err) {
    console.error('[LibreLinkUp Sync Error]', err);
    const [fallbackG, fallbackI] = await Promise.all([
      readGlucoseStore().catch(() => ({ latest: null, history: [] })),
      readInsulinStore().catch(() => ({ doses: [] })),
    ]);
    if (fallbackG.history.length > 0 || fallbackI.doses.length > 0) {
      return res.json({
        latest: fallbackG.latest,
        history: fallbackG.history,
        insulinHistory: fallbackI.doses,
        fetchedAt: fallbackG.updatedAt,
        staleWarning: err instanceof Error ? err.message : String(err),
      });
    }

    res.status(502).json({
      error: 'Failed to fetch from LibreLinkUp',
      details: err instanceof Error ? err.message : String(err),
    });
  }
});

// Import LibreView CSV into glucose-history.json and insulin-history.json
app.post('/api/import-csv', requireApiKey, async (req, res) => {
  try {
    const csvText = typeof req.body === 'string' ? req.body : req.body?.csv;
    if (!csvText || typeof csvText !== 'string') {
      return res.status(400).json({ error: 'Provide CSV content as text/csv or { csv }' });
    }

    const { glucoseReadings, insulinDoses } = parseLibreViewCSVServer(csvText);
    const [gStore, iStore] = await Promise.all([readGlucoseStore(), readInsulinStore()]);

    const mergedHistory = mergeGlucoseReadings(gStore.history, glucoseReadings);
    const mergedDoses = mergeInsulinDoses(iStore.doses, insulinDoses);
    const nowIso = new Date().toISOString();

    const updatedGlucose = {
      latest: mergedHistory[mergedHistory.length - 1] || gStore.latest,
      history: mergedHistory,
      updatedAt: nowIso,
    };
    const updatedInsulin = {
      doses: mergedDoses,
      updatedAt: nowIso,
    };

    await Promise.all([
      writeJsonAtomic(GLUCOSE_STORE_PATH, updatedGlucose),
      writeJsonAtomic(INSULIN_STORE_PATH, updatedInsulin),
    ]);

    res.json({
      ok: true,
      importedGlucose: glucoseReadings.length,
      importedInsulin: insulinDoses.length,
      totalGlucoseStored: mergedHistory.length,
      totalInsulinStored: mergedDoses.length,
      latest: updatedGlucose.latest,
      history: mergedHistory,
      insulinHistory: mergedDoses,
      fetchedAt: nowIso,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to import CSV',
    });
  }
})

// Serve static React build if present
if (existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

if (process.env.LIBRE_LINK_EMAIL && process.env.LIBRE_LINK_PASSWORD) {
  syncFromLibreLinkUp()
    .then((s) => console.log(`[Initial Sync] Stored ${s.history.length} glucose readings`))
    .catch((e) => console.warn('[Initial Sync Warning]', e.message));

  setInterval(() => {
    syncFromLibreLinkUp().catch((e) => console.warn('[Background Sync Warning]', e.message));
  }, SYNC_INTERVAL_MS);
}

app.listen(PORT, () => {
  console.log(`LibreLinkUp E-Ink server running on http://localhost:${PORT}`);
});