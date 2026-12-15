// app.js
// Starts the app, owns the "which screen / which date" state, and draws the bottom tab bar.
//
// Screens:  welcome (first time only) | today | workout | meals | progress | more
// Under More: plans (your plans) | new (how to make one) | import | build | edit

import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { load, getState, getActivePlan, isPersistent, protectStorage, snoozeBackupNudge, setSetting } from './store.js';
import { todayStr } from './dates.js';
import { renderHome } from './home.js';
import { renderWorkout, teardownWorkout } from './workout.js';
import { renderMeals } from './meals.js';
import { skipRow, renderSkipped } from './skipday.js';
import { renderStride } from './strideui.js';
import { isSkipped } from './stats.js';
import { renderWelcome, renderPlans, renderNewPlan, renderImport } from './plans.js';
import { renderProgress } from './progress.js';
import { renderMore } from './more.js';
import { applyTheme } from './theme.js';
import { nudgeDue, backupStale, loggedDayCount, snoozeDate } from './safety.js';
import { openBackupSheet } from './backupui.js';
import { showUpdateBanner } from './update.js';
import './install.js'; // starts listening for the browser's install offer
import { isNative, onBackButton, exitApp } from './platform.js';
import { startWidgets } from './widgets.js';
import { runAutoBackup, backupCovered } from './autobackup.js';
import { startRestAlerts } from './restalert.js';
import { handleIncomingPlan } from './shareui.js';
import { startReminders } from './reminders.js';
import { startSteps } from './steps.js';
import { aiEnabled } from './llm.js';
import { backTarget } from './backnav.js';
import { autoCheck, pendingUpdate, initUpdater } from './updater.js';

const root = document.getElementById('app');
const nav = document.getElementById('nav');

const view = { screen: 'today', date: todayStr(), planId: null };

// The plan builder and the plan editor are big and only used now and then, so they are loaded the first time
// they are opened instead of at startup (the rest of the app starts about a quarter smaller).
const lazyScreens = {
  build: () => import('./build.js').then((m) => m.renderBuild),
  edit: () => import('./editor.js').then((m) => m.renderEditor),
  library: () => import('./libraryui.js').then((m) => m.renderLibrary),
};
let drawId = 0; // each draw() gets a number, so a slow screen that finishes loading late cannot overwrite a newer one

/** Load a lazy screen, then show it unless the person has already moved on. */
function showLazy(id, key, render) {
  clear(root);
  lazyScreens[key]()
    .then((fn) => {
      if (id !== drawId) return;
      render(fn);
      warnIfStorageBlocked();
    })
    .catch(() => {
      if (id !== drawId) return;
      clear(root);
      root.append(h('p', { class: 'msg warn' }, 'Could not open this screen. Check your connection and try again.'));
    });
}

function warnIfStorageBlocked() {
  if (!isPersistent()) root.prepend(h('p', { class: 'msg warn' }, 'Your browser is blocking storage, so progress will be lost when you close this tab.'));
}

const TABS = [
  { id: 'today', label: 'Today', icon: 'today' },
  { id: 'workout', label: 'Workout', icon: 'dumbbell' },
  { id: 'meals', label: 'Meals', icon: 'meal' },
  { id: 'progress', label: 'Progress', icon: 'progress' },
  { id: 'more', label: 'More', icon: 'more' },
];
const MORE_TAB_SCREENS = ['more', 'plans', 'new', 'import', 'build', 'edit', 'library'];
const NEEDS_PLAN = ['today', 'workout', 'meals', 'progress', 'library'];

/** Switch screen. opts: { date } for Today, Workout, Meals and Stride; { planId } for the editor. */
function show(screen, opts = {}) {
  view.screen = screen;
  view.date = screen === 'today' ? opts.date || todayStr() : (screen === 'workout' || screen === 'meals') && opts.date ? opts.date : view.date;
  if (screen === 'stride') view.strideDate = opts.date || null; // from the Workout screen: the day to fill
  if (opts.planId) view.planId = opts.planId;
  draw();
  window.scrollTo(0, 0);
}

function gotoDate(date) {
  view.dir = date > view.date ? 'next' : 'prev';
  view.date = date;
  draw();
}

