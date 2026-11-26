'use strict';
/*
 * Macro Tracker: a calorie, macro and water diary.
 * Everything is stored in this browser's localStorage under KEY; nothing is sent to a server
 * except food searches (USDA FoodData Central, Open Food Facts).
 */

// ---------- Helpers ----------
const $ = sel => document.querySelector(sel);
const r = Math.round;
const num = n => r(n).toLocaleString();
const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
const signed = n => (n > 0 ? '+' : '') + n.toFixed(1);

// Dates are local "YYYY-MM-DD" keys. Noon avoids daylight-saving edge cases.
// Built by hand: toLocaleDateString output varies between browsers and is much slower.
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const toDate = k => new Date(k + 'T12:00');
const addDays = (k, n) => { const d = toDate(k); d.setDate(d.getDate() + n); return iso(d); };
const weekday = k => toDate(k).getDay(); // 0 = Sunday
const fmtDate = (k, opts = { month: 'short', day: 'numeric' }) => toDate(k).toLocaleDateString(undefined, opts);

// ---------- State ----------
const KEY = 'macro-tracker'; // also read by the theme snippet in index.html
const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'];
const NUT = ['kcal', 'p', 'c', 'f'];
const LB = 2.20462;  // lbs per kg
const IN = 2.54;     // cm per inch
const OZ = 29.5735;  // ml per fl oz
const RECIPE_UNIT = 'serving (recipe)';

// Fills in anything missing so older saves and hand-edited backups can't crash the app.
function migrate(s) {
  s.goals = { kcal: 2000, p: 150, c: 200, f: 65, ...s.goals };
  s.foods = Array.isArray(s.foods) ? s.foods : [];
  s.meals = Array.isArray(s.meals) ? s.meals : []; // saved meals: { name, items: [entry without meal/at] }
  s.days = s.days && typeof s.days === 'object' ? s.days : {};
  for (const [k, d] of Object.entries(s.days)) {
    if (!Array.isArray(d.entries)) d.entries = [];
    if (!d.entries.length && !d.water && !d.weight) delete s.days[k]; // days that were only viewed
  }
  // Weights are stored in kg. Data saved before the units setting existed stored what was typed (lbs).
  if (!s.profile) {
    for (const d of Object.values(s.days)) if (d.weight) d.weight /= LB;
    s.profile = { units: 'imperial' };
  }
  return s;
}

function load() {
  let raw;
  try { raw = localStorage.getItem(KEY); }
  catch { return migrate({}); } // storage blocked entirely: run in memory, and save() will say so
  try {
    return migrate(JSON.parse(raw) || {});
  } catch {
    try { localStorage.setItem(KEY + '-unreadable', raw); } catch {} // keep the damaged copy rather than overwriting it
    return migrate({});
  }
}

let S = load();
let dirty = true;     // data changed since achievements were last checked
let unsaved = false; // the last save failed, so some changes exist only in memory

// Returns whether the data was stored. On failure a warning bar stays up (on every screen) until a
// save succeeds, offering Try again and Export, so changes never look saved when they aren't.
function save() {
  dirty = true;
  try {
    localStorage.setItem(KEY, JSON.stringify(S));
    unsaved = false;
  } catch {
    unsaved = true;
  }
  $('#saveProblem').hidden = !unsaved;
  document.body.style.paddingTop = unsaved ? $('#saveProblem').offsetHeight + 'px' : ''; // don't cover the header
  return !unsaved;
}

$('#retrySave').onclick = () => toast(save() ? '<b>Saved</b>' : '<b>Still couldn’t save</b><small>Export a backup so nothing is lost.</small>');
// Try again whenever the app goes to the background, and warn before closing with changes not stored.
document.addEventListener('visibilitychange', () => { if (document.hidden && unsaved) save(); });
addEventListener('beforeunload', e => { if (unsaved) e.preventDefault(); });
navigator.storage?.persist?.(); // ask the browser not to evict our data

let date = today(); // the diary day being viewed
const day = (k = date) => S.days[k] ??= { entries: [] }; // creates the day; only call when writing to it
const viewDay = () => S.days[date] ?? { entries: [] };   // read-only, so browsing days doesn't save empty ones

// How a dialog was closed ('ok' or 'cancel'). Cleared after reading: Esc or the phone's Back
// gesture closes a dialog without setting it, which would otherwise repeat the last 'ok'.
function closedWith(dlg) {
  const v = dlg.returnValue;
  dlg.returnValue = '';
  return v;
}
const logged = k => S.days[k]?.entries.length > 0;
const totals = entries => entries.reduce((t, e) => (NUT.forEach(k => t[k] += e[k] * e.qty), t), { kcal: 0, p: 0, c: 0, f: 0 });

// ---------- Units ----------
const imperial = () => S.profile.units === 'imperial';
const wUnit = () => imperial() ? 'lbs' : 'kg';
// Stored values are kg, cm and ml; these convert to and from what's shown (lbs/in/oz or kg/cm/ml).
// `imp` defaults to the saved setting; Profile passes its own toggle while you're editing.
const toKg = (v, imp = imperial()) => imp ? v / LB : v;
const fromKg = (kg, imp = imperial()) => +(imp ? kg * LB : kg).toFixed(1);
const toCm = (v, imp = imperial()) => imp ? v * IN : v;
const fromCm = (cm, imp = imperial()) => +(imp ? cm / IN : cm).toFixed(1);
const toMl = v => imperial() ? v * OZ : v;
const fromMl = ml => r(imperial() ? ml / OZ : ml);
const showW = kg => fromKg(kg);
const latestKg = () => Object.keys(S.days).sort().reverse().map(k => S.days[k].weight).find(Boolean);

const waterUnit = () => imperial() ? 'oz' : 'ml';
const cupMl = () => imperial() ? 8 * OZ : 250;
const showWater = ml => fromMl(ml).toLocaleString();
const waterGoal = () => S.goals.waterMl ?? 128 * OZ;

// ---------- Diary screen ----------
function render() {
  checkAchievements();
  const d = viewDay();
  renderHeader();
  renderStatus();
  renderLabel(d);
  renderMeals(d);
}

function dayLabel(k) {
  const diff = r((Date.parse(k) - Date.parse(today())) / 864e5);
  return { 0: 'Today', '-1': 'Yesterday', 1: 'Tomorrow' }[diff]
    ?? fmtDate(k, { weekday: 'short', month: 'short', day: 'numeric' });
}

function renderHeader() {
  $('#date').value = date;
  $('#dateLabel').textContent = dayLabel(date);
  document.querySelectorAll('.wUnit').forEach(el => el.textContent = wUnit());

  const sunday = addDays(date, -weekday(date)), now = today();
  $('#week').innerHTML = [0, 1, 2, 3, 4, 5, 6].map(i => {
    const k = addDays(sunday, i), cls = [k === date && 'on', k === now && 'today'].filter(Boolean).join(' ');
    const label = fmtDate(k, { weekday: 'long', month: 'long', day: 'numeric' }) + (logged(k) ? ', food logged' : '');
    return `<button data-day="${k}" class="${cls}" aria-pressed="${k === date}" aria-label="${label}">
      <small>${fmtDate(k, { weekday: 'short' })}</small><b>${toDate(k).getDate()}</b>${logged(k) ? '<i></i>' : ''}</button>`;
  }).join('');
}

function renderStatus() {
  const st = streak();
  $('#streak').innerHTML = !st.n ? 'Log a meal to start a streak.'
    : `<b>${st.n}-day streak</b>${st.today ? '' : '<span>Log something today to keep it going.</span>'}`;

  // Nudge to set up a profile, or to recalculate goals after a ~5 lb change.
  const now = latestKg(), was = S.profile.calcKg;
  $('#notice').innerHTML = !S.profile.age
    ? 'Create your profile to get calorie and macro goals made for you. <button class="link" data-go="profileBtn">Create profile</button>'
    : now && was && Math.abs(now - was) >= 5 / LB
      ? `Your weight has changed ${showW(Math.abs(now - was))} ${wUnit()} since your goals were calculated. <button class="link" data-go="goalsBtn">Recalculate</button>`
      : '';
}

// Today's summary, styled as a Nutrition Facts label.
function renderLabel(d) {
  const t = totals(d.entries), g = S.goals, rem = r(g.kcal - t.kcal), over = rem < 0;
  const pct = k => g[k] ? r(t[k] / g[k] * 100) : 0;
  const rows = [['f', 'Total Fat'], ['c', 'Total Carbohydrate'], ['p', 'Protein']];
  $('#summary').innerHTML = `<div class="facts">
    <h1>Nutrition Facts</h1>
    <p class="sub">${fmtDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
    <div class="cal${over ? ' bad' : ''}"><span>Calories ${over ? 'over' : 'left'}</span><b>${num(Math.abs(rem))}</b></div>
    <p class="math">Goal ${num(g.kcal)} − food ${num(t.kcal)}</p>
    <div class="dv">% of goal</div>
    ${rows.map(([k, name]) => `<div class="nut"><span><b>${name}</b> ${r(t[k])}g</span><b class="${t[k] > g[k] ? 'bad' : ''}">${pct(k)}%</b></div>`).join('')}
  </div>`;
}

