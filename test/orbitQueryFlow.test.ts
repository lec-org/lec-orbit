import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from 'bun:test';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { punchApi } from '../src/services/punchApi';
import { flush, guest, member, setupOrbit, state } from './helpers/orbitQueries';

let f: ReturnType<typeof setupOrbit>;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  f = setupOrbit();
});
afterEach(async () => {
  useOrbitStore.setState({ ready: true });
  state().setAuthState(guest);
  await flush();
  mock.restore();
  jest.useRealTimers();
});

for (const warm of [true, false]) {
  test(`认证恢复保留${warm ? '暖' : '冷'}缓存、考勤排序、未读与托盘字段`, async () => {
    const pending = Promise.withResolvers<typeof f.values.fetchAttendance>();
    spyOn(punchApi, 'fetchAttendance').mockReturnValueOnce(pending.promise as never);
    const warmAttendance = { todayDurationSeconds: 99 };
    const warmGame = { collection: [{ id: '甲', unlocked: true, quantity: 1 }] };
    if (warm) f.bridge.storage.getCache.mockImplementation(async key =>
      (key === 'punch:attendance' ? { value: warmAttendance } : key === 'punch:card-game' ? { value: warmGame } : null) as never);
    await state().bootstrap();
    expect(state()).toMatchObject({ ready: true, auth: member(), loginModalOpen: false, punchLoading: true, attendance: warm ? warmAttendance : null });
    pending.resolve(f.values.fetchAttendance);
    await flush();
    const v = f.values;
    expect(state()).toMatchObject({
      attendance: { ...v.fetchAttendance, todayDurationSeconds: 11 }, punchLoading: false, punchError: null,
      networkStatus: v.fetchNetworkStatus, weeklyStats: v.fetchMyWeeklyStats, records: v.fetchMyRecords, points: v.fetchPoints,
      teamActive: v.fetchTeamActiveSnapshot.items, feverActive: true, feverThreshold: 4,
      teamRanking: v.fetchTeamWeeklyRanking, teamEvents: v.fetchTeamEvents, notifications: v.fetchNotifications,
      myTitles: v.fetchMyTitles, studioMembers: [{ name: '甲' }], studioMembersLoading: false,
      orbitServerOnline: true, orbitAnnouncements: [{ id: '公告' }], orbitNotifications: [{ id: '未读' }],
    });
    expect(f.bridge.system.updateTrayPunch.mock.calls).toEqual([[{ checkedIn: true, elapsedSeconds: 7,
      todaySeconds: 18, weekSeconds: 24, weekTargetSeconds: 35, networkAllowed: false,
      authenticated: true, statusLabel: '专注中' }, '甲']]);
    expect(f.bridge.storage.setCache).toHaveBeenCalledWith('punch:attendance', state().attendance);
  });
}

test('先恢复再推送同一账号，保留最终身份与更新后的快照', async () => {
  await state().bootstrap(); await flush();
  state().setAuthState(member()); await flush();
  expect(state().auth).toEqual(member());
  expect(f.announcements).toHaveBeenCalledTimes(1);
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
});

test('推送在恢复之前到达，以最新身份启动', async () => {
  const gate = Promise.withResolvers<ReturnType<typeof member>>();
  f.bridge.auth.getState.mockReturnValueOnce(gate.promise);
  const restore = state().bootstrap();
  state().setAuthState(member('乙', true)); gate.resolve(member());
  await restore; await flush();
  expect(state().auth).toEqual(member('乙', true));
  expect(f.announcements).toHaveBeenCalledTimes(1);
});

test('换号、角色变化与注销再登依次发起对应身份的读取', async () => {
  await state().bootstrap(); await flush();
  for (const auth of [member('乙'), member('乙', true), member('乙', true, false), guest, member('乙', true, false)]) {
    state().setAuthState(auth); await flush(); expect(state().auth).toEqual(auth);
  }
  expect(f.announcements).toHaveBeenCalledTimes(5);
});

