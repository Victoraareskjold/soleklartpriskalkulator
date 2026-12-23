import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown[]>();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  asJson: (v: unknown) => v,
  sql: async (q: TemplateStringsArray, ...v: unknown[]) => {
    if (q[0].includes("insert into calc.spot_prices")) return void store.set(v[1] as string, v[2] as unknown[]);
    if (q[0].includes("calc.tariffs")) return [{ id: v[0], name: "Test", valid_from: new Date("2025-01-01"), valid_to: null, last_checked: new Date("2025-01-01"), definition: {} }];
    if (!q[0].includes("calc.spot_prices")) return [];
    return [...store].filter(([d]) => d >= (v[1] as string) && d <= (v[2] as string)).map(([d, rows]) => ({ day: new Date(d), rows, n: rows.length, fetched_at: new Date() }));
  },
}));
import { prepareRun, type QuoteContext } from "../run";
import { spotRows, spotStatus } from "../sources";
import type { AnalysisRow } from "../store";

const day = Array.from({ length: 24 }, () => ({ NOK_per_kWh: 1 }));
/** Svarer per dato (MM-DD). PVGIS er alltid nede. */
const source = (status: (d: string) => number) =>
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.includes("hvakosterstrommen")) throw new Error("PVGIS er nede");
    const s = status(/\/(\d\d-\d\d)_/.exec(url)![1]);
    return new Response(s === 200 ? JSON.stringify(day) : "", { status: s });
  }));

beforeEach(() => store.clear());

describe("henting av spotpriser", () => {
  it.each([2022, 2023, 2024, 2025])("henter hele %i uten å kalle PVGIS", async (y) => {
    source(() => 200);
    const r = await spotStatus("NO1", `${y}-01-01`, `${y}-12-31`, { fetch: true });
    expect(r.coverage.complete).toBe(true);
    expect(r.error).toBeNull();
    expect(vi.mocked(fetch).mock.calls.every(([u]) => String(u).startsWith("https://www.hvakosterstrommen.no/"))).toBe(true);
  });

  it("ett døgn som feiler stopper ikke resten", async () => {
    source((d) => (d === "01-03" ? 403 : 200));
    const r = await spotStatus("NO1", "2025-01-01", "2025-01-31", { fetch: true });
    expect(r.coverage.coveredDays).toBe(30);
    expect(r.error).toContain("HTTP 403");
  });

  it("gir seg når kilden er nede, og beholder lagrede priser ved ny henting", async () => {
    source(() => 200);
    await spotRows("NO1", "2025-01-01", "2025-01-31");
    source(() => 403);
    const r = await spotRows("NO1", "2025-01-01", "2025-02-28", true);
    expect(vi.mocked(fetch).mock.calls).toHaveLength(8);
    expect(r.rows).toHaveLength(31 * 24);
    expect(r.failed).toHaveLength(28);
  });

  it("skiller døgn kilden ikke har fra døgn som feilet", async () => {
    source((d) => (d === "01-02" ? 404 : 200));
    const r = await spotRows("NO1", "2025-01-01", "2025-01-04");
    expect(r.unavailable).toEqual(["2025-01-02"]);
    expect(r.failed).toEqual([]);
  });

  it("analysen henter og lagrer spotprisene selv om PVGIS er nede", async () => {
    source(() => 200);
    const settings = {
      period: { kind: "år", year: 2025 },
      location: { address: "", lat: 59.9, lon: 10.7, priceArea: "NO1", priceAreaSource: "valgt" },
      meteringPoint: { tariffId: "11111111-1111-4111-8111-111111111111" },
    };
    const run = prepareRun({ id: "a", settings } as unknown as AnalysisRow, { quote: { kwp: 10 } as QuoteContext });
    await expect(run).rejects.toThrow(/PVGIS.*Spotprisene er hentet og lagret/);
    expect(store.size).toBe(365);
  }, 20_000);
});
