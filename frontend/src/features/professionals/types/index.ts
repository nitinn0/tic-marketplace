import type { ProfileVerificationStatus } from "@/features/providers/types";

export type ProfessionalType = "CONSULTANT" | "LEAD_AUDITOR" | "LEAD_VERIFIER" | "INSPECTOR" | "TECHNICAL_EXPERT" | "OTHER";
export type AvailabilityStatus = "AVAILABLE" | "PARTIALLY_AVAILABLE" | "UNAVAILABLE";

export type ProfessionalExperience = {
  id: string;
  organizationName: string;
  jobTitle: string;
  /** YYYY-MM-DD */
  startDate: string;
  endDate: string | null;
  current: boolean;
  description: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ProfessionalProfile = {
  id: string;
  userId: string;
  firstName?: string;
  lastName?: string;
  professionalType: ProfessionalType;
  headline: string | null;
  bio: string | null;
  baseCity: string | null;
  primaryAccreditation: string | null;
  yearsExperience: number | null;
  availabilityStatus: AvailabilityStatus;
  verificationStatus: ProfileVerificationStatus;
  publicProfile: boolean;
  publiclyVisible: boolean;
  createdAt: string;
  updatedAt: string;
  experience: ProfessionalExperience[];
  services?: ProfessionalServiceItem[];
};

export type ProfessionalServiceItem = {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  effectiveActive: boolean;
  category: { id: string; name: string; categoryType?: string } | null;
  categoryPath: string[];
  assignedAt: string;
};

export type ProfessionalServicesInput = {
  serviceIds: string[];
  customServices?: Array<{ categoryId: string; name: string; description?: string | null }>;
};

export type ProfessionalProfileInput = {
  professionalType?: ProfessionalType;
  headline?: string | null;
  bio?: string | null;
  baseCity?: string | null;
  primaryAccreditation?: string | null;
  yearsExperience?: number | null;
  availabilityStatus?: AvailabilityStatus;
  publicProfile?: boolean;
};

export type OnboardProfessionalInput = ProfessionalProfileInput &
  Partial<ProfessionalServicesInput> & {
    firstName: string;
    lastName: string;
    professionalType: ProfessionalType;
  };

export type MarketplaceProfessional = {
  id: string;
  name: string;
  firstName: string;
  lastName: string;
  headline: string | null;
  professionalType: ProfessionalType;
  verified: boolean;
  yearsExperience: number | null;
  availabilityStatus: AvailabilityStatus;
  baseCity: string | null;
  primaryAccreditation: string | null;
  bio?: string | null;
};

export type ExperienceInput = {
  organizationName?: string;
  jobTitle?: string;
  startDate?: string;
  endDate?: string | null;
  description?: string | null;
};