test('公告和通知均失败时保持未读和离线态，手动刷新恢复', async () => {
  useOrbitStore.setState({ auth: member(), orbitNotifications: [{ id: '旧' }] as never });
  f.announcements.mockRejectedValueOnce(new Error('离线'));
  f.notices.mockRejectedValueOnce(new Error('离线'));
  await state().refreshOrbitCenter();
  expect(state()).toMatchObject({ orbitServerOnline: false, orbitNotifications: [{ id: '旧' }] });
  await state().refreshOrbitCenter();
  expect(state()).toMatchObject({ orbitServerOnline: true, orbitNotifications: [{ id: '未读' }] });
});

test('卡牌缓存写入完整结果，卡图按解锁数量排序，静默失败保留旧值', async () => {
  useOrbitStore.setState({ auth: member() });
  await state().refreshCardGame();
  expect(state().cardGame).toEqual(f.values.fetchCardGame);
  expect(f.bridge.storage.setCache).toHaveBeenCalledWith('punch:card-game', f.values.fetchCardGame);
  expect(f.art).toHaveBeenCalledWith(['乙', '甲']);
  spyOn(punchApi, 'fetchCardGame').mockRejectedValue(new Error('网络错误'));
  await state().refreshCardGame({ silent: true });
  expect(state().cardGameError).toBeNull();
  await state().refreshCardGame();
  expect(state().cardGameError).toBe('网络错误');
});

test('成员博客保留服务端顺序、个人条目和本地缓存', async () => {
  useOrbitStore.setState({ auth: member() });
  await state().refreshMemberBlogs();
  expect(state()).toMatchObject({ memberBlogs: [{ userId: '乙' }, { userId: '甲' }], myBlog: { userId: '甲' }, blogsLoading: false, blogsError: null });
  expect(f.bridge.storage.setCache).toHaveBeenCalledWith('blogs:members', state().memberBlogs);
});

test('工坊在线失败保留上次在线名单，目录失败仍展示本地入口', async () => {
  useOrbitStore.setState({ auth: member(), hubPresence: [{ userId: '旧' }] as never });
  f.presence.mockRejectedValue(new Error('离线'));
  await state().refreshHubData();
  expect(state()).toMatchObject({ hubCatalog: [{ appId: '远端' }], hubPresence: [{ userId: '旧' }], hubLoading: false, hubError: null });
  f.catalog.mockRejectedValueOnce(new Error('目录超时'));
  await state().refreshHubData();
  expect(state()).toMatchObject({ hubBuiltins: [{ appId: '内置' }], hubInstalled: [{ appId: '安装' }], hubLoading: false, hubError: '目录超时' });
});

test('匿名恢复打开登录框，强制扫描按调用次数独立执行', async () => {
  f.bridge.auth.getState.mockResolvedValue(guest);
  await state().bootstrap();
  expect(state().loginModalOpen).toBe(true);
  expect(f.announcements).not.toHaveBeenCalled();
  useOrbitStore.setState({ auth: member() });
  await Promise.all([state().refreshNetworkStatus(true), state().refreshNetworkStatus(true)]);
  expect(punchApi.fetchNetworkStatus).toHaveBeenCalledTimes(2);
});

test('首轮请求发生在登录生命周期，博客和卡牌各取一批', async () => {
  await state().bootstrap(); await flush();
  expect(f.blogs).not.toHaveBeenCalled();
  expect(punchApi.fetchCardGame).not.toHaveBeenCalled();
  jest.advanceTimersByTime(250); await flush();
  expect(f.blogs).toHaveBeenCalledTimes(1);
  expect(punchApi.fetchCardGame).toHaveBeenCalledTimes(1);
});


test('注销后原账号未读响应迟到，保留匿名空快照', async () => {
  const gate = Promise.withResolvers<never[]>();
  f.notices.mockReturnValueOnce(gate.promise);
  await state().bootstrap(); await flush();
  state().setAuthState(guest);
  gate.resolve([{ id: '旧账号' }] as never); await flush();
  expect(state().auth).toEqual(guest);
  expect(state().orbitNotifications).toEqual([]);
});

