"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Download, ExternalLink, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CoverageType, ProfileVerificationStatus } from "@/features/providers/types";
import {
  coverageTypeLabels,
  formatProviderTypes,
  profileVerificationLabels,
  profileVerificationTones,
} from "@/features/providers/utils/labels";
import { api, getApiBaseUrl } from "@/lib/api";
import { routes } from "@/lib/constants";

type ProviderDetail = {
  id: string;
  organizationId: string;
  verificationStatus: ProfileVerificationStatus;
  verifiedAt: string | null;
  publicProfile: boolean;
  providerTypes: string[];
  headline: string | null;
  description: string | null;
  yearsInBusiness: number | null;
  createdAt: string;
  updatedAt: string;
  organization: {
    id: string;
    displayName: string;
    legalName: string;
    organizationType: string;
    status: string;
    verificationStatus: string;
    registrationNumber: string | null;
    taxId: string | null;
    website: string | null;
    description: string | null;
    countryCode: string | null;
    createdAt: string;
  };
  members: Array<{
    id: string;
    isOwner: boolean;
    membershipStatus: string;
    joinedAt: string | null;
    roles: string[];
    user: { id: string; firstName: string; lastName: string; email: string; phone: string | null; status: string; createdAt: string };
  }>;
  services: Array<{
    id: string;
    name: string;
    slug: string;
    active: boolean;
    categoryPath: string[];
    assignedAt: string;
    documents: Array<{ id: string; originalName: string; mimeType: string; sizeBytes: number; createdAt: string }>;
  }>;
  standards: Array<{ id: string; code: string; name: string; version: string | null }>;
  industries: Array<{ id: string; name: string }>;
  locations: Array<{ id: string; label: string; level: string; coverageType: CoverageType | null }>;
  history: Array<{ id: string; action: string; createdAt: string; actor: { name: string; email: string } | null }>;
};

const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" });
const dateTimeFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Section({ title, children, count }: { title: string; children: ReactNode; count?: number }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-slate-900">
        {title}
        {count !== undefined ? <span className="text-sm font-normal text-slate-500">({count})</span> : null}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-slate-500">{label}</dt>
      <dd className="break-words text-slate-900">{children ?? "—"}</dd>
    </>
  );
}

