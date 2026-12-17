import { Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import type {
  ProfessionalProfile,
  ProviderProfile,
  Service,
  ServiceCategory,
} from '@prisma/client';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';

import { absoluteStoragePath } from '../../common/uploads/service-document-storage.js';
import { PrismaService } from '../../database/prisma.service.js';
import { PUBLIC_PROFESSIONAL_PROFILE_WHERE } from '../professionals/professional-visibility.js';
import { PUBLIC_PROVIDER_PROFILE_WHERE } from '../providers/provider-visibility.js';
import { TaxonomyLookupService } from '../taxonomy/services/taxonomy-lookup.service.js';
import { locationLabel } from '../taxonomy/utils/location.util.js';
import { ancestorsOf, buildTreeIndex, descendantIdsOf, isEffectivelyActive } from '../taxonomy/utils/tree.util.js';
import { MarketplaceServicesQueryDto } from './dto/marketplace-query.dto.js';

const POPULAR_SLUGS = [
  'environmental-testing-water-quality-testing',
  'iso-management-system-certification-iso-9001-certification',
  'ghg-verification-ghg-inventory-verification',
  'industrial-inspection-plant-inspection',
  'iso-management-system-certification-iso-27001-certification',
  'microbiological-testing-bacterial-testing',
  'iso-management-system-certification-iso-14001-certification',
  'supplier-audit-services-supplier-audits',
];

const CATEGORY_TAGLINE: Record<string, string> = {
  testing: 'Labs for product, material and environmental testing.',
  inspection: 'On-site inspection of goods, plants and shipments.',
  certification: 'Accredited certification of systems, products and people.',
  'professional-services': 'Consulting, audits, training and specialized expertise.',
  'experts-consulting': 'Consulting, audits, training and specialized expertise.',
};

type CategoryRow = ServiceCategory;
type ServiceRow = Service & {
  category: ServiceCategory;
  providers: { provider: { id: string; organization: { displayName: string } } }[];
};

type PublicProvider = ProviderProfile & {
  organization: { displayName: string; status: string; organizationType: string };
  services: { service: { id: string; name: string; slug: string } }[];
  locations: { location: { countryCode: string; state: string | null; city: string | null; postalCode: string | null } }[];
};

type PublicProfessional = ProfessionalProfile & {
  user: { firstName: string; lastName: string; status: string };
};

@Injectable()
export class MarketplaceCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly taxonomy: TaxonomyLookupService,
  ) {}

  /** Categories + services used by the provider join cascade picker. */
  async onboardingCatalog() {
    const catalog = await this.taxonomy.providerCatalog();
    return {
      categories: catalog.categories,
      services: catalog.services,
    };
  }

  async home() {
    const [categories, services, providers, industries] = await Promise.all([
      this.prisma.serviceCategory.findMany(),
      this.activeServices(),
      this.publicProviders(),
      this.prisma.industry.findMany({ where: { active: true, parentId: null }, orderBy: { sortOrder: 'asc' } }),
    ]);
    const index = buildTreeIndex(categories);
    const roots = (index.childrenOf.get(null) ?? []).filter((category) => category.active);
    // List every active catalogue service, even before a verified provider offers it.
    const listedServices = services.filter((service) => isEffectivelyActive(index, service.categoryId));

    return {
      counts: {
        verifiedProviders: providers.length,
        providers: providers.length,
        services: listedServices.length,
      },
      categories: roots.map((root) => ({
        id: root.slug,
        slug: root.slug,
        name: root.name,
        categoryType: root.categoryType,
        tagline: root.description || CATEGORY_TAGLINE[root.slug] || '',
        serviceCount: listedServices.filter((service) => this.rootId(index, service.categoryId) === root.id).length,
      })),
      popular: this.popular(listedServices),
      providers: providers.slice(0, 6).map((provider) => this.toProviderCard(provider)),
      industries: industries.map((industry) => industry.name),
    };
  }

  async listServices(query: MarketplaceServicesQueryDto) {
    const [categories, services] = await Promise.all([
      this.prisma.serviceCategory.findMany(),
      this.activeServices(),
    ]);
    const index = buildTreeIndex(categories);
    const category = query.category
      ? categories.find((row) => row.slug === query.category && isEffectivelyActive(index, row.id))
      : undefined;
    if (query.category && !category) {
      throw new NotFoundException('Category not found');
    }
    const allowed = category ? new Set([category.id, ...descendantIdsOf(index, category.id)]) : null;
    const keywords = (query.q ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 0);
    const filtered = services.filter((service) => {
      if (!isEffectivelyActive(index, service.categoryId)) return false;
      if (allowed && !allowed.has(service.categoryId)) return false;
      if (keywords.length === 0) return true;
      const path = ancestorsOf(index, service.categoryId).map((node) => node.name).join(' ');
      const haystack = `${service.name} ${service.slug.replaceAll('-', ' ')} ${service.description ?? ''} ${service.category.name} ${path}`.toLowerCase();
      return keywords.every((word) => haystack.includes(word));
    });
    return {
      services: filtered.map((service) => this.toServiceCard(service, index)),
      category: category ? { slug: category.slug, name: category.name } : null,
    };
  }

  async serviceBySlug(slug: string, includeDocuments: boolean) {
    const [categories, services, providers] = await Promise.all([
      this.prisma.serviceCategory.findMany(),
      this.activeServices(),
      this.publicProviders(),
    ]);
    const index = buildTreeIndex(categories);
    const service = services.find((row) => row.slug === slug);
    if (!service || !isEffectivelyActive(index, service.categoryId)) {
      throw new NotFoundException('Service not found');
    }
    const offering = providers.filter((provider) => provider.services.some((row) => row.service.id === service.id));
    if (includeDocuments) {
      return {
        ...this.toServiceCard(service, index),
        description: service.description,
        providers: offering.map((provider) => this.toProviderCard(provider)),
        documents: await this.documentsForService(service.id),
      };
    }
    return {
      ...this.toServiceCard(service, index),
      description: service.description,
      providers: offering.map((provider) => this.toProviderCard(provider)),
      documentsAvailable: (await this.documentCountForService(service.id)) > 0,
    };
  }

  async openDocument(documentId: string) {
    const document = await this.prisma.providerServiceDocument.findFirst({
      where: {
        id: documentId,
        providerService: { provider: PUBLIC_PROVIDER_PROFILE_WHERE, service: { active: true } },
      },
    });
    if (!document) throw new NotFoundException('Document not found');

    const filePath = absoluteStoragePath(document.storageKey);
    try {
      await access(filePath);
    } catch {
      throw new NotFoundException('Document file is missing');
    }

    const stream = createReadStream(filePath);
    return {
      file: new StreamableFile(stream, {
        type: document.mimeType,
        disposition: `attachment; filename="${document.originalName.replace(/"/g, '')}"`,
        length: document.sizeBytes,
      }),
      originalName: document.originalName,
      mimeType: document.mimeType,
    };
  }

  private async documentsForService(serviceId: string) {
    const rows = await this.prisma.providerServiceDocument.findMany({
      where: {
        serviceId,
        providerService: { provider: PUBLIC_PROVIDER_PROFILE_WHERE },
      },
      orderBy: { createdAt: 'asc' },
      include: {
        providerService: {
          include: { provider: { include: { organization: { select: { displayName: true } } } } },
        },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      originalName: row.originalName,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt,
      providerName: row.providerService.provider.organization.displayName,
    }));
  }

  private documentCountForService(serviceId: string) {
    return this.prisma.providerServiceDocument.count({
      where: {
        serviceId,
        providerService: { provider: PUBLIC_PROVIDER_PROFILE_WHERE },
      },
    });
  }

  async listProviders() {
    const providers = await this.publicProviders();
    return { providers: providers.map((provider) => this.toProviderCard(provider)) };
  }

  async providerById(id: string) {
    const provider = await this.prisma.providerProfile.findFirst({
      where: { id, ...PUBLIC_PROVIDER_PROFILE_WHERE },
      include: this.providerInclude(),
    });
    if (!provider) throw new NotFoundException('Provider not found');
    return {
      ...this.toProviderCard(provider),
      description: provider.description,
      yearsInBusiness: provider.yearsInBusiness,
      standards: [],
    };
  }

  /** Public independent professionals that companies can browse to hire. */
  async listProfessionals() {
    const professionals = await this.publicProfessionals();
    return { professionals: professionals.map((row) => this.toProfessionalCard(row)) };
  }

  async professionalById(id: string) {
    const professional = await this.prisma.professionalProfile.findFirst({
      where: { id, ...PUBLIC_PROFESSIONAL_PROFILE_WHERE },
      include: {
        user: { select: { firstName: true, lastName: true, status: true } },
        services: {
          where: { service: { active: true } },
          include: { service: { select: { id: true, name: true, slug: true } } },
        },
      },
    });
    if (!professional) throw new NotFoundException('Professional not found');
    return {
      ...this.toProfessionalCard(professional),
      bio: professional.bio,
      primaryAccreditation: professional.primaryAccreditation,
      services: professional.services
        .map(({ service }) => service)
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  private popular(services: ServiceRow[]) {
    const bySlug = new Map(services.map((service) => [service.slug, service]));
    const picked = POPULAR_SLUGS.map((slug) => bySlug.get(slug)).filter((service): service is ServiceRow => Boolean(service));
    const rest = services.filter((service) => !POPULAR_SLUGS.includes(service.slug));
    return [...picked, ...rest].slice(0, 8).map((service) => this.toServiceCard(service));
  }

  private toServiceCard(service: ServiceRow, index?: ReturnType<typeof buildTreeIndex<CategoryRow>>) {
    const path = index ? ancestorsOf(index, service.categoryId).map((node) => node.name) : [];
    return {
      id: service.id,
      slug: service.slug,
      name: service.name,
      description: service.description,
      categoryName: service.category.name,
      categorySlug: service.category.slug,
      categoryType: service.category.categoryType,
      categoryPath: [...path, service.category.name],
      providerCount: service.providers.length,
      postedBy: service.providers[0]
        ? { id: service.providers[0].provider.id, name: service.providers[0].provider.organization.displayName }
        : null,
    };
  }

  private toProviderCard(provider: PublicProvider) {
    return {
      id: provider.id,
      name: provider.organization.displayName,
      headline: provider.headline,
      providerTypes: provider.providerTypes,
      providerType: provider.providerTypes[0] ?? 'OTHER',
      verified: provider.verificationStatus === 'VERIFIED',
      yearsInBusiness: provider.yearsInBusiness,
      services: provider.services.map((row) => ({ slug: row.service.slug, name: row.service.name })),
      locations: provider.locations.map((row) => locationLabel(row.location)),
    };
  }

  private rootId(index: ReturnType<typeof buildTreeIndex<CategoryRow>>, categoryId: string) {
    const ancestors = ancestorsOf(index, categoryId);
    return ancestors[0]?.id ?? categoryId;
  }

  private activeServices() {
    return this.prisma.service.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        category: true,
        providers: {
          where: { provider: PUBLIC_PROVIDER_PROFILE_WHERE },
          orderBy: { createdAt: 'asc' },
          select: { provider: { select: { id: true, organization: { select: { displayName: true } } } } },
        },
      },
    });
  }

  private async publicProviders() {
    const providers = await this.prisma.providerProfile.findMany({
      where: PUBLIC_PROVIDER_PROFILE_WHERE,
      orderBy: { createdAt: 'asc' },
      include: this.providerInclude(),
    });
    return providers.sort(
      (a, b) => Number(b.verificationStatus === 'VERIFIED') - Number(a.verificationStatus === 'VERIFIED'),
    );
  }

  private providerInclude() {
    return {
      organization: { select: { displayName: true, status: true, organizationType: true } },
      services: {
        where: { service: { active: true } },
        include: { service: { select: { id: true, name: true, slug: true } } },
      },
      locations: { include: { location: true } },
    } as const;
  }

  private async publicProfessionals() {
    const professionals = await this.prisma.professionalProfile.findMany({
      where: PUBLIC_PROFESSIONAL_PROFILE_WHERE,
      orderBy: { createdAt: 'asc' },
      include: {
        user: { select: { firstName: true, lastName: true, status: true } },
      },
    });
    return professionals.sort(
      (a, b) => Number(b.verificationStatus === 'VERIFIED') - Number(a.verificationStatus === 'VERIFIED'),
    );
  }

  private toProfessionalCard(professional: PublicProfessional) {
    const name = [professional.user.firstName, professional.user.lastName].filter(Boolean).join(' ').trim();
    return {
      id: professional.id,
      name: name || 'Independent professional',
      firstName: professional.user.firstName,
      lastName: professional.user.lastName,
      headline: professional.headline,
      professionalType: professional.professionalType,
      verified: professional.verificationStatus === 'VERIFIED',
      yearsExperience: professional.yearsExperience,
      availabilityStatus: professional.availabilityStatus,
      baseCity: professional.baseCity,
      primaryAccreditation: professional.primaryAccreditation,
    };
  }
}