// A food row. Swiping left reveals Remove using native scrolling with snap points (see .swipe in styles.css).
// Diary rows pass `edit` (the entry's index): tapping them opens the edit sheet.
const entryRow = (e, attr, edit) => `<div class="swipe"><div class="row"${edit == null ? '' : ` data-entry="${edit}" role="button" tabindex="0" aria-label="Edit ${esc(e.name)}"`}>
  <div>${esc(e.name)}<small>${+(+e.qty).toFixed(2)} × ${esc(e.unit)}<span class="mac">P ${r(e.p * e.qty)} C ${r(e.c * e.qty)} F ${r(e.f * e.qty)}</span></small></div>
  <span>${r(e.kcal * e.qty)}</span>
</div><button type="button" class="swipe-del" ${attr} aria-label="Remove ${esc(e.name)}">Remove</button></div>`;

const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const expandMeal = m => { if (S.collapsed) delete S.collapsed[m]; };

function renderMeals(d) {
  // A one-time pointer to the swipe gesture, until the first food is removed.
  const hint = d.entries.length && !S.swiped ? '<p class="swipe-hint"><small>Tap a food to change it, or swipe it left to remove it.</small></p>' : '';
  $('#meals').innerHTML = hint + MEALS.map(m => {
    const items = d.entries.map((e, i) => [e, i]).filter(([e]) => e.meal === m);
    const open = !S.collapsed?.[m], kcal = r(totals(items.map(([e]) => e)).kcal);
    const title = !items.length ? m : `<button type="button" class="meal-toggle" data-toggle="${m}" aria-expanded="${open}">${m}${open ? '' : `<small>${items.length} ${items.length === 1 ? 'food' : 'foods'}</small>`}${CHEVRON}</button>`;
    return `<section class="meal">
      <h2>${title}<span>${kcal}</span></h2>
      ${open ? items.map(([e, i]) => entryRow(e, `data-del="${i}"`, i)).join('') : ''}
      <div class="meal-actions"><button class="link" data-add="${m}">+ Add food</button>${items.length ? `<button class="link" data-savemeal="${m}">Save meal</button>` : ''}<button class="link" data-copy="${m}">Copy yesterday</button></div>
    </section>`;
  }).join('') + waterSection(d);
}

$('#week').onclick = e => {
  const b = e.target.closest('[data-day]');
  if (b) { date = b.dataset.day; render(); }
};
$('#prev').onclick = () => { date = addDays(date, -1); render(); };
$('#next').onclick = () => { date = addDays(date, 1); render(); };
$('#date').onclick = e => { try { e.target.showPicker(); } catch {} }; // the input sits invisibly over the date label
$('#date').onchange = e => { if (e.target.value) { date = e.target.value; render(); } };

$('#meals').onclick = e => {
  const water = e.target.closest('[data-cup],[data-water]');
  if (water) return onWater(water);
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) {
    const m = toggle.dataset.toggle;
    (S.collapsed ??= {})[m] = !S.collapsed[m];
    save(); render();
    return $(`[data-toggle="${m}"]`).focus(); // keep keyboard and screen reader users on the same button
  }
  const { del, add, copy, savemeal } = e.target.dataset;
  if (del != null) { day().entries.splice(+del, 1); S.swiped = true; save(); render(); }
  if (savemeal) saveMeal(savemeal);
  if (add) openAdd(add);
  if (copy) {
    const prev = S.days[addDays(date, -1)]?.entries.filter(x => x.meal === copy) || [];
    if (!prev.length) return alert(`Nothing logged for ${copy} the day before.`);
    day().entries.push(...prev.map(x => ({ ...x, at: Date.now() })));
    expandMeal(copy);
    save(); render();
  }
};

// ---------- Light / dark mode: sun/moon button in the header ----------
// Until the button is first tapped, S.profile.theme is empty and the app follows the phone's setting.
const phoneDark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (S.profile.theme || (phoneDark.matches ? 'dark' : 'light')) === 'dark';

function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const dark = isDark(), btn = $('#themeBtn');
  btn.classList.toggle('dark', dark);
  btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  // The phone's status/browser bar matches the app, including when the button overrides the phone's setting.
  document.querySelectorAll('meta[name=theme-color]').forEach(m => m.content = dark ? '#000000' : '#ffffff');
}

$('#themeBtn').onclick = () => {
  S.profile.theme = isDark() ? 'light' : 'dark';
  applyTheme(S.profile.theme);
  save();
};
phoneDark.addEventListener('change', () => applyTheme(S.profile.theme)); // keep the icon right while following the phone

document.addEventListener('click', e => {
  // Buttons rendered inside messages that open another screen, e.g. data-go="profileBtn".
  const go = e.target.closest('[data-go]');
  if (go) $('#' + go.dataset.go).click();
  // Cancel buttons are type="button" so the keyboard's Go/Enter key presses the form's Save/Add instead.
  const cancel = e.target.closest('[data-cancel]');
  if (cancel) cancel.closest('dialog').close('cancel');
  // Tapping a food row also reveals (or hides) its Remove button, for anyone who doesn't swipe.
  const row = e.target.closest('.swipe > .row');
  if (row?.dataset.entry != null) openEntry(+row.dataset.entry);
  else if (row) { const swipe = row.parentElement; swipe.scrollTo({ left: swipe.scrollLeft > 0 ? 0 : swipe.scrollWidth }); }
});
// Editable food rows act as buttons for keyboards too.
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-entry]')) { e.preventDefault(); e.target.click(); }
});
// Only one Remove button open at a time: touching anywhere else closes it.
document.addEventListener('pointerdown', e => {
  const current = e.target.closest('.swipe');
  document.querySelectorAll('.swipe').forEach(s => { if (s !== current && s.scrollLeft > 0) s.scrollTo({ left: 0 }); });
});
// Since Cancel never submits, any form submission means OK, even one with no button (some keyboards' Go key).
for (const f of document.querySelectorAll('dialog form')) f.addEventListener('submit', () => f.closest('dialog').returnValue = 'ok');

// If the app is reopened on a new day (e.g. left open overnight), move "Today" forward.
let shownToday = today();
document.addEventListener('visibilitychange', () => {
  const now = today();
  if (document.hidden || now === shownToday) return;
  if (date === shownToday) date = now;
  shownToday = now;
  render();
});

// ---------- Edit a logged food: servings and meal, or remove it ----------
const eForm = $('#entryDlg form');
eForm.meal.innerHTML = MEALS.map(m => `<option>${m}</option>`).join('');
let editEntry = null; // the diary entry being edited
function openEntry(i) {
  editEntry = viewDay().entries[i];
  if (!editEntry) return;
  $('#entryTitle').textContent = editEntry.name;
  $('#entryUnit').textContent = `Per ${editEntry.unit}: ${num(editEntry.kcal)} kcal, P ${r(editEntry.p)} C ${r(editEntry.c)} F ${r(editEntry.f)}`;
  eForm.qty.value = +(+editEntry.qty).toFixed(2);
  eForm.meal.value = editEntry.meal;
  showEntryTotal();
  $('#entryDlg').showModal();
}
function showEntryTotal() {
  const q = +eForm.qty.value || 0, e = editEntry;
  $('#entryTotal').innerHTML = `<b>${num(e.kcal * q)} kcal</b><span class="mac">P ${r(e.p * q)} C ${r(e.c * q)} F ${r(e.f * q)}</span>`;
}
eForm.oninput = showEntryTotal;
$('#entryDlg').onclose = () => {
  if (closedWith($('#entryDlg')) !== 'ok' || !editEntry) return;
  editEntry.qty = +eForm.qty.value || editEntry.qty;
  editEntry.meal = eForm.meal.value;
  expandMeal(editEntry.meal);
  save(); render();
};
$('#entryDel').onclick = () => {
  const list = day().entries;
  list.splice(list.indexOf(editEntry), 1);
  $('#entryDlg').close('cancel');
  save(); render();
};

// ---------- Saved meals: a meal's foods saved under a name, added again from the Add food list ----------
function saveMeal(m) {
  const items = viewDay().entries.filter(e => e.meal === m).map(({ meal, at, ...e }) => e);
  const name = prompt(`Name this meal (${items.length} ${items.length === 1 ? 'food' : 'foods'}):`, `My ${m.toLowerCase()}`)?.trim();
  if (!name) return;
  S.meals = [{ name, items }, ...S.meals.filter(x => x.name !== name)]; // same name replaces the old one
  save();
  toast(`<b>Saved "${esc(name)}"</b><small>Find it at the top of the Add food list.</small>`);
}
// Saved meals as Add food results: their totals per serving of the whole meal.
const mealHits = q => S.meals.filter(m => m.name.toLowerCase().includes(q.toLowerCase()))
  .map(m => ({ name: m.name, unit: SAVED_MEAL, items: m.items, ...totals(m.items) }));
