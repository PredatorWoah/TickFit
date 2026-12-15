// more.js
// The More screen: your data (backup, restore, storage protection), appearance, rest timer,
// the optional AI helpers (aisettings.js) and the privacy note.

import { h, clear, toast } from './dom.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { getState, getActivePlan, setSetting, importBackup, looksLikeBackup, isStoragePersisted, dataSizeKb, snapshot, restoreSnapshot } from './store.js';
import { restorePhotos } from './photos.js';
import { runAutoBackup, AUTO_FOLDER } from './autobackup.js';
import { prepareRestAlert } from './restalert.js';
import { applyTheme, resolveStyle, naturalTheme } from './theme.js';
import { aiCard } from './aisettings.js';
import { aiEnabled } from './llm.js';
import { validatePlan } from './parser.js';
import { todayStr } from './dates.js';
import { openBackupSheet } from './backupui.js';
import { runningVersion, forceUpdate } from './update.js';
import { canPromptInstall, promptInstall, isInstalledApp } from './install.js';
import { isNative, appVersion } from './platform.js';
import { canUpdateInApp, checkForUpdate, pendingUpdate } from './updater.js';
import { burnFactor } from './burn.js';
import { describeBackupAge } from './safety.js';
import { reminderSettings, setReminder, prepareReminders, scheduleReminders } from './reminders.js';
import { healthOn, healthSettings } from './steps.js';
import { dailyCsv, setsCsv } from './csv.js';
import { shareImage } from './shareimg.js';

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** @param actions { refresh() } redraw the app after a restore */
export function renderMore(root, actions) {
  clear(root);
  const settings = getState().settings;
  const again = () => renderMore(root, actions);

  // ----- your data -----
  const fileInput = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    hidden: true,
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = ''; // lets you pick the same file again later
      if (!file) return;
      let obj;
      try {
        obj = JSON.parse(await file.text());
      } catch {
        return toast('That file is not valid JSON');
      }
      if (!looksLikeBackup(obj)) return toast('That does not look like a TickFit backup file.');
      if (!confirm('Restore this backup? It REPLACES all plans and progress currently in the app.')) return;
      const before = snapshot();
      const result = importBackup(obj, validatePlan);
      if (!result.ok) return toast(result.error);
      const photos = Array.isArray(obj.photos) && obj.photos.length ? await restorePhotos(obj.photos).catch(() => 0) : 0;
      actions.refresh();
      toast(`Restored ${result.plans} plan${result.plans === 1 ? '' : 's'}${photos ? ` and ${photos} photo${photos === 1 ? '' : 's'}` : ''}`, {
        undo: () => {
          restoreSnapshot(before);
          actions.refresh();
        },
      });
    },
  });

  const persisted = isStoragePersisted();
  const installed = isInstalledApp(); // true in the Android app and for an installed web app
  const inApp = isNative();
  const row = (label, value, tone) => h('div', { class: 'kv' }, h('span', { class: 'kv-label' }, label), h('span', { class: 'kv-value' + (tone ? ' ' + tone : '') }, value));

  // Android app: the daily automatic backup into Documents/TickFit (autobackup.js)
  function autoBackupBlock() {
    const on = settings.autoBackup !== false;
    const when = settings.lastAutoBackup ? describeBackupAge(settings.lastAutoBackup, todayStr()) : 'not yet';
    return h(
      'div',
      { class: 'auto-backup' },
      row('Automatic backup', on ? (settings.autoBackupError ? 'Problem' : `${when}, Documents/${AUTO_FOLDER}`) : 'Off', on ? (settings.autoBackupError ? 'warn-text' : 'good-text') : ''),
      on && settings.autoBackupError && h('p', { class: 'msg warn' }, settings.autoBackupError),
      h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => { setSetting('autoBackup', e.target.checked); if (e.target.checked) runAutoBackup().then(again); else again(); } }), 'Save a backup in Documents/TickFit every day (keeps the last 7)'),
      on && h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: settings.autoBackupPhotos === true, onchange: (e) => { setSetting('autoBackupPhotos', e.target.checked); setSetting('lastAutoBackup', null); runAutoBackup().then(again); } }), 'Include progress photos (bigger files)'),
      on && h('p', { class: 'hint tight' }, 'That folder stays even if you uninstall the app. To be safe from losing the phone, sync it with Google Drive, or still use "Back up now" once a week.')
    );
  }

  // A spreadsheet of your history (csv.js), for Google Sheets or Excel
  function exportBlock() {
    const plan = getActivePlan();
    if (!plan) return null;
    const send = async (kind) => {
      const text = kind === 'sets' ? setsCsv(getState(), plan) : dailyCsv(getState(), plan);
      if (text.split('\r\n').length <= 2) return toast('Nothing logged yet to export');
      // the BOM tells Excel the file is UTF-8 (names like "Café" stay right)
      const blob = new Blob(['\ufeff' + text], { type: 'text/csv' });
      try {
        await shareImage(blob, `tickfit-${kind}-${todayStr()}.csv`, 'TickFit spreadsheet');
      } catch {
        toast('Could not save the spreadsheet');
      }
    };
    return h(
      'details',
      { class: 'fold' },
      h('summary', {}, 'Export to a spreadsheet'),
      h('p', { class: 'hint' }, `Your history for "${plan.name}" as a CSV file. It opens in Google Sheets, Excel or LibreOffice. This is for looking at your numbers; to move TickFit to another phone, use a backup instead.`),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => send('daily') }, 'One row per day'),
        h('button', { class: 'btn', type: 'button', onclick: () => send('sets') }, 'Every set')
      )
    );
  }

  // ----- reminders (Android app, reminders.js) -----
  function remindersCard() {
    if (!isNative()) return null;
    const r = reminderSettings(settings);
    const change = async (kind, patch) => {
      setReminder(kind, patch);
      if (patch.on && !(await prepareReminders())) {
        setReminder(kind, { on: false });
        toast('TickFit is not allowed to send notifications. Allow it in the phone settings.');
        return again();
      }
      scheduleReminders();
      if ('on' in patch) again();
    };
    const time = (value, label, onchange) => h('input', { type: 'time', class: 'time-input', value, 'aria-label': label, onchange: (e) => e.target.value && onchange(e.target.value) });
    return h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Reminders'),
      h('p', { class: 'hint' }, 'Phone notifications, made on this phone. They skip days with nothing planned and things you already ticked.'),
      h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: r.workout.on, onchange: (e) => change('workout', { on: e.target.checked }) }), 'Workout days, at'),
      r.workout.on && h('div', { class: 'time-row' }, time(r.workout.time, 'Workout reminder time', (v) => change('workout', { time: v }))),
      h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: r.meals.on, onchange: (e) => change('meals', { on: e.target.checked }) }), 'Meals, at the times in my plan'),
      h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: r.water.on, onchange: (e) => change('water', { on: e.target.checked }) }), 'Water, until I reach the day\'s target'),
      r.water.on &&
        h(
          'div',
          { class: 'time-row' },
          h('span', {}, 'From'),
          time(r.water.from, 'Water reminders from', (v) => change('water', { from: v })),
          h('span', {}, 'to'),
          time(r.water.to, 'Water reminders until', (v) => change('water', { to: v })),
          h(
            'select',
            { class: 'time-input', 'aria-label': 'How often', onchange: (e) => change('water', { every: Number(e.target.value) }) },
            [1, 2, 3, 4].map((n) => h('option', { value: n, selected: Number(r.water.every) === n }, `every ${n} h`))
          )
        )
    );
  }

  // ----- appearance: the look (Arena, Deck or Bento) and the theme -----
  const style = resolveStyle(settings.style);
  const currentTheme = settings.theme || naturalTheme(style);
  const lookPreview = (id) => {
    if (id === 'arena') {
      return h('span', { class: 'style-prev prev-arena', 'aria-hidden': 'true' }, h('span', { class: 'sp-score' }, h('i', {}), h('i', {})), h('span', { class: 'sp-bars' }, h('i', {}), h('i', {}), h('i', {})));
    }
    if (id === 'deck') {
      return h('span', { class: 'style-prev prev-deck', 'aria-hidden': 'true' }, h('span', { class: 'sp-back' }), h('span', { class: 'sp-front' }, h('i', {}), h('i', {})));
    }
    return h('span', { class: 'style-prev prev-bento', 'aria-hidden': 'true' }, h('span', { class: 'sp-t1' }), h('span', { class: 'sp-t2' }), h('span', { class: 'sp-t3' }));
  };
  const styleButtons = [
    ['arena', 'Arena', 'Scoreboard match'],
    ['deck', 'Deck', 'Swipe one card'],
    ['bento', 'Bento', 'Soft pastel tiles'],
  ].map(([id, name, about]) =>
    h(
      'button',
      {
        type: 'button',
        class: `style-opt style-${id}`,
        'aria-pressed': String(style === id),
        onclick: () => {
          if (id === style) return;
          setSetting('style', id);
          // Each look comes with its own natural theme, unless the person follows the phone
          if (currentTheme !== 'auto') setSetting('theme', naturalTheme(id));
          applyTheme(getState().settings);
          again();
        },
      },
      lookPreview(id),
      h('b', {}, name),
      h('small', {}, about)
    )
  );
  const themeButtons = ['dark', 'light', 'auto'].map((t) =>
    h(
      'button',
      {
        type: 'button',
        'aria-pressed': String(currentTheme === t),
        onclick: () => {
          setSetting('theme', t);
          applyTheme(getState().settings);
          again();
        },
      },
      { dark: 'Dark', light: 'Light', auto: 'Match phone' }[t]
    )
  );

  // ----- get the app (only shown in a browser tab, not once it is installed) -----
  function getAppContent() {
    const install = canPromptInstall()
      ? h('button', { class: 'btn primary wide', type: 'button', onclick: async () => ((await promptInstall()) ? toast('Installing TickFit…') : again()) }, icon('upload', 20), 'Install TickFit on this device')
      : null;
    return [
      h('p', { class: 'hint' }, 'TickFit works as an app too: its own icon, full screen, and it works offline. Your data is the same as on the website.'),
      install,
      h('a', { class: 'btn wide', href: 'https://github.com/PredatorWoah/TickFit/releases/latest', target: '_blank', rel: 'noopener' }, 'Android app (APK download)'),
      h('p', { class: 'hint' }, 'iPhone: tap Share, then Add to Home Screen. Android APK: open the downloaded file and allow "install unknown apps" for your browser when asked.'),
    ].filter(Boolean);
  }

  // ----- app version (the deploy stamp on the running code) -----
  const versionRow = h('div', { class: 'kv' }, h('span', { class: 'kv-label' }, 'Running version'), h('span', { class: 'kv-value' }, runningVersion()));

  // ----- my plan: the one obvious place to switch, edit or add plans -----
  const plan = getActivePlan();
  const planCard = h(
    'section',
    { class: 'card' },
    h('h2', {}, 'My plan'),
    h('div', { class: 'plan-name' }, plan ? plan.name : 'No plan yet'),
    plan && h('p', { class: 'row-meta' }, `${getState().plans.length} plan${getState().plans.length === 1 ? '' : 's'} saved on this phone`),
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn', type: 'button', onclick: () => actions.show('plans') }, 'Switch plans'),
      plan && h('button', { class: 'btn', type: 'button', onclick: () => actions.show('edit', { planId: plan.id }) }, 'Edit this plan'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => actions.show('new') }, icon('plus', 18), 'New plan')
    ),
    plan && h('button', { class: 'btn wide lib-open', type: 'button', onclick: () => actions.show('library') }, icon('library', 18), 'Exercise and meal library'),
    // a day or week exported from Stride: pick the dates, and only those get Stride's exercises (strideui.js)
    plan && h('button', { class: 'btn wide', type: 'button', onclick: () => actions.show('stride') }, icon('upload', 18), 'Exercises from Stride')
  );

  // ----- helper: open a settings sheet that stays reactive and refreshes More on close -----
  const openSettingSheet = (title, buildNodes) => {
    openSheet({
      title,
      onClose: again,
      build(body, close) {
        const redraw = () => {
          clear(body);
          const nodes = buildNodes(redraw, close);
          body.append(...(Array.isArray(nodes) ? nodes : [nodes]).filter(Boolean));
        };
        redraw();
      },
    });
  };

  // A compact navigable row inside a grouped settings card
  const settingRow = (ico, title, badge, onclick, tone = '') =>
    h(
      'button',
      { class: 'set-row-btn', type: 'button', onclick },
      h('span', { class: 'set-row-icon', 'aria-hidden': 'true' }, icon(ico, 20)),
      h('span', { class: 'set-row-title' }, title),
      badge && h('span', { class: 'set-row-badge' + (tone ? ' ' + tone : '') }, badge),
      icon('chevron-right', 18)
    );

  const burnPct = Math.round(burnFactor(settings) * 100);
  const burnBadge = burnPct === 100 ? 'As is' : `${burnPct > 100 ? '+' : '−'}${Math.abs(burnPct - 100)}%`;
  const r = reminderSettings(settings);
  const remCount = [r.workout.on, r.meals.on, r.water.on].filter(Boolean).length;
  const aiOn = aiEnabled(settings);
  const updFound = isNative() ? pendingUpdate() : null;

  const openDataSheet = () =>
    openSettingSheet('Your data & backup', () => {
      const s = getState().settings;
      return [
        h('p', { class: 'hint tight' }, 'Everything lives on this phone only. Nothing is sent anywhere, which also means nobody else can recover it for you. A backup file is your safety net.'),
        row('Last backup', describeBackupAge(s.lastBackup, todayStr()), s.lastBackup ? '' : 'warn-text'),
        row('Saved on this phone', `${dataSizeKb()} KB`),
        row('Protected from auto clean up', inApp || persisted === true ? 'Yes' : persisted === false ? 'Not guaranteed' : 'Unknown', inApp || persisted === true ? 'good-text' : ''),
        row('Installed as an app', installed ? 'Yes' : 'No', installed ? 'good-text' : ''),
        inApp && autoBackupBlock(),
        !installed && isIos() && h('div', { class: 'msg warn' }, h('b', {}, 'Install it on your iPhone. '), 'Safari can erase a website\'s data after about a week of not opening it. Tap Share, then "Add to Home Screen", and open TickFit from there. That removes the risk.'),
        !installed && !isIos() && h('p', { class: 'hint' }, 'Tip: install TickFit from your browser menu ("Install app" or "Add to Home screen"). Installed apps are far less likely to have their data cleared.'),
        h('button', { class: 'btn primary wide', type: 'button', onclick: () => openBackupSheet(again) }, icon('upload', 20), 'Back up now'),
        h('button', { class: 'btn wide', type: 'button', onclick: () => fileInput.click() }, 'Restore from a backup file'),
        h(
          'details',
          { class: 'fold' },
          h('summary', {}, 'Moving to a new phone'),
          h(
            'ol',
            { class: 'steps' },
            h('li', {}, 'On the OLD phone: tap "Back up now" and send the file to yourself, for example through Drive, email or WhatsApp.'),
            h('li', {}, 'On the NEW phone: open the same TickFit link and install it.'),
            h('li', {}, 'Open this More screen, tap "Restore from a backup file" and pick the file.'),
            h('li', {}, 'Check your plans and history, then you are done. AI keys (if you set any) are never in the file, so add them again.')
          )
        ),
        exportBlock(),
      ];
    });

  const openRestSheet = () =>
    openSettingSheet('Rest timer', (redraw) => {
      const s = getState().settings;
      return [
        h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: s.autoRest !== false, onchange: (e) => { setSetting('autoRest', e.target.checked); redraw(); } }), 'Start it automatically after each set'),
        isNative() && h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: s.restAlert !== false, onchange: (e) => { setSetting('restAlert', e.target.checked); if (e.target.checked) prepareRestAlert(); redraw(); } }), 'Alert me when rest ends, even with the screen off'),
        h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: s.sound !== false, onchange: (e) => { setSetting('sound', e.target.checked); redraw(); } }), 'Beep and vibrate when rest ends'),
        h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: s.askBackupAfterWorkout !== false, onchange: (e) => { setSetting('askBackupAfterWorkout', e.target.checked); redraw(); } }), 'Ask me to back up after finishing a workout'),
      ];
    });

  const openBurnSheet = () =>
    openSettingSheet('Calories burnt: fine tune', (redraw) => {
      const s = getState().settings;
      const pct = Math.round(burnFactor(s) * 100);
      const ex = Math.round(300 * burnFactor(s));
      return [
        h('p', { class: 'hint tight' }, 'TickFit guesses how many calories your workouts burn. If your watch or the gym machine usually shows a different number, move all of TickFit\'s guesses up or down to match it.'),
        h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': 'Make calorie burn estimates lower or higher' },
          [
            [80, '−20%'],
            [90, '−10%'],
            [100, 'As is'],
            [110, '+10%'],
            [120, '+20%'],
          ].map(([v, label]) =>
            h('button', { type: 'button', 'aria-pressed': String(pct === v), onclick: () => { setSetting('burnCalibration', v); redraw(); } }, label)
          )
        ),
        h('p', { class: 'hint tight' }, pct === 100 ? 'Now: guesses shown as they are. Example: a 300 kcal workout shows 300 kcal.' : `Now: guesses ${pct > 100 ? 'raised' : 'lowered'} by ${Math.abs(pct - 100)}%. Example: a 300 kcal workout shows ${ex} kcal.`),
        h('p', { class: 'hint tight' }, 'Only affects estimates. Calories you type in yourself never change. To fix one day, use the Progress tab.'),
      ];
    });

  const openFoodLookupSheet = () =>
    openSettingSheet('Food lookup (optional)', (redraw) => {
      const s = getState().settings;
      return [
        h('p', { class: 'hint tight' }, 'In the meal editor, "Estimate from foods" works offline for common foods. Turn this on to also look up unfamiliar foods online, mostly packaged products, using the free Open Food Facts database.'),
        h('label', { class: 'check-line' }, h('input', { type: 'checkbox', checked: !!s.foodLookup, onchange: (e) => { setSetting('foodLookup', e.target.checked); redraw(); } }), 'Look up foods online when I tap Estimate'),
        h('p', { class: 'hint' }, 'What is sent: only the food name, such as "paneer tikka", to openfoodfacts.org. No amounts, plans, progress or personal details. Their servers can see your IP address, like any website. Off by default.'),
      ];
    });

  const openAiSheet = () =>
    openSettingSheet('AI helpers', (redraw) => {
      const card = aiCard(() => { redraw(); again(); });
      card.classList.add('in-sheet');
      return card;
    });

  const openRemindersSheet = () =>
    openSettingSheet('Reminders', () => {
      const card = remindersCard();
      if (card) card.classList.add('in-sheet');
      return card;
    });

  const openStepsSheet = () => openSettingSheet('Health & watch sync', healthSettings);

  const openVersionSheet = () =>
    openSettingSheet('App version', () => {
      if (isNative()) {
        const card = appUpdateCard(getState().settings);
        card.classList.add('in-sheet');
        return card;
      }
      return [
        h('p', { class: 'hint tight' }, 'TickFit updates itself when you are online. If a new feature does not show up after reloading, tap this. It reloads the newest files. Your plans and progress are not touched.'),
        versionRow,
        h('button', { class: 'btn wide', type: 'button', onclick: () => forceUpdate() }, 'Update TickFit now'),
      ];
    });

  const openPrivacySheet = () =>
    openSettingSheet('Privacy', () => [
      h('p', { class: 'hint tight' }, 'TickFit has no accounts, no servers and no tracking. Everything you enter stays in this browser on this device. Nothing is sent anywhere, except by the optional food lookup and AI helpers, and only when you use them.'),
    ]);

  const groupCard = (heading, rows) => {
    const valid = rows.filter(Boolean);
    if (!valid.length) return null;
    return h('section', { class: 'card set-group' }, h('h2', {}, heading), h('div', { class: 'set-list' }, ...valid));
  };

  root.append(
    ...[
      h('h1', { class: 'page-title' }, 'More'),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Look'),
        h('div', { class: 'style-pick', role: 'group', 'aria-label': 'Look' }, styleButtons),
        h('h2', { class: 'sub-h' }, 'Theme'),
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Theme' }, themeButtons)
      ),
      groupCard('Appearance & progress', [
        settingRow('more', 'Glass intensity', ({ soft: 'Soft', off: 'Off' })[settings.glass] || 'High', () =>
          openSettingSheet('Glass intensity', redraw => h('div', { class: 'seg' },
            ['high', 'soft', 'off'].map(mode => h('button', {
              'aria-pressed': String((settings.glass || 'high') === mode),
              onclick: () => { setSetting('glass', mode); applyTheme(settings); redraw(); }
            }, mode[0].toUpperCase() + mode.slice(1)))))),
        h('label', { class: 'health-option' }, 'Reduce transparency', h('input', { type: 'checkbox', checked: settings.glass === 'off',
          onchange: e => { setSetting('glass', e.target.checked ? 'off' : 'high'); applyTheme(settings); again(); } })),
        h('label', { class: 'health-option' }, 'Progress facts', h('input', { type: 'checkbox', checked: settings.progressFacts !== false,
          onchange: e => setSetting('progressFacts', e.target.checked) })),
        settingRow('flame', 'Daily active goal', (settings.activeGoal || 600) + ' kcal', () =>
          openSettingSheet('Daily active calories', (_, close) => {
            const input = h('input', { class: 'text-input', type: 'number', min: 1, max: 20000, required: true, value: settings.activeGoal || 600 });
            return h('form', { onsubmit: e => { e.preventDefault(); setSetting('activeGoal', Number(input.value)); close(); } },
              h('label', {}, 'Active energy goal in kcal', input), h('button', { class: 'btn primary wide', type: 'submit' }, 'Save'));
          })),
      ]),
      planCard,
      fileInput,
      groupCard('Data & backup', [
        settingRow('upload', 'Your data & backup', describeBackupAge(settings.lastBackup, todayStr()), openDataSheet, settings.lastBackup ? '' : 'warn-text'),
      ]),
      groupCard('Training & food', [
        settingRow('timer', 'Rest timer & workout', settings.autoRest !== false ? 'Auto' : 'Manual', openRestSheet),
        settingRow('flame', 'Calories burnt', burnBadge, openBurnSheet),
        settingRow('meal', 'Food lookup', settings.foodLookup ? 'On' : 'Off', openFoodLookupSheet),
      ]),
      groupCard('Smart & device', [
        settingRow('sparkle', 'AI helpers', aiOn ? 'On' : 'Off', openAiSheet, aiOn ? 'good-text' : ''),
        isNative() && settingRow('bell', 'Reminders', remCount ? `${remCount} on` : 'Off', openRemindersSheet, remCount ? 'good-text' : ''),
        isNative() && settingRow('steps', 'Health & watch sync', healthOn() ? 'On' : 'Off', openStepsSheet, healthOn() ? 'good-text' : ''),
      ]),
      groupCard('App & privacy', [
        !installed && settingRow('upload', 'Get the app', 'Install', () => openSettingSheet('Get the app', getAppContent)),
        settingRow('refresh', 'App version', updFound ? `Update ${updFound.version}` : isNative() ? appVersion() : runningVersion(), openVersionSheet, updFound ? 'good-text' : ''),
        settingRow('shield', 'Privacy', 'On-device', openPrivacySheet),
      ]),
    ].filter(Boolean)
  );
}

