"use client";

import { useState } from "react";
import { MapPin, Plus, X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { CityPicker, EMPTY_PLACE, type PlaceValue } from "@/features/geo/city-picker";
import { locationLevelLabels } from "@/features/taxonomy/utils/labels";

import { providersService } from "../services/providers.service";
import type { CoverageType, ProviderLocationItem } from "../types";
import { COVERAGE_TYPES, coverageTypeLabels } from "../utils/labels";
import { SectionCard } from "./capability-section";

/** Where a provider delivers services: pick country, state and (optionally) city from the lookup. */
export function LocationsSection({
  organizationId,
  assigned,
  canEdit,
  canDelete = canEdit,
  onChanged,
  bare = false,
}: {
  organizationId: string;
  assigned: ProviderLocationItem[];
  canEdit: boolean;
  canDelete?: boolean;
  onChanged: (locations: ProviderLocationItem[]) => void | Promise<void>;
  /** Render without the section card (for embedding in another panel). */
  bare?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (location: ProviderLocationItem) => {
    setRemovingId(location.id);
    setError(null);
    try {
      const next = await providersService.removeLocation(organizationId, location.id);
      await onChanged(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove the location");
    } finally {
      setRemovingId(null);
    }
  };

  const body = (
    <div className="space-y-4">
      {assigned.length === 0 ? (
        <p className="text-sm text-slate-500">No locations added yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {assigned.map((location) => (
            <li key={location.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
              <span className="inline-flex items-center gap-2 text-slate-900">
                <MapPin className="h-3.5 w-3.5 text-[#E36F47]" aria-hidden />
                {location.label}
                {!location.active ? <span className="text-amber-700">(inactive)</span> : null}
              </span>
              <span className="flex items-center gap-2">
                <Badge>{locationLevelLabels[location.level]}</Badge>
                {location.coverageType ? <Badge tone="info">{coverageTypeLabels[location.coverageType]}</Badge> : null}
                {canDelete ? (
                  <button
                    type="button"
                    aria-label={`Remove ${location.label}`}
                    className="rounded-lg p-1 text-slate-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                    disabled={removingId === location.id}
                    onClick={() => void remove(location)}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}

      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {canEdit ? (
        adding ? (
          <AddLocationForm
            organizationId={organizationId}
            onCancel={() => setAdding(false)}
            onAdded={async (locations) => {
              setAdding(false);
              await onChanged(locations);
            }}
          />
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            Add location
          </Button>
        )
      ) : null}
    </div>
  );

  if (bare) return body;

  return (
    <SectionCard
      title="Locations"
      description="Where you deliver services. Pick a city, or only a state or country for wider coverage."
    >
      {body}
    </SectionCard>
  );
}

function defaultCoverage(place: PlaceValue): CoverageType {
  if (place.city) return "LOCAL";
  if (place.state) return "REGIONAL";
  return "NATIONAL";
}

function AddLocationForm({
  organizationId,
  onCancel,
  onAdded,
}: {
  organizationId: string;
  onCancel: () => void;
  onAdded: (locations: ProviderLocationItem[]) => Promise<void>;
}) {
  const [place, setPlace] = useState<PlaceValue>(EMPTY_PLACE);
  const [coverage, setCoverage] = useState<CoverageType | "">("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const locations = await providersService.addPlace(organizationId, {
        countryCode: place.countryCode,
        state: place.state || null,
        city: place.city || null,
        coverageType: coverage || defaultCoverage(place),
      });
      await onAdded(locations);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to add the location");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      <CityPicker value={place} onChange={setPlace} requireCity={false} disabled={saving} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Select
          aria-label="Coverage"
          className="sm:w-56"
          value={coverage}
          disabled={saving}
          onChange={(event) => setCoverage(event.target.value as CoverageType | "")}
        >
          <option value="">Coverage: {coverageTypeLabels[defaultCoverage(place)]} (default)</option>
          {COVERAGE_TYPES.map((type) => (
            <option key={type} value={type}>
              {coverageTypeLabels[type]}
            </option>
          ))}
        </Select>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving || !place.countryCode}>
            {saving ? "Adding..." : "Add"}
          </Button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
