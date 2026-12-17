import { Controller, Get, Param } from '@nestjs/common';

import { GeoService } from './geo.service.js';

/** Public reference data for country / state / city pickers (sign-up needs it before login). */
@Controller('geo')
export class GeoController {
  constructor(private readonly geo: GeoService) {}

  @Get('countries')
  async countries() {
    return { countries: await this.geo.countries() };
  }

  @Get('countries/:country/states')
  async states(@Param('country') country: string) {
    return { states: await this.geo.states(country) };
  }

  @Get('countries/:country/cities')
  async countryCities(@Param('country') country: string) {
    return { cities: await this.geo.cities(country) };
  }

  @Get('countries/:country/states/:state/cities')
  async stateCities(@Param('country') country: string, @Param('state') state: string) {
    return { cities: await this.geo.cities(country, state) };
  }
}
