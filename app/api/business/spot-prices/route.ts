import { z } from "zod";
import { requireAccess } from "@/lib/server/auth";
import { body, handler, HttpError, preflight } from "@/lib/server/http";
import { periodRange } from "@/lib/naering/analysis";
import { PRICE_AREAS, SPOT_SOURCE, SPOT_SOURCE_URL, spotYears } from "@/lib/naering/prices";
import { settingsSchema } from "@/lib/naering/settings";
import { geocode, spotStatus } from "@/lib/server/naering/sources";

export const OPTIONS = preflight;
// Første henting av et helt år er 365 døgnfiler (8 samtidig). Senere går det fra mellomlageret.
export const maxDuration = 60;

const schema = z.object({
  period: settingsSchema.shape.period,
  /** Valgt prisområde. Mangler det, foreslås det fra adressen. */
  priceArea: z.enum(PRICE_AREAS).nullable().default(null),
  address: z.string().max(300).default(""),
  /** status = bare se hva som er lagret, hent = hent det som mangler, oppdater = hent alt på nytt */
  mode: z.enum(["status", "hent", "oppdater"]).default("status"),
});

/** Spotprisene for analyseperioden: kilde, prisområde og hvilke døgn som faktisk er dekket. */
export const POST = handler(async (req) => {
  await requireAccess(req);
  const input = await body(req, schema);
  let area = input.priceArea;
  let areaSource: "valgt" | "adresse" = "valgt";
  if (!area) {
    if (input.address.trim().length < 3) throw new HttpError(422, "Velg prisområde eller legg inn adressen.", "INCOMPLETE");
    area = (await geocode(input.address)).priceArea;
    areaSource = "adresse";
    if (!area) throw new HttpError(422, "Fant ikke prisområde fra adressen. Velg prisområde.", "INCOMPLETE");
  }
  const r = periodRange(input.period);
  const status = await spotStatus(area, r.fromDay, r.lastDay, { fetch: input.mode !== "status", refresh: input.mode === "oppdater" });
  return {
    source: SPOT_SOURCE,
    sourceUrl: SPOT_SOURCE_URL,
    sourceNote: "Day-ahead-priser fra ENTSO-E, omregnet til NOK, eks. mva.",
    priceArea: area,
    priceAreaSource: areaSource,
    periodLabel: r.label,
    years: spotYears(),
    ...status,
  };
});
