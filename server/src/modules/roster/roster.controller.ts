import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { SsoAuthGuard } from '../../common/guards/sso-auth.guard.js';
import type { AuthUser } from '../auth/auth.types.js';
import { RosterService } from './roster.service.js';

@Controller('api/v1')
@UseGuards(SsoAuthGuard)
export class RosterController {
  constructor(private readonly rosterService: RosterService) {}

  @Get('me')
  async getMe(@CurrentUser() user: AuthUser): Promise<AuthUser> {
    if (user.displayName && user.username) return user;
    const profile = await this.rosterService.getMemberProfile(user.userId);
    if (!profile) return user;
    return {
      ...user,
      username: user.username || profile.username,
      displayName: user.displayName || profile.displayName,
      avatar: user.avatar || profile.avatar,
    };
  }

  @Get('members')
  async listMembers() {
    const items = await this.rosterService.listActive();
    return { items };
  }
}
