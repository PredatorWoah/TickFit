// Health Connect data is read by ActivitySync. Only steps join the existing plan backup.
import { getState, setSetting, setSteps } from './store.js';
import { fromStr } from './dates.js';
import { isNative, nativePlugin } from './platform.js';
import { h, toast } from './dom.js';

export const stepsOn = () => isNative() && getState().settings.steps === true;
export const stepsFor = date => getState().stepLog?.[date] ?? null;

/** A plain number of steps, or null for anything odd. Pure. */
export function validSteps(v) {
  const n = Math.round(Number(v));
  return isFinite(n) && n >= 0 && n < 200000 ? n : null;
}

/** "8,412" Pure. */
export const stepsText = (n) => Number(n).toLocaleString('en');

/** Local midnight of a date as an ISO time, for the Health Connect query. Pure. */
export function midnightIso(date) {
  const d = fromStr(date); // midday
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

const fields = {
  STEPS: 'Steps', EXERCISE: 'Workouts and duration', ACTIVE_CALORIES_BURNED: 'Active calories',
  TOTAL_CALORIES_BURNED: 'Total calories', HEART_RATE: 'Heart rate', DISTANCE: 'Distance',
  SLEEP: 'Sleep', WEIGHT: 'Weight', BODY_FAT: 'Body fat', HEALTH_DATA_IN_BACKGROUND: 'Hourly background sync',
};
const background = 'HEALTH_DATA_IN_BACKGROUND';
let snapshot = { enabled: [], days: {} };
let busy = false;
let error = '';
export const healthOn = () => snapshot.enabled.length > 0 || stepsOn();

function accept(result) {
  snapshot = { enabled: [], days: {}, ...result };
  const showSteps = snapshot.enabled.includes('STEPS');
  if (showSteps !== stepsOn()) setSetting('steps', showSteps);
  if (showSteps) for (const [date, day] of Object.entries(snapshot.days)) {
    const count = validSteps(day.steps);
    if (count !== null) setSteps(date, count);
  }
  error = result.partial ? 'Some permissions were declined. Only allowed data will sync.' : '';
}

async function sync(keys, onChange) {
  const plugin = nativePlugin('ActivitySync');
  if (!plugin || busy) return;
  busy = true;
  try {
    if (keys) {
      accept(await plugin.configure({ keys }));
    } else {
      const cached = await plugin.refresh({ cached: true, legacySteps: stepsOn() });
      accept(cached);
      if (!healthOn()) return;
      onChange?.();
      accept(await plugin.refresh());
    }
  } catch (e) {
    error = e.message || 'Check Health Connect and try again.';
    if (keys) {
      // A change of consent can succeed even when data retrieval fails.
      try {
        const message = error;
        accept(await plugin.refresh({ cached: true }));
        error = message;
      } catch { snapshot.days = {}; }
    }
  } finally {
    busy = false;
    onChange?.();
  }
}

export function startSteps(onChange) {
  if (!isNative()) return;
  const run = () => sync(null, onChange);
  run();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && run());
  // Catch delayed watch uploads during a long foreground session.
  setInterval(() => document.visibilityState === 'visible' && healthOn() && run(), 15 * 60000);
}

export function healthSettings(redraw) {
  const options = Object.entries(fields).map(([key, label]) => {
    const input = h('input', { type: 'checkbox', checked: snapshot.enabled.includes(key), value: key });
    return { input, row: h('label', { class: 'health-option' }, label, input) };
  });
  const status = h('p', { class: 'hint', role: 'status' }, error || (snapshot.at
    ? 'Last sync · ' + new Date(snapshot.at).toLocaleString() : 'Choose what TickFit can read.'));
  async function apply(keys) {
    if (busy) return toast('Sync in progress. Try again in a moment.');
    if (keys?.includes(background) && keys.length === 1) return toast('Choose at least one metric first.');
    status.textContent = 'Syncing…';
    await sync(keys, redraw);
    toast(error || (healthOn() ? 'Health data refreshed' : 'Health sync off'));
  }
  return h('section', { class: 'health-settings' },
    h('p', { class: 'hint' }, 'In Samsung Health settings, allow sharing with Health Connect. TickFit refreshes seven days from connected sources. It keeps up to 62 days of summaries on this device for Progress. Background timing depends on Android.'),
    ...options.map(o => o.row), status,
    h('button', { class: 'btn primary wide', onclick: () => apply(options.filter(o => o.input.checked).map(o => o.input.value)) }, 'Save and sync'),
    healthOn() && h('div', { class: 'health-actions' },
      h('button', { class: 'btn', onclick: () => apply(null) }, 'Sync now'),
      h('button', { class: 'btn', onclick: () => apply([]) }, 'Disconnect')),
    h('p', { class: 'hint' }, 'Disconnect clears the health cache. Previous step counts stay in your log. Revoke access in Android’s Health Connect settings.'));
}

