import React from 'react';
import { createRoot } from 'react-dom/client';
import { FloatingBallPage } from '../../../src/pages/floating-ball';
import { getOrbitClient } from '../../../src/services/orbitClient';
import { punchClockSummary } from '../../../src/shared/punch';

const fallback = getOrbitClient();
const snapshot = (week, checkedIn = false) => ({
  ...fallbackState,
  ...punchClockSummary({ isCheckedIn: checkedIn, currentSessionSeconds: checkedIn ? 1800 : 0, todayDurationSeconds: 0, weekTargetSeconds: 18 * 3600 }, week, Date.now()),
  authenticated: true, expanded: true, visual: 'minimal',
});
const fallbackState = await fallback.floating.getState();
let listener;
window.orbit = {
  ...fallback,
  floating: {
    ...fallback.floating,
    getState: async () => snapshot({ totalDurationSeconds: 16000 }),
    onStateChanged: callback => {
      listener = callback;
      return () => { listener = undefined; };
    },
  },
};
window.setWeeklySnapshot = (week, checkedIn) => listener(snapshot(week, checkedIn));
createRoot(document.querySelector('#root')).render(<FloatingBallPage />);
