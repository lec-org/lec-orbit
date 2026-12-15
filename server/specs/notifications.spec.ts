import 'reflect-metadata';
import { expect, it, mock } from 'bun:test';
import { ForbiddenException } from '@nestjs/common';
import { ApprovalState, NotificationKind } from '../src/common/business-enums.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';

it('审批人降为受控测试账号后不能处理已有的待审批文档编辑申请', async () => {
  const record = {
    id: 'pending-doc', targetUserId: 'owner', eventType: NotificationKind.DocEditRequest,
    actionStatus: ApprovalState.Pending, payload: { pageId: 'page', requesterId: 'requester' },
  };
  const repo = { findOne: async () => record, save: mock() };
  const bridge = { grantEditorAccess: mock() };
  const hub = { pushToUser: mock() };
  const service = new NotificationsService(repo as never, {} as never, bridge as never, hub as never, {} as never);
  const owner = { userId: record.targetUserId, isTestAccount: true } as AuthUser;
  for (const eventType of [NotificationKind.DocEditRequest, NotificationKind.HubRoomInvite]) {
    record.eventType = eventType;
    for (const action of ['approve', 'deny']) {
      await expect(service.handleNotificationAction(owner, record.id, action)).rejects.toThrow(ForbiddenException);
    }
  }
  expect(record.actionStatus).toBe(ApprovalState.Pending);
  expect(bridge.grantEditorAccess).not.toHaveBeenCalled();
  expect(repo.save).not.toHaveBeenCalled();
  expect(hub.pushToUser).not.toHaveBeenCalled();
});
