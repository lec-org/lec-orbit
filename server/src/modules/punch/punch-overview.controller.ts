import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { collectOverview } from '../../common/overview.js';
import { OrbitPermission } from '../auth/auth.types.js';
import { RequirePunchPermissions, PunchAuthGuard, PunchCurrentUser, type PunchAuthUser } from './punch-auth.guard.js';
import { PunchAttendanceController } from './punch-attendance.controller.js';
import { PunchRecordsController } from './punch-records.controller.js';
import { PunchStatsAssessmentController } from './punch-stats-assessment.service.js';
import { PunchPointsController } from './punch-points.service.js';
import { PunchTeamOpsController } from './punch-team-ops.controller.js';
import { PunchTitlesController } from './punch-titles.service.js';
import { PunchUsersController } from './punch-users.controller.js';

@Controller()
@UseGuards(PunchAuthGuard)
export class PunchOverviewController {
  // 使用本模块已有控制器实例，确保分页、身份过滤和响应适配与原接口一致。
  constructor(private readonly module: ModuleRef) {}

  @Get('dashboard/today')
  today(
    @PunchCurrentUser() user: PunchAuthUser,
    @Query('week') week?: string,
    @Query('recordsLimit') recordsLimit = '30',
    @Query('notificationsLimit') notificationsLimit = '30',
  ) {
    const attendance = this.module.get(PunchAttendanceController);
    const stats = this.module.get(PunchStatsAssessmentController);
    const team = this.module.get(PunchTeamOpsController);
    return collectOverview({
      attendance: () => attendance.getCurrent(user),
      teamActive: () => attendance.getTeamActive(user),
      weeklyStats: () => stats.myWeekly(user),
      records: () => this.module.get(PunchRecordsController).myRecords(user, '1', recordsLimit),
      points: () => this.module.get(PunchPointsController).getMine(user, week),
      teamRanking: () => stats.teamCurrentWeek(user),
      teamEvents: () => team.listPublicEvents(user),
      notifications: () => team.myNotifications(user, 'all', notificationsLimit),
      myTitles: () => this.module.get(PunchTitlesController).getMine(user),
    });
  }

  @Get('admin/attendance/overview')
  @RequirePunchPermissions(OrbitPermission.PunchAttendanceManage)
  async attendanceOverview(@PunchCurrentUser() user: PunchAuthUser, @Query('week') week?: string) {
    return collectOverview({
      members: () => this.module.get(PunchUsersController).listMembers(user),
      weeklyDurations: () => this.module.get(PunchStatsAssessmentController).adminTeamWeeklyDurations(user, week),
    });
  }
}
