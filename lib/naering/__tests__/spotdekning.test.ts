import { describe, expect, it } from "vitest";
import { spotCoverage, spotYears } from "../prices";

const map = (days: [string, number][]) => new Map(days);

describe("spotprisdekning", () => {
  it("helt år med alle døgn er komplett", () => {
    const m = new Map<string, number>();
    for (let d = new Date("2025-01-01T00:00:00Z"); d.getUTCFullYear() === 2025; d.setUTCDate(d.getUTCDate() + 1)) m.set(d.toISOString().slice(0, 10), 24);
    const c = spotCoverage("2025-01-01", "2025-12-31", m, "2026-12-04");
    expect(c).toMatchObject({ days: 365, coveredDays: 365, firstDay: "2025-01-01", lastDay: "2025-12-31", complete: true, gaps: [] });
  });

  it("slår sammen sammenhengende hull og skiller fremtid fra manglende", () => {
    const c = spotCoverage("2026-12-01", "2026-12-07", map([["2026-12-01", 96], ["2026-12-04", 96]]), "2026-12-04");
    expect(c.coveredDays).toBe(2);
    expect(c.lastDay).toBe("2026-12-04");
    expect(c.gaps).toEqual([
      { from: "2026-12-02", to: "2026-12-03", days: 2, reason: "mangler" },
      { from: "2026-12-05", to: "2026-12-07", days: 3, reason: "fremtid" },
    ]);
    expect(c.complete).toBe(false);
  });

  it("døgn før kilden starter og ufullstendige døgn vises", () => {
    const c = spotCoverage("2021-11-30", "2021-12-02", map([["2021-12-01", 24], ["2021-12-02", 10]]), "2026-12-04");
    expect(c.gaps).toEqual([{ from: "2021-11-30", to: "2021-11-30", days: 1, reason: "før" }]);
    expect(c.partialDays).toEqual(["2021-12-02"]);
    expect(c.complete).toBe(false);
  });

  it("årslista starter med første hele år hos kilden", () => {
    expect(spotYears(new Date("2026-12-04"))).toEqual([2025, 2024, 2023, 2022]);
  });
});