test('首次公告失败时通知仍在线，切前台立即补齐公告', async () => {
  f.announcements.mockRejectedValueOnce(new Error('超时'));
  await state().bootstrap(); await flush();
  expect(state()).toMatchObject({ orbitServerOnline: true, orbitAnnouncements: [], orbitNotifications: [{ id: '未读' }] });
  state().syncStaleData(15_000); await flush();
  expect(f.announcements).toHaveBeenCalledTimes(2);
  expect(state()).toMatchObject({ orbitServerOnline: true, orbitAnnouncements: [{ id: '公告' }] });
});

test('重叠的考勤、博客、卡牌与通知保留相同业务结果', async () => {
  useOrbitStore.setState({ auth: member() });
  for (const read of [state().refreshPunchData, state().refreshMemberBlogs, state().refreshCardGame, state().refreshOrbitCenter]) {
    await Promise.all([read(), read()]);
  }
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
  expect(punchApi.fetchCardGame).toHaveBeenCalledTimes(1);
  expect(f.notices).toHaveBeenCalledTimes(1);
  expect(state()).toMatchObject({ blogsLoading: false, cardGame: f.values.fetchCardGame, orbitServerOnline: true, punchLoading: false });
});


for (const tab of ['blogs', 'punch-studio', 'punch-cards'] as const) {
  test(`提前进入${tab}立即取所需数据，原延时结束不补发第二批`, async () => {
    await state().bootstrap();
    expect(f.blogs).not.toHaveBeenCalled();
    expect(punchApi.fetchCardGame).not.toHaveBeenCalled();
    state().setActiveTab(tab);
    await flush();
    const read = tab === 'punch-cards' ? punchApi.fetchCardGame : f.blogs;
    expect(read).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(250); await flush();
    expect(read).toHaveBeenCalledTimes(1);
  });
}

for (const next of [guest, member('乙')]) test(`空闲前${next.authenticated ? '换账号' : '登出'}取消旧账号的任务`, async () => {
  const seen: string[] = [];
  f.blogs.mockImplementation(async () => { seen.push(state().auth.profile!.subject); return []; });
  await state().bootstrap(); state().setAuthState(next);
  jest.advanceTimersByTime(250); await flush();
  expect(seen).toEqual(next.authenticated ? ['乙'] : []);
  expect(punchApi.fetchCardGame).toHaveBeenCalledTimes(next.authenticated ? 1 : 0);
});

test('首屏十二项业务读取在恢复和认证推送之间各执行一次', async () => {
  await state().bootstrap(); await flush();
  state().setAuthState(member()); jest.advanceTimersByTime(250); await flush();
  for (const read of [punchApi.fetchAttendance, punchApi.fetchTeamActiveSnapshot, punchApi.fetchMyWeeklyStats, punchApi.fetchMyRecords,
    punchApi.fetchPoints, punchApi.fetchTeamWeeklyRanking, punchApi.fetchTeamEvents, punchApi.fetchNotifications, punchApi.fetchMyTitles,
    punchApi.fetchCardGame, f.announcements, f.notices]) expect(read).toHaveBeenCalledTimes(1);
});

test('同一用户登出再登，旧考勤、卡牌、工坊和名片不得写入新会话', async () => {
  const gate = Promise.withResolvers<never>();
  const late = async <T>(value: T) => { await gate.promise; return value; };
  useOrbitStore.setState({ ready: true });
  spyOn(punchApi, 'fetchAttendance').mockReturnValueOnce(late({ isCheckedIn: false, todayDurationSeconds: 81 }) as never);
  f.bridge.auth.listStudioMembers.mockReturnValueOnce(late({ ok: true, items: [{name:'旧'}] }));
  spyOn(punchApi, 'fetchCardGame').mockReturnValueOnce(late({ collection: [], old: true }) as never);
  f.catalog.mockReturnValueOnce(late([{ appId: '旧' }]) as never);
  state().setAuthState(member()); state().setActiveTab('punch-cards');
  const oldHub = state().refreshHubData();
  state().setAuthState(guest); state().setAuthState(member()); await flush();
  gate.resolve(undefined as never); await oldHub; await flush();
  expect(state()).toMatchObject({ attendance: { todayDurationSeconds: 11 }, cardGame: f.values.fetchCardGame,
    hubCatalog: [], studioMembers: [{ name: '甲' }] });
  expect(f.bridge.system.updateTrayPunch).toHaveBeenCalledTimes(1);
  expect(f.bridge.storage.setCache.mock.calls.some(([,value]) => value?.old)).toBe(false);
});