const SAVED_MEAL = 'saved meal';

// ---------- Weekly view: calories for the 7 days ending on the viewed day, and average macros ----------
$('#weekBtn').onclick = () => {
  const keys = [6, 5, 4, 3, 2, 1, 0].map(n => addDays(date, -n)), g = S.goals;
  const days = keys.map(k => ({ k, on: logged(k), t: totals(S.days[k]?.entries || []) }));
  const done = days.filter(d => d.on), avg = k => done.length ? done.reduce((s, d) => s + d.t[k], 0) / done.length : 0;
  $('#weekRange').innerHTML = `<small>${fmtDate(keys[0])} to ${fmtDate(keys[6])}. Tap a day to open it.</small>`;

  const W = 320, H = 170, T = 18, B = 22, slot = W / 7, bw = 26;
  const top = Math.max(g.kcal * 1.25, ...days.map(d => d.t.kcal)) || 1, y = v => T + (1 - v / top) * (H - T - B);
  $('#weekChart').innerHTML = days.map((d, i) => {
    const x = i * slot + slot / 2, label = fmtDate(d.k, { weekday: 'short' });
    const bar = d.on ? `<rect x="${x - bw / 2}" y="${y(d.t.kcal)}" width="${bw}" height="${H - B - y(d.t.kcal)}" rx="3" fill="${d.t.kcal > g.kcal ? 'var(--bad)' : 'var(--accent)'}"/>
      <text x="${x}" y="${y(d.t.kcal) - 5}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--fg)">${num(d.t.kcal)}</text>` : '';
    return `<g data-day="${d.k}" cursor="pointer"><rect x="${i * slot}" y="0" width="${slot}" height="${H}" fill="transparent"/>${bar}
      <text x="${x}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--muted)" font-weight="${d.k === date ? 800 : 400}">${label}</text></g>`;
  }).join('') + `<line x1="0" x2="${W}" y1="${y(g.kcal)}" y2="${y(g.kcal)}" stroke="var(--fg)" stroke-dasharray="4 4"/>
    <line x1="0" x2="${W}" y1="${H - B}" y2="${H - B}" stroke="var(--line)"/>`;
  $('#weekChart').setAttribute('aria-label', 'Calories each day: ' + days.map(d => `${fmtDate(d.k, { weekday: 'long' })} ${d.on ? num(d.t.kcal) : 'nothing logged'}`).join(', ') + `. Goal ${num(g.kcal)}.`);

  const diff = r(avg('kcal') - g.kcal);
  $('#weekNote').innerHTML = !done.length ? '<small>Nothing logged in these 7 days.</small>'
    : `Average <b>${num(avg('kcal'))} kcal</b> a day, <span class="${diff > 0 ? 'bad' : ''}">${num(Math.abs(diff))} ${diff > 0 ? 'over' : 'under'}</span> your ${num(g.kcal)} goal. <small>Dashed line is your goal. Averages use the ${done.length} ${done.length === 1 ? 'day' : 'days'} with food logged.</small>`;
  const row = (k, name) => `<tr><th scope="row">${name}</th><td>${r(avg(k))}g</td><td>${r(g[k])}g</td></tr>`;
  $('#weekAvg').innerHTML = done.length ? `<thead><tr><td></td><th scope="col">Average a day</th><th scope="col">Goal</th></tr></thead>
    <tbody>${row('p', 'Protein')}${row('c', 'Carbs')}${row('f', 'Fat')}</tbody>` : '';
  $('#weekDlg').showModal();
};
$('#weekChart').onclick = e => {
  const g = e.target.closest('[data-day]');
  if (g) { date = g.dataset.day; $('#weekDlg').close(); render(); }
};

// ---------- Water: stored per day in ml; cups are 8 oz (imperial) or 250 ml (metric) ----------
const CUP_SVG = '<svg viewBox="0 0 24 28" aria-hidden="true"><path d="M5 3h14l-1.6 21a1.2 1.2 0 0 1-1.2 1H7.8a1.2 1.2 0 0 1-1.2-1z"/></svg>';
const fullCups = ml => Math.floor(ml / cupMl() + 1e-6);

function waterSection(d) {
  const ml = d.water || 0, filled = fullCups(ml);
  const cups = Math.min(24, Math.max(filled, r(waterGoal() / cupMl()), 1));
  const cupButtons = Array.from({ length: cups }, (_, i) =>
    `<button class="${i < filled ? 'full' : ''}" data-cup="${i}" aria-pressed="${i < filled}" aria-label="Cup ${i + 1} of ${cups}">${CUP_SVG}</button>`).join('');
  return `<section class="meal water">
    <h2>Water<span>${showWater(ml)} / ${showWater(waterGoal())} ${waterUnit()}</span></h2>
    <div class="cups">${cupButtons}</div>
    <div class="meal-actions"><button class="link" data-water="cup">+ Add ${showWater(cupMl())} ${waterUnit()}</button><button class="link" data-water="other">Add other amount</button></div>
  </section>`;
}

function onWater(b) {
  const d = day(), cup = cupMl(), filled = fullCups(d.water || 0);
  if (b.dataset.cup != null) {
    const i = +b.dataset.cup;
    d.water = (filled === i + 1 ? i : i + 1) * cup; // tapping the last full cup empties it
  } else if (b.dataset.water === 'cup') {
    d.water = (d.water || 0) + cup;
  } else {
    const v = parseFloat(prompt(`How much water (${waterUnit()})?`));
    if (!(v > 0)) return;
    d.water = (d.water || 0) + toMl(v);
  }
  save(); render();
}

// ---------- Streaks: consecutive days with at least one food logged ----------
function streak() { // counts back from today, or from yesterday if today isn't logged yet
  const now = today();
  let k = logged(now) ? now : addDays(now, -1), n = 0;
  while (logged(k)) { n++; k = addDays(k, -1); }
  return { n, today: logged(now) };
}

function longestRun(keys, step = 1) { // longest chain of sorted date keys that are `step` days apart
  let best = 0, run = 0, prev;
  for (const k of keys) {
    run = prev && addDays(prev, step) === k ? run + 1 : 1;
    best = Math.max(best, run);
    prev = k;
  }
  return best;
}
const bestStreak = () => longestRun(Object.keys(S.days).filter(logged).sort());

function comeback(keys) { // a 3-day run that began after 3+ missed days
  let run = 0, prev, afterGap = false;
  for (const k of keys) {
    if (prev && addDays(prev, 1) === k) run++;
    else { afterGap = !!prev && Date.parse(k) - Date.parse(prev) >= 4 * 864e5; run = 1; }
    if (afterGap && run >= 3) return true;
    prev = k;
  }
  return false;
}

// ---------- Achievements: computed from the diary; unlock dates are saved the first time each is earned ----------
function achStats() {
  const all = Object.keys(S.days).sort(), keys = all.filter(logged), g = S.goals, p = S.profile, now = today();
  const cache = {}, tot = k => cache[k] ??= totals(S.days[k].entries); // each day's totals computed once
  const entries = keys.flatMap(k => S.days[k].entries.map(e => ({ ...e, k })));
  const near = (v, goal) => goal > 0 && Math.abs(v - goal) <= goal * 0.1;
  const onTarget = k => logged(k) && Math.abs(tot(k).kcal - g.kcal) <= 100;
  const hitProtein = k => g.p > 0 && tot(k).p >= g.p;
  const hydrated = k => S.days[k].water >= waterGoal() - 1;
  const hour = e => e.at && new Date(e.at).getHours();

  const wKeys = all.filter(k => S.days[k].weight), kgs = wKeys.map(k => S.days[k].weight);
  const moved = kgs.length > 1 ? Math.sign(p.rate || 0) * (kgs.at(-1) - kgs[0]) : 0; // kg toward the chosen lose/gain direction
  const span = g.weightKg && kgs.length ? g.weightKg - kgs[0] : 0;

  const recipeLogs = {};
  for (const e of entries) if (e.unit === RECIPE_UNIT) recipeLogs[e.name] = (recipeLogs[e.name] || 0) + 1;

  return {
    days: keys.length,
    best: bestStreak(),
    threeMeals: keys.some(k => ['Breakfast', 'Lunch', 'Dinner'].every(m => S.days[k].entries.some(e => e.meal === m))),
    fullPlate: keys.some(k => MEALS.every(m => S.days[k].entries.some(e => e.meal === m))),
    weekend: keys.some(k => weekday(k) === 6 && logged(addDays(k, 1))),
    comeback: comeback(keys),
    planner: keys.some(k => k > now),
    onTarget: keys.filter(onTarget).length,
    perfectWeek: keys.some(k => weekday(k) === 0 && [0, 1, 2, 3, 4, 5, 6].every(i => onTarget(addDays(k, i)))),
    protein: keys.some(hitProtein),
    proteinRun: longestRun(keys.filter(hitProtein)),
    macros: keys.some(k => ['p', 'c', 'f'].every(m => near(tot(k)[m], g[m]))),
    hydrated: all.filter(hydrated).length,
    waterRun: longestRun(all.filter(hydrated)),
    overflow: all.some(k => S.days[k].water >= 2 * waterGoal() - 1),
    recipes: S.foods.filter(f => f.ingredients).length,
    foods: S.foods.length,
    scans: S.scans || 0,
    scanned: (S.scanned || []).length,
    variety: new Set(entries.map(e => e.name.toLowerCase())).size,
    houseSpecial: Math.max(0, ...Object.values(recipeLogs)),
    earlyBird: entries.some(e => e.meal === 'Breakfast' && e.at && iso(new Date(e.at)) === e.k && hour(e) < 8),
    nightOwl: entries.some(e => hour(e) >= 23),
    profile: !!(p.age && p.calcKg),
    exported: !!S.exported,
    weighIns: kgs.length,
    moved: imperial() ? moved * LB : moved,
    weeklyWeighIn: longestRun([...new Set(wKeys.map(k => addDays(k, -weekday(k))))].sort(), 7),
    halfway: Math.abs(span) > 0.5 && (kgs.at(-1) - kgs[0]) / span >= 0.5,
    goalWeight: !!(g.weightKg && kgs.length && Math.abs(kgs.at(-1) - g.weightKg) < 0.25),
  };
}

