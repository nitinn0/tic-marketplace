import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, ProfessionalExperience, ProfessionalProfile } from '@prisma/client';

import { AUDIT_ACTIONS, AUDIT_ENTITIES } from '../../../common/audit/audit-actions.js';
import { AuditService } from '../../../common/audit/audit.service.js';
import {
  COMPANY_CLASSIFICATION_BLOCKED_MESSAGE,
  containsCompanyClassification,
} from '../../../common/moderation/company-classification.js';
import { isUniqueViolation } from '../../../common/utils/prisma-errors.js';
import { diffChanges, optionalText } from '../../../common/utils/record-changes.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { CreateExperienceDto, UpdateExperienceDto } from '../dto/professional-experience.dto.js';
import {
  CreateProfessionalProfileDto,
  OnboardProfessionalDto,
  SelectProfessionalServicesDto,
  UpdateProfessionalProfileDto,
} from '../dto/professional-profile.dto.js';
import { TaxonomyLookupService } from '../../taxonomy/services/taxonomy-lookup.service.js';
import { isEffectivelyActive } from '../../taxonomy/utils/tree.util.js';
import { slugify } from '../../taxonomy/utils/slug.util.js';
import { isProfessionalProfilePubliclyVisible, PUBLIC_PROFESSIONAL_PROFILE_WHERE } from '../professional-visibility.js';

const EXPERIENCE_ORDER: Prisma.ProfessionalExperienceOrderByWithRelationInput[] = [
  { startDate: 'desc' },
  { endDate: { sort: 'desc', nulls: 'first' } },
  { createdAt: 'desc' },
];

const toDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
const formatDate = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);
const todayUtc = () => new Date().toISOString().slice(0, 10);

