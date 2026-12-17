import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';

import { AUDIT_ACTIONS, AUDIT_ENTITIES } from '../../common/audit/audit-actions.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { absoluteStoragePath } from '../../common/uploads/service-document-storage.js';
import { PrismaService } from '../../database/prisma.service.js';
import { locationLabel, locationLevel } from '../taxonomy/utils/location.util.js';
import { NotificationsService } from '../notifications/notifications.service.js';

@Injectable()
export class AdminProvidersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(verificationStatus?: string) {
    const rows = await this.prisma.providerProfile.findMany({
      where: verificationStatus
        ? { verificationStatus: verificationStatus as 'PENDING' | 'VERIFIED' | 'REJECTED' }
        : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        organization: { select: { id: true, displayName: true, legalName: true, status: true, description: true } },
        services: {
          include: { service: { select: { id: true, name: true, slug: true } } },
          orderBy: { createdAt: 'asc' },
          take: 40,
        },
        _count: { select: { services: true } },
      },
      take: 200,
    });
    const pendingCount = await this.prisma.providerProfile.count({ where: { verificationStatus: 'PENDING' } });
    return {
      pendingCount,
      providers: rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        organizationName: row.organization.displayName,
        legalName: row.organization.legalName,
        organizationStatus: row.organization.status,
        organizationDescription: row.organization.description,
        providerTypes: row.providerTypes,
        headline: row.headline,
        description: row.description,
        publicProfile: row.publicProfile,
        verificationStatus: row.verificationStatus,
        verifiedAt: row.verifiedAt,
        serviceCount: row._count.services,
        services: row.services.map((link) => ({
          id: link.service.id,
          name: link.service.name,
          slug: link.service.slug,
        })),
        createdAt: row.createdAt,
      })),
    };
  }

  /** Everything a super admin needs to review one provider before verifying it. */
  async detail(providerId: string) {
    const row = await this.prisma.providerProfile.findUnique({
      where: { id: providerId },
      include: {
        organization: {
          include: {
            members: {
              where: { membershipStatus: { in: ['ACTIVE', 'INVITED', 'SUSPENDED'] } },
              orderBy: [{ isOwner: 'desc' }, { joinedAt: 'asc' }],
              include: {
                user: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, status: true, createdAt: true } },
                roles: { include: { role: { select: { code: true, name: true } } } },
              },
            },
          },
        },
        services: {
          orderBy: { createdAt: 'asc' },
          include: {
            service: {
              select: {
                id: true,
                name: true,
                slug: true,
                active: true,
                category: { select: { name: true, parent: { select: { name: true, parent: { select: { name: true } } } } } },
              },
            },
            documents: {
              orderBy: { createdAt: 'asc' },
              select: { id: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true },
            },
          },
        },
        standards: { include: { standard: { select: { id: true, code: true, name: true, version: true } } } },
        industries: { include: { industry: { select: { id: true, name: true } } } },
        locations: { include: { location: true } },
      },
    });
    if (!row) throw new NotFoundException('Provider profile not found');

    const history = await this.prisma.auditLog.findMany({
      where: {
        entityType: AUDIT_ENTITIES.providerProfile,
        entityId: row.id,
        action: { in: [AUDIT_ACTIONS.providerVerified, AUDIT_ACTIONS.providerVerificationRejected] },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { actor: { select: { firstName: true, lastName: true, email: true } } },
    });

    const categoryPath = (category: { name: string; parent: { name: string; parent: { name: string } | null } | null }) =>
      [category.parent?.parent?.name, category.parent?.name, category.name].filter((part): part is string => Boolean(part));

    const org = row.organization;
    return {
      id: row.id,
      organizationId: row.organizationId,
      verificationStatus: row.verificationStatus,
      verifiedAt: row.verifiedAt,
      publicProfile: row.publicProfile,
      providerTypes: row.providerTypes,
      headline: row.headline,
      description: row.description,
      yearsInBusiness: row.yearsInBusiness,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      organization: {
        id: org.id,
        displayName: org.displayName,
        legalName: org.legalName,
        organizationType: org.organizationType,
        status: org.status,
        verificationStatus: org.verificationStatus,
        registrationNumber: org.registrationNumber,
        taxId: org.taxId,
        website: org.website,
        description: org.description,
        countryCode: org.countryCode,
        createdAt: org.createdAt,
      },
      members: org.members.map((member) => ({
        id: member.id,
        isOwner: member.isOwner,
        membershipStatus: member.membershipStatus,
        joinedAt: member.joinedAt,
        roles: member.roles.map(({ role }) => role.name),
        user: member.user,
      })),
      services: row.services.map((link) => ({
        id: link.service.id,
        name: link.service.name,
        slug: link.service.slug,
        active: link.service.active,
        categoryPath: categoryPath(link.service.category),
        assignedAt: link.createdAt,
        documents: link.documents,
      })),
      standards: row.standards.map(({ standard }) => standard),
      industries: row.industries.map(({ industry }) => industry),
      locations: row.locations
        .map(({ location, coverageType }) => ({
          id: location.id,
          label: locationLabel(location),
          level: locationLevel(location),
          coverageType,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      history: history.map((entry) => ({
        id: entry.id,
        action: entry.action,
        createdAt: entry.createdAt,
        actor: entry.actor
          ? { name: `${entry.actor.firstName} ${entry.actor.lastName}`.trim(), email: entry.actor.email }
          : null,
      })),
    };
  }

  /** Lets a super admin open documents of providers that are not public yet. */
  async openDocument(providerId: string, documentId: string) {
    const document = await this.prisma.providerServiceDocument.findFirst({
      where: { id: documentId, providerId },
    });
    if (!document) throw new NotFoundException('Document not found');

    const filePath = absoluteStoragePath(document.storageKey);
    try {
      await access(filePath);
    } catch {
      throw new NotFoundException('Document file is missing');
    }
    return {
      file: new StreamableFile(createReadStream(filePath), {
        type: document.mimeType,
        disposition: `attachment; filename="${document.originalName.replace(/"/g, '')}"`,
        length: document.sizeBytes,
      }),
      originalName: document.originalName,
      mimeType: document.mimeType,
    };
  }

  async verify(actorId: string, providerId: string) {
    const profile = await this.prisma.providerProfile.findUnique({
      where: { id: providerId },
      include: { organization: { select: { displayName: true } } },
    });
    if (!profile) throw new NotFoundException('Provider profile not found');
    if (profile.verificationStatus === 'VERIFIED') {
      throw new BadRequestException('This provider is already verified');
    }

    const updated = await this.prisma.providerProfile.update({
      where: { id: providerId },
      data: { verificationStatus: 'VERIFIED', verifiedAt: new Date(), publicProfile: true },
    });
    await this.audit.log({
      action: AUDIT_ACTIONS.providerVerified,
      entityType: AUDIT_ENTITIES.providerProfile,
      entityId: providerId,
      organizationId: profile.organizationId,
      actorUserId: actorId,
    });
    const users = await this.notifications.userIdsForOrganization(profile.organizationId);
    await this.notifications.createMany(
      users.map((userId) => ({
        userId,
        type: 'PROVIDER_VERIFIED',
        title: 'Provider verified',
        body: `${profile.organization.displayName} is now verified on TIC Marketplace.`,
        entityType: 'provider',
        entityId: providerId,
      })),
    );
    return updated;
  }

  async reject(actorId: string, providerId: string) {
    const profile = await this.prisma.providerProfile.findUnique({
      where: { id: providerId },
      include: { organization: { select: { displayName: true } } },
    });
    if (!profile) throw new NotFoundException('Provider profile not found');

    const updated = await this.prisma.providerProfile.update({
      where: { id: providerId },
      data: { verificationStatus: 'REJECTED', verifiedAt: null },
    });
    await this.audit.log({
      action: AUDIT_ACTIONS.providerVerificationRejected,
      entityType: AUDIT_ENTITIES.providerProfile,
      entityId: providerId,
      organizationId: profile.organizationId,
      actorUserId: actorId,
    });
    const users = await this.notifications.userIdsForOrganization(profile.organizationId);
    await this.notifications.createMany(
      users.map((userId) => ({
        userId,
        type: 'PROVIDER_VERIFICATION_REJECTED',
        title: 'Verification rejected',
        body: `Verification for ${profile.organization.displayName} was rejected. Update the profile and request review again.`,
        entityType: 'provider',
        entityId: providerId,
      })),
    );
    return updated;
  }
}