test('恢复 SQLite 期间收到同身份事件仍先显示缓存，后写入服务端值', async () => {
  const gate = Promise.withResolvers<never>();
  f.bridge.storage.getCache.mockReturnValueOnce(gate.promise);
  const restore = state().bootstrap(); await flush();
  state().setAuthState(member()); await flush();
  expect(punchApi.fetchAttendance).not.toHaveBeenCalled();
  gate.resolve({value: {todayDurationSeconds: 77}} as never);
  await restore; await flush();
  expect(state().attendance?.todayDurationSeconds).toBe(11);
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
});


test('部分考勤读取失败保留旧字段，鉴权失败只展示一次重新登录通知', async () => {
  const { PunchApiError } = await import('../src/services/punchApi');
  const toast = await import('../src/services/orbitToast');
  const notify = spyOn(toast, 'notifyToast').mockImplementation(() => {});
  spyOn(console, 'error').mockImplementation(() => {});
  useOrbitStore.setState({auth:member(), points:{balance:77} as never});
  spyOn(punchApi, 'fetchPoints').mockRejectedValueOnce(new PunchApiError('需要重新登录', 401));
  await Promise.all([state().refreshPunchData(), state().refreshPunchData({notifyOnError:true})]);
  expect(state().points).toEqual({balance:77});
  expect(state().teamRanking).toEqual(f.values.fetchTeamWeeklyRanking);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0][0]).toMatchObject({tone:'error', title:'LecPunch 鉴权失败（401）', description:'需要重新登录', action:{label:'重新登录'}});
});


test('首次名片、博客失败后切前台分别重试并清除错误', async () => {
  f.bridge.auth.listStudioMembers.mockResolvedValueOnce({ok:false, message:'离线'} as never);
  f.blogs.mockRejectedValueOnce(new Error('博客离线'));
  await state().bootstrap(); jest.advanceTimersByTime(250); await flush();
  expect(state()).toMatchObject({studioMembersError:'离线', blogsError:'博客离线'});
  state().syncStaleData(); await flush();
  expect(state()).toMatchObject({studioMembersError:null, blogsError:null, studioMembers:[{name:'甲'}]});
});

test('账号在 SQLite 读取期间变化，迟到的旧 SQLite 快照不覆盖新账号考勤或卡牌', async () => {
  const gate = Promise.withResolvers<never>();
  f.bridge.storage.getCache.mockReturnValueOnce(gate.promise);
  const boot = state().bootstrap(); await flush();
  state().setAuthState(member('乙')); await flush();
  gate.resolve({value:{todayDurationSeconds:888}} as never); await boot;
  expect(state().auth).toEqual(member('乙'));
  expect(state().attendance?.todayDurationSeconds).toBe(11);
  expect(f.bridge.system.updateTrayPunch).toHaveBeenCalledTimes(1);
});


