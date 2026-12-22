import { Module } from '@nestjs/common';
import { RosterCoreModule } from './roster-core.module.js';
import { RosterController } from './roster.controller.js';
import { DutyController } from './duty.controller.js';

@Module({
  imports: [RosterCoreModule],
  controllers: [RosterController, DutyController],
})
export class RosterModule {}
