import { Controller, Get } from '@nestjs/common';
import { resolveServerRole } from '../../config/server-role.js';

@Controller()
export class HealthController {
  @Get('healthz')
  healthz() {
    return {
      status: 'ok',
      service: 'lec-orbit-server',
      role: resolveServerRole(),
      runtime: typeof Bun !== 'undefined' ? `bun-${Bun.version}` : `node-${process.version}`,
    };
  }
}