const ACH = [ // [id, name, description, value from stats, target, secret]
  ['profile', 'Know Thyself', 'Fill in your profile and calculate your goals.', s => +s.profile, 1],
  ['first', 'First Bite', 'Log your first food.', s => s.days, 1],
  ['meals3', 'Three Square Meals', 'Log breakfast, lunch and dinner in one day.', s => +s.threeMeals, 1],
  ['meals4', 'Full Plate', 'Log all four meals, snacks included, in one day.', s => +s.fullPlate, 1],
  ['early', 'Early Bird', 'Log breakfast before 8 AM.', s => +s.earlyBird, 1],
  ['planner', 'Meal Planner', 'Log food on a future day.', s => +s.planner, 1],
  ['streak3', 'Warming Up', 'Reach a 3-day streak.', s => s.best, 3],
  ['streak7', 'Week Warrior', 'Reach a 7-day streak.', s => s.best, 7],
  ['streak30', 'Monthly Grind', 'Reach a 30-day streak.', s => s.best, 30],
  ['streak100', 'Centurion', 'Reach a 100-day streak.', s => s.best, 100],
  ['streak365', 'Iron Will', 'Reach a 365-day streak.', s => s.best, 365],
  ['comeback', 'Comeback Kid', 'Start a new 3-day streak after missing 3 or more days.', s => +s.comeback, 1],
  ['weekend', 'Weekend Warrior', 'Log both Saturday and Sunday of the same weekend.', s => +s.weekend, 1],
  ['days10', 'Regular', 'Log food on 10 different days.', s => s.days, 10],
  ['days50', 'Devoted', 'Log food on 50 different days.', s => s.days, 50],
  ['target1', 'Bullseye', 'Finish a day within 100 calories of your goal.', s => s.onTarget, 1],
  ['target7', 'Sharpshooter', 'Finish 7 days within 100 calories of your goal.', s => s.onTarget, 7],
  ['perfectweek', 'Perfect Week', 'Finish every day of a Sunday–Saturday week within 100 calories of your goal.', s => +s.perfectWeek, 1],
  ['protein', 'Protein Packed', 'Hit your protein goal in a day.', s => +s.protein, 1],
  ['protein7', 'Protein Streak', 'Hit your protein goal 7 days in a row.', s => s.proteinRun, 7],
  ['macros', 'Macro Master', 'Land all three macros within 10% of goal in one day.', s => +s.macros, 1],
  ['water1', 'Hydrated', 'Reach your water goal.', s => s.hydrated, 1],
  ['water7', 'Well Watered', 'Reach your water goal on 7 days.', s => s.hydrated, 7],
  ['waterrun', 'Hydration Streak', 'Reach your water goal 7 days in a row.', s => s.waterRun, 7],
  ['variety', 'Variety Pack', 'Log 50 different foods.', s => s.variety, 50],
  ['recipe1', 'Home Chef', 'Create a recipe.', s => s.recipes, 1],
  ['recipe5', 'Cookbook', 'Create 5 recipes.', s => s.recipes, 5],
  ['house', 'House Special', 'Log the same recipe 5 times.', s => s.houseSpecial, 5],
  ['scan', 'Scanner', 'Scan a barcode.', s => s.scans, 1],
  ['scan10', 'Barcode Hunter', 'Scan 10 different products.', s => s.scanned, 10],
  ['pantry', 'Stocked Pantry', 'Save 25 foods to My Foods.', s => s.foods, 25],
  ['backup', 'Safe Keeper', 'Export a backup of your diary.', s => +s.exported, 1],
  ['weigh1', 'On the Scale', 'Log your weight.', s => s.weighIns, 1],
  ['weighweekly', 'Weekly Weigh-in', 'Log your weight 4 weeks in a row.', s => s.weeklyWeighIn, 4],
  ['moved', 'Moving the Needle', 'Move 5 lbs (2.5 kg) toward your goal.', s => s.moved, () => imperial() ? 5 : 2.5],
  ['moved10', 'Moving the Needle II', 'Move 10 lbs (5 kg) toward your goal.', s => s.moved, () => imperial() ? 10 : 5],
  ['moved25', 'Moving the Needle III', 'Move 25 lbs (12 kg) toward your goal.', s => s.moved, () => imperial() ? 25 : 12],
  ['halfway', 'Halfway There', 'Get halfway from your starting weight to your goal weight.', s => +s.halfway, 1],
  ['goalwt', 'Goal Getter', 'Reach your goal weight.', s => +s.goalWeight, 1],
  ['nightowl', 'Night Owl', 'Log something after 11 PM.', s => +s.nightOwl, 1, true],
  ['overflow', 'Overflowing', 'Drink double your water goal in one day.', s => +s.overflow, 1, true],
].map(([id, name, desc, val, target, secret]) =>
  ({ id, name, desc, val, secret, target: typeof target === 'function' ? target : () => target }));

let booted = false; // achievements already earned when the app opens unlock quietly
function checkAchievements() {
  if (!dirty) return; // nothing saved since the last check (e.g. just switching days)
  dirty = false;
  const got = S.achievements ??= {}, s = achStats();
  const fresh = ACH.filter(a => !got[a.id] && a.val(s) >= a.target());
  if (!fresh.length) return;
  for (const a of fresh) got[a.id] = today();
  save();
  if (booted) toast(`<small>Achievement unlocked</small><b>${fresh[0].name}</b>${fresh.length > 1 ? ` <small>and ${fresh.length - 1} more</small>` : ''}`);
}