test('签到写入与签退分别独立发包，成功刷新考勤快照和本地缓存', async () => {
  useOrbitStore.setState({ready:true, auth:member()});
  const arrival = {isCheckedIn:true, todayDurationSeconds:11};
  const leave = {isCheckedIn:false, todayDurationSeconds:11};
  const enter = spyOn(punchApi, 'checkIn').mockResolvedValue(arrival as never);
  const exit = spyOn(punchApi, 'checkOut').mockResolvedValue(leave as never);
  const [a,b] = await Promise.all([state().toggleCheckInOut(), state().toggleCheckInOut()]);
  expect([a,b]).toEqual(Array(2).fill({ok:true,message:'签到成功，开始今日专注！'}));
  expect(enter).toHaveBeenCalledTimes(2);
  await flush();
  expect(await state().checkOut()).toEqual({ok:true, message:'已签退，本次专注时长已记录。'});
  expect(exit).toHaveBeenCalledTimes(1);
  expect(f.bridge.storage.setCache).toHaveBeenCalledWith('punch:attendance', leave);
});

test('签到中的心跳更新会话时长、网络状态、SQLite 与托盘', async () => {
  const attendance = {isCheckedIn:true,currentSessionSeconds:3,todayDurationSeconds:9};
  const network = {allowed:true, wifiFingerprintEnabled:false};
  useOrbitStore.setState({ready:true,auth:member(),attendance:attendance as never});
  const heartbeat = spyOn(punchApi, 'sendAttendanceKeepAlive').mockResolvedValue({elapsedSeconds:6, environment:network} as never);
  await state().sendAttendanceHeartbeat();
  expect(heartbeat).toHaveBeenCalledWith(false);
  expect(state().attendance).toEqual({...attendance,currentSessionSeconds:6,sessionSampledAt:Date.now()});
  expect(state().networkStatus).toEqual(network);
  expect(f.bridge.storage.setCache).toHaveBeenCalledWith('punch:attendance',state().attendance);
  expect(f.bridge.system.updateTrayPunch.mock.calls[0][0]).toMatchObject({checkedIn:true,elapsedSeconds:6,authenticated:true});
});

test('写入成功后发起的考勤刷新不能复用写入前仍在途的快照', async () => {
  useOrbitStore.setState({ready:true,auth:member()});
  const gate = Promise.withResolvers<never>();
  spyOn(punchApi, 'fetchAttendance').mockReturnValueOnce(gate.promise);
  spyOn(punchApi, 'checkIn').mockResolvedValue({isCheckedIn:true} as never);
  const previous = state().refreshPunchData();
  await state().toggleCheckInOut(); await flush();
  gate.resolve({isCheckedIn:false, todayDurationSeconds:888} as never); await previous;
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(2);
  expect(state().attendance?.todayDurationSeconds).toBe(11);
});

test('旧账号签到结果到达时保留写入返回值，不能覆盖新账号考勤或触发其读取', async () => {
  useOrbitStore.setState({ready:true,auth:member()});
  const gate = Promise.withResolvers<never>();
  spyOn(punchApi, 'checkIn').mockReturnValueOnce(gate.promise);
  const signIn = state().toggleCheckInOut(); state().setAuthState(member('乙')); await flush();
  gate.resolve({isCheckedIn:true, todayDurationSeconds:888} as never);
  expect(await signIn).toEqual({ok:true,message:'签到成功，开始今日专注！'}); await flush();
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
  expect(f.bridge.storage.setCache.mock.calls.some(([,value]) => value?.todayDurationSeconds === 888)).toBe(false);
});


test('手动恢复登录与新账号推送交错，较早的恢复结果不能抢回身份', async () => {
  useOrbitStore.setState({ready:true,auth:{...guest,restoreStatus:'unavailable'}});
  const gate = Promise.withResolvers<ReturnType<typeof member>>();
  const retry = spyOn(f.bridge.auth, 'retryRestore').mockReturnValue(gate.promise);
  const old = state().retryAuthRestore(); const duplicate = state().retryAuthRestore();
  expect(retry).toHaveBeenCalledTimes(1); expect(state().authRestoreRetrying).toBe(true);
  state().setAuthState(member('乙')); gate.resolve(member('甲'));
  await Promise.all([old,duplicate]);
  expect(state().auth).toEqual(member('乙')); expect(state().authRestoreRetrying).toBe(false);
});

