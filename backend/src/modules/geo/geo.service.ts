import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type GeoCountry = { name: string; iso2: string; emoji?: string | null };
export type GeoState = { name: string; iso2: string };
export type GeoCity = { name: string };

type CacheEntry = { expiresAt: number; value: unknown };

const DEFAULT_BASE_URL = 'https://api.countrystatecity.in/v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;
const CODE_PATTERN = /^[A-Za-z0-9-]{1,10}$/;

/**
 * Country / state / city lookups from the Country State City API (https://countrystatecity.in).
 * The API key stays on the server (CSC_API_KEY); responses are cached in memory for a day
 * because the reference data rarely changes and the free plan is rate limited.
 */
@Injectable()
export class GeoService {
  private readonly logger = new Logger(GeoService.name);
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly config: ConfigService) {}

  private get apiKey() {
    return (this.config.get<string>('CSC_API_KEY') ?? '').trim();
  }

  private get baseUrl() {
    return (this.config.get<string>('CSC_API_URL') ?? DEFAULT_BASE_URL).trim().replace(/\/$/, '');
  }

  isConfigured() {
    return Boolean(this.apiKey);
  }

  async countries(): Promise<GeoCountry[]> {
    const rows = await this.fetchList<{ name: string; iso2: string; emoji?: string }>('/countries');
    return rows
      .filter((row) => row.iso2 && row.name)
      .map((row) => ({ name: row.name, iso2: row.iso2.toUpperCase(), emoji: row.emoji ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async states(countryCode: string): Promise<GeoState[]> {
    const country = this.code(countryCode, 'country');
    const rows = await this.fetchList<{ name: string; iso2: string }>(`/countries/${country}/states`);
    return rows
      .filter((row) => row.iso2 && row.name)
      .map((row) => ({ name: row.name, iso2: row.iso2.toUpperCase() }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async cities(countryCode: string, stateCode?: string): Promise<GeoCity[]> {
    const country = this.code(countryCode, 'country');
    const path = stateCode
      ? `/countries/${country}/states/${this.code(stateCode, 'state')}/cities`
      : `/countries/${country}/cities`;
    const rows = await this.fetchList<{ name: string }>(path);
    const names = new Set(rows.map((row) => row.name?.trim()).filter((name): name is string => Boolean(name)));
    return [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ name }));
  }

  private code(value: string, label: string) {
    const trimmed = (value ?? '').trim();
    if (!CODE_PATTERN.test(trimmed)) throw new BadRequestException(`Invalid ${label} code`);
    return encodeURIComponent(trimmed.toUpperCase());
  }

  private async fetchList<T>(path: string): Promise<T[]> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException('City lookup is not configured (set CSC_API_KEY on the API server)');
    }

    const cached = this.cache.get(path);
    if (cached && cached.expiresAt > Date.now()) return cached.value as T[];

    const pending = this.inFlight.get(path);
    if (pending) return pending as Promise<T[]>;

    const request = (async () => {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}`, {
          headers: { 'X-CSCAPI-KEY': this.apiKey, Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        this.logger.warn(`Country State City API unreachable for ${path}: ${String(error)}`);
        throw new ServiceUnavailableException('City lookup is temporarily unavailable');
      }

      if (response.status === 404) return [] as T[];
      if (!response.ok) {
        this.logger.warn(`Country State City API returned ${response.status} for ${path}`);
        throw new ServiceUnavailableException('City lookup is temporarily unavailable');
      }

      const body = (await response.json()) as unknown;
      const list = Array.isArray(body) ? (body as T[]) : [];
      if (this.cache.size >= CACHE_MAX_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(path, { expiresAt: Date.now() + CACHE_TTL_MS, value: list });
      return list;
    })();

    this.inFlight.set(path, request);
    try {
      return await request;
    } finally {
      this.inFlight.delete(path);
    }
  }
}
