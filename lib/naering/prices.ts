// Spotpriser fra hvakosterstrommen.no (ENTSO-E omregnet til NOK, uten mva. og strømstøtte).
// Én fil per døgn: /api/v1/prices/YYYY/MM-DD_NO3.json. Fra okt. 2025 kan døgnet ha 96 kvarterspriser.

import type { TimeSeries } from "./types";
import { HOUR, MIN, fmtLocal } from "./time";

export interface HvaKosterRow {
  NOK_per_kWh: number;
  EUR_per_kWh: number;
  EXR: number;
  time_start: string; // ISO med offset
  time_end: string;
}

export const PRICE_AREAS = ["NO1", "NO2", "NO3", "NO4", "NO5"] as const;
export type PriceArea = (typeof PRICE_AREAS)[number];

export function hvaKosterUrl(area: PriceArea, y: number, m: number, d: number) {
  const z = (n: number) => String(n).padStart(2, "0");
  return `https://www.hvakosterstrommen.no/api/v1/prices/${y}/${z(m)}-${z(d)}_${area}.json`;
}

/**
 * Bygger en timeprisserie (NOK/kWh eks. mva.) på UTC-aksen.
 * Kvarterspriser slås sammen til timesnitt – loggføres, fordi forbruket i trinn 1 regnes per time.
 */
export function buildPriceSeries(rows: HvaKosterRow[], area: PriceArea): { series: TimeSeries; quarterSeries: TimeSeries | null; notes: string[] } {
  const notes: string[] = [];
  const parsed = rows
    .map((r) => ({ s: Date.parse(r.time_start), e: Date.parse(r.time_end), p: r.NOK_per_kWh }))
    .sort((a, b) => a.s - b.s);
  if (!parsed.length) throw new Error("Ingen prisdata");
  const start = Math.floor(parsed[0].s / HOUR) * HOUR;
  const end = Math.ceil(parsed[parsed.length - 1].e / HOUR) * HOUR;
  const n = (end - start) / HOUR;
  const sum = new Float64Array(n);
  const wt = new Float64Array(n);
  let quarter = 0;
  for (const r of parsed) {
    const len = (r.e - r.s) / MIN;
    if (len < 60) quarter++;
    const i = Math.floor((r.s - start) / HOUR);
    sum[i] += r.p * len;
    wt[i] += len;
  }
  const values = new Float64Array(n);
  const holes: string[] = [];
  for (let i = 0; i < n; i++) {
    values[i] = wt[i] >= 59.99 ? sum[i] / wt[i] : NaN;
    if (Number.isNaN(values[i])) holes.push(fmtLocal(start + i * HOUR));
  }
  if (quarter) notes.push(`Datakilden leverte ${quarter} kvarterspriser (døgnmarkedet har kvartersoppløsning fra 1.10.2025). De er slått sammen til timesnitt fordi forbruk og effektledd regnes per time; kundens avregning kan være per kvarter.`);
  if (holes.length) notes.push(`${holes.length} timer mangler pris (f.eks. ${holes.slice(0, 2).join(", ")}). Beregningen stopper hvis de trengs.`);
  // Kvartersserie (for beregning per kvarter): kvarterspriser der kilden har dem, ellers timeprisen gjentatt
  let quarterSeries: TimeSeries | null = null;
  if (quarter) {
    const Q = 15 * MIN;
    const qn = (end - start) / Q;
    const qv = new Float64Array(qn).fill(NaN);
    for (const r of parsed) for (let s = r.s; s < r.e; s += Q) qv[(s - start) / Q] = r.p;
    quarterSeries = {
      kind: "pris",
      startUtc: start,
      resolutionMin: 15,
      values: qv,
      unit: "NOK/kWh",
      provenance: {
        status: "målt",
        source: `Historiske markedspriser ${area} per kvarter der kilden har det (fra 1.10.2025), ellers timepris – hvakosterstrommen.no (ENTSO-E, omregnet til NOK)`,
        period: { from: fmtLocal(start), to: fmtLocal(end - HOUR) },
      },
    };
  }
  return {
    quarterSeries,
    series: {
      kind: "pris",
      startUtc: start,
      resolutionMin: 60,
      values,
      unit: "NOK/kWh",
      provenance: {
        status: "målt",
        source: `Historiske markedspriser ${area} fra hvakosterstrommen.no (ENTSO-E i euro, omregnet til NOK av tjenesten, eks. mva.) – ikke kundens avregning`,
        period: { from: fmtLocal(start), to: fmtLocal(end - HOUR) },
      },
    },
    notes,
  };
}

// ---------------------------------------------------------------- dekning (vises før analysen lages)

/** Kilden har historiske priser fra og med denne datoen. Første hele kalenderår er 2022. */
export const SPOT_FIRST_DAY = "2021-12-01";
export const SPOT_SOURCE = "hvakosterstrommen.no";
export const SPOT_SOURCE_URL = "https://www.hvakosterstrommen.no/strompris-api";

/** Hele kalenderår kilden har data for, nyeste først. Inneværende år velges som «hittil i år». */
export function spotYears(today = new Date()) {
  const first = Number(SPOT_FIRST_DAY.slice(0, 4)) + 1;
  const last = today.getFullYear() - 1;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => last - i);
}

export interface SpotGap {
  from: string;
  to: string;
  days: number;
  /** før = før kilden starter, fremtid = ikke publisert ennå, mangler = kilden har ikke døgnet */
  reason: "før" | "fremtid" | "mangler";
}

export interface SpotCoverage {
  /** Ønsket periode (lokale datoer, inkl.) */
  from: string;
  to: string;
  days: number;
  /** Døgn med priser */
  coveredDays: number;
  /** Første og siste døgn med priser i perioden */
  firstDay: string | null;
  lastDay: string | null;
  /** Døgn med færre enn 23 timer i kilden */
  partialDays: string[];
  gaps: SpotGap[];
  complete: boolean;
}

/** Dekning for perioden ut fra antall prisrader per døgn (0 = mangler). Ren funksjon, testbar. */
export function spotCoverage(from: string, to: string, rowsPerDay: Map<string, number>, today: string): SpotCoverage {
  const days: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  const gaps: SpotGap[] = [];
  const partialDays: string[] = [];
  let covered = 0;
  let firstDay: string | null = null;
  let lastDay: string | null = null;
  for (const day of days) {
    const n = rowsPerDay.get(day) ?? 0;
    if (n > 0) {
      covered++;
      firstDay ??= day;
      lastDay = day;
      if (n < 23) partialDays.push(day);
      continue;
    }
    const reason: SpotGap["reason"] = day < SPOT_FIRST_DAY ? "før" : day > today ? "fremtid" : "mangler";
    const prev = gaps[gaps.length - 1];
    const prevNext = prev && new Date(`${prev.to}T00:00:00Z`);
    prevNext?.setUTCDate(prevNext.getUTCDate() + 1);
    if (prev && prev.reason === reason && prevNext!.toISOString().slice(0, 10) === day) {
      prev.to = day;
      prev.days++;
    } else gaps.push({ from: day, to: day, days: 1, reason });
  }
  return { from, to, days: days.length, coveredDays: covered, firstDay, lastDay, partialDays, gaps, complete: covered === days.length && partialDays.length === 0 };
}