test('实时订阅按原顺序交付事件，注销后排队的旧事件不再交付', async () => {
  const { connectOrbitWebSocket } = await import('../src/services/orbitServerApi');
  const events: string[] = []; let receive!: (event: {data:string}) => void;
  const socket = globalThis.WebSocket;
  class Socket {
    set onmessage(callback: typeof receive) { receive = callback; }
    close() {}
  }
  Object.assign(globalThis, {WebSocket:Socket});
  spyOn(f.bridge.auth, 'getApiToken').mockResolvedValue('测试');
  try {
    const stop = connectOrbitWebSocket(evt => events.push(evt.type));
    await flush();
    receive({data:JSON.stringify({type:'announcement.created'})});
    receive({data:JSON.stringify({type:'notification.created'})});
    stop(); receive({data:JSON.stringify({type:'旧事件'})});
    expect(events).toEqual(['announcement.created','notification.created']);
  } finally { Object.assign(globalThis, {WebSocket:socket}); }
});


for (const tab of ['blogs', 'punch-cards'] as const) test(`SQLite 慢于${tab}主动进页，不重发也不覆盖先到的最新值`, async () => {
  const gate = Promise.withResolvers<never>();
  f.bridge.storage.getCache.mockImplementation(async key => key === 'punch:card-game' ? gate.promise : null);
  const boot = state().bootstrap(); await flush(); state().setActiveTab(tab); await flush();
  const read = tab === 'blogs' ? f.blogs : punchApi.fetchCardGame;
  expect(read).toHaveBeenCalledTimes(1);
  gate.resolve({value:{collection:[],old:true}} as never); await boot; await flush();
  expect(read).toHaveBeenCalledTimes(1);
  if (tab === 'punch-cards') expect(state().cardGame).toEqual(f.values.fetchCardGame);
});


test('同一窗口重复挂载启动入口时共享 SQLite 恢复与首次网络读取', async () => {
  const gate = Promise.withResolvers<never>();
  f.bridge.storage.getCache.mockReturnValueOnce(gate.promise);
  const a = state().bootstrap(); const b = state().bootstrap(); await flush();
  gate.resolve({value:{todayDurationSeconds:88}} as never); await Promise.all([a,b]); await flush();
  expect(f.bridge.storage.getCache.mock.calls.filter(([key]) => key === 'punch:attendance')).toHaveLength(1);
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1); expect(state().attendance?.todayDurationSeconds).toBe(11);
});

test('SQLite 恢复失败保留原错误，下一次同身份事件可以重新启动首轮读取', async () => {
  f.bridge.storage.getCache.mockRejectedValueOnce(new Error('缓存不可读'));
  await expect(state().bootstrap()).rejects.toThrow('缓存不可读');
  state().setAuthState(member()); await flush();
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
  expect(state().attendance?.todayDurationSeconds).toBe(11);
});



test('浮窗主动刷新强制复检网络，等待托盘同步，并丢弃较早的后台检测', async () => {
  useOrbitStore.setState({ auth: member(), networkStatus: { allowed: false } });
  const older = Promise.withResolvers<{ allowed: boolean }>();
  const network = spyOn(punchApi, 'fetchNetworkStatus').mockReturnValueOnce(older.promise).mockResolvedValue({ allowed: true });
  spyOn(punchApi, 'fetchAttendance').mockResolvedValue({ isCheckedIn: false, todayDurationSeconds: 0 });
  const write = spyOn(punchApi, 'commitAttendance').mockResolvedValue({});
  const tray = Promise.withResolvers<void>();
  f.bridge.system.updateTrayPunch.mockReturnValueOnce(tray.promise);
  const background = state().refreshPunchData();
  const request = { requestId: 'refresh', action: 'refresh', subject: '甲' } as const;
  const result = state().submitFloatingPunch(request);
  await flush();
  expect(network).toHaveBeenLastCalledWith(true);
  expect(f.bridge.system.updateTrayPunch).toHaveBeenCalledWith(expect.objectContaining({ checkedIn: false, networkAllowed: true }), '甲');
  expect(await state().submitFloatingPunch(request)).toMatchObject({ ok: false });
  tray.resolve();
  expect(await result).toEqual({ ok: true });
  older.resolve({ allowed: false });
  await background;
  expect(state().networkStatus?.allowed).toBe(true);
  expect(f.bridge.system.updateTrayPunch).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
});

