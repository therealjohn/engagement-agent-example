import { BlobServiceClient } from '@azure/storage-blob';
import type { TokenCredential } from '@azure/identity';
import type { Readable } from 'node:stream';

export const CONTAINERS = { plans: 'plans', attachments: 'attachments', logos: 'logos' } as const;

export interface BlobInfo {
  name: string;
  size: number;
  lastModified: string;
}

export interface BlobContent {
  stream: Readable;
  contentType?: string;
  size?: number;
}

export interface BlobStore {
  upload(container: string, name: string, data: Buffer, contentType: string): Promise<void>;
  download(container: string, name: string): Promise<BlobContent | null>;
  delete(container: string, name: string): Promise<void>;
  list(container: string): Promise<BlobInfo[]>;
}

function statusOf(error: unknown): number | undefined {
  return typeof error === 'object' && error && 'statusCode' in error ? Number(error.statusCode) : undefined;
}

export function azureBlobStore(endpoint: string, credential: TokenCredential): BlobStore {
  const service = new BlobServiceClient(endpoint, credential);
  const ensured = new Map<string, Promise<unknown>>();
  const ensure = (container: string) => {
    let pending = ensured.get(container);
    if (!pending) {
      pending = service.getContainerClient(container).createIfNotExists();
      pending.catch(() => ensured.delete(container));
      ensured.set(container, pending);
    }
    return pending;
  };
  return {
    async upload(container, name, data, contentType) {
      await ensure(container);
      await service.getContainerClient(container).getBlockBlobClient(name).uploadData(data, {
        blobHTTPHeaders: { blobContentType: contentType },
      });
    },
    async download(container, name) {
      try {
        const response = await service.getContainerClient(container).getBlobClient(name).download();
        return {
          stream: response.readableStreamBody as Readable,
          contentType: response.contentType,
          size: response.contentLength,
        };
      } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
      }
    },
    async delete(container, name) {
      await service.getContainerClient(container).deleteBlob(name, { deleteSnapshots: 'include' }).catch((error: unknown) => {
        if (statusOf(error) !== 404) throw error;
      });
    },
    async list(container) {
      const blobs: BlobInfo[] = [];
      try {
        for await (const blob of service.getContainerClient(container).listBlobsFlat()) {
          blobs.push({
            name: blob.name,
            size: blob.properties.contentLength ?? 0,
            lastModified: blob.properties.lastModified.toISOString(),
          });
        }
      } catch (error) {
        if (statusOf(error) === 404) return [];
        throw error;
      }
      return blobs;
    },
  };
}
