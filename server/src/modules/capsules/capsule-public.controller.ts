import type { ServerResponse } from 'node:http';
import { Controller, Get, Headers, Param, Res, StreamableFile } from '@nestjs/common';
import { CapsuleRegistryService } from './capsule-registry.service.js';
import type { ArtifactType } from './capsule-storage.service.js';

@Controller('api/capsules/v1')
export class CapsulePublicController {
  constructor(private readonly registry: CapsuleRegistryService) {}

  @Get(':channel/policy.json')
  async policy(
    @Param('channel') channel: string,
    @Headers('if-none-match') validator: string | undefined,
    @Res() response: ServerResponse,
  ) {
    const { bytes, etag } = await this.registry.readLatestPolicy(channel);
    response.setHeader('Cache-Control', 'no-cache, must-revalidate');
    response.setHeader('ETag', etag);
    if (validator?.split(',').some(value => value.trim().replace(/^W\//, '') === etag || value.trim() === '*')) {
      response.statusCode = 304;
      response.end();
      return;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(bytes);
  }

  @Get(':channel/artifacts/:artifactId.zip')
  zip(@Param('channel') channel: string, @Param('artifactId') id: string, @Res({ passthrough: true }) res: ServerResponse) {
    return this.artifact(channel, id, 'zip', res);
  }

  @Get(':channel/artifacts/:artifactId.files.json')
  manifest(@Param('channel') channel: string, @Param('artifactId') id: string, @Res({ passthrough: true }) res: ServerResponse) {
    return this.artifact(channel, id, 'files.json', res);
  }

  private async artifact(channel: string, id: string, type: ArtifactType, res: ServerResponse) {
    const stream = await this.registry.readArtifact(channel, id, type);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return new StreamableFile(stream, { type: type === 'zip' ? 'application/zip' : 'application/json' })
      .setErrorHandler(() => {
        // 已发送响应头时中断连接，避免缓存截断的不可变对象。
        if (res.headersSent) return res.destroy();
        res.setHeader('Cache-Control', 'no-store');
        res.statusCode = 503;
        res.end();
      });
  }
}