test('浮窗刷新失败不会把缓存当作新检测，切号后旧请求不回填', async () => {
  useOrbitStore.setState({ ready: true, auth: member(), networkStatus: { allowed: false } });
  const gate = Promise.withResolvers<{ allowed: boolean }>();
  spyOn(punchApi, 'fetchNetworkStatus').mockRejectedValueOnce(new Error('离线')).mockReturnValueOnce(gate.promise);
  const request = { requestId: 'refresh', action: 'refresh', subject: '甲' } as const;
  expect(await state().submitFloatingPunch(request)).toMatchObject({ ok: false });
  const retry = state().submitFloatingPunch(request);
  state().setAuthState(guest);
  gate.resolve({ allowed: true });
  expect(await retry).toMatchObject({ ok: false, message: '登录状态已变更，请确认当前账号。' });
  expect(state().networkStatus).toBeNull();
  expect(f.bridge.system.updateTrayPunch).toHaveBeenCalledTimes(1);
});

test('兼容会话重复读数不重置时钟，心跳新读数校时', async () => {
  useOrbitStore.setState({ auth: member() });
  spyOn(punchApi, 'fetchAttendance').mockResolvedValue({ isCheckedIn: true, checkedInAt: 'invalid', currentSessionSeconds: 120, todayDurationSeconds: 15 });
  await state().refreshPunchData();
  jest.advanceTimersByTime(65_000);
  await state().refreshPunchData();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 185, todaySeconds: 200, weekSeconds: 202 });
  spyOn(punchApi, 'sendAttendanceKeepAlive').mockResolvedValue({ elapsedSeconds: 190 });
  await state().sendAttendanceHeartbeat();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 190 });
});

test('可解析的签到时间也优先按服务端秒数计时，心跳接受零秒并重新校准', async () => {
  useOrbitStore.setState({ auth: member() });
  const attendance = { isCheckedIn: true, activeSessionId: 'session', currentSessionSeconds: 600,
    checkedInAt: new Date(Date.now() - 300_000).toISOString(), todayDurationSeconds: 15 };
  spyOn(punchApi, 'fetchAttendance').mockResolvedValue(attendance);
  await state().refreshPunchData();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 600, todaySeconds: 615 });
  jest.advanceTimersByTime(65_000);
  await state().refreshPunchData();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 665, weekSeconds: 682 });

  const heartbeat = spyOn(punchApi, 'sendAttendanceKeepAlive').mockResolvedValue({ elapsedSeconds: 650 });
  await state().sendAttendanceHeartbeat();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 650, weekSeconds: 667 });
  heartbeat.mockResolvedValue({ elapsedSeconds: 0 });
  await state().sendAttendanceHeartbeat();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 0, weekSeconds: 17 });
});

test('没有服务端秒数时才按签到日期计时，迟到心跳不覆盖下一次签到', async () => {
  useOrbitStore.setState({ auth: member() });
  const checkedInAt = new Date(Date.now() - 300_000).toISOString();
  spyOn(punchApi, 'fetchAttendance').mockResolvedValue({ isCheckedIn: true, activeSessionId: 'old', checkedInAt, todayDurationSeconds: 0 });
  await state().refreshPunchData();
  expect(f.bridge.system.updateTrayPunch.mock.calls.at(-1)?.[0]).toMatchObject({ elapsedSeconds: 300 });

  const pending = Promise.withResolvers<{ elapsedSeconds: number }>();
  spyOn(punchApi, 'sendAttendanceKeepAlive').mockReturnValue(pending.promise);
  const heartbeat = state().sendAttendanceHeartbeat();
  const next = { isCheckedIn: true, activeSessionId: 'new', checkedInAt, currentSessionSeconds: 3, todayDurationSeconds: 0 };
  useOrbitStore.setState({ attendance: next });
  f.bridge.system.updateTrayPunch.mockClear();
  pending.resolve({ elapsedSeconds: 350 });
  await heartbeat;
  expect(state().attendance).toEqual(next);
  expect(f.bridge.system.updateTrayPunch).not.toHaveBeenCalled();
});

