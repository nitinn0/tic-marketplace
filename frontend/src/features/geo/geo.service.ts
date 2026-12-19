import { api } from "@/lib/api";

export type GeoCountry = { name: string; iso2: string; emoji?: string | null };
export type GeoState = { name: string; iso2: string };
export type GeoCity = { name: string };

/** Lookups proxied by the API from https://countrystatecity.in (the API key stays on the server). */
const cache = new Map<string, Promise<unknown>>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit) return hit as Promise<T>;
  const pending = load().catch((error: unknown) => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, pending);
  return pending;
}

/**
 * Offline fallback so pickers keep a state dropdown when the lookup API is down or not configured
 * (no CSC_API_KEY on the server). India is the marketplace's home country; other countries then
 * fall back to a typed city.
 */
const FALLBACK_COUNTRIES: GeoCountry[] = [{ name: "India", iso2: "IN", emoji: "🇮🇳" }];
const FALLBACK_STATES: Record<string, GeoState[]> = {
  IN: [
    ["AN", "Andaman and Nicobar Islands"],
    ["AP", "Andhra Pradesh"],
    ["AR", "Arunachal Pradesh"],
    ["AS", "Assam"],
    ["BR", "Bihar"],
    ["CH", "Chandigarh"],
    ["CT", "Chhattisgarh"],
    ["DH", "Dadra and Nagar Haveli and Daman and Diu"],
    ["DL", "Delhi"],
    ["GA", "Goa"],
    ["GJ", "Gujarat"],
    ["HR", "Haryana"],
    ["HP", "Himachal Pradesh"],
    ["JK", "Jammu and Kashmir"],
    ["JH", "Jharkhand"],
    ["KA", "Karnataka"],
    ["KL", "Kerala"],
    ["LA", "Ladakh"],
    ["LD", "Lakshadweep"],
    ["MP", "Madhya Pradesh"],
    ["MH", "Maharashtra"],
    ["MN", "Manipur"],
    ["ML", "Meghalaya"],
    ["MZ", "Mizoram"],
    ["NL", "Nagaland"],
    ["OR", "Odisha"],
    ["PY", "Puducherry"],
    ["PB", "Punjab"],
    ["RJ", "Rajasthan"],
    ["SK", "Sikkim"],
    ["TN", "Tamil Nadu"],
    ["TG", "Telangana"],
    ["TR", "Tripura"],
    ["UP", "Uttar Pradesh"],
    ["UT", "Uttarakhand"],
    ["WB", "West Bengal"],
  ].map(([iso2, name]) => ({ iso2, name })),
};

const code = (value: string) => encodeURIComponent(value.trim().toUpperCase());

export const geoService = {
  countries: () =>
    cached("countries", () => api
        .get<{ countries: GeoCountry[] }>("/geo/countries")
        .then((data) => (data.countries.length ? data.countries : FALLBACK_COUNTRIES))
        .catch(() => FALLBACK_COUNTRIES),
    ),
  states: (countryCode: string) =>
    cached(`states:${countryCode}`, () =>
      api
        .get<{ states: GeoState[] }>(`/geo/countries/${code(countryCode)}/states`)
        .then((data) => (data.states.length ? data.states : (FALLBACK_STATES[countryCode.toUpperCase()] ?? [])))
        .catch(() => FALLBACK_STATES[countryCode.toUpperCase()] ?? []),
    ),
  cities: (countryCode: string, stateCode?: string) =>
    cached(`cities:${countryCode}:${stateCode ?? ""}`, () =>
      api
        .get<{ cities: GeoCity[] }>(
          stateCode
            ? `/geo/countries/${code(countryCode)}/states/${code(stateCode)}/cities`
            : `/geo/countries/${code(countryCode)}/cities`,
        )
        .then((data) => data.cities),
    ),
};
