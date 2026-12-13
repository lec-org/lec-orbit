import { ManagedMemberState } from '../../common/business-enums.js';
import { PunchRole } from '../../common/business-enums.js';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { OrbitPermission } from '../auth/auth.types.js';
import {
  RequirePunchPermissions,
  PunchAuthGuard,
  PunchCurrentUser,
  type PunchAuthUser,
} from './punch-auth.guard.js';
import { PunchUsersService, toPunchUserResponse } from './punch-users.service.js';

const UpdateMeSchema = z.object({
  displayName: z.string().optional(),
  enrollYear: z.number().int().optional(),
  avatarBase64: z.string().nullable().optional(),
  avatarColor: z.string().nullable().optional(),
  avatarEmoji: z.string().nullable().optional(),
  adminMessageBadgeEnabled: z.boolean().optional(),
});

const AdminUpdateMemberSchema = z.object({
  displayName: z.string().trim().min(1).max(32).regex(/^[^\0]+$/).optional(),
  realName: z.string().trim().min(1).max(64).regex(/^[^\0]+$/).nullable().optional(),
  studentId: z.string().trim().min(1).max(32).regex(/^[^\0]+$/).nullable().optional(),
  enrollYear: z.number().int().optional(),
  role: z.enum(['member', 'admin']).optional(),
  status: z.enum(['active', 'disabled']).optional(),
});

const UpdatePasswordSchema = z.object({
  newPassword: z.string().min(6).max(128),
});

@Controller()
@UseGuards(PunchAuthGuard)
export class PunchUsersController {
  constructor(private readonly usersService: PunchUsersService) {}

  @Get('auth/me')
  async authMe(@PunchCurrentUser() authUser: PunchAuthUser) {
    const user = await this.usersService.findById(authUser.userId);
    if (!user) return null;
    return { ...toPunchUserResponse(user, authUser.role, false), permissions: authUser.permissions };
  }

  @Get('users/admin/members')
  @RequirePunchPermissions(OrbitPermission.PunchMemberManage)
  async listMembers(@PunchCurrentUser() authUser: PunchAuthUser) {
    const members = await this.usersService.listTeamMembers(authUser.teamId);
    return {
      items: members.map((m) => ({
        ...toPunchUserResponse(m, m.id === authUser.userId ? authUser.role : m.role),
        memberKey: this.usersService.getMemberKey(m.id),
        roleVerified: m.id === authUser.userId,
      })),
    };
  }

  @Patch('users/admin/members/:userId')
  @RequirePunchPermissions(OrbitPermission.PunchMemberManage)
  updateMember(
    @PunchCurrentUser() authUser: PunchAuthUser,
    @Param('userId') userId: string,
    @Body() rawBody: unknown,
  ) {
    if (authUser.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可修改正式成员资料或状态');
    }
    const body = AdminUpdateMemberSchema.parse(rawBody);
    const targetUserId = userId.trim();
    if (targetUserId === authUser.userId && (body.status === ManagedMemberState.Disabled || body.role === PunchRole.Member)) {
      throw new BadRequestException('不能停用或降权当前登录账号');
    }
    return this.usersService.adminUpdateMember(authUser.teamId, targetUserId, body);
  }

  @Delete('users/admin/members/:userId')
  @RequirePunchPermissions(OrbitPermission.PunchMemberManage)
  deleteMember(@PunchCurrentUser() authUser: PunchAuthUser, @Param('userId') userId: string) {
    if (authUser.isTestAccount) {
      throw new ForbiddenException('受控测试账号不可删除正式成员');
    }
    return this.usersService.adminDeleteMember(authUser.teamId, authUser.userId, userId.trim());
  }

  @Patch('users/me')
  updateMe(@PunchCurrentUser() authUser: PunchAuthUser, @Body() rawBody: unknown) {
    const body = UpdateMeSchema.parse(rawBody);
    return this.usersService.updateSelfProfile(authUser.userId, body);
  }

  @Patch('users/me/password')
  updatePassword(@PunchCurrentUser() authUser: PunchAuthUser, @Body() rawBody: unknown) {
    const body = UpdatePasswordSchema.parse(rawBody);
    return this.usersService.updatePassword(authUser.userId, body.newPassword);
  }
}
