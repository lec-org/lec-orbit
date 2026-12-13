import { Readable } from 'node:stream';
import { Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/env.config.js';
import { limits, maxManifest } from './capsule-protocol.mjs';
import { artifactRequest, boundedBody } from './capsule-s3.mjs';

export type ArtifactType = 'zip' | 'files.json';

function unavailable() {
  return new ServiceUnavailableException('胶囊制品存储暂时不可用');
}

/** 在开始响应前拦截声明超限的对象，传输途中仍对真实字节计数。 */
async function* readChunks(response: Response, limit: number) {
  try {
    yield* boundedBody(response, limit);
  } catch {
    throw unavailable();
  }
}

@Injectable()
export class CapsuleStorageService {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  async readArtifact(channel: string, artifactId: string, type: ArtifactType): Promise<Readable> {
    const limit = type === 'zip' ? limits.maxCompressedBytes : maxManifest;
    try {
      const request = artifactRequest({ ...this.cfg.capsuleStorage, forcePathStyle: true }, {
        environment: this.cfg.capsuleEnvironment, channel, artifactId, type,
      });
      const response = await fetch(request);
      if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        if (response.status === 404) throw new NotFoundException('未找到胶囊制品');
        throw unavailable();
      }
      return Readable.from(readChunks(response, limit), { objectMode: false });
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw unavailable();
    }
  }
}
