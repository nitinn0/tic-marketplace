"use client";

import { useEffect, useState, type FormEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/features/providers/components/capability-section";
import {
  ServiceCascadePicker,
  type CustomServiceDraft,
} from "@/features/providers/components/service-cascade-picker";
import { providersService } from "@/features/providers/services/providers.service";
import type { ProviderCatalog } from "@/features/providers/types";

import { professionalsService } from "../services/professionals.service";
import type { ProfessionalServiceItem } from "../types";

type CascadeCatalog = Pick<ProviderCatalog, "categories" | "services">;

/** Lets an independent professional choose the catalogue services they offer, or add new ones. */
export function ProfessionalServicesSection({
  services,
  canEdit,
  onChanged,
}: {
  services: ProfessionalServiceItem[];
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [catalog, setCatalog] = useState<CascadeCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([]);
  const [customServices, setCustomServices] = useState<CustomServiceDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!editing || catalog) return;
    let cancelled = false;
    providersService
      .onboardingCatalog()
      .then((data) => {
        if (!cancelled) setCatalog(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setCatalogError(err instanceof Error ? err.message : "Unable to load the service catalogue");
      });
    return () => {
      cancelled = true;
    };
  }, [editing, catalog]);

  const startEditing = () => {
    setSelectedServiceIds(services.map((service) => service.id));
    setCustomServices([]);
    setError(null);
    setNotice(null);
    setEditing(true);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await professionalsService.replaceServices({
        serviceIds: selectedServiceIds,
        customServices: customServices.map(({ categoryId, name, description }) => ({ categoryId, name, description })),
      });
      setEditing(false);
      setNotice("Services updated on your profile.");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save services");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionCard
      title="Services you offer"
      description="Buyers and companies find independents by these services."
      action={
        canEdit && !editing ? (
          <Button type="button" variant="outline" size="sm" onClick={startEditing}>
            {services.length ? "Edit services" : "Add services"}
          </Button>
        ) : null
      }
    >
      {editing ? (
        <form className="space-y-4" onSubmit={(event) => void onSubmit(event)}>
          {catalogError ? (
            <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{catalogError}</p>
          ) : null}
          {!catalog && !catalogError ? <p className="text-sm text-slate-500">Loading service catalogue…</p> : null}
          <ServiceCascadePicker
            catalog={catalog}
            selectedServiceIds={selectedServiceIds}
            onSelectedServiceIdsChange={setSelectedServiceIds}
            customServices={customServices}
            onCustomServicesChange={setCustomServices}
            disabled={saving || !catalog}
          />
          {error ? (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" disabled={saving || !catalog}>
              {saving ? "Saving..." : "Save services"}
            </Button>
            <Button type="button" variant="outline" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : services.length ? (
        <ul className="flex flex-wrap gap-2">
          {services.map((service) => (
            <li key={service.id} title={service.categoryPath.join(" › ")}>
              <Badge tone={service.effectiveActive ? "info" : "neutral"}>{service.name}</Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-500">No services yet. Add the services you offer so buyers can find you.</p>
      )}
      {notice && !editing ? <p className="mt-3 text-sm text-emerald-700">{notice}</p> : null}
    </SectionCard>
  );
}
