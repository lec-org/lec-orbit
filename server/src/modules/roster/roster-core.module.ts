import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PunchAttendanceSessionEntity } from '../punch/entities/punch-attendance.entities.js';
import { PunchUserEntity } from '../punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from './entities/orbit-member.entity.js';
import { RosterService } from './roster.service.js';

/** Roster 领域服务内核（无 HTTP 控制器），供 Core 与 Workshop 共享。 */
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      OrbitMemberEntity,
      PunchUserEntity,
      PunchAttendanceSessionEntity,
    ]),
  ],
  providers: [RosterService],
  exports: [RosterService],
})
export class RosterCoreModule {}