let toastTimer;
function toast(html) {
  const t = $('#toast');
  t.innerHTML = html;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

const HEX = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="hex" d="M12 2l8.7 5v10L12 22l-8.7-5V7z"/><path class="mark" d="M8 12.5l2.7 2.7L16.2 9.6"/></svg>';
$('#achBtn').onclick = () => {
  const got = S.achievements || {}, s = achStats(), n = ACH.filter(a => got[a.id]).length;
  $('#achCount').textContent = `${n} / ${ACH.length}`;
  $('#achFill').style.width = `${n / ACH.length * 100}%`;
  $('#achList').innerHTML = ACH.map(a => {
    const on = !!got[a.id], hidden = a.secret && !on, t = a.target();
    const progress = on ? fmtDate(got[a.id]) : t > 1 ? `${Math.max(0, Math.min(Math.floor(a.val(s)), t))} / ${t}` : 'Locked';
    return `<div class="ach${on ? ' on' : ''}">${HEX}
      <div><b>${hidden ? '???' : a.name}</b><small>${hidden ? 'Secret achievement. Keep exploring.' : a.desc}</small></div>
      <small class="when">${progress}</small></div>`;
  }).join('');
  $('#achDlg').showModal();
};

// ---------- Add food (also used to add recipe ingredients) ----------
const form = $('#foodForm');
form.meal.innerHTML = MEALS.map(m => `<option>${m}</option>`).join('');
let hits = [];          // foods currently listed in the results
let target = 'diary';   // 'diary' or 'recipe': where the Add button puts the food
let picked = [];        // [{ food, qty }] results tapped to add together; kept across searches
const pickOf = f => picked.find(p => sameFood(p.food, f));
const formFilled = () => !!(form.name.value.trim() || form.kcal.value); // a blank name is a quick add
const syncPicked = () => { $('#addOk').textContent = picked.length ? `Add (${picked.length})` : 'Add'; };

const NO_SAVED_MATCH = 'Nothing saved matches. Tap Search to look it up online, or enter it below.';
function showHits(list, empty = NO_SAVED_MATCH) {
  hits = list;
  // Each result is a real button, so it works with a keyboard and screen readers.
  // Tapping a result selects it (aria-pressed); a selected one gets its own servings box.
  $('#results').innerHTML = list.map((f, i) => { const p = pickOf(f); return `<li>
    <button type="button" class="hit" data-i="${i}" aria-pressed="${!!p}">${esc(f.name)}
      <small>${r(f.kcal)} kcal per ${esc(f.unit)}<span class="mac">P ${r(f.p)} C ${r(f.c)} F ${r(f.f)}</span></small></button>
    ${p ? `<input class="pq" type="number" step="any" min="0" value="${p.qty}" data-q="${i}" aria-label="Servings of ${esc(f.name)}">` : ''}
    ${f.ingredients && target === 'diary' ? `<button type="button" class="link" data-edit="${i}">Edit recipe</button>` : ''}
    ${f.items ? `<button type="button" class="link" data-delmeal="${i}">Delete</button>` : ''}</li>`; }).join('')
    || `<li><small>${empty}</small></li>`;
}
// Saved foods matching q. Foods logged at this meal in the last 60 days come first, most often first;
// the rest stay most recent first.
function localHits(q) {
  const n = new Map(), id = f => f.name + '\n' + f.unit, since = addDays(date, -60);
  if (target === 'diary') for (const [k, d] of Object.entries(S.days)) if (k >= since)
    for (const e of d.entries) if (e.meal === form.meal.value) n.set(id(e), (n.get(id(e)) || 0) + 1);
  const count = f => n.get(id(f)) || 0;
  const foods = S.foods.filter(f => f.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => count(b) - count(a)).slice(0, 30);
  return target === 'diary' ? [...mealHits(q), ...foods] : foods; // saved meals on top
}
form.meal.onchange = () => { searchId++; showHits(localHits($('#q').value)); }; // switching meal re-ranks the list

let importing = false; // the sheet is showing numbers read from a screenshot
let addedNames = [];    // foods added with "Add another" since the sheet opened

// meal = null → adding a recipe ingredient. check = { values, note } → numbers read from a screenshot,
// shown in the normal editable fields so every one can be checked before it's added.
function openAdd(meal, check) {
  target = meal ? 'diary' : 'recipe';
  importing = !!check;
  addedNames = [];
  picked = [];
  syncPicked();
  $('#added').textContent = '';
  $('#addDlg [data-cancel]').textContent = 'Cancel';
  $('#addMore').hidden = !!check;
  form.reset();
  form.meal.value = meal || MEALS[0];
  form.meal.hidden = !meal;
  $('#addTitle').textContent = check ? 'Check the numbers' : meal ? 'Add to' : 'Add ingredient';
  $('#q').value = '';
  searchId++;
  if (check) {
    for (const [k, v] of Object.entries(check.values)) if (v !== undefined) form[k].value = v;
    hits = [];
    $('#results').innerHTML = `<li><small>${esc(check.note)}</small></li>`;
  } else {
    showHits(localHits(''));
  }
  $('#addDlg').showModal();
  (check ? form.kcal : $('#q')).focus();
}

$('#q').oninput = e => { searchId++; showHits(localHits(e.target.value)); }; // typing cancels a pending search
$('#q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); searchOnline(); } };
$('#searchBtn').onclick = searchOnline;
$('#results').onclick = e => {
  const { edit, delmeal } = e.target.dataset;
  if (edit != null) { $('#addDlg').close('cancel'); return openRecipe(hits[edit]); }
  if (delmeal != null) {
    const m = hits[delmeal];
    if (!confirm(`Delete the saved meal "${m.name}"? Foods already in your diary stay.`)) return;
    S.meals = S.meals.filter(x => x.name !== m.name);
    picked = picked.filter(p => p.food !== m);
    syncPicked(); save();
    return showHits(localHits($('#q').value));
  }
  const hit = e.target.closest('.hit'), f = hits[hit?.dataset.i];
  if (!f) return;
  const p = pickOf(f);
  picked = p ? picked.filter(x => x !== p) : [...picked, { food: f, qty: 1 }];
  syncPicked();
  showHits(hits);
  const i = hit.dataset.i, box = document.querySelector(`#results [data-q="${i}"]`);
  (box || document.querySelector(`#results [data-i="${i}"]`)).focus();
  box?.select();
};
$('#results').oninput = e => { const p = pickOf(hits[e.target.dataset.q] || {}); if (p) p.qty = +e.target.value || 1; };

// Add with foods selected and the form empty: log the selection without the form's required fields.
$('#addOk').onclick = e => {
  if (picked.length && !formFilled()) { e.preventDefault(); $('#addDlg').close('ok'); }
};

const sameFood = (a, b) => a.name === b.name && a.unit === b.unit;
// "My Foods" is recent-first. Merging keeps a recipe's ingredients when it's logged from the form.
function rememberFood(food) {
  S.foods = [{ ...S.foods.find(f => sameFood(f, food)), ...food }, ...S.foods.filter(f => !sameFood(f, food))].slice(0, 500);
}

$('#addDlg').onclose = () => {
  const fromScreenshot = importing;
  importing = false;
  if (closedWith($('#addDlg')) !== 'ok') return;
  if (formFilled()) addFromForm(fromScreenshot);
  addPicked();
};

// "Add another": log this food, then clear the form for the next one without closing the sheet.
$('#addMore').onclick = () => {
  if (formFilled() || !picked.length) {
    if (!form.reportValidity()) return;
    addedNames.push(form.name.value.trim() || QUICK_ADD);
    addFromForm(false);
  }
  addedNames.push(...picked.map(p => p.food.name));
  addPicked();
  const meal = form.meal.value;
  form.reset();
  form.meal.value = meal;
  $('#q').value = '';
  searchId++;
  showHits(localHits(''));
  $('#added').textContent = `Added ${addedNames.length}: ${addedNames.join(', ')}`;
  $('#addDlg [data-cancel]').textContent = 'Done';
  $('#q').focus();
};

// Puts one food in the chosen diary meal (or the recipe being edited).
function logFood(food, qty) {
  if (target === 'recipe') { ingredients.push({ qty, ...food }); renderRecipe(); return; }
  day().entries.push({ meal: form.meal.value, qty, ...food, at: Date.now() }); // `at` = when it was logged (Early Bird / Night Owl)
  expandMeal(form.meal.value); // show the food that was just added
}

function addFromForm(fromScreenshot) {
  const fd = Object.fromEntries(new FormData(form));
  const food = { name: fd.name.trim() || QUICK_ADD, unit: fd.unit.trim() };
  NUT.forEach(k => food[k] = +fd[k] || 0);
  logFood(food, +fd.qty || 1);
  // Not kept in My Foods: a screenshot's per-serving numbers, or a quick add (no name to find it by).
  if (!fromScreenshot && fd.name.trim()) rememberFood(food);
  save(); render();
}

const QUICK_ADD = 'Quick add';

function addPicked() {
  if (!picked.length) return;
  for (const { food: f, qty } of picked) {
    // A saved meal logs each of its foods, scaled by how many of the meal were picked.
    if (f.items) { f.items.forEach(({ qty: q, ...food }) => logFood(food, q * qty)); continue; }
    const food = { name: f.name, unit: f.unit };
    NUT.forEach(k => food[k] = +(+f[k] || 0).toFixed(1));
    logFood(food, qty);
    rememberFood(food);
  }
  picked = [];
  syncPicked();
  save(); render();
}

// ---------- Food search ----------
// Barcodes (8-14 digits) → Open Food Facts (free, no key), falling back to USDA's branded foods.
function fromOFF(p) {
  const n = p.nutriments || {}, per = n['energy-kcal_serving'] != null ? '_serving' : '_100g';
  if (!p.product_name || n['energy-kcal' + per] == null) return null;
  const v = k => +n[k + per] || 0;
  return {
    name: p.product_name + (p.brands ? ` (${p.brands.split(',')[0]})` : ''),
    unit: per === '_serving' ? (p.serving_size || 'serving') : '100 g',
    kcal: v('energy-kcal'), p: v('proteins'), c: v('carbohydrates'), f: v('fat'),
  };
}

// Text search → USDA FoodData Central. Values are per 100 g; branded foods are scaled to their label serving.
const USDA_ID = { kcal: 1008, p: 1003, c: 1005, f: 1004 };
function fromUSDA(x) {
  const n = id => x.foodNutrients.find(v => v.nutrientId === id)?.value;
  if (n(USDA_ID.kcal) == null) return null;
  const g = /^(g|ml)$/i.test(x.servingSizeUnit) && x.servingSize, scale = g ? g / 100 : 1;
  const brand = x.brandName || x.brandOwner;
  const f = {
    name: x.description.toLowerCase().replace(/^./, ch => ch.toUpperCase()) + (brand ? ` (${brand})` : ''),
    unit: g ? `${x.householdServingFullText || 'serving'} (${g} ${x.servingSizeUnit.toLowerCase()})` : '100 g',
  };
  for (const k in USDA_ID) f[k] = (n(USDA_ID[k]) || 0) * scale;
  return f;
}

const searchError = msg => Object.assign(new Error(msg), { forUser: true }); // a message worth showing as-is

async function searchUSDA(q) {
  // The key goes in a header rather than the address, so it doesn't end up in server or proxy logs.
  const res = await fetch(`https://api.nal.usda.gov/fdc/v1/foods/search?query=${encodeURIComponent(q)}&pageSize=25`,
    { headers: { 'X-Api-Key': S.usdaKey || 'DEMO_KEY' } });
  if (res.status === 429) throw searchError('Too many searches with the shared key. Add your free USDA API key under Goals.');
  if (res.status === 401 || res.status === 403) throw searchError('USDA didn’t accept your API key. Check it under Goals, or clear it to use the shared key.');
  if (!res.ok) throw searchError('The USDA food search isn’t responding. Try again in a minute, or enter the food manually.');
  const { foods = [] } = await res.json();
  return foods.sort((a, b) => (a.dataType === 'Branded') - (b.dataType === 'Branded')).map(fromUSDA); // whole foods first
}

let searchId = 0; // only the latest search may show its results
async function searchOnline() {
  const q = $('#q').value.trim(), id = ++searchId;
  if (!q) return;
  $('#results').innerHTML = '<li><small>Searching…</small></li>';
  try {
    let found;
    if (/^\d{8,14}$/.test(q)) {
      const j = await (await fetch(`https://world.openfoodfacts.org/api/v2/product/${q}.json?fields=product_name,brands,serving_size,nutriments`)).json();
      found = j.product ? [fromOFF(j.product)] : await searchUSDA(q);
    } else {
      found = await searchUSDA(q);
    }
    if (id !== searchId) return;
    showHits([...localHits(q), ...found.filter(Boolean)], 'No results found online. Enter the food below instead.');
  } catch (e) {
    if (id !== searchId) return;
    const msg = e.forUser ? e.message : 'Search failed. Check your connection, or enter the food manually.';
    $('#results').innerHTML = `<li><small>${esc(msg)}</small></li>`;
  }
}

// ---------- Barcode scanner: native BarcodeDetector on Android, WASM polyfill elsewhere (iPhone). Needs https. ----------
// The polyfill (barcode-detector 3.2.2 + zxing-wasm 3.1.3, MIT) is kept in vendor/ rather than loaded from a CDN,
// so no outside code runs in the app and scanning works offline. See vendor/README.md to update it.
let polyfill; // loaded and configured once, on first scan
async function getDetector() {
  const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
  if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('ean_13')) return new BarcodeDetector({ formats });
  polyfill ??= import('./vendor/barcode-detector/ponyfill.js').then(m => {
    m.prepareZXingModule({ // load the .wasm from vendor/ instead of its default CDN
      overrides: { locateFile: (file, prefix) => file.endsWith('.wasm') ? new URL(`vendor/zxing-wasm/${file}`, location.href).href : prefix + file },
    });
    return m.BarcodeDetector;
  });
  polyfill.catch(() => polyfill = undefined); // let a failed load (e.g. offline before first use) retry next time
  return new (await polyfill)({ formats });
}

$('#scanBtn').onclick = async () => {
  const dlg = $('#scanDlg'), video = $('#video'), msg = $('#scanMsg');
  let stream;
  msg.textContent = 'Starting camera…';
  dlg.showModal();
  try {
    const [detector, s] = await Promise.all([getDetector(), navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })]);
    stream = s;
    video.srcObject = s;
    await video.play();
    msg.textContent = 'Point the camera at a barcode.';
    while (dlg.open) {
      const [code] = await detector.detect(video);
      if (code) {
        dlg.close();
        S.scans = (S.scans || 0) + 1;
        S.scanned = [...new Set([...(S.scanned || []), code.rawValue])];
        save();
        $('#q').value = code.rawValue;
        searchOnline();
        break;
      }
      await new Promise(res => setTimeout(res, 200));
    }
  } catch (e) {
    msg.textContent = e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in your browser settings.'
      : e.name === 'NotFoundError' ? 'No camera was found on this device.'
      : !isSecureContext ? 'The camera only works when the app is opened from an https:// address.'
      : 'Couldn’t start the scanner. Check your internet connection and try again.';
  } finally {
    stream?.getTracks().forEach(t => t.stop());
  }
};