async function downloadDocument(providerId: string, documentId: string, fileName: string) {
  const base = getApiBaseUrl().replace(/\/$/, "");
  const token = window.localStorage.getItem("tic_access_token");
  const response = await fetch(`${base}/admin/providers/${providerId}/documents/${documentId}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export default function AdminProviderDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const [provider, setProvider] = useState<ProviderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"verify" | "reject" | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const data = await api.get<ProviderDetail>(`/admin/providers/${encodeURIComponent(id)}`);
      setProvider(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load this provider");
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    if (!id) return;
    api
      .get<ProviderDetail>(`/admin/providers/${encodeURIComponent(id)}`)
      .then((data) => {
        if (!cancelled) setProvider(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Unable to load this provider");
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const act = async (action: "verify" | "reject") => {
    if (!provider) return;
    if (action === "reject" && !window.confirm(`Reject verification for ${provider.organization.displayName}?`)) return;
    setBusy(action);
    setActionError(null);
    setNotice(null);
    try {
      await api.post(`/admin/providers/${provider.id}/${action}`, {});
      setNotice(action === "verify" ? "Provider verified. They are now visible to buyers." : "Verification rejected. The provider has been notified.");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <Link href={routes.adminVerification} className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:text-sky-800">
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Back to provider verification
      </Link>

      {error ? (
        <p className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : !provider ? (
        <div className="mt-6 flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading provider…
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-700">Provider review</p>
              <h1 className="mt-2 font-display text-3xl font-bold text-slate-900">{provider.organization.displayName}</h1>
              <p className="mt-1 text-sm text-slate-500">
                {formatProviderTypes(provider.providerTypes)} · Submitted {dateFormat.format(new Date(provider.createdAt))}
              </p>
              {provider.headline ? <p className="mt-3 max-w-2xl text-base text-slate-700">{provider.headline}</p> : null}
            </div>
            <Badge tone={profileVerificationTones[provider.verificationStatus]}>
              {profileVerificationLabels[provider.verificationStatus]}
            </Badge>
          </div>

          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5">
            <p className="font-semibold text-slate-900">Verification decision</p>
            <p className="mt-1 text-sm text-slate-600">
              {provider.verificationStatus === "VERIFIED"
                ? `Verified${provider.verifiedAt ? ` on ${dateFormat.format(new Date(provider.verifiedAt))}` : ""}. The company and its services are visible to buyers.`
                : provider.verificationStatus === "REJECTED"
                  ? "Rejected. The provider stays hidden from buyers until verified."
                  : "Review the details below. Until verified, the company and its services stay hidden from buyers."}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {provider.verificationStatus !== "VERIFIED" ? (
                <Button type="button" disabled={busy !== null} onClick={() => void act("verify")}>
                  {busy === "verify" ? "Verifying…" : "Verify provider"}
                </Button>
              ) : null}
              {provider.verificationStatus !== "REJECTED" ? (
                <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act("reject")}>
                  {busy === "reject" ? "Rejecting…" : provider.verificationStatus === "VERIFIED" ? "Revoke verification" : "Reject"}
                </Button>
              ) : null}
            </div>
            {notice ? <p className="mt-3 text-sm text-emerald-700">{notice}</p> : null}
            {actionError ? <p className="mt-3 text-sm text-red-700">{actionError}</p> : null}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Organization">
              <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-2 text-sm">
                <Row label="Display name">{provider.organization.displayName}</Row>
                <Row label="Legal name">{provider.organization.legalName}</Row>
                <Row label="Registration no.">{provider.organization.registrationNumber}</Row>
                <Row label="Tax ID">{provider.organization.taxId}</Row>
                <Row label="Website">
                  {provider.organization.website ? (
                    <a
                      href={provider.organization.website}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-sky-700 hover:underline"
                    >
                      {provider.organization.website}
                      <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  ) : null}
                </Row>
                <Row label="Country">{provider.organization.countryCode}</Row>
                <Row label="Status">{provider.organization.status}</Row>
                <Row label="Created">{dateFormat.format(new Date(provider.organization.createdAt))}</Row>
              </dl>
            </Section>

            <Section title="Profile">
              <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-2 text-sm">
                <Row label="Provider types">{formatProviderTypes(provider.providerTypes)}</Row>
                <Row label="Years in business">{provider.yearsInBusiness ?? null}</Row>
                <Row label="Visibility">{provider.publicProfile ? "Public (opted in)" : "Private"}</Row>
                <Row label="Last updated">{dateTimeFormat.format(new Date(provider.updatedAt))}</Row>
              </dl>
              {provider.description ? (
                <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{provider.description}</p>
              ) : null}
              {provider.organization.description && provider.organization.description !== provider.description ? (
                <p className="mt-3 whitespace-pre-wrap border-t border-slate-100 pt-3 text-sm text-slate-500">
                  {provider.organization.description}
                </p>
              ) : null}
            </Section>
          </div>

          <Section title="People" count={provider.members.length}>
            {provider.members.length === 0 ? (
              <p className="text-sm text-slate-500">No members.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {provider.members.map((member) => (
                  <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                    <div>
                      <p className="font-medium text-slate-900">
                        {member.user.firstName} {member.user.lastName}
                        {member.isOwner ? <span className="ml-2 text-xs font-semibold text-amber-700">Owner</span> : null}
                      </p>
                      <p className="text-slate-500">
                        <a href={`mailto:${member.user.email}`} className="hover:underline">
                          {member.user.email}
                        </a>
                        {member.user.phone ? ` · ${member.user.phone}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {member.roles.map((role) => (
                        <Badge key={role}>{role}</Badge>
                      ))}
                      <Badge tone={member.membershipStatus === "ACTIVE" ? "success" : "warning"}>{member.membershipStatus}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Services" count={provider.services.length}>
            {provider.services.length === 0 ? (
              <p className="text-sm text-slate-500">No services selected yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {provider.services.map((service) => (
                  <li key={service.id} className="py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link href={routes.service(service.slug)} className="font-medium text-slate-900 hover:text-sky-700">
                        {service.name}
                      </Link>
                      {!service.active ? <Badge tone="warning">Inactive</Badge> : null}
                    </div>
                    {service.categoryPath.length ? (
                      <p className="mt-0.5 text-xs text-slate-500">{service.categoryPath.join(" › ")}</p>
                    ) : null}
                    {service.documents.length ? (
                      <ul className="mt-2 flex flex-wrap gap-2">
                        {service.documents.map((document) => (
                          <li key={document.id}>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:border-sky-300 hover:text-sky-800"
                              onClick={() =>
                                void downloadDocument(provider.id, document.id, document.originalName).catch((err: unknown) =>
                                  setActionError(err instanceof Error ? err.message : "Download failed"),
                                )
                              }
                            >
                              <Download className="h-3 w-3" aria-hidden />
                              {document.originalName}
                              <span className="text-slate-400">{formatBytes(document.sizeBytes)}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <div className="grid gap-6 lg:grid-cols-3">
            <Section title="Locations" count={provider.locations.length}>
              {provider.locations.length === 0 ? (
                <p className="text-sm text-slate-500">None listed.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {provider.locations.map((location) => (
                    <li key={location.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-900">{location.label}</span>
                      {location.coverageType ? <Badge tone="info">{coverageTypeLabels[location.coverageType]}</Badge> : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="Standards" count={provider.standards.length}>
              {provider.standards.length === 0 ? (
                <p className="text-sm text-slate-500">None listed.</p>
              ) : (
                <ul className="space-y-1.5 text-sm">
                  {provider.standards.map((standard) => (
                    <li key={standard.id}>
                      <span className="font-medium text-slate-900">{standard.code}</span>{" "}
                      <span className="text-slate-500">{standard.name}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title="Industries" count={provider.industries.length}>
              {provider.industries.length === 0 ? (
                <p className="text-sm text-slate-500">None listed.</p>
              ) : (
                <ul className="flex flex-wrap gap-2">
                  {provider.industries.map((industry) => (
                    <li key={industry.id}>
                      <Badge>{industry.name}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          {provider.history.length ? (
            <Section title="Review history">
              <ul className="space-y-2 text-sm">
                {provider.history.map((entry) => (
                  <li key={entry.id} className="text-slate-700">
                    <span className="font-medium">{entry.action === "PROVIDER_VERIFIED" ? "Verified" : "Rejected"}</span>
                    {entry.actor ? ` by ${entry.actor.name || entry.actor.email}` : ""} ·{" "}
                    <span className="text-slate-500">{dateTimeFormat.format(new Date(entry.createdAt))}</span>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      )}
    </div>
  );
}
