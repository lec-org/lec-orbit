import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { OrbitPermission } from '../auth/auth.types.js';
import {
  RequirePunchPermissions,
  PunchAuthGuard,
  PunchCurrentUser,
  type PunchAuthUser,
} from './punch-auth.guard.js';
import { PunchAttendanceService } from './punch-attendance.service.js';
import {
  PunchNetworkPolicyService,
  type WifiScanSample,
} from './punch-network-policy.service.js';
import { comprehensiveDurationSeconds } from './punch-shared.util.js';
import { PunchStatsAssessmentService } from './punch-stats-assessment.service.js';

const CheckBodySchema = z.object({
  wifiScan: z
    .array(
      z.object({
        bssid: z.string(),
        ssid: z.string().optional(),
        rssi: z.number().optional(),
      }),
    )
    .optional(),
});

const AdjustDurationSchema = z.object({
  userId: z.string().trim().min(1),
  operation: z.enum(['add', 'subtract']),
  durationSeconds: z.number().int().min(1).max(36_000),
  reason: z.string().max(200).optional(),
  requestKey: z.string().max(128).optional(),
});

const NetworkAllowlistUpdateSchema = z.object({
  enabled: z.boolean({ error: '打卡白名单更新参数无效。' }),
});

@Controller('attendance')
@UseGuards(PunchAuthGuard)
export class PunchAttendanceController {
  constructor(
    private readonly attendanceService: PunchAttendanceService,
    private readonly networkPolicy: PunchNetworkPolicyService,
    private readonly statsService: PunchStatsAssessmentService,
  ) {}

  @Get('current')
  async getCurrent(@PunchCurrentUser() user: PunchAuthUser) {
    const session = await this.attendanceService.getCurrentSession(user.userId);
    return {
      hasActiveSession: Boolean(session),
      session: session ?? null,
    };
  }

  @Get('team-active')
  getTeamActive(@PunchCurrentUser() user: PunchAuthUser) {
    return this.attendanceService.getTeamActive(user.teamId);
  }

  @Get('me/weekly-summary')
  getMyWeeklySummary(@PunchCurrentUser() user: PunchAuthUser, @Query('week') week?: string) {
    return this.attendanceService.getMyWeeklySummary(user, week);
  }

  @Post('check-in')
  async checkIn(
    @PunchCurrentUser() user: PunchAuthUser,
    @Req() req: { headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } },
    @Body() rawBody: unknown,
  ) {
    const parsed = CheckBodySchema.parse(rawBody ?? {});
    const ip = await this.networkPolicy.extractClientIp(user.teamId, req);
    return this.attendanceService.checkIn(user, ip, parsed.wifiScan as WifiScanSample[]);
  }

  @Post('check-out')
  async checkOut(
    @PunchCurrentUser() user: PunchAuthUser,
    @Req() req: { headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } },
    @Body() rawBody: unknown,
  ) {
    const parsed = CheckBodySchema.parse(rawBody ?? {});
    const ip = await this.networkPolicy.extractClientIp(user.teamId, req);
    return this.attendanceService.checkOut(user, ip, parsed.wifiScan as WifiScanSample[]);
  }

  @Post('keepalive')
  async keepAlive(
    @PunchCurrentUser() user: PunchAuthUser,
    @Req() req: { headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } },
    @Body() rawBody: unknown,
  ) {
    const parsed = CheckBodySchema.parse(rawBody ?? {});
    const ip = await this.networkPolicy.extractClientIp(user.teamId, req);
    return this.attendanceService.keepAlive(user, ip, parsed.wifiScan as WifiScanSample[]);
  }

  @Get('admin/current-week-adjustment-context')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  async getAdjustmentContext(
    @PunchCurrentUser() user: PunchAuthUser,
    @Query('userId') userId?: string,
  ) {
    if (userId?.trim()) {
      const { context, logtoUserId, validRecordedDurationSeconds } =
        await this.attendanceService.getAdjustmentContext(user, userId.trim());
      const effects = await this.statsService.getMemberWeeklyEntertainment(
        user.teamId, context.weekKey, context.userId, logtoUserId,
      );
      return {
        ...context,
        ...effects,
        comprehensiveDurationSeconds: comprehensiveDurationSeconds(
          validRecordedDurationSeconds, context.manualAdjustmentSeconds, effects.entertainmentSeconds,
        ),
      };
    }
    return this.attendanceService.listWeeklyAdjustments(user.teamId);
  }

  @Get('admin/network-allowlist')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  getNetworkAllowlist(@PunchCurrentUser() user: PunchAuthUser) {
    return this.attendanceService.getNetworkAllowlist(user);
  }

  @Patch('admin/network-allowlist/:userId')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  @HttpCode(HttpStatus.NO_CONTENT)
  async updateNetworkAllowlist(
    @PunchCurrentUser() user: PunchAuthUser,
    @Param('userId') targetUserId: string,
    @Body() rawBody: unknown,
  ): Promise<void> {
    const { enabled } = NetworkAllowlistUpdateSchema.parse(rawBody);
    await this.attendanceService.updateNetworkAllowlist(user.teamId, targetUserId, enabled);
  }

  @Post('admin/current-week-duration-adjustments')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  adjustDuration(@PunchCurrentUser() user: PunchAuthUser, @Body() rawBody: unknown) {
    return this.attendanceService.adjustCurrentWeekDuration(
      user,
      AdjustDurationSchema.parse(rawBody),
    );
  }

  @Get('admin/weekly-adjustments')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  listAdjustments(@PunchCurrentUser() user: PunchAuthUser, @Query('week') week?: string) {
    return this.attendanceService.listWeeklyAdjustments(user.teamId, week);
  }
}