// ---------- Recipes: saved to My Foods as a per-serving food ----------
const rForm = $('#recipeDlg form');
let ingredients = [];  // the recipe being built
let editing = null;    // name of the recipe being edited, null when creating

function renderRecipe() {
  const t = totals(ingredients), n = +rForm.servings.value || 1;
  // Whole-recipe totals and per-serving values, updated as ingredients or servings change.
  const row = (label, d) => `<tr><th scope="row">${label}</th><td>${num(t.kcal / d)}</td><td>${r(t.p / d)}g</td><td>${r(t.c / d)}g</td><td>${r(t.f / d)}g</td></tr>`;
  $('#ingredients').innerHTML = ingredients.map((e, i) => entryRow(e, `data-rm="${i}"`)).join('')
    + (ingredients.length
      ? `<table class="totals">
          <thead><tr><td></td><th scope="col">Calories</th><th scope="col">Protein</th><th scope="col">Carbs</th><th scope="col">Fat</th></tr></thead>
          <tbody>${row('Whole recipe', 1)}${row(`Per serving <small>(of ${+n.toFixed(2)})</small>`, n)}</tbody>
        </table>`
      : '<p><small>No ingredients yet.</small></p>');
}

function openRecipe(food) {
  rForm.reset();
  editing = food?.name ?? null;
  ingredients = food ? (food.ingredients || []).map(x => ({ ...x })) : []; // a copy, so Cancel discards changes
  if (food) { rForm.name.value = food.name; rForm.servings.value = food.servings; }
  $('#recipeTitle').textContent = food ? 'Edit recipe' : 'New recipe';
  $('#importMsg').textContent = '';
  renderRecipe();
  $('#recipeDlg').showModal();
}

$('#addIng').onclick = () => openAdd(null);

// ---------- Recipe import from a screenshot (e.g. MyFitnessPal), read on the phone ----------
// Tesseract (vendor/tesseract, Apache-2.0) turns the image into text on-device; nothing is uploaded.
// nutrition-parser.js then finds the name, servings and per-serving calories/protein/carbs/fat.
let ocr, ocrProgress = () => {};
const hasSimd = () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));

function textReader() { // loaded on first use only (about 7 MB, then kept for offline use)
  ocr ??= import('./vendor/tesseract/tesseract.esm.min.js').then(({ default: Tesseract }) => {
    const base = new URL('vendor/tesseract/', location.href).href;
    return Tesseract.createWorker('eng', 1, {
      workerPath: base + 'worker.min.js',
      corePath: base + `core/tesseract-core-${hasSimd() ? 'simd-lstm' : 'lstm'}.wasm.js`, // SIMD build on any recent phone
      langPath: base + 'lang',
      workerBlobURL: false,  // load the worker from its file, so the Content Security Policy needn't allow blob: scripts
      cacheMethod: 'none',   // the service worker already keeps these files for offline use
      logger: m => ocrProgress(m),
    }).then(async worker => {
      // "Sparse text" layout: finds scattered text such as a large calorie number set apart from its label,
      // which the default layout tends to skip on app screenshots.
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      return worker;
    });
  });
  ocr.catch(() => ocr = undefined); // e.g. offline before first use: try again next time
  return ocr;
}

// App screenshots (often light text on dark, small type, colored graphics) read far better after preparation:
// grayscale, dark backgrounds flipped to dark-on-light, and enlarged to about 2400px wide (capped at 12
// megapixels to stay within phone memory limits). With dropColor, strongly colored pixels such as rings and
// charts are blanked; that finds numbers inside colored graphics, like MyFitnessPal's calorie ring.
// `img` is an already-decoded ImageBitmap; the result is a fresh PNG made only from its pixels.
async function prepareImage(img, dropColor = false) {
  const scale = Math.min(3, Math.max(1, 2400 / img.width), Math.sqrt(12e6 / (img.width * img.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height), px = data.data;
  const gray = i => 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  let sum = 0;
  for (let i = 0; i < px.length; i += 64) sum += gray(i); // sample every 16th pixel
  const dark = sum / (px.length / 64) < 128;
  for (let i = 0; i < px.length; i += 4) {
    let v = gray(i);
    if (dropColor && Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) > 60) v = dark ? 0 : 255;
    if (dark) v = 255 - v;
    px[i] = px[i + 1] = px[i + 2] = v;
  }
  ctx.putImageData(data, 0, 0);
  return new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error('image')), 'image/png'));
}

// Safety checks on the picked file. The `accept` attribute is only a hint, so the file is checked here:
// common photo/screenshot formats only (no SVG), a size limit, and a pixel limit so an "image bomb" (a small
// file claiming huge dimensions) can't exhaust the phone's memory. The browser's image decoder then rejects
// anything that isn't really an image, and only the decoded pixels, redrawn into a new PNG, reach the text
// reader: the original file's bytes, including any hidden data or metadata, never do.
const IMPORT_TYPES = /^image\/(?:png|jpeg|webp|heic|heif|gif|bmp)$/, MAX_IMPORT_BYTES = 25e6, MAX_IMPORT_PIXELS = 40e6;