let navPill = null;
let navResizeBound = false;

/** Position the sliding active indicator on the active tab (horizontal on phone, vertical on desktop rail). */
function syncNavPill() {
  if (!navPill || nav.hidden) return;
  const active = nav.querySelector('.tab.active');
  if (!active) return;
  const nr = nav.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  if (!ar.width || !ar.height) return;
  const rail = window.matchMedia('(min-width: 900px)').matches;
  if (rail) {
    navPill.style.width = `${ar.width}px`;
    navPill.style.height = `${ar.height}px`;
    navPill.style.transform = `translate3d(0, ${ar.top - nr.top}px, 0)`;
  } else {
    navPill.style.width = `${ar.width}px`;
    navPill.style.height = '';
    navPill.style.transform = `translate3d(${ar.left - nr.left}px, 0, 0)`;
  }
  navPill.style.opacity = '1';
}

/** The tab bar is built once and then only updated, so the active tab can animate from one tab to the next. */
function drawNav() {
  nav.hidden = view.screen === 'welcome';
  if (nav.querySelectorAll('.tab').length !== TABS.length) {
    clear(nav);
    navPill = h('span', { class: 'nav-pill', 'aria-hidden': 'true' });
    nav.append(navPill);
    for (const t of TABS) {
      nav.append(
        h(
          'button',
          { class: 'tab', type: 'button', onclick: () => show(t.id) },
          icon(t.icon, 24),
          t.id === 'more' && h('span', { class: 'tab-dot', role: 'img', 'aria-label': 'Backup is overdue', hidden: true }),
          h('span', {}, t.label)
        )
      );
    }
    if (!navResizeBound) {
      navResizeBound = true;
      window.addEventListener('resize', () => requestAnimationFrame(syncNavPill), { passive: true });
    }
  }
  const activeTab = view.screen === 'stride' ? (view.strideDate ? 'workout' : 'more') : MORE_TAB_SCREENS.includes(view.screen) ? 'more' : view.screen;
  const { progress, settings } = getState();
  const stale = !backupCovered(settings, todayStr()) && backupStale({ loggedDays: loggedDayCount(progress), lastBackup: settings.lastBackup }, todayStr());
  const tabs = nav.querySelectorAll('.tab');
  TABS.forEach((t, i) => {
    const btn = tabs[i];
    const active = activeTab === t.id;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
    const dot = btn.querySelector('.tab-dot');
    if (dot) dot.hidden = !stale;
  });
  requestAnimationFrame(syncNavPill);
}

let lastScreenKey = null;

/**
 * Fade the new screen in: sliding sideways when you step to the next or previous day, rising when you change
 * screen. Set before the screen is built, so its new elements simply start animating; no forced layout.
 */
function setEnter(animate, dir) {
  root.classList.toggle('enter', animate);
  root.dataset.dir = dir || 'up';
}

