import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@lec-space/ui/styles';
import '../../../src/styles/global.css';
import { MemberProfileDialog } from '../../../src/components/MemberProfileDialog';
import { OrbitUIProvider } from '../../../src/components/ui/OrbitUIProvider';
import { CategoryEditorDialog, EventTaskEditorDialog } from '../../../src/pages/schedule/CalendarItemDialogs';
import { orbitServerApi } from '../../../src/services/orbitServerApi';
import { useCalendarStore } from '../../../src/stores/useCalendarStore';
import { useOrbitStore } from '../../../src/stores/useOrbitStore';
import { useScheduleStore } from '../../../src/stores/useScheduleStore';

const member = { id: 'other', username: 'lin', name: '林晓', enrollYear: 2025, roles: ['member'], social: {} };
const user = { userId: 'self', displayName: '我', avatar: '' };
const draft = { kind: 'event', defaultDate: '2026-12-15' };
const categories = [{ id: 'cal_personal', name: '个人日程', color: '#3469bc' }];
useOrbitStore.setState({
  auth: { authenticated: true, profile: { subject: user.userId, username: 'me' } },
  studioMembers: [member],
  memberBlogs: [{ userId: member.id, blogTitle: '林晓的博客', blogUrl: 'https://example.invalid' }],
});
useCalendarStore.setState({ loaded: true, categories });
useScheduleStore.setState({ loadAll: async () => {} });
const fixture = window.dialogFixture = { count: () => useOrbitStore.getState().uiProviderOverlayCount };
orbitServerApi.queryFreeBusy = () => new Promise(resolve => {
  fixture.respond = () => resolve({ members: [] });
});

function Fixture() {
  const [view, setView] = useState('member');
  fixture.show = setView;
  const close = () => setView(null);
  return <main><OrbitUIProvider colorScheme="light" syncNativeOverlay>
    <MemberProfileDialog seed={view === 'member' ? member : null} onClose={close} />
    <EventTaskEditorDialog open={view === 'event'} onOpenChange={close} draft={draft} categories={categories} currentUser={user} />
    <CategoryEditorDialog open={view === 'category'} onOpenChange={close} />
  </OrbitUIProvider></main>;
}

createRoot(document.getElementById('root')).render(<Fixture />);
