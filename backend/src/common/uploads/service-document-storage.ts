import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { BadRequestException } from '@nestjs/common';

/** Max size of one supporting document attached to a posted service. */
export const SERVICE_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
/** Max number of supporting documents per publish request. */
export const SERVICE_DOCUMENT_MAX_COUNT = 5;

export const SERVICE_DOCUMENT_ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export interface UploadedServiceDocument {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  buffer: Buffer;
}

export interface StoredServiceDocument {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
}

/** Root folder for stored documents. Override with SERVICE_DOCUMENTS_DIR (e.g. a mounted disk in production). */
export function storageRoot(): string {
  return path.resolve(process.env.SERVICE_DOCUMENTS_DIR ?? path.join(process.cwd(), 'uploads', 'service-documents'));
}

/** Resolves a storage key to an absolute path, refusing keys that escape the storage root. */
export function absoluteStoragePath(storageKey: string): string {
  const root = storageRoot();
  const resolved = path.resolve(root, storageKey);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new BadRequestException('Invalid document reference');
  }
  return resolved;
}

export function assertServiceDocuments(documents: UploadedServiceDocument[], options: { required: boolean }): void {
  if (options.required && documents.length === 0) {
    throw new BadRequestException('At least one supporting document is required');
  }
  if (documents.length > SERVICE_DOCUMENT_MAX_COUNT) {
    throw new BadRequestException(`You can attach at most ${SERVICE_DOCUMENT_MAX_COUNT} documents`);
  }
  for (const document of documents) {
    if (!document.buffer || document.sizeBytes <= 0) {
      throw new BadRequestException(`"${document.originalName}" is empty`);
    }
    if (document.sizeBytes > SERVICE_DOCUMENT_MAX_BYTES) {
      throw new BadRequestException(
        `"${document.originalName}" exceeds the ${SERVICE_DOCUMENT_MAX_BYTES / (1024 * 1024)} MB limit`,
      );
    }
    if (!SERVICE_DOCUMENT_ALLOWED_MIME_TYPES.has(document.mimeType)) {
      throw new BadRequestException(`"${document.originalName}" is not a supported file type`);
    }
  }
}

function safeExtension(originalName: string): string {
  const ext = path.extname(originalName).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

/** Writes documents to disk and returns their metadata. Cleans up already-written files if any write fails. */
export async function persistServiceDocuments(
  organizationId: string,
  serviceId: string,
  documents: UploadedServiceDocument[],
): Promise<StoredServiceDocument[]> {
  const saved: StoredServiceDocument[] = [];
  try {
    for (const document of documents) {
      const storageKey = path.posix.join(
        organizationId,
        serviceId,
        `${randomUUID()}${safeExtension(document.originalName)}`,
      );
      const filePath = absoluteStoragePath(storageKey);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, document.buffer);
      saved.push({
        originalName: path.basename(document.originalName),
        mimeType: document.mimeType,
        sizeBytes: document.sizeBytes,
        storageKey,
      });
    }
  } catch (error) {
    await deleteStoredFiles(saved.map((row) => row.storageKey));
    throw error;
  }
  return saved;
}

/** Best-effort removal of stored files; missing files are ignored. */
export async function deleteStoredFiles(storageKeys: string[]): Promise<void> {
  await Promise.all(
    storageKeys.map(async (key) => {
      try {
        await rm(absoluteStoragePath(key), { force: true });
      } catch {
        // ignore: cleanup must never mask the original error
      }
    }),
  );
}