function draw() {
  const id = ++drawId;
  teardownWorkout(); // stop the workout clock and floating bar unless the Workout screen redraws them
  const plan = getActivePlan();
  // Screens that need a plan: with none, send people to the welcome screen (first time) or Plans.
  if (!plan && NEEDS_PLAN.includes(view.screen)) view.screen = getState().settings.welcomed ? 'plans' : 'welcome';
  drawNav();

  // Animate only when the screen or day really changed, not when the same screen is just redrawn after a change
  const screenKey = `${view.screen}|${view.date}|${view.planId || ''}`;
  setEnter(screenKey !== lastScreenKey, view.dir);
  lastScreenKey = screenKey;
  view.dir = null;

  const actions = { show, refresh: draw, hasBuilder: true };
  const s = view.screen;
  if (s === 'welcome') renderWelcome(root, actions);
  else if (s === 'plans') renderPlans(root, actions);
  else if (s === 'new') renderNewPlan(root, actions);
  else if (s === 'import') renderImport(root, actions);
  else if (s === 'build') showLazy(id, 'build', (render) => render(root, actions));
  else if (s === 'library') showLazy(id, 'library', (render) => render(root, plan, actions));
  else if (s === 'more') renderMore(root, actions);
  else if (s === 'progress') renderProgress(root, plan, (date) => show('today', { date }));
  else if (isDayScreen(s) && isSkipped(getState().progress[plan.id], view.date)) renderSkipped(root, plan, view.date, gotoDate, draw);
  else if (s === 'stride') {
    const payload = view.stridePayload || null;
    view.stridePayload = null;
    renderStride(root, actions, view.strideDate, payload);
  }
  else if (s === 'workout') {
    renderWorkout(root, plan, view.date, gotoDate, (date) => show('stride', { date }));
    root.prepend(skipRow(plan, view.date, draw));
  } else if (s === 'meals') {
    renderMeals(root, plan, view.date, gotoDate);
    root.prepend(skipRow(plan, view.date, draw));
  }
  else if (s === 'edit') {
    const target = getState().plans.find((p) => p.id === view.planId);
    if (target) showLazy(id, 'edit', (render) => render(root, target, { close: () => show('plans') }));
    else return show('plans');
  } else {
    renderHome(root, plan, view.date, gotoDate, actions);
    const skip = skipRow(plan, view.date, draw);
    const heading = root.querySelector('.home-head .head-row');
    if (heading) heading.insertBefore(skip, heading.lastElementChild);
    else root.prepend(skip);
    showBackupNudge();
    showUpdateNudge();
  }

  syncAiButton(s, plan);
  if (s !== 'build' && s !== 'edit' && s !== 'library') warnIfStorageBlocked(); // the lazy screens do this themselves once they are drawn
}

const isDayScreen = (s) => s === 'workout' || s === 'meals' || s === 'today';

/** The round "Ask AI" button above the tab bar, on the day screens, only when AI helpers are on. */
function syncAiButton(screen, plan) {
  let btn = document.getElementById('ai-fab');
  const want = plan && aiEnabled() && ['today', 'workout', 'meals', 'progress'].includes(screen);
  document.body.classList.toggle('has-fab', !!want);
  if (!want) return btn && btn.remove();
  if (!btn) {
    btn = h('button', { id: 'ai-fab', class: 'ai-fab', type: 'button', 'aria-label': 'Ask AI' }, icon('sparkle', 24));
    document.body.append(btn);
    tuckOnScroll();
  }
  btn.classList.remove('tucked');
  btn.onclick = async () => {
    const { openAssistant } = await import('./assistantui.js');
    openAssistant({ plan: getActivePlan(), date: view.date || todayStr(), onChange: draw });
  };
}

/** The Ask AI button slides away while you scroll down (so it never sits on what you read) and back on the way up. */
let tuckWatch = false;
function tuckOnScroll() {
  if (tuckWatch) return;
  tuckWatch = true;
  let anchor = scrollY;
  addEventListener(
    'scroll',
    () => {
      const btn = document.getElementById('ai-fab');
      const y = scrollY;
      if (!btn || Math.abs(y - anchor) < 24) return;
      btn.classList.toggle('tucked', y > anchor && y > 60);
      anchor = y;
    },
    { passive: true }
  );
}

/** Android app: a note on Today when the daily check found a new version. Later hides it until the app restarts. */
let updateLater = false;
function showUpdateNudge() {
  const rel = pendingUpdate();
  if (!rel || updateLater) return;
  root.prepend(
    h(
      'div',
      { class: 'nudge upd-nudge', role: 'region', 'aria-label': 'New version' },
      h('p', {}, h('b', {}, `TickFit ${rel.version} is ready. `), 'Update right here: your data stays.'),
      h(
        'div',
        { class: 'nudge-actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => import('./updateui.js').then((m) => m.openUpdateSheet(rel)) }, 'Update'),
        h('button', { class: 'btn', type: 'button', onclick: () => ((updateLater = true), draw()) }, 'Later')
      )
    )
  );
}

/** A gentle, dismissible reminder to back up, shown on Today only when there is real progress to lose. */
function showBackupNudge() {
  const { progress, settings } = getState();
  const today = todayStr();
  if (backupCovered(settings, today)) return; // the app saved one today and a copy went elsewhere this week
  if (!nudgeDue({ loggedDays: loggedDayCount(progress), lastBackup: settings.lastBackup, snoozeUntil: settings.backupSnoozeUntil }, today)) return;

  const doBackup = () => openBackupSheet(draw);
  root.prepend(
    h(
      'div',
      { class: 'nudge', role: 'region', 'aria-label': 'Backup reminder' },
      h('p', {}, settings.lastBackup ? 'Time for today\'s backup. It takes one tap, and your progress only lives on this phone.' : 'You have not backed up yet. Your progress only lives on this phone, so a backup file keeps it safe if you lose it or switch phones.'),
      h(
        'div',
        { class: 'nudge-actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: doBackup }, 'Back up now'),
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onclick: () => {
              snoozeBackupNudge(snoozeDate(today));
              draw();
            },
          },
          'Later today'
        )
      )
    )
  );
}