/** Android app: the version, a button that looks for a new one and updates right here, and the daily check. */
function appUpdateCard(settings) {
  const status = h('p', { class: 'hint', role: 'status' });
  const openSheet = (rel) => import('./updateui.js').then((m) => m.openUpdateSheet(rel));
  const found = pendingUpdate();
  const btn = h('button', { class: 'btn wide' + (found ? ' primary' : ''), type: 'button' }, found ? `Update to ${found.version}` : 'Check for updates');
  btn.onclick = async () => {
    if (pendingUpdate()) return openSheet(pendingUpdate());
    btn.disabled = true;
    status.textContent = 'Looking for a new version...';
    try {
      const rel = await checkForUpdate();
      if (rel) {
        status.textContent = `TickFit ${rel.version} is out.`;
        btn.textContent = `Update to ${rel.version}`;
        btn.classList.add('primary');
        openSheet(rel);
      } else status.textContent = `You have the newest version (${appVersion()}).`;
    } catch (e) {
      status.textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  };
  if (!canUpdateInApp())
    return h(
      'section',
      { class: 'card' },
      h('h2', {}, 'App version'),
      h('div', { class: 'kv' }, h('span', { class: 'kv-label' }, 'TickFit for Android'), h('span', { class: 'kv-value' }, appVersion())),
      h('a', { class: 'btn wide', href: 'https://github.com/PredatorWoah/TickFit/releases/latest', target: '_blank', rel: 'noopener' }, 'See the latest version')
    );
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'App version'),
    h('div', { class: 'kv' }, h('span', { class: 'kv-label' }, 'TickFit for Android'), h('span', { class: 'kv-value' }, appVersion())),
    h('p', { class: 'hint' }, 'New versions install right here, over this app, so your data stays. The app works with no internet; it only goes online to look for an update.'),
    btn,
    status,
    h(
      'label',
      { class: 'check-line' },
      h('input', { type: 'checkbox', checked: settings.updateCheck !== false, onchange: (e) => setSetting('updateCheck', e.target.checked) }),
      'Look for a new version by itself (once a day). It asks GitHub for the latest release; nothing about you is sent.'
    )
  );
}
