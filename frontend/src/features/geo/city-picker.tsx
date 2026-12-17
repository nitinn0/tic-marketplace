"use client";

import { useEffect, useId, useMemo, useState } from "react";

import { cn } from "@/lib/utils";

import { geoService, type GeoCity, type GeoCountry, type GeoState } from "./geo.service";

export type PlaceValue = {
  countryCode: string;
  countryName: string;
  stateCode: string;
  state: string;
  city: string;
};

export const EMPTY_PLACE: PlaceValue = { countryCode: "IN", countryName: "India", stateCode: "", state: "", city: "" };

/** "Pune, Maharashtra" — or "Maharashtra, India" when no city is picked. */
export function formatPlace(place: Pick<PlaceValue, "city" | "state" | "countryName">) {
  return [place.city, place.state, place.city ? "" : place.countryName].filter(Boolean).join(", ");
}

const defaultFieldClass =
  "w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:bg-white disabled:cursor-not-allowed disabled:opacity-60";

/**
 * Country -> state -> city picker backed by the Country State City API. Falls back to free-text
 * inputs when the lookup is unavailable, so forms never get stuck.
 */
export function CityPicker({
  value,
  onChange,
  requireCity = true,
  disabled,
  fieldClassName,
  idPrefix,
}: {
  value: PlaceValue;
  onChange: (value: PlaceValue) => void;
  /** When false, a state or country alone is a complete selection (e.g. state-wide coverage). */
  requireCity?: boolean;
  disabled?: boolean;
  fieldClassName?: string;
  idPrefix?: string;
}) {
  const generatedId = useId();
  const prefix = idPrefix ?? generatedId;
  const fieldClass = fieldClassName ?? defaultFieldClass;

  const [countries, setCountries] = useState<GeoCountry[] | null>(null);
  const [statesByCountry, setStatesByCountry] = useState<Record<string, GeoState[]>>({});
  const [citiesByKey, setCitiesByKey] = useState<Record<string, GeoCity[]>>({});
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [cityText, setCityText] = useState(value.city);
  const [syncedCity, setSyncedCity] = useState(value.city);

  // Keep the typed text in step when the parent changes the city (e.g. a reset).
  if (value.city !== syncedCity) {
    setSyncedCity(value.city);
    setCityText(value.city);
  }

  const states = value.countryCode ? (statesByCountry[value.countryCode] ?? null) : null;
  // Countries without states list their cities directly.
  const cityKey =
    !value.countryCode || !states ? null : states.length === 0 ? `${value.countryCode}:` : value.stateCode ? `${value.countryCode}:${value.stateCode}` : null;
  const cities = cityKey ? (citiesByKey[cityKey] ?? null) : null;
  const loadingCities = Boolean(cityKey) && !cities;

  useEffect(() => {
    let cancelled = false;
    geoService
      .countries()
      .then((data) => {
        if (!cancelled) setCountries(data);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLookupError(error instanceof Error ? error.message : "City lookup is unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const countryCode = value.countryCode;
  const statesLoaded = Boolean(countryCode && statesByCountry[countryCode]);
  useEffect(() => {
    if (!countryCode || lookupError || statesLoaded) return;
    let cancelled = false;
    geoService
      .states(countryCode)
      .catch(() => [] as GeoState[])
      .then((data) => {
        if (!cancelled) setStatesByCountry((current) => ({ ...current, [countryCode]: data }));
      });
    return () => {
      cancelled = true;
    };
  }, [countryCode, lookupError, statesLoaded]);

  const citiesLoaded = Boolean(cityKey && citiesByKey[cityKey]);
  useEffect(() => {
    if (!cityKey || lookupError || citiesLoaded) return;
    const [country, state] = cityKey.split(":");
    let cancelled = false;
    geoService
      .cities(country, state || undefined)
      .catch(() => [] as GeoCity[])
      .then((data) => {
        if (!cancelled) setCitiesByKey((current) => ({ ...current, [cityKey]: data }));
      });
    return () => {
      cancelled = true;
    };
  }, [cityKey, lookupError, citiesLoaded]);

  const cityNames = useMemo(() => new Map((cities ?? []).map((city) => [city.name.toLowerCase(), city.name])), [cities]);

  if (lookupError) {
    return (
      <div className="space-y-2">
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            id={`${prefix}-state`}
            aria-label="State"
            className={fieldClass}
            disabled={disabled}
            maxLength={120}
            placeholder="State"
            value={value.state}
            onChange={(event) => onChange({ ...value, state: event.target.value, stateCode: "" })}
          />
          <input
            id={`${prefix}-city`}
            aria-label="City"
            className={fieldClass}
            disabled={disabled}
            maxLength={120}
            placeholder={requireCity ? "City" : "City (optional)"}
            value={value.city}
            onChange={(event) => onChange({ ...value, city: event.target.value })}
          />
        </div>
        <p className="text-xs text-slate-500">City suggestions are unavailable right now; type the place instead.</p>
      </div>
    );
  }

  const hasStates = (states?.length ?? 0) > 0;

  return (
    <div className={cn("grid gap-2", hasStates ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
      <select
        id={`${prefix}-country`}
        aria-label="Country"
        className={fieldClass}
        disabled={disabled || !countries}
        value={value.countryCode}
        onChange={(event) => {
          const country = countries?.find((entry) => entry.iso2 === event.target.value);
          onChange({
            countryCode: event.target.value,
            countryName: country?.name ?? event.target.value,
            stateCode: "",
            state: "",
            city: "",
          });
        }}
      >
        {!countries ? <option value={value.countryCode}>{value.countryName || "Loading countries…"}</option> : null}
        {countries?.map((country) => (
          <option key={country.iso2} value={country.iso2}>
            {country.name}
          </option>
        ))}
      </select>

      {hasStates ? (
        <select
          id={`${prefix}-state`}
          aria-label="State"
          className={fieldClass}
          disabled={disabled || !states}
          value={value.stateCode}
          onChange={(event) => {
            const state = states?.find((entry) => entry.iso2 === event.target.value);
            onChange({ ...value, stateCode: event.target.value, state: state?.name ?? "", city: "" });
          }}
        >
          <option value="">{states ? "Select state" : "Loading states…"}</option>
          {states?.map((state) => (
            <option key={state.iso2} value={state.iso2}>
              {state.name}
            </option>
          ))}
        </select>
      ) : null}

      <div>
        <input
          id={`${prefix}-city`}
          aria-label="City"
          list={`${prefix}-city-options`}
          className={fieldClass}
          autoComplete="off"
          disabled={disabled || (hasStates && !value.stateCode)}
          placeholder={
            hasStates && !value.stateCode
              ? requireCity
                ? "Select a state first"
                : "City (optional)"
              : loadingCities
                ? "Loading cities…"
                : requireCity
                  ? "Search city"
                  : "City (optional)"
          }
          value={cityText}
          onChange={(event) => {
            const text = event.target.value;
            setCityText(text);
            // Only a city from the list counts as picked; partial text clears the selection.
            const match = cityNames.get(text.trim().toLowerCase());
            if (match) onChange({ ...value, city: match });
            else if (value.city) onChange({ ...value, city: "" });
          }}
          onBlur={() => {
            const match = cityNames.get(cityText.trim().toLowerCase());
            setCityText(match ?? (cities && cities.length === 0 ? cityText : value.city));
            if (!match && cities && cities.length === 0 && cityText.trim()) {
              // No city list for this state: accept the typed name.
              onChange({ ...value, city: cityText.trim() });
            }
          }}
        />
        <datalist id={`${prefix}-city-options`}>
          {cities?.map((city) => <option key={city.name} value={city.name} />)}
        </datalist>
      </div>
    </div>
  );
}