/** Offline support. The service worker caches the app after the first visit and keeps it up to date. */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || isNative()) return; // the Android app already has every file inside it
  // When a newer version takes over from one that was already running, offer a reload (never reloads on its own).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => hadController && showUpdateBanner());

  const register = () =>
    navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' }) // always check the server for a new sw.js
      .then((reg) => {
        // An installed app is often just resumed, not reloaded, so also look for updates when it comes back.
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {}));
      })
      .catch((e) => console.warn('Service worker failed:', e));
  // By the time we get here the page may already be loaded, so don't wait for an event that has passed.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
}

/** Android Back button / swipe-back: close a sheet, else go up one screen, and only leave the app from Today. */
function handleBack(canGoBack) {
  if (canGoBack || (history.state && history.state.tickfitSheet)) return history.back(); // an open sheet closes itself
  const target = backTarget(view.screen, view.date, todayStr());
  if (!target) return exitApp();
  show(target.screen, target.date ? { date: target.date } : {});
}

function start() {
  load();
  applyTheme(getState().settings);
  protectStorage().then(() => view.screen === 'more' && draw()); // ask the browser to keep our data; shown on the More screen
  // Android app: today's automatic backup, a little after start so it never slows opening (and again on return)
  const autoBackup = () => runAutoBackup().then((made) => made && view.screen === 'more' && draw());
  setTimeout(autoBackup, 2500);
  startRestAlerts(); // Android app: rest timer alerts with the screen off
  setTimeout(startReminders, 1500); // Android app: workout, water and meal reminders (rescheduled when you leave)
  setTimeout(() => startSteps(() => (view.screen === 'today' || view.screen === 'progress' || view.screen === 'more' || (view.screen === 'workout' && root.querySelector('.done-card'))) && !document.activeElement?.matches('input,textarea,select') && draw()), 1200); // Android app: steps from Health Connect
  // Android app: a new version, at most one look a day (More > App version), shown as a note on Today
  if (isNative()) {
    initUpdater(); // a found update survives a restart; an installed one is tidied away
    setTimeout(() => autoCheck().then((rel) => rel && view.screen === 'today' && draw()), 6000);
  }
  // opened from a friend's shared plan link (#plan=...): offer to add it
  const incoming = () => handleIncomingPlan(() => show('today'));
  setTimeout(incoming, 300);
  window.addEventListener('hashchange', incoming);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && autoBackup());
  // People who already have plans never need the welcome screen.
  if (getState().plans.length && !getState().settings.welcomed) setSetting('welcomed', true);
  view.screen = getActivePlan() ? 'today' : getState().settings.welcomed ? 'plans' : 'welcome';
  draw();
  registerServiceWorker();
  onBackButton(handleBack);
  // Android home screen widgets: keep them up to date, and open the right screen when one is tapped.
  startWidgets({
    onOpen: (screen) => {
      if (!getActivePlan()) return;
      view.date = todayStr();
      show(screen, { date: view.date });
    },
    onChanged: draw,
  });
  // Direct handoff from Stride Android app (MainActivity passes stride_json via receiveStrideExport / __pendingStride)
  window.receiveStrideExport = (text) => {
    if (!text) return;
    view.stridePayload = text;
    show('stride');
  };
  if (window.__pendingStride) {
    const pending = window.__pendingStride;
    window.__pendingStride = null;
    window.receiveStrideExport(pending);
  }
}

start();
