import { CoverageType } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsEnum, IsOptional, IsString, IsUUID, Length, MaxLength, ValidateNested } from 'class-validator';

import { TrimUpper } from '../../../common/dto/transforms.js';

const MAX_ITEMS = 200;
const DUPLICATES = 'must not contain duplicate entries';

export class PublishProviderServiceDto {
  @IsUUID()
  categoryId: string;

  @IsString()
  @Length(2, 160)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class CustomProviderServiceDto {
  @IsUUID()
  categoryId: string;

  @IsString()
  @Length(2, 160)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class ReplaceProviderServicesDto {
  @IsArray()
  @ArrayMaxSize(MAX_ITEMS)
  @ArrayUnique({ message: `serviceIds ${DUPLICATES}` })
  @IsUUID('all', { each: true })
  serviceIds: string[];
}

/** Assign catalogue services and optionally create provider-defined services under a subcategory. */
export class SelectProviderServicesDto {
  @IsArray()
  @ArrayMaxSize(MAX_ITEMS)
  @ArrayUnique({ message: `serviceIds ${DUPLICATES}` })
  @IsUUID('all', { each: true })
  serviceIds: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CustomProviderServiceDto)
  customServices?: CustomProviderServiceDto[];
}

export class ReplaceProviderStandardsDto {
  @IsArray()
  @ArrayMaxSize(MAX_ITEMS)
  @ArrayUnique({ message: `standardIds ${DUPLICATES}` })
  @IsUUID('all', { each: true })
  standardIds: string[];
}

export class ReplaceProviderIndustriesDto {
  @IsArray()
  @ArrayMaxSize(MAX_ITEMS)
  @ArrayUnique({ message: `industryIds ${DUPLICATES}` })
  @IsUUID('all', { each: true })
  industryIds: string[];
}

export class ProviderLocationInputDto {
  @IsUUID()
  locationId: string;

  @IsOptional()
  @TrimUpper()
  @IsEnum(CoverageType)
  coverageType?: CoverageType | null;
}

/** A place picked from the country/state/city lookup; the catalogue location is created on demand. */
export class AddProviderPlaceDto {
  @IsString()
  @Length(2, 2)
  countryCode: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  state?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @IsOptional()
  @TrimUpper()
  @IsEnum(CoverageType)
  coverageType?: CoverageType | null;
}

export class ReplaceProviderLocationsDto {
  @IsArray()
  @ArrayMaxSize(MAX_ITEMS)
  @ArrayUnique((entry: ProviderLocationInputDto) => entry?.locationId, { message: `locations ${DUPLICATES}` })
  @ValidateNested({ each: true })
  @Type(() => ProviderLocationInputDto)
  locations: ProviderLocationInputDto[];
}

export class AddProviderServiceDto {
  @IsUUID()
  serviceId: string;
}

export class AddProviderStandardDto {
  @IsUUID()
  standardId: string;
}

export class AddProviderIndustryDto {
  @IsUUID()
  industryId: string;
}