test('浮窗收到已签退状态时确认签退，无论本地快照如何都不再次写入', async () => {
  const snapshot = { isCheckedIn: false, todayDurationSeconds: 100 };
  useOrbitStore.setState({ auth: member(), attendance: { ...snapshot, isCheckedIn: true } });
  spyOn(punchApi, 'fetchAttendance').mockResolvedValue(snapshot);
  const write = spyOn(punchApi, 'commitAttendance').mockResolvedValue({});
  expect(await state().submitFloatingPunch({ requestId: 'qp-test', action: 'checkOut', subject: '甲' }))
    .toEqual({ ok: true, checkedIn: false, message: '当前已签退' });
  expect(write).not.toHaveBeenCalled();
  await flush();
});

test('签退成功回执不等待慢速快照刷新，并在写入进行中拦截重复请求', async () => {
  useOrbitStore.setState({ auth: member() });
  const refresh = Promise.withResolvers<{ isCheckedIn: boolean; todayDurationSeconds: number }>();
  const commit = Promise.withResolvers<{ checkOutNotice?: string }>();
  spyOn(punchApi, 'fetchAttendance')
    .mockResolvedValueOnce({ isCheckedIn: true, todayDurationSeconds: 100 })
    .mockReturnValueOnce(refresh.promise);
  const write = spyOn(punchApi, 'commitAttendance').mockReturnValueOnce(commit.promise);
  const request = { requestId: 'qp-test', action: 'checkOut', subject: '甲' } as const;
  const result = state().submitFloatingPunch(request);
  await flush();
  expect(await state().submitFloatingPunch(request)).toMatchObject({ ok: false });
  commit.resolve({});
  expect(await result).toEqual({ ok: true, checkedIn: false, message: '签退成功' });
  expect(write).toHaveBeenCalledTimes(1);
  expect(state().attendance?.isCheckedIn).toBe(false);
  refresh.resolve({ isCheckedIn: false, todayDurationSeconds: 120 });
  await flush();
});

test('签退请求超时后先核实结果，已经签退时回传成功', async () => {
  useOrbitStore.setState({ auth: member() });
  spyOn(punchApi, 'fetchAttendance')
    .mockResolvedValueOnce({ isCheckedIn: true, todayDurationSeconds: 100 })
    .mockResolvedValue({ isCheckedIn: false, todayDurationSeconds: 120 });
  const write = spyOn(punchApi, 'commitAttendance').mockRejectedValueOnce(new Error('请求超时'));
  expect(await state().submitFloatingPunch({ requestId: 'qp-test', action: 'checkOut', subject: '甲' }))
    .toEqual({ ok: true, checkedIn: false, message: '已确认签退' });
  expect(write).toHaveBeenCalledTimes(1);
  await flush();
});

test('换号后旧请求无法写入或覆盖新账号考勤', async () => {
  useOrbitStore.setState({ auth: member() });
  const preflight = Promise.withResolvers<{ isCheckedIn: boolean; todayDurationSeconds: number }>();
  spyOn(punchApi, 'fetchAttendance').mockReturnValueOnce(preflight.promise);
  const write = spyOn(punchApi, 'commitAttendance').mockResolvedValue({});
  const result = state().submitFloatingPunch({ requestId: 'qp-test', action: 'checkOut', subject: '甲' });
  state().setAuthState(member('乙'));
  preflight.resolve({ isCheckedIn: true, todayDurationSeconds: 100 });
  expect(await result).toMatchObject({ ok: false, message: '登录状态已变更，请确认当前账号。' });
  expect(write).not.toHaveBeenCalled();
  await flush();
});