$('#importBtn').onclick = () => $('#importImage').click();
$('#importImage').onchange = async e => {
  const file = e.target.files[0], msg = $('#importMsg');
  e.target.value = '';
  if (!file) return;
  if (!IMPORT_TYPES.test(file.type)) { msg.textContent = 'That file isn’t a supported image. Choose a screenshot or photo (PNG, JPEG, WebP or HEIC).'; return; }
  if (file.size > MAX_IMPORT_BYTES) { msg.textContent = 'That image is too large (over 25 MB). Use a screenshot instead.'; return; }
  let img;
  try { img = await createImageBitmap(file); }
  catch { msg.textContent = 'That file couldn’t be opened as an image. Choose a screenshot or photo.'; return; }
  if (img.width * img.height > MAX_IMPORT_PIXELS) { img.close(); msg.textContent = 'That image is too large to read. Use a screenshot instead.'; return; }

  msg.textContent = 'Getting the text reader ready…';
  let step = 'Reading the screenshot';
  ocrProgress = m => { if (m.status === 'recognizing text') msg.textContent = `${step}… ${r(m.progress * 100)}%`; };
  let found;
  try {
    const reader = await textReader(), read = async blob => (await reader.recognize(blob)).data.text;
    found = parseNutrition(await read(await prepareImage(img)));
    if (found.kcalEstimated) { // calories weren't readable: a second read that ignores colored graphics, checked against the macros
      step = 'Looking for the calories';
      const kcal = caloriesNear(await read(await prepareImage(img, true)), found.kcal);
      if (kcal) { found.kcal = kcal; delete found.kcalEstimated; }
    }
  } catch {
    msg.textContent = 'Couldn’t read that image. The first import needs an internet connection to download the text reader; try again.';
    return;
  } finally {
    img.close(); // free the decoded image's memory
  }
  const count = NUT.filter(k => found[k] !== undefined).length;
  if (!count) {
    msg.textContent = 'No calories, protein, carbs or fat found. Try a screenshot that shows the recipe’s nutrition section, or add an ingredient by hand.';
    return;
  }
  if (found.name && !rForm.name.value.trim()) rForm.name.value = found.name;
  if (found.servings) rForm.servings.value = found.servings;
  msg.textContent = '';
  // One ingredient holding the per-serving numbers × servings, so the recipe's per-serving values match the screenshot.
  openAdd(null, {
    values: { name: 'Nutrition per serving (from screenshot)', unit: 'serving', qty: +rForm.servings.value || 1, kcal: found.kcal, p: found.p, c: found.c, f: found.f },
    note: (found.kcalEstimated
      ? `Found ${count - 1} of 4 values per serving. The calories weren’t readable, so they’re estimated from the protein, carbs and fat. `
      : `Found ${count} of 4 values per serving. `) + 'Check each one against your screenshot and fix any that are wrong, then tap Add.',
  });
};
rForm.servings.oninput = renderRecipe;
$('#ingredients').onclick = e => {
  const i = e.target.dataset.rm;
  if (i != null) { ingredients.splice(+i, 1); renderRecipe(); }
};
rForm.onsubmit = e => {
  if (!ingredients.length) {
    e.preventDefault();
    $('#recipeDlg').returnValue = ''; // not saved, so a later Back/Esc mustn't count as OK
    alert('Add at least one ingredient.');
  }
};
$('#recipeDlg').onclose = () => {
  if (closedWith($('#recipeDlg')) !== 'ok') return;
  const n = +rForm.servings.value || 1, t = totals(ingredients);
  const food = { name: rForm.name.value.trim(), unit: RECIPE_UNIT, servings: n, ingredients };
  NUT.forEach(k => food[k] = t[k] / n);
  if (editing != null) S.foods = S.foods.filter(f => !(f.name === editing && f.unit === RECIPE_UNIT)); // handles renames
  rememberFood(food);
  if ($('#recipesDlg').open) renderRecipes(); // the Recipes list underneath shows the change right away
  if (save()) alert(`Saved "${food.name}". Find it in Recipes, or under My Foods when adding food.`);
};

// ---------- Recipes menu: every saved recipe, plus New recipe ----------
let recipeList = []; // recipes in the order shown
function renderRecipes() {
  recipeList = S.foods.filter(f => f.unit === RECIPE_UNIT).sort((a, b) => a.name.localeCompare(b.name));
  $('#recipeList').innerHTML = recipeList.map((f, i) => `<button type="button" class="recipe-row" data-recipe="${i}">
      <span>${esc(f.name)}<small>Makes ${+(+f.servings || 1).toFixed(2)} ${+f.servings === 1 ? 'serving' : 'servings'}<span class="mac">P ${r(f.p)} C ${r(f.c)} F ${r(f.f)} per serving</span></small></span>
      <b>${num(f.kcal)}<small>kcal</small></b>
    </button>`).join('')
    || '<p><small>No recipes yet. Tap New recipe to create one, or to import one from a screenshot.</small></p>';
}
$('#recipesBtn').onclick = () => { renderRecipes(); $('#recipesDlg').showModal(); };
$('#newRecipeBtn').onclick = () => openRecipe(null);
$('#recipeList').onclick = e => {
  const row = e.target.closest('[data-recipe]');
  if (row) openRecipe(recipeList[row.dataset.recipe]);
};

// ---------- Weight progress: line over time; tap or hover a point for its value ----------
$('#progressBtn').onclick = () => {
  const pts = Object.keys(S.days).sort().filter(k => S.days[k].weight).map(k => ({ k, t: Date.parse(k), w: showW(S.days[k].weight) }));
  const svg = $('#wChart'), out = $('#wReadout');
  svg.innerHTML = '';
  svg.onpointermove = svg.onpointerleave = null;
  $('#wList').innerHTML = '';
  if (!pts.length) {
    out.innerHTML = '<small>Enter your current weight in Profile to start tracking progress.</small>';
    return $('#progDlg').showModal();
  }

  const W = 320, H = 160, L = 34, R = 10, T = 10, B = 22, first = pts[0], last = pts.at(-1);
  const lo = Math.floor(Math.min(...pts.map(p => p.w)) - 1), hi = Math.ceil(Math.max(...pts.map(p => p.w)) + 1);
  const x = t => last.t === first.t ? (L + W - R) / 2 : L + (t - first.t) / (last.t - first.t) * (W - L - R);
  const y = w => T + (hi - w) / (hi - lo) * (H - T - B);

  const goalKg = S.goals.weightKg, toGo = goalKg && Math.abs(latestKg() - goalKg);
  const goalNote = goalKg ? `<br><small>Goal ${showW(goalKg)} ${wUnit()}: ${toGo < 0.25 ? 'reached' : `${showW(toGo)} ${wUnit()} to go`}</small>` : '';
  const summary = `Latest <b>${last.w} ${wUnit()}</b>${pts.length > 1 ? ` <small>${signed(last.w - first.w)} since ${fmtDate(first.k)}</small>` : ''}${goalNote}`;
  out.innerHTML = summary;

  svg.innerHTML = `<g fill="var(--muted)" font-size="10">
      <text x="${L - 6}" y="${y(hi) + 3}" text-anchor="end">${hi}</text>
      <text x="${L - 6}" y="${y(lo) + 3}" text-anchor="end">${lo}</text>
      <text x="${x(first.t)}" y="${H - 6}" text-anchor="${pts.length > 1 ? 'start' : 'middle'}">${fmtDate(first.k)}</text>
      ${pts.length > 1 ? `<text x="${x(last.t)}" y="${H - 6}" text-anchor="end">${fmtDate(last.k)}</text>` : ''}
    </g>
    <line x1="${L}" x2="${W - R}" y1="${y(hi)}" y2="${y(hi)}" stroke="var(--line)"/>
    <line x1="${L}" x2="${W - R}" y1="${y(lo)}" y2="${y(lo)}" stroke="var(--line)"/>
    <polyline fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" points="${pts.map(p => `${x(p.t)},${y(p.w)}`).join(' ')}"/>
    ${pts.map(p => `<circle cx="${x(p.t)}" cy="${y(p.w)}" r="4" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>`).join('')}
    <circle id="wFocus" r="7" fill="none" stroke="var(--fg)" stroke-width="2" visibility="hidden"/>`;

  const focus = $('#wFocus');
  svg.onpointermove = e => {
    const b = svg.getBoundingClientRect(), px = (e.clientX - b.left) / b.width * W;
    const p = pts.reduce((a, c) => Math.abs(x(c.t) - px) < Math.abs(x(a.t) - px) ? c : a);
    focus.setAttribute('cx', x(p.t));
    focus.setAttribute('cy', y(p.w));
    focus.setAttribute('visibility', 'visible');
    out.innerHTML = `${fmtDate(p.k)}: <b>${p.w}</b>`;
  };
  svg.onpointerleave = () => { focus.setAttribute('visibility', 'hidden'); out.innerHTML = summary; };

  $('#wList').innerHTML = pts.map((p, i) =>
    `<div class="row"><div>${fmtDate(p.k)}</div><span>${p.w}</span><small class="change">${i ? signed(p.w - pts[i - 1].w) : ''}</small></div>`).reverse().join('');
  $('#progDlg').showModal();
};