function toExperience(row: ProfessionalExperience) {
  return {
    id: row.id,
    organizationName: row.organizationName,
    jobTitle: row.jobTitle,
    startDate: formatDate(row.startDate),
    endDate: formatDate(row.endDate),
    current: row.endDate === null,
    description: row.description,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function assertDateRange(startDate: string, endDate: string | null) {
  if (startDate > todayUtc()) throw new BadRequestException('startDate cannot be in the future');
  if (endDate && endDate < startDate) throw new BadRequestException('endDate cannot be before startDate');
}

function assertIndividualName(...parts: Array<string | null | undefined>) {
  const fullName = parts.filter(Boolean).join(' ').trim();
  if (!fullName) return;
  if (containsCompanyClassification(fullName)) {
    throw new BadRequestException(COMPANY_CLASSIFICATION_BLOCKED_MESSAGE);
  }
}

/**
 * Professional profiles belong to an individual user; every operation is keyed by the
 * authenticated user's id, so one user can never read or change another user's profile.
 */
@Injectable()
export class ProfessionalProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lookup: TaxonomyLookupService,
  ) {}

  async get(userId: string) {
    const profile = await this.prisma.professionalProfile.findUnique({
      where: { userId },
      include: {
        user: { select: { status: true, firstName: true, lastName: true } },
        experience: { orderBy: EXPERIENCE_ORDER },
      },
    });
    if (!profile) throw new NotFoundException('Professional profile not found');

    return {
      ...this.toProfile(profile),
      firstName: profile.user.firstName,
      lastName: profile.user.lastName,
      publiclyVisible: isProfessionalProfilePubliclyVisible(profile, profile.user),
      experience: profile.experience.map(toExperience),
      services: await this.listServices(profile.id),
    };
  }

  async listOwnServices(userId: string) {
    const profile = await this.requireProfile(userId);
    return this.listServices(profile.id);
  }

  /** Services an individual offers, with their category path, sorted like provider services. */
  async listServices(professionalId: string) {
    const [rows, index] = await Promise.all([
      this.prisma.professionalService.findMany({ where: { professionalId }, include: { service: true } }),
      this.lookup.categoryIndex(),
    ]);
    return rows
      .map(({ service, createdAt }) => {
        const category = index.byId.get(service.categoryId);
        return {
          id: service.id,
          name: service.name,
          slug: service.slug,
          active: service.active,
          effectiveActive: service.active && isEffectivelyActive(index, service.categoryId),
          category: category ? { id: category.id, name: category.name, categoryType: category.categoryType } : null,
          categoryPath: this.lookup.categoryPath(index, service.categoryId),
          assignedAt: createdAt,
        };
      })
      .sort((a, b) => a.categoryPath.join('/').localeCompare(b.categoryPath.join('/')) || a.name.localeCompare(b.name));
  }

  /** Replaces the services this individual offers. New custom services are added to the catalogue. */
  async setServices(userId: string, dto: SelectProfessionalServicesDto) {
    const profile = await this.requireProfile(userId);

    const customIds: string[] = [];
    for (const custom of dto.customServices ?? []) {
      customIds.push(await this.ensureCatalogueService(userId, custom));
    }
    const serviceIds = [...new Set([...(dto.serviceIds ?? []), ...customIds])];

    const invalid = await this.lookup.unassignableIds('services', serviceIds);
    if (invalid.length > 0) {
      throw new BadRequestException(`Some services do not exist or are inactive: ${invalid.join(', ')}`);
    }

    const current = await this.prisma.professionalService.findMany({
      where: { professionalId: profile.id },
      select: { serviceId: true },
    });
    const currentIds = new Set(current.map((row) => row.serviceId));
    const wanted = new Set(serviceIds);
    const added = serviceIds.filter((id) => !currentIds.has(id));
    const removed = [...currentIds].filter((id) => !wanted.has(id));

    if (added.length || removed.length) {
      await this.prisma.$transaction(async (tx) => {
        if (removed.length) {
          await tx.professionalService.deleteMany({
            where: { professionalId: profile.id, serviceId: { in: removed } },
          });
        }
        if (added.length) {
          await tx.professionalService.createMany({
            data: added.map((serviceId) => ({ professionalId: profile.id, serviceId })),
            skipDuplicates: true,
          });
        }
        await this.audit.log(
          {
            action: AUDIT_ACTIONS.professionalProfileUpdated,
            entityType: AUDIT_ENTITIES.professionalProfile,
            entityId: profile.id,
            actorUserId: userId,
            targetUserId: userId,
            metadata: { services: { added, removed } },
          },
          tx,
        );
      });
    }

    return this.listServices(profile.id);
  }

  private async ensureCatalogueService(
    actorId: string,
    input: { categoryId: string; name: string; description?: string | null },
  ) {
    const index = await this.lookup.categoryIndex();
    if (!isEffectivelyActive(index, input.categoryId)) {
      throw new BadRequestException('Choose an active subcategory');
    }
    if (!index.byId.get(input.categoryId)?.parentId) {
      throw new BadRequestException('Choose a subcategory, not a top-level category');
    }

    const name = input.name.trim().replace(/\s+/g, ' ');
    const description = input.description?.trim() || null;
    const existing = await this.prisma.service.findFirst({
      where: { categoryId: input.categoryId, name: { equals: name, mode: 'insensitive' } },
    });
    if (existing) {
      if (!existing.active) throw new BadRequestException('This service exists but is inactive');
      return existing.id;
    }

    const base = slugify(name);
    if (!base) throw new BadRequestException('Enter a name that can be used in the service URL');
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const slug = attempt === 0 ? base : `${base.slice(0, 110)}-${attempt + 1}`.replace(/-+$/g, '');
      try {
        const service = await this.prisma.service.create({
          data: { categoryId: input.categoryId, name, slug, description, active: true },
        });
        await this.audit.log({
          action: AUDIT_ACTIONS.taxonomyCreated,
          entityType: AUDIT_ENTITIES.service,
          entityId: service.id,
          actorUserId: actorId,
          metadata: { name, slug, categoryId: input.categoryId, postedByProfessional: true },
        });
        return service.id;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new ConflictException('A service with this name could not be created');
  }

  /**
   * Self-serve join for independents. Assigns the PROFESSIONAL global role, updates the
   * personal name (rejecting company classifications), and creates the profile.
   */
  async onboard(userId: string, dto: OnboardProfessionalDto) {
    assertIndividualName(dto.firstName, dto.lastName);

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, status: true } });
    if (!user || user.status !== 'ACTIVE') {
      throw new BadRequestException('User account is not active');
    }

    if (await this.prisma.professionalProfile.findUnique({ where: { userId }, select: { id: true } })) {
      throw new ConflictException('You already have a professional profile');
    }

    const role = await this.prisma.role.findUnique({ where: { code: 'PROFESSIONAL' } });
    if (!role) {
      throw new BadRequestException('Professional role is not configured');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { firstName: dto.firstName.trim(), lastName: dto.lastName.trim() },
        });
        await tx.userRole.upsert({
          where: { userId_roleId: { userId, roleId: role.id } },
          update: {},
          create: { userId, roleId: role.id },
        });
        const profile = await tx.professionalProfile.create({
          data: {
            userId,
            professionalType: dto.professionalType,
            headline: optionalText(dto.headline) ?? null,
            bio: optionalText(dto.bio) ?? null,
            baseCity: optionalText(dto.baseCity) ?? null,
            primaryAccreditation: optionalText(dto.primaryAccreditation) ?? null,
            yearsExperience: dto.yearsExperience ?? null,
            availabilityStatus: dto.availabilityStatus ?? 'AVAILABLE',
            publicProfile: dto.publicProfile ?? true,
          },
        });
        await this.audit.log(
          {
            action: AUDIT_ACTIONS.professionalProfileCreated,
            entityType: AUDIT_ENTITIES.professionalProfile,
            entityId: profile.id,
            actorUserId: userId,
            targetUserId: userId,
            metadata: {
              professionalType: profile.professionalType,
              publicProfile: profile.publicProfile,
              onboard: true,
            },
          },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('You already have a professional profile');
      throw error;
    }

    if (dto.serviceIds?.length || dto.customServices?.length) {
      await this.setServices(userId, { serviceIds: dto.serviceIds ?? [], customServices: dto.customServices });
    }

    return this.get(userId);
  }

  async create(userId: string, dto: CreateProfessionalProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true },
    });
    if (!user) throw new NotFoundException('User not found');
    assertIndividualName(user.firstName, user.lastName);

    if (await this.prisma.professionalProfile.findUnique({ where: { userId }, select: { id: true } })) {
      throw new ConflictException('You already have a professional profile');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const profile = await tx.professionalProfile.create({
          data: {
            userId,
            professionalType: dto.professionalType,
            headline: optionalText(dto.headline) ?? null,
            bio: optionalText(dto.bio) ?? null,
            baseCity: optionalText(dto.baseCity) ?? null,
            primaryAccreditation: optionalText(dto.primaryAccreditation) ?? null,
            yearsExperience: dto.yearsExperience ?? null,
            availabilityStatus: dto.availabilityStatus ?? 'AVAILABLE',
            publicProfile: dto.publicProfile ?? false,
          },
        });
        await this.audit.log(
          {
            action: AUDIT_ACTIONS.professionalProfileCreated,
            entityType: AUDIT_ENTITIES.professionalProfile,
            entityId: profile.id,
            actorUserId: userId,
            targetUserId: userId,
            metadata: { professionalType: profile.professionalType, publicProfile: profile.publicProfile },
          },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('You already have a professional profile');
      throw error;
    }

    return this.get(userId);
  }

  async update(userId: string, dto: UpdateProfessionalProfileDto) {
    const current = await this.requireProfile(userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true },
    });
    if (user) assertIndividualName(user.firstName, user.lastName);

    const { data, changes, changed } = diffChanges(current, {
      professionalType: dto.professionalType,
      headline: optionalText(dto.headline),
      bio: optionalText(dto.bio),
      baseCity: optionalText(dto.baseCity),
      primaryAccreditation: optionalText(dto.primaryAccreditation),
      yearsExperience: dto.yearsExperience,
      availabilityStatus: dto.availabilityStatus,
      publicProfile: dto.publicProfile,
    });

    if (changed) {
      await this.prisma.$transaction(async (tx) => {
        await tx.professionalProfile.update({
          where: { id: current.id },
          data: data as Prisma.ProfessionalProfileUpdateInput,
        });
        await this.audit.log(
          {
            action: AUDIT_ACTIONS.professionalProfileUpdated,
            entityType: AUDIT_ENTITIES.professionalProfile,
            entityId: current.id,
            actorUserId: userId,
            targetUserId: userId,
            metadata: { changes },
          },
          tx,
        );
      });
    }

    return this.get(userId);
  }

  async listExperience(userId: string) {
    const profile = await this.requireProfile(userId);
    const rows = await this.prisma.professionalExperience.findMany({
      where: { professionalId: profile.id },
      orderBy: EXPERIENCE_ORDER,
    });
    return rows.map(toExperience);
  }

  async createExperience(userId: string, dto: CreateExperienceDto) {
    const profile = await this.requireProfile(userId);
    const endDate = optionalText(dto.endDate) ?? null;
    assertDateRange(dto.startDate, endDate);

    const created = await this.prisma.$transaction(async (tx) => {
      const experience = await tx.professionalExperience.create({
        data: {
          professionalId: profile.id,
          organizationName: dto.organizationName,
          jobTitle: dto.jobTitle,
          startDate: toDate(dto.startDate),
          endDate: endDate ? toDate(endDate) : null,
          description: optionalText(dto.description) ?? null,
        },
      });
      await this.audit.log(
        {
          action: AUDIT_ACTIONS.professionalExperienceCreated,
          entityType: AUDIT_ENTITIES.professionalExperience,
          entityId: experience.id,
          actorUserId: userId,
          targetUserId: userId,
          metadata: { organizationName: experience.organizationName, jobTitle: experience.jobTitle },
        },
        tx,
      );
      return experience;
    });

    return toExperience(created);
  }

  async updateExperience(userId: string, experienceId: string, dto: UpdateExperienceDto) {
    const current = await this.requireExperience(userId, experienceId);

    const startDate = dto.startDate ?? formatDate(current.startDate)!;
    const endDate = dto.endDate !== undefined ? (optionalText(dto.endDate) ?? null) : formatDate(current.endDate);
    assertDateRange(startDate, endDate);

    const { data, changes, changed } = diffChanges(current, {
      organizationName: dto.organizationName,
      jobTitle: dto.jobTitle,
      startDate: toDate(startDate),
      endDate: endDate ? toDate(endDate) : null,
      description: optionalText(dto.description),
    });
    if (!changed) return toExperience(current);

    const updated = await this.prisma.$transaction(async (tx) => {
      const experience = await tx.professionalExperience.update({
        where: { id: current.id },
        data: data as Prisma.ProfessionalExperienceUpdateInput,
      });
      await this.audit.log(
        {
          action: AUDIT_ACTIONS.professionalExperienceUpdated,
          entityType: AUDIT_ENTITIES.professionalExperience,
          entityId: current.id,
          actorUserId: userId,
          targetUserId: userId,
          metadata: { changes },
        },
        tx,
      );
      return experience;
    });

    return toExperience(updated);
  }

  async deleteExperience(userId: string, experienceId: string) {
    const current = await this.requireExperience(userId, experienceId);

    await this.prisma.$transaction(async (tx) => {
      await tx.professionalExperience.delete({ where: { id: current.id } });
      await this.audit.log(
        {
          action: AUDIT_ACTIONS.professionalExperienceDeleted,
          entityType: AUDIT_ENTITIES.professionalExperience,
          entityId: current.id,
          actorUserId: userId,
          targetUserId: userId,
          metadata: { organizationName: current.organizationName, jobTitle: current.jobTitle },
        },
        tx,
      );
    });

    return { id: current.id, deleted: true };
  }

  /**
   * Service-layer entry point for future public APIs: null unless the profile satisfies the
   * public visibility rule; internal fields are omitted.
   */
  async findPublicProfile(userId: string) {
    const profile = await this.prisma.professionalProfile.findFirst({
      where: { userId, ...PUBLIC_PROFESSIONAL_PROFILE_WHERE },
      include: {
        user: { select: { firstName: true, lastName: true } },
        experience: { orderBy: EXPERIENCE_ORDER },
      },
    });
    if (!profile) return null;
    const services = await this.listServices(profile.id);

    return {
      id: profile.id,
      firstName: profile.user.firstName,
      lastName: profile.user.lastName,
      professionalType: profile.professionalType,
      headline: profile.headline,
      bio: profile.bio,
      baseCity: profile.baseCity,
      primaryAccreditation: profile.primaryAccreditation,
      yearsExperience: profile.yearsExperience,
      availabilityStatus: profile.availabilityStatus,
      verificationStatus: profile.verificationStatus,
      services: services
        .filter((service) => service.effectiveActive)
        .map(({ id, name, slug, categoryPath }) => ({ id, name, slug, categoryPath })),
      experience: profile.experience.map(({ organizationName, jobTitle, startDate, endDate, description }) => ({
        organizationName,
        jobTitle,
        startDate: formatDate(startDate),
        endDate: formatDate(endDate),
        description,
      })),
    };
  }

  private async requireProfile(userId: string) {
    const profile = await this.prisma.professionalProfile.findUnique({ where: { userId } });
    if (!profile) throw new NotFoundException('Professional profile not found. Create your profile first.');
    return profile;
  }

  /** Another user's experience id yields 404, the same as an unknown id. */
  private async requireExperience(userId: string, experienceId: string) {
    const experience = await this.prisma.professionalExperience.findFirst({
      where: { id: experienceId, professional: { userId } },
    });
    if (!experience) throw new NotFoundException('Experience entry not found');
    return experience;
  }

  private toProfile(profile: ProfessionalProfile) {
    return {
      id: profile.id,
      userId: profile.userId,
      professionalType: profile.professionalType,
      headline: profile.headline,
      bio: profile.bio,
      baseCity: profile.baseCity,
      primaryAccreditation: profile.primaryAccreditation,
      yearsExperience: profile.yearsExperience,
      availabilityStatus: profile.availabilityStatus,
      verificationStatus: profile.verificationStatus,
      publicProfile: profile.publicProfile,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
    };
  }
}