// Recompute matches on every refresh. A longer workout or a duplicate from another app
// cannot create a second TickFit log. A manually entered duration always wins.
export function matchSession(session, sessions = []) {
  if (!session?.end || session.end <= session.start) return null;
  let best = null, score = 0;
  for (const item of sessions) {
    const shared = Math.min(session.end, item.end) - Math.max(session.start, item.start);
    const span = Math.max(session.end, item.end) - Math.min(session.start, item.start);
    if (shared > 0 && shared / span >= 0.5 && shared / span > score) {
      best = item;
      score = shared / span;
    }
  }
  return best;
}

export function uniqueSessions(sessions, match) {
  const entries = match ? [match] : [];
  for (const s of sessions) {
    if (!entries.some(other => Math.abs(s.start - other.start) < 60000 && Math.abs(s.end - other.end) < 60000)) entries.push(s);
  }
  return entries;
}

export function matchedWorkout(date, record) {
  return matchSession(record?.session, snapshot.days[date]?.sessions);
}

const minutes = n => {
  const m = Math.round(n);
  return m < 60 ? m + ' min' : Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + m % 60 + 'm' : '');
};
const format = (n, digits = 0) => n.toLocaleString(undefined, { maximumFractionDigits: digits });
function numbers(data) {
  return [
    ['Active kcal', data.active], ['Total kcal', data.total], ['Distance · km', data.km, 2],
    ['Avg bpm', data.avg], ['Peak bpm', data.peak], ['Sleep', data.sleep, 0, minutes],
    ['Avg kg', data.kg, 1], ['Body fat %', data.fat, 1],
  ].filter(([, n]) => Number.isFinite(n)).map(([label, n, digits, render]) =>
    h('div', {}, h('small', {}, label), h('strong', {}, render ? render(n) : format(n, digits))));
}

export function activityCard(date, record, matchedOnly = false) {
  const day = snapshot.days[date];
  if (!day) return null;
  const sessions = day.sessions || [];
  const match = matchSession(record?.session, sessions);
  const daily = matchedOnly ? [] : numbers(day);
  const entries = uniqueSessions(matchedOnly ? [] : sessions, match);
  if (!daily.length && !entries.length) return null;
  return h('section', { class: 'activity-card' },
    h('div', { class: 'health-title' }, 'Health Connect', h('small', {}, 'Synced ' + new Date(snapshot.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))),
    daily.length ? h('div', { class: 'health-grid' }, daily) : null,
    entries.map(s => {
      const name = ({ 8: 'Cycling', 9: 'Indoor cycling', 56: 'Run', 57: 'Treadmill', 70: 'Strength training', 79: 'Walk', 81: 'Weightlifting' })[s.type] || 'Workout';
      return h('div', { class: 'health-session' },
        h('b', {}, s === match ? 'Matched workout' : name, ' · ', minutes((s.end - s.start) / 60000)),
        h('small', {}, new Date(s.start).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          s.source === 'com.sec.android.app.shealth' ? ' · Samsung Health' : ' · Health Connect'),
        h('div', { class: 'health-grid' }, numbers(s)));
    }),
    entries.length && daily.length ? h('small', {}, 'Workouts are included in daily totals.') : null);
}

// The native cache is separate from backups and AI history.
export function activityFacts(days, records, today, health = snapshot.days) {
  let active = 0, covered = 0, observedMs = 0, beats = 0, duration = 0, elapsed = 0;
  const values = [];
  for (const day of days) {
    if (day.date > today) continue;
    elapsed++;
    const data = health[day.date] || {};
    const log = records[day.date];
    if (Number.isFinite(data.active)) {
      active += data.active;
      covered++;
    }
    values.push(data.active ?? null);
    const match = matchSession(log?.session, data.sessions);
    const sessions = uniqueSessions(data.sessions || [], match);
    // Merge overlapping intervals, even when two trackers start at different times.
    const intervals = sessions.map(s => [s.start, s.end]);
    const manual = Number(log?.manual?.minutes);
    if (manual > 0) duration += manual * 60000;
    else {
      if (log?.session?.end && !match) intervals.push([log.session.start, log.session.end]);
      if (!intervals.length) duration += day.minutes * 60000;
      let end = 0;
      for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
        duration += Math.max(0, b - Math.max(end, a));
        end = Math.max(end, b);
      }
    }
    // The cache has totals per session. Prefer the best covered session over double counting.
    const used = [];
    for (const s of sessions.sort((a, b) => (b.observedMs || 0) - (a.observedMs || 0))) {
      if (!(s.observedMs > 0 && s.observedMs <= s.end - s.start && s.beats > 0)) continue;
      if (used.some(other => s.start < other.end && other.start < s.end)) continue;
      used.push(s);
      observedMs += s.observedMs;
      beats += s.beats;
    }
  }
  return { active: Math.round(active), covered, elapsed, values, beats: Math.round(beats),
    minutes: Math.round(duration / 60000), observedMs, bpm: observedMs ? Math.round(beats * 60000 / observedMs) : null };
}