// ---------- Tabs: Nutrition is the diary; Goals and Profile are full screens. Leaving a screen unsaved = Cancel. ----------
const PAGES = { goalsBtn: $('#goalsDlg'), profileBtn: $('#profileDlg') };

function syncTabs() {
  const open = Object.keys(PAGES).find(id => PAGES[id].open) || 'nutritionBtn';
  document.querySelectorAll('#tabs button').forEach(b =>
    b.id === open ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
}
function closePages() {
  for (const d of Object.values(PAGES)) if (d.open) d.close('cancel');
}
function openPage(id) { // false if already showing, so a second tap doesn't wipe unsaved edits
  if (PAGES[id].open) return false;
  closePages();
  return true;
}
function showPage(id) {
  PAGES[id].show();
  PAGES[id].scrollTop = 0;
  syncTabs();
}

Object.values(PAGES).forEach(d => d.addEventListener('close', syncTabs));
$('#nutritionBtn').onclick = () => { closePages(); syncTabs(); scrollTo({ top: 0 }); };

// ---------- Profile (units live here) ----------
const pForm = $('#profileDlg form');
const pImperial = () => pForm.units.value === 'imperial';

function setProfileUnits() {
  pForm.querySelector('.hUnit').textContent = pImperial() ? 'in' : 'cm';
  pForm.querySelector('.wUnit').textContent = pImperial() ? 'lbs' : 'kg';
  pForm.height.placeholder = pImperial() ? '70 = 5′10″' : '178';
}

pForm.onchange = e => {
  if (e.target.name !== 'units') return;
  // Convert what's typed so switching units doesn't scramble it.
  const h = +pForm.height.value, w = +pForm.pweight.value, imp = pImperial();
  if (h) pForm.height.value = imp ? fromCm(h, true) : fromCm(toCm(h, true), false);
  if (w) pForm.pweight.value = imp ? fromKg(w, true) : fromKg(toKg(w, true), false);
  setProfileUnits();
};

$('#profileBtn').onclick = () => {
  if (!openPage('profileBtn')) return;
  const p = S.profile, imp = p.units === 'imperial', kg = latestKg(), best = bestStreak();
  pForm.reset();
  pForm.name.value = p.name || '';
  pForm.units.value = p.units;
  pForm.sex.value = p.sex || 'm';
  pForm.age.value = p.age || '';
  pForm.activity.value = p.activity || '1.2';
  pForm.height.value = p.cm ? fromCm(p.cm, imp) : '';
  pForm.pweight.value = kg ? fromKg(kg, imp) : '';
  $('#bestStreak').innerHTML = best ? `<small>Longest streak: <b>${best} ${best === 1 ? 'day' : 'days'}</b></small>` : '';
  setProfileUnits();
  showPage('profileBtn');
};

$('#profileDlg').onclose = () => {
  if (closedWith($('#profileDlg')) !== 'ok') return;
  const imp = pImperial(), h = +pForm.height.value, w = +pForm.pweight.value;
  Object.assign(S.profile, {
    name: pForm.name.value.trim(),
    units: pForm.units.value,
    sex: pForm.sex.value,
    age: +pForm.age.value || undefined,
    activity: pForm.activity.value,
    cm: h ? toCm(h, imp) : undefined,
  });
  const kg = toKg(w, imp);
  if (w && Math.abs(kg - (latestKg() || 0)) > 0.05) day(today()).weight = kg; // a new current weight is today's weigh-in
  save(); render();
};

// ---------- Goals ----------
// Mifflin-St Jeor BMR × activity, ± a daily deficit/surplus for the chosen weekly rate.
function calcGoals({ sex, age, cm, kg, activity, delta }) {
  const tdee = (10 * kg + 6.25 * cm - 5 * age + (sex === 'm' ? 5 : -161)) * activity;
  const min = sex === 'm' ? 1500 : 1200; // safety floor
  const kcal = Math.max(min, r((tdee + delta) / 10) * 10);
  const p = r(Math.min(kg * 1.8, kcal * 0.35 / 4)); // ~0.8 g per lb, capped at 35% of calories
  const f = r(kcal * 0.3 / 9);                      // 30% of calories
  const c = Math.max(0, r((kcal - p * 4 - f * 9) / 4)); // the rest
  return { tdee: r(tdee), kcal, p, c, f, floored: tdee + delta < min };
}

// [daily kcal change, weekly amount, unit]: 1 lb ≈ 3500 kcal, 1 kg ≈ 7700 kcal.
const RATES = {
  imperial: [-2, -1.5, -1, -0.5, 0, 0.5, 1].map(n => [n * 500, n, 'lb']),
  metric: [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5].map(n => [n * 1100, n, 'kg']),
};

const gForm = $('#goalsDlg form');
let calcKg = null; // the weight used by the last Calculate, saved with the goals

function fillRates(delta) {
  const opts = RATES[S.profile.units];
  gForm.rate.innerHTML = opts.map(([d, n, u]) =>
    `<option value="${d}">${n < 0 ? `Lose ${-n} ${u} per week` : n > 0 ? `Gain ${n} ${u} per week` : 'Maintain weight'}</option>`).join('');
  gForm.rate.value = opts.reduce((a, o) => Math.abs(o[0] - delta) < Math.abs(a[0] - delta) ? o : a)[0]; // nearest, in case units changed
}

$('#goalsBtn').onclick = () => {
  if (!openPage('goalsBtn')) return;
  gForm.reset();
  calcKg = null;
  $('#calcMsg').innerHTML = '';
  fillRates(S.profile.rate ?? -500);
  gForm.goalWeight.value = S.goals.weightKg ? showW(S.goals.weightKg) : '';
  gForm.waterGoal.value = fromMl(waterGoal());
  gForm.querySelector('.waterUnit').textContent = waterUnit();
  NUT.forEach(k => gForm[k].value = S.goals[k]);
  gForm.usdaKey.value = S.usdaKey || '';
  showPage('goalsBtn');
};

$('#calcBtn').onclick = () => {
  const p = S.profile, kg = latestKg();
  if (!(p.age && p.cm && kg)) {
    $('#calcMsg').innerHTML = '<small class="bad">Your profile needs your age, height and current weight first.</small> <button type="button" class="link" data-go="profileBtn">Open profile</button>';
    return;
  }
  calcKg = kg;
  const g = calcGoals({ sex: p.sex, age: p.age, cm: p.cm, kg, activity: +p.activity, delta: +gForm.rate.value });
  NUT.forEach(k => gForm[k].value = g[k]);
  $('#calcMsg').innerHTML = `<small>Maintenance ≈ ${g.tdee} kcal/day. Goal: ${g.kcal} kcal${g.floored ? ' (raised to the safe minimum, so you may lose more slowly than selected)' : ''}. Adjust any number below, then Save.</small>`;
};

// Save keeps you on the Goals screen; Cancel or another tab leaves without saving.
gForm.onsubmit = e => {
  e.preventDefault();
  const stored = saveGoals();
  calcKg = null; // already applied; a later Save without Calculate shouldn't re-record it
  if (stored) toast('<b>Goals saved</b>'); // on failure the warning bar explains instead
};

function saveGoals() {
  const water = +gForm.waterGoal.value, goalWeight = +gForm.goalWeight.value;
  S.profile.rate = +gForm.rate.value;
  if (calcKg) S.profile.calcKg = calcKg;
  S.goals.waterMl = water > 0 ? toMl(water) : undefined;          // empty → default 128 oz
  S.goals.weightKg = goalWeight > 0 ? toKg(goalWeight) : undefined; // stored in kg like all weights
  NUT.forEach(k => S.goals[k] = +gForm[k].value || 0);
  S.usdaKey = gForm.usdaKey.value.trim();
  const stored = save();
  render();
  return stored;
}

// ---------- Backup (browser storage can be cleared; export regularly) ----------
$('#exportBtn').onclick = () => {
  const a = document.createElement('a');
  const { usdaKey, ...backup } = S; // backups may be shared, so leave the API key out
  a.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' }));
  a.download = `macro-tracker-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000); // free the file's memory once the download has started
  S.exported = true; // Safe Keeper
  save(); render();
};

$('#restoreBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => {
  try {
    const data = JSON.parse(await e.target.files[0].text());
    if (!data.goals || !data.days || !Array.isArray(data.foods)) throw new Error('not a backup');
    if (confirm('Replace all current data with this backup?')) {
      S = migrate(data);
      applyTheme(S.profile.theme);
      save(); render();
    }
  } catch {
    alert('That file is not a valid Macro Tracker backup.');
  }
  e.target.value = '';
};

// ---------- Start ----------
applyTheme(S.profile.theme);
render();
booted = true;

// Offline support (see sw.js). Service workers only run on https:// or localhost, not when
// index.html is opened as a file, so the app still works without one.
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
