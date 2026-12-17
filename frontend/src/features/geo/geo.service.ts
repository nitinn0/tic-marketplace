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

const code = (value: string) => encodeURIComponent(value.trim().toUpperCase());

export const geoService = {
  countries: () =>
    cached("countries", () => api.get<{ countries: GeoCountry[] }>("/geo/countries").then((data) => data.countries)),
  states: (countryCode: string) =>
    cached(`states:${countryCode}`, () =>
      api.get<{ states: GeoState[] }>(`/geo/countries/${code(countryCode)}/states`).then((data) => data.states),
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
