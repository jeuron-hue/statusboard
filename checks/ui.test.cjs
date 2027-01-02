// Page test: loads index.html in jsdom with a fake Supabase client, signs in, and checks
// what each tab shows. No network: the fake answers the seven board_* reads and the three writes,
// board_apps_arrange, board_press and board_drop_back. Dragging itself needs a real browser: here the arrow keys do the moving.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const L = require('../js/logic.js');

const ROOT = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const H = 3600e3;

function sampleData(now) {
  const iso = (h) => new Date(now + h * H).toISOString();
  return {
    progress: [
      { id: 'localllm', name: 'Local LLM', state: 'on_track', next: 'P2-S10e grade', whose: 'claude', updated_at: iso(-1), source: 'brief', order: 1, link: 'https://claude.ai/project/abc' },
      { id: 'jobhunt', name: 'Job hunt <img src=x onerror=alert(1)>', state: 'needs_you', next: 'Reply to recruiter', whose: 'gary', updated_at: iso(-2), due: new Date(now + 80 * H).toISOString().slice(0, 10), order: 5, link: 'javascript:alert(1)' },
      { id: 'weather', name: 'Weather', state: 'blocked', next: 'Waiting on API', whose: 'claude', updated_at: iso(-60), order: 3, link: 'https://claude.ai/project/w' },
      { id: 'chemnotes', name: 'Chem notes', state: 'idle', updated_at: iso(-300), order: 9 },
    ],
    rig: {
      lines: [
        { project: 'worldsim', job: 'gate-rerun', event: 'claim', ts: iso(-6), planned_start: iso(-5), eta_end: iso(3), holds: ['gpu', '8080'], needs_gary: 'no' },
        { project: 'worldsim', job: 'gate-rerun', event: 'start', ts: iso(-5) },
        { project: 'localllm', job: 'chest-b02', event: 'claim', ts: iso(-4), planned_start: iso(2), eta_end: iso(14), holds: ['gpu', 'fence', '8080'], needs_gary: 'approve' },
        { project: 'localllm', job: 'old-job', event: 'claim', ts: iso(-30), planned_start: iso(-29), eta_end: iso(-20), holds: ['gpu'] },
        { project: 'localllm', job: 'old-job', event: 'end', ts: iso(-21) },
      ],
      writer: null,
      last_received: null,
    },
  };
}

// A time as the page writes it, in Singapore.
const L8 = (ms) => { const p = new Date(ms + 8 * H).toISOString(); return `${p.slice(8, 10)}/${p.slice(5, 7)}/${p.slice(2, 4)} ${p.slice(11, 13)}${p.slice(14, 16)} hrs`; };

// What the board does with a press, in short (migrations 0015, 0016, 0021). It is seen when a test sets seen_at on it.
let dropId = 0;
function press(cards, name, args) {
  if (name === 'board_press') {
    const c = cards.find((x) => x.id === args.p_card), m = c && (c.matters || []).find((x) => x.text === args.p_text && (x.project || '') === args.p_project);
    if (!c || (!m && (args.p_project || c.next !== args.p_text))) return false;
    const x = { id: ++dropId, words: args.p_text, project: args.p_project, source: (m ? m.chat : c.source) || '', at: new Date().toISOString(), done: args.p_done, put_back: false, seen_by: null, seen_at: null, on_card: true };
    if (m) m.press = x.id;
    c.drops = [x, ...(c.drops || [])];
    return true;
  }
  cards.forEach((c) => {
    (c.matters || []).forEach((m) => { if (m.press === args.p_id) m.press = null; });
    c.drops = (c.drops || []).flatMap((x) => (x.id !== args.p_id ? [x] : x.seen_at ? [{ ...x, id: ++dropId, put_back: true, seen_by: null, seen_at: null }] : []));
  });
  return true;
}
function fakeSupabase(opts) {
  const calls = { signIn: [], signOut: 0, rpc: [], press: [], pressed: [] };
  let session = opts.signedIn ? { user: { id: 'u' } } : null;
  const client = {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      signInWithPassword: async (c) => {
        calls.signIn.push(c);
        if (c.password !== 'right') return { data: null, error: { message: 'Invalid login credentials' } };
        session = { user: { id: 'u' } };
        return { data: { session }, error: null };
      },
      signOut: async () => { calls.signOut++; session = null; return { error: null }; },
    },
    rpc: async (name, args) => {
      calls.rpc.push(name);
      if (!session) return { data: null, error: { code: '42501', message: 'not allowed' } };
      if (opts.member === false) return { data: null, error: { code: '42501', message: 'not allowed' } };
      if (name === 'board_me') return { data: { name: 'Gary' }, error: null };
      if (name === 'board_progress') return { data: JSON.parse(JSON.stringify(await opts.data.progress)), error: null };
      if (name === 'board_rig') return { data: opts.data.rig, error: null };
      if (name === 'board_news') return { data: opts.data.news || { latest: null }, error: null };
      if (name === 'board_relay') return opts.relayError ? { data: null, error: opts.relayError } : { data: opts.data.relay || { members: [], pairs: [], flow: [] }, error: null };
      if (name === 'board_llm') calls.rails = args && args.p_rails;
      if (name === 'board_llm') return opts.llmError ? { data: null, error: opts.llmError } : { data: { ...(opts.data.llm || { sessions: [], writer: { sent_at: null, unread: 0, more: 0 } }), ...(args.p_rails ? { rails: opts.data.rails || null } : {}) }, error: null };
      if (name === 'board_apps') return opts.appsError ? { data: null, error: opts.appsError } : { data: opts.data.apps || { apps: [], live: {} }, error: null };
      if (name === 'board_apps_arrange') {
        if (opts.save) { const answer = await opts.save(args); if (answer) return answer; }
        opts.data.apps = { ...opts.data.apps, layout: JSON.parse(JSON.stringify(args.p_layout)) };
        return { data: opts.data.apps.layout, error: null };
      }
      if (name === 'board_press' || name === 'board_drop_back') {
        calls.press.push({ ...args }); calls.pressed.push(name);
        if (opts.press) { const answer = await opts.press(name, args); if (answer) return answer; }
        return { data: { ok: press(opts.data.progress, name, args), cards: JSON.parse(JSON.stringify(opts.data.progress)) }, error: null };
      }
      return { data: null, error: { message: 'unknown' } };
    },
  };
  return { client, calls };
}

async function boot(opts) {
  const html = src('index.html').replace(/<script src="[^"]+"><\/script>\n/g, '');
  const dom = new JSDOM(html, { url: 'https://example.test/statusboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  if (opts.ua) Object.defineProperty(w.navigator, 'userAgent', { value: opts.ua });
  if (opts.sw) Object.defineProperty(w.navigator, 'serviceWorker', { value: opts.sw });
  if (opts.wide) w.matchMedia = (q) => ({ matches: /min-width/.test(q), addEventListener() {} });
  if (opts.tab) w.sessionStorage.setItem('sb-tab', opts.tab);
  w.Element.prototype.scrollIntoView = () => {}; // jsdom has no layout
  const fake = fakeSupabase(opts);
  w.supabase = { createClient: () => fake.client };
  // The clock's own timer, so a test can run it at once instead of waiting.
  const every = w.setInterval.bind(w);
  w.setInterval = (fn, ms) => { if (ms === 5e3) w.__tick = fn; if (ms === 3600e3) w.__hour = fn; return every(fn, ms); };
  w.eval(src('js/logic.js'));
  w.eval(src('js/app.js'));
  await settle();
  return { w, d: w.document, calls: fake.calls, close: () => w.close() };
}
async function page(opts, fn) {
  const p = await boot(opts);
  try { await fn(p); } finally { p.close(); }
}
const settle = () => new Promise((r) => setTimeout(r, 30));
// Text as a reader sees it: each text node a word group, joined with spaces.
function text(n) {
  const out = [];
  const walk = (x) => { if (x.nodeType === 3) out.push(x.nodeValue); else x.childNodes.forEach(walk); };
  walk(n);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

// The Rig tab's data rows, without the section headings and the short lines under them.
const DATA = 'tr:not(.sec):not(.says)';
const rowsIn = (d, ids) => [...d.querySelectorAll(ids.map((id) => `#${id} ${DATA}`).join(', '))];
const OPEN = ['r-baton', 'r-queued'];
const said = (d) => [...d.querySelectorAll('#r-table .says')].map(text).join(' | ');

test('signed out: only the sign-in form shows', () => page({ signedIn: false, data: sampleData(Date.now()) }, async ({ d }) => {
  assert.equal(d.getElementById('signin').hidden, false);
  assert.equal(d.getElementById('app').hidden, true);
}));

test('sign-in panel and header: control room parts, no Lab Book codes', () => page({ signedIn: false, data: sampleData(Date.now()) }, async ({ d }) => {
  assert.doesNotMatch(text(d.body), /\bSB\b/);
  assert.equal(d.querySelector('.code'), null);
  assert.equal(text(d.querySelector('#signin h2')), 'Sign in');
  const now = Date.now();
  assert.ok([now, now - 60e3].some((t) => text(d.getElementById('stamp')) === L8(t)), text(d.getElementById('stamp')));
}));

test('the panel clock runs by itself while signed out, and while signed in with no read', async () => {
  for (const signedIn of [false, true]) {
    await page({ signedIn, data: sampleData(Date.now()) }, async ({ w, d, calls }) => {
      const reads = calls.rpc.length, later = Date.now() + 3 * H;
      w.eval(`Date.now = () => ${later}`);
      await w.__tick();
      assert.equal(text(d.getElementById('stamp')), L8(later));
      assert.equal(calls.rpc.length, reads);
    });
  }
});

test('wrong password says so and keeps the board hidden', () => page({ signedIn: false, data: sampleData(Date.now()) }, async ({ d, calls }) => {
  d.getElementById('name').value = 'gary';
  d.getElementById('pw').value = 'wrong';
  d.getElementById('signin').dispatchEvent(new d.defaultView.Event('submit', { cancelable: true }));
  await settle();
  assert.equal(calls.signIn[0].email, 'garyaichat@travelboard.local');
  assert.equal(d.getElementById('signin-err').hidden, false);
  assert.equal(d.getElementById('app').hidden, true);
  assert.equal(d.getElementById('pw').value, '');
}));

test('sign in, then the Progress tab', () => page({ signedIn: false, data: sampleData(Date.now()) }, async ({ d, calls }) => {
  d.getElementById('name').value = 'Gary';
  d.getElementById('pw').value = 'right';
  d.getElementById('signin').dispatchEvent(new d.defaultView.Event('submit', { cancelable: true }));
  await settle();
  assert.equal(d.getElementById('app').hidden, false);
  assert.equal(text(d.getElementById('who')), 'Signed in as Gary');
  assert.ok(calls.rpc.includes('board_progress') && calls.rpc.includes('board_rig'));
  const rows = [...d.querySelectorAll('#p-live .row')];
  assert.deepEqual(rows.map((r) => r.className), ['row needs_you', 'row blocked old', 'row on_track']);
  // names are text, never markup
  assert.equal(d.querySelectorAll('#p-live img').length, 0);
  assert.match(text(rows[0]), /Job hunt <img src=x onerror=alert\(1\)>/);
  // open buttons only for claude.ai links
  assert.equal(rows[0].querySelector('a'), null);
  assert.equal(rows[1].querySelector('a').getAttribute('href'), 'https://claude.ai/project/w');
  assert.equal(text(rows[1].querySelector('a')), 'Open channel to act');
  assert.equal(text(rows[2].querySelector('a')), 'Open channel');
  assert.equal(rows[2].querySelector('a').rel, 'noopener noreferrer');
  // stale after 2 days, in the watch colour
  assert.ok(rows[1].querySelector('.meta .old'));
  assert.equal(rows[2].querySelector('.meta .old'), null);
  // idle folded
  assert.equal(d.getElementById('p-idle-wrap').hidden, false);
  assert.equal(text(d.getElementById('p-idle-sum')), 'Show idle (1)');
  assert.equal(text(d.getElementById('count-progress')), '1');
  assert.match(text(d.getElementById('p-readouts')), new RegExp(`Needs you 1 .*Blocked 1 .*Next date ${L.dstr(Date.now() + 80 * H - 8 * H)}`));
}));

// ---------- Progress tab: dropping a notice, or marking it done ----------
const cardsIn = (d, box) => [...d.querySelectorAll(`#${box} .row`)];
const areas = (d, box) => cardsIn(d, box).map((r) => text(r.querySelector('.name')));
const dropData = () => {
  const data = sampleData(Date.now());
  Object.assign(data.progress[1], { name: 'Job hunt', detail: 'Another matter stands here', source: 'morning brief' });
  data.apps = { now: new Date().toISOString(), live: {}, apps: [{ id: 'hunt', name: 'Test hunt', section: 'Lists', link: 'https://example.com/', card: 'jobhunt' }] };
  return data;
};

test('Drop: the notice moves to the Dropped section and counts nowhere', () => {
  const data = dropData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d, calls }) => {
    assert.equal(d.getElementById('p-dropped-wrap').hidden, true);
    // Done and Drop on each live card, none on an idle one
    assert.deepEqual([...d.querySelectorAll('#p-live .acts button')].map((b) => b.id), ['done-jobhunt', 'drop-jobhunt', 'done-weather', 'drop-weather', 'done-localllm', 'drop-localllm']);
    assert.equal(d.querySelectorAll('#p-idle button').length, 0);
    assert.equal(d.getElementById('drop-jobhunt').getAttribute('aria-label'), 'Drop: Job hunt, Reply to recruiter');
    assert.match(text(d.getElementById('a-list')), /Needs you/);
    d.getElementById('drop-jobhunt').click();
    assert.equal(text(d.getElementById('drop-jobhunt')), 'Dropping');
    assert.ok([...d.querySelectorAll('#p-live .acts button')].every((b) => b.disabled)); // one at a time
    await settle();
    assert.deepEqual(calls.press, [{ p_card: 'jobhunt', p_project: '', p_text: 'Reply to recruiter', p_done: false }]);
    assert.deepEqual(areas(d, 'p-live'), ['Weather', 'Local LLM']);
    assert.deepEqual(areas(d, 'p-dropped'), ['Job hunt']);
    assert.equal(text(d.getElementById('p-dropped-h')), 'Dropped (1)');
    const row = cardsIn(d, 'p-dropped')[0];
    assert.equal(row.className, 'row dropped');
    assert.match(text(row), /^Job hunt Not seen yet Reply to recruiter Another matter stands here Dropped \d\d\/\d\d\/\d\d \d{4} hrs Posted by morning brief Put back$/);
    assert.match(text(d.getElementById('p-readouts')), /^Needs you 0 Nothing waiting Blocked 1 Weather Next date None/);
    assert.equal(text(d.getElementById('count-progress')), '0');
    // the Apps tab's tile that reads the card no longer calls for him, and is no missing reading
    assert.match(text(d.getElementById('a-list')), /Test hunt Dropped You dropped its notice\. No new one yet\. Progress card, dropped /);
    assert.ok(d.querySelector('#a-list .app.off'));
    assert.doesNotMatch(text(d.getElementById('a-fresh')), /no fresh status/);
    // Undo is in his hand, and a new version's bar does not cover it
    assert.equal(d.getElementById('p-bar').hidden, false);
    assert.equal(text(d.getElementById('p-said')), 'Dropped: Job hunt');
    assert.equal(d.activeElement.id, 'p-undo');
    assert.ok(d.body.classList.contains('undoing'));
    d.getElementById('p-undo').click();
    await settle();
    assert.deepEqual(areas(d, 'p-live'), ['Job hunt', 'Weather', 'Local LLM']);
    assert.equal(d.getElementById('p-dropped-wrap').hidden, true);
    assert.equal(d.getElementById('p-bar').hidden, true);
    assert.equal(d.activeElement.id, 'drop-jobhunt');
    assert.equal(text(d.getElementById('count-progress')), '1');
  });
});

test('Dropped: seen, a new notice on the card, put back later', () => {
  const data = dropData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d }) => {
    const refresh = async () => { d.querySelector('#p-fresh button').click(); await settle(); };
    d.getElementById('drop-jobhunt').click();
    await settle();
    // the scan has seen it and put up the next matter: that one is live, the drop stays listed
    const card = data.progress[1];
    Object.assign(card.drops[0], { seen_by: 'morning <b>brief</b>', seen_at: new Date().toISOString(), on_card: false });
    Object.assign(card, { next: 'Pick a made-up date', state: 'needs_you' });
    await refresh();
    assert.deepEqual(areas(d, 'p-live'), ['Job hunt', 'Weather', 'Local LLM']);
    let row = cardsIn(d, 'p-dropped')[0];
    assert.match(text(row), /^Job hunt Seen Reply to recruiter Dropped .* hrs Posted by morning brief Seen by morning <b>brief<\/b>, \d\d\/\d\d\/\d\d \d{4} hrs Put back$/);
    // Put back after it was seen: the writer still has to hear of it, so the page says so
    row.querySelector('button').click();
    await settle();
    row = cardsIn(d, 'p-dropped')[0];
    assert.match(text(row), /^Job hunt Not seen yet Reply to recruiter Put back .* It shows again when its writer has read this, if it is still open\.$/);
    assert.equal(row.querySelector('button'), null);
    // the words are on the card again: live, and no longer in this section
    card.drops[0].on_card = true; card.next = 'Reply to recruiter';
    await refresh();
    assert.equal(d.getElementById('p-dropped-wrap').hidden, true);
    assert.ok(areas(d, 'p-live').includes('Job hunt'));
  });
});

test('Drop: a press that is not kept leaves the card and says so', () => {
  const data = dropData();
  let answer = () => ({ data: null, error: { message: 'network' } });
  return page({ signedIn: true, data, tab: 'progress', press: () => answer() }, async ({ d }) => {
    const card = () => cardsIn(d, 'p-live')[0];
    d.getElementById('drop-jobhunt').click();
    await settle();
    assert.equal(text(card().querySelector('.err')), 'The board did not answer. Try again.');
    assert.equal(d.getElementById('p-dropped-wrap').hidden, true);
    assert.equal(d.getElementById('p-bar').hidden, true);
    assert.equal(d.getElementById('drop-jobhunt').disabled, false);
    // an ok with the card unchanged is not taken for a drop
    answer = () => ({ data: { ok: true, cards: data.progress }, error: null });
    d.getElementById('drop-jobhunt').click();
    await settle();
    assert.ok(card().querySelector('.err'));
    // the card got other words since he read it: nothing dropped, and the new words are there
    data.progress[1].next = 'Something new'; answer = () => null;
    d.getElementById('drop-jobhunt').click();
    await settle();
    assert.match(text(card()), /Something new .* Not dropped: this card has just changed\. Read it again first\./);
    // the next press works, and an Undo that fails keeps its bar
    d.getElementById('drop-jobhunt').click();
    await settle();
    assert.deepEqual(areas(d, 'p-dropped'), ['Job hunt']);
    answer = () => ({ data: null, error: { message: 'network' } });
    d.getElementById('p-undo').click();
    await settle();
    assert.equal(d.getElementById('p-bar').hidden, false);
    assert.match(text(d.getElementById('p-bar')), /The board did not answer\. Try again\./);
    assert.deepEqual(areas(d, 'p-dropped'), ['Job hunt']);
  });
});

test('Drop: a read that set out before the press does not bring the card back', () => {
  const data = dropData();
  let hold = null;
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d }) => {
    const old = JSON.parse(JSON.stringify(data.progress)), real = Object.getOwnPropertyDescriptor(data, 'progress');
    Object.defineProperty(data, 'progress', { configurable: true, get: () => new Promise((r) => { hold = () => r(old); }) });
    d.querySelector('#p-fresh button').click();
    await settle();
    Object.defineProperty(data, 'progress', real);
    d.getElementById('drop-jobhunt').click();
    await settle();
    assert.deepEqual(areas(d, 'p-dropped'), ['Job hunt']);
    hold();
    await settle();
    assert.deepEqual(areas(d, 'p-dropped'), ['Job hunt']);
    assert.equal(d.getElementById('p-err').hidden, true);
  });
});

test('Done: the notice moves to a section of its own, apart from Dropped, and counts nowhere', () => {
  const data = dropData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d, calls }) => {
    const b = d.getElementById('done-jobhunt');
    assert.equal(b.getAttribute('aria-label'), 'Mark as done: Job hunt, Reply to recruiter');
    // the way in, Done beside it, Drop at the far end
    assert.deepEqual([...b.parentElement.children].map((x) => x.id.replace('-jobhunt', '')).filter((x) => x !== 'go'), ['done', 'drop']);
    b.click();
    assert.equal(text(d.getElementById('done-jobhunt')), 'Saving');
    assert.ok([...d.querySelectorAll('#p-live .acts button')].every((x) => x.disabled));
    await settle();
    assert.deepEqual([calls.pressed, calls.press], [['board_press'], [{ p_card: 'jobhunt', p_project: '', p_text: 'Reply to recruiter', p_done: true }]]);
    assert.deepEqual([areas(d, 'p-live'), areas(d, 'p-done'), areas(d, 'p-dropped')], [['Weather', 'Local LLM'], ['Job hunt'], []]);
    assert.equal(text(d.getElementById('p-done-h')), 'Done (1)');
    assert.equal(d.getElementById('p-dropped-wrap').hidden, true);
    assert.equal(d.getElementById('p-done-over-wrap').hidden, true);
    const row = cardsIn(d, 'p-done')[0];
    assert.equal(row.className, 'row done');
    assert.match(text(row), /^Job hunt Not seen yet Reply to recruiter Another matter stands here Done \d\d\/\d\d\/\d\d \d{4} hrs Posted by morning brief Put back$/);
    assert.equal(text(d.getElementById('count-progress')), '0');
    assert.match(text(d.getElementById('a-list')), /Test hunt Done You marked its notice done\. No new one yet\. Progress card, done /);
    assert.doesNotMatch(text(d.getElementById('a-fresh')), /no fresh status/);
    assert.equal(text(d.getElementById('p-said')), 'Done: Job hunt');
    assert.equal(d.activeElement.id, 'p-undo');
    d.getElementById('p-undo').click();
    await settle();
    assert.deepEqual(areas(d, 'p-live'), ['Job hunt', 'Weather', 'Local LLM']);
    assert.equal(d.getElementById('p-done-wrap').hidden, true);
    assert.equal(d.getElementById('p-bar').hidden, true);
    assert.equal(d.activeElement.id, 'done-jobhunt');
    // one of each: each in its own section
    d.getElementById('done-jobhunt').click();
    await settle();
    d.getElementById('drop-weather').click();
    await settle();
    assert.deepEqual([areas(d, 'p-done'), areas(d, 'p-dropped')], [['Job hunt'], ['Weather']]);
    assert.equal(text(d.getElementById('p-said')), 'Dropped: Weather');
  });
});

test('Done: one that is over folds, and can be put back from there', () => {
  const data = dropData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d }) => {
    const refresh = async () => { d.querySelector('#p-fresh button').click(); await settle(); };
    d.getElementById('done-jobhunt').click();
    await settle();
    // seen, but the card has nothing new: it stays in view, with the card's small text
    const card = data.progress[1];
    Object.assign(card.drops[0], { seen_by: 'morning brief', seen_at: new Date().toISOString() });
    await refresh();
    assert.deepEqual(areas(d, 'p-done'), ['Job hunt']);
    // the next matter is up: this one folds
    Object.assign(card.drops[0], { on_card: false }); card.next = 'Pick a made-up date';
    await refresh();
    assert.deepEqual([areas(d, 'p-done'), areas(d, 'p-done-over')], [[], ['Job hunt']]);
    assert.equal(text(d.getElementById('p-done-h')), 'Done (1)');
    assert.equal(text(d.getElementById('p-done-over-sum')), 'Show earlier (1)');
    assert.equal(d.getElementById('p-done-over-wrap').open, false);
    // put back: the writer has to hear of it, so it is in view again and still under Done
    cardsIn(d, 'p-done-over')[0].querySelector('button').click();
    await settle();
    assert.deepEqual([areas(d, 'p-done'), areas(d, 'p-done-over'), areas(d, 'p-dropped')], [['Job hunt'], [], []]);
    assert.match(text(cardsIn(d, 'p-done')[0]), /Not seen yet Reply to recruiter Put back /);
  });
});

test('Done: a press that is not kept leaves the card and says so', () => {
  const data = dropData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d }) => {
    data.progress[1].next = 'Something new';
    d.getElementById('done-jobhunt').click();
    await settle();
    assert.match(text(cardsIn(d, 'p-live')[0]), /Something new .* Not marked done: this card has just changed\. Read it again first\./);
    assert.equal(d.getElementById('p-done-wrap').hidden, true);
    assert.equal(d.activeElement.id, 'done-jobhunt');
  });
});

// One card with four matters of three chats, one of them a line written the old way.
const manyData = () => {
  const data = dropData(), at = new Date(Date.now() - H).toISOString(), old = new Date(Date.now() - 74 * H).toISOString();
  const m = (id, text, over) => ({ id, old: false, text, detail: '', project: '', chat: 'Chat 50', whose: 'gary', state: 'needs_you', due: null, updated_at: at, press: null, ...over });
  Object.assign(data.progress[1], { matters: [
    m(0, 'Reply to recruiter', { old: true, chat: 'morning brief', detail: 'Another matter stands here' }),
    m(7, 'Pick a <b>sample</b> day', { due: '2027-01-15', project: 'Filter' }),
    m(8, 'The sample runs go on', { chat: 'Chat 49', whose: 'claude', state: 'on_track', updated_at: old }),
    m(9, 'The sample key is missing', { whose: 'claude', state: 'blocked' })] });
  return data;
};

test('several matters on a card: each with its chat and its own Done and Drop, and a press leaves the others', () => {
  const data = manyData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d, calls }) => {
    const card = () => cardsIn(d, 'p-live')[0], parts = () => [...card().querySelectorAll('.matter')];
    assert.equal(card().className, 'row many');
    assert.deepEqual(parts().map((x) => x.className), ['matter needs_you', 'matter needs_you', 'matter blocked', 'matter on_track old']);
    assert.match(text(card()), /^Job hunt Needs you Filter Pick a <b>sample<\/b> day Your move Due 15\/01\/27 Updated .* by Chat 50 Done Drop Reply to recruiter Another matter stands here Your move Updated .* by morning brief Done Drop The sample key is missing Blocked Claude's move .* by Chat 50 Done Drop The sample runs go on Claude's move Updated .*, 3 d ago by Chat 49 Done Drop$/);
    assert.equal(d.querySelector('#p-live b'), null);
    assert.ok(card().querySelector('.ptag.k6')); // Filter's own plate
    assert.deepEqual([...card().querySelectorAll('.did')].map((b) => [b.id, b.getAttribute('aria-label')]), [['done-jobhunt-7', 'Mark as done: Job hunt, Pick a <b>sample</b> day'],
      ['done-jobhunt', 'Mark as done: Job hunt, Reply to recruiter'], ['done-jobhunt-9', 'Mark as done: Job hunt, The sample key is missing'], ['done-jobhunt-8', 'Mark as done: Job hunt, The sample runs go on']]);
    assert.match(text(d.getElementById('p-readouts')), /^Needs you 2 Job hunt Blocked 2 Job hunt and 1 other project Next date 15\/01\/27 Job hunt/);
    assert.equal(text(d.getElementById('count-progress')), '2');
    assert.match(text(d.getElementById('a-list')), /Needs you Filter: Pick a <b>sample<\/b> day 3 more on the Progress card, /);

    d.getElementById('done-jobhunt-7').click();
    await settle();
    assert.deepEqual(calls.press, [{ p_card: 'jobhunt', p_project: 'Filter', p_text: 'Pick a <b>sample</b> day', p_done: true }]);
    assert.deepEqual(parts().map((x) => x.querySelector('.did').id), ['done-jobhunt', 'done-jobhunt-9', 'done-jobhunt-8']);
    assert.match(text(cardsIn(d, 'p-done')[0]), /^Job hunt Not seen yet Filter Pick a <b>sample<\/b> day Done .* Posted by Chat 50 Put back$/);
    assert.equal(text(d.getElementById('count-progress')), '1');
    assert.match(text(d.getElementById('a-list')), /Needs you Reply to recruiter 2 more on the Progress card, /);
    d.getElementById('p-undo').click();
    await settle();
    assert.equal(parts().length, 4);
    assert.equal(d.activeElement.id, 'done-jobhunt-7');

    // one left: the card is that matter. None left: the card is only under Done and Dropped
    for (const id of ['drop-jobhunt-7', 'done-jobhunt', 'done-jobhunt-8']) { d.getElementById(id).click(); await settle(); }
    const left = d.getElementById('done-jobhunt-9').closest('.row');
    assert.deepEqual([left.className, text(left.querySelector('.next'))], ['row blocked', 'The sample key is missing']);
    d.getElementById('done-jobhunt-9').click();
    await settle();
    assert.deepEqual([areas(d, 'p-live'), areas(d, 'p-done').length, areas(d, 'p-dropped')], [['Weather', 'Local LLM'], 3, ['Job hunt']]);
    assert.equal([...d.querySelectorAll('#p-idle .name')].some((n) => text(n) === 'Job hunt'), false);
  });
});

test('several matters: a press that is not kept says so on its own matter', () => {
  const data = manyData();
  return page({ signedIn: true, data, tab: 'progress' }, async ({ d }) => {
    data.progress[1].matters[1].text = 'Other words';
    d.getElementById('done-jobhunt-7').click();
    await settle();
    const [first, second] = d.querySelectorAll('#p-live .row.many .matter');
    assert.match(text(first), /Other words .* Not marked done: this card has just changed\. Read it again first\./);
    assert.equal(second.querySelector('.err'), null);
    assert.equal(d.activeElement.id, 'done-jobhunt-7');
  });
});

test('Drop: a refused sign-in signs out', () => page({ signedIn: true, data: dropData(), tab: 'progress', press: () => ({ data: null, error: { code: '42501', message: 'not allowed' } }) }, async ({ d, calls }) => {
  d.getElementById('drop-jobhunt').click();
  await settle();
  assert.equal(calls.signOut, 1);
  assert.equal(d.getElementById('signin').hidden, false);
}));

test('Rig tab: live bookings, needs you, finished folded, writer note', () => page({ signedIn: true, data: sampleData(Date.now()) }, async ({ d }) => {
  d.getElementById('tab-rig').click();
  assert.equal(d.getElementById('panel-rig').hidden, false);
  assert.equal(d.getElementById('panel-progress').hidden, true);
  const trs = rowsIn(d, OPEN);
  assert.equal(trs.length, 2);
  assert.match(text(trs[0]), /World Sim gate-rerun \d h of the 8 h booked Time up to .* hrs, not work done gpu, 8080 .*Running Overlaps chest-b02 Unknown Sends no signal 3 h No/);
  assert.match(text(trs[1]), /Local LLM chest-b02 .*Booked Waits for you .*Approve/);
  assert.ok(trs[1].querySelector('.warn')); // overlaps gate-rerun on gpu
  assert.equal(trs[0].querySelectorAll('td').length, 11);
  assert.equal(trs[0].querySelector('td').dataset.l, 'Project');
  assert.equal(text(d.getElementById('r-done-sum')), 'Finished 1 Show');
  assert.match(text(d.getElementById('r-note')), /not sending the board here yet/);
  // the Rig count is live bookings (2), in the needs-you colour because chest-b02 waits on Gary
  assert.equal(text(d.getElementById('count-rig')), '2');
  assert.equal(d.getElementById('count-rig').classList.contains('info'), false);
  assert.match(d.getElementById('count-rig').title, /2 live bookings, 1 waiting on you/);
  assert.match(text(d.getElementById('r-readouts')), /Rig now gate-rerun World Sim/);
  // no figures from the rig yet: both drives say not read
  assert.match(text(d.getElementById('r-disks')), /^D: free not read Not sent yet E: free not read Not sent yet$/);
  // headings in the order the rig page uses
  assert.deepEqual([...d.querySelectorAll('#r-table thead th')].map(text),
    ['Project', 'Job or session', 'Holds', 'Booked at', 'Start', 'Expected end', 'Actual end', 'Status', 'Last seen alive', 'Free in', 'Needs you']);
  // a live job shows its expected end and has no actual end yet
  const col = (tr, l) => [...tr.querySelectorAll('td')].find((td) => td.dataset.l === l);
  trs.forEach((tr) => {
    assert.match(text(col(tr, 'Expected end')), /hrs$/);
    assert.equal(text(col(tr, 'Actual end')), 'Not yet');
  });
}));

test('Rig tab: last seen alive in each state', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  const job = (name, started) => [
    { project: 'localllm', job: name, event: 'claim', ts: m(-300), planned_start: m(started ? -240 : 60), eta_end: m(120), holds: ['gpu'] },
    ...(started ? [{ project: 'localllm', job: name, event: 'start', ts: m(-240) }] : [])];
  const sig = (name, min, state, progress) => ({ project: 'localllm', job: name, state, ts: m(min), ...(progress ? { progress } : {}) });
  data.rig = { now: m(0), last_received: null, writer: { pushed_at: m(-9), alive_at: m(-1) },
    lines: [...job('pilot', true), ...job('crashed', true), ...job('by-hand', true), ...job('next-up', false),
      { project: 'localllm', job: 'over', event: 'claim', ts: m(-300) }, { project: 'localllm', job: 'over', event: 'end', ts: m(-200) }],
    alive: [sig('pilot', -3, 'running', '1 of 4 <b>months</b>'), sig('crashed', -32, 'running', '2 of 4 months'), sig('next-up', -4, 'waiting'), sig('over', -2, 'running')] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const seen = () => Object.fromEntries(rowsIn(d, OPEN).map((tr) => [text(tr.querySelector('.job')), text(tr.querySelector('td.alive'))]));
    let s = seen();
    assert.match(s.pilot, /^3 min ago \d{4} hrs$/);
    assert.match(s.crashed, /^No sign of life Last seen \d\d\/\d\d\/\d\d \d{4} hrs$/);
    // a count stands with its bar, under the job's name; it is text, never markup
    assert.deepEqual([...d.querySelectorAll('#r-baton .prog b')].map((b) => b.textContent), ['1 of 4 <b>months</b>', '2 of 4 months', '4 h of the 6 h booked']);
    assert.equal(s['by-hand'], 'Unknown Sends no signal');
    assert.match(s['next-up'], /^4 min ago \d{4} hrs, in the queue$/);
    assert.equal(d.querySelector('#r-table td.alive').dataset.l, 'Last seen alive');
    assert.match(text(d.getElementById('r-table')), /not that it is getting anywhere/);
    assert.equal(text(d.getElementById('r-note')), '');
    // the card on top says it too
    assert.match(text(d.getElementById('r-readouts')), /^Rig now 3 jobs pilot, Local LLM, seen 3 min ago crashed, Local LLM, no sign of life by-hand, Local LLM /);
    // a finished job says nothing there, whatever signal was left behind
    assert.equal(d.querySelectorAll('#r-done td').length, 11);
    assert.equal(text(d.querySelector('#r-done td[data-l="Last seen alive"]')), '');
    assert.equal(d.querySelector('#r-done td.alive'), null);

    // the runner removed pilot's file, and one crashed job is alone on the rig
    data.rig.lines = [...job('crashed', true), ...job('pilot', false)];
    data.rig.alive = [sig('crashed', -32, 'running')];
    d.querySelector('#r-fresh button').click();
    await settle();
    assert.equal(seen().pilot, 'Unknown Sends no signal');
    const card = d.querySelector('#r-readouts .readout');
    assert.equal(text(card), 'Rig now crashed Local LLM, no sign of life');
    assert.ok(card.classList.contains('r-stop'));

    // the rig itself stopped sending 40 minutes ago: say that, and call no live job dead
    data.rig.lines = [...job('crashed', true), ...job('pilot', true)];
    data.rig.writer = { pushed_at: m(-45), alive_at: m(-40) };
    data.rig.alive = [sig('crashed', -80, 'running'), sig('pilot', -43, 'running')];
    d.querySelector('#r-fresh button').click();
    await settle();
    s = seen();
    assert.match(s.pilot, /^Rig not sending Last seen /);
    assert.match(s.crashed, /^No sign of life /);
    assert.match(text(d.getElementById('r-note')), /last sent its alive signals .* can't tell which jobs are still open/);

    // over 2 hours: the older note covers it, so only one note shows
    data.rig.writer = { pushed_at: m(-200), alive_at: m(-200) };
    d.querySelector('#r-fresh button').click();
    await settle();
    assert.equal(d.querySelectorAll('#r-note .note').length, 1);
    assert.match(text(d.getElementById('r-note')), /has not sent the board for 3 h/);
  });
});

test('Rig tab: every project has its name on a plate, in Baton, Queued and Finished', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  const claim = (project, job, from, to) => ({ project, job, event: 'claim', ts: m(-300), planned_start: m(from), eta_end: m(to), holds: ['heavy'], needs_gary: 'no' });
  data.rig = { now: m(0), last_received: null, writer: { pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1) }, alive: [], lines: [
    claim('nursery', 'made-up-a', -60, 60), { project: 'nursery', job: 'made-up-a', event: 'start', ts: m(-60) },
    claim('localllm', 'made-up-b', 70, 80), claim('worldsim', 'made-up-c', 90, 100), claim('aichat', 'made-up-d', 110, 120), claim('stock-watch', 'made-up-e', 130, 140),
    claim('weather', 'made-up-f', -200, -180), { project: 'weather', job: 'made-up-f', event: 'end', ts: m(-180), rc: 0 },
  ], sessions: [{ project: 'aichat', session: 'made-up-s', step: '1', state: 'running', started: m(-50), ts: m(-2), waits_for: 'nursery/made-up-a' }] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const plates = (id) => rowsIn(d, [id]).map((tr) => { const t = tr.querySelector('.ptag'); return [text(t), t.className]; });
    assert.deepEqual(plates('r-baton'), [['Nursery', 'ptag k2']]);
    assert.deepEqual(plates('r-queued'), [['Local LLM', 'ptag k0'], ['World Sim', 'ptag k1'], ['AI Chat', 'ptag k3'], ['Stock Watch', 'ptag k10']]);
    assert.deepEqual(plates('r-done'), [['Weather', 'ptag k4']]);
    assert.match(text(d.getElementById('r-baton')), /AI Chat: Claude session, made-up-s step 1/);
    assert.match(text(d.getElementById('r-readouts')), /made-up-a Nursery/);
  });
});

test('Rig tab: Claude sessions in each state, in the jobs table', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  const ses = (session, state, min, over) => ({ project: 'localllm', session, step: 'P2-S15', state, started: m(-90), ts: m(min), ...over });
  data.rig = { now: m(0), last_received: null, writer: { pushed_at: m(-9), alive_at: m(-1), sessions_at: m(-1) }, lines: [], alive: [], sessions: [
    ses('a-done', 'finished', -20, { ended: m(-20), next: 'Read the report' }), ses('b-broke', 'failed', -10, { ended: m(-10) }),
    ses('c-run', 'running', -3, { progress: '3 of 8 files' }), ses('d-dead', 'running', -30), ses('e-queued', 'queued', -2),
    ses('f-job', 'waiting_job', -2, { waits_for: 'vault-rebuild' }), ses('g-chat', 'waiting_chat', -400, { next: 'Local LLM chat' }),
    ses('h-you', 'needs_gary', -500, { next: '<a href="https://evil.example">https://evil.example</a>' })] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const T = '\\d\\d/\\d\\d/\\d\\d \\d{4} hrs', tag = 'Claude session Step P2-S15';
    const rows = (id) => rowsIn(d, id === 'r-table' ? OPEN : [id]).map((tr) => Object.fromEntries([...tr.querySelectorAll('td')].map((td) => [td.dataset.l, text(td)])));
    const like = (row, want) => {
      const all = { Project: 'Local LLM', Holds: '', 'Booked at': '', Started: T, 'Expected end': '', 'Actual end': 'Not yet', 'Last seen alive': '', 'Free in': '', 'Needs you': 'No', ...want };
      assert.deepEqual(Object.keys(row).sort(), Object.keys(all).sort());
      for (const k of Object.keys(all)) assert.match(row[k], new RegExp('^' + all[k] + '$'), `${all.Session} ${k}`);
    };
    const r = rows('r-table');
    assert.equal(r.length, 6);
    like(r[2], { Session: `h-you ${tag}`, Status: 'Waiting for you Open next: <a href="https://evil.example">https://evil.example</a>', 'Last seen alive': `Updated ${T}`, 'Needs you': 'Yes' });
    like(r[1], { Session: `d-dead ${tag}`, Status: 'Running', 'Last seen alive': `No sign of life Last seen ${T}` });
    like(r[0], { Session: `c-run ${tag} 3 of 8 files The session's own count`, Status: 'Running', 'Last seen alive': '3 min ago \\d{4} hrs' });
    like(r[4], { Session: `f-job ${tag}`, Status: 'Waiting for a job Waits for vault-rebuild', 'Last seen alive': '2 min ago \\d{4} hrs' });
    like(r[5], { Session: `g-chat ${tag}`, Status: 'Waiting for a chat Open next: Local LLM chat', 'Last seen alive': `Updated ${T}` });
    like(r[3], { Session: `e-queued ${tag}`, Status: 'Queued', 'Last seen alive': '2 min ago \\d{4} hrs' });
    const e = rows('r-done');
    assert.equal(e.length, 2);
    like(e[0], { Session: `b-broke ${tag}`, Status: 'Failed', 'Actual end': T });
    like(e[1], { Session: `a-done ${tag}`, Status: 'Finished Open next: Read the report', 'Actual end': T });
    assert.equal(text(d.getElementById('r-done-sum')), 'Finished 2, 1 failed Show');
    assert.equal(d.getElementById('r-done').hidden, true);
    assert.ok(d.querySelector('#r-done .st.s-stale')); // Failed stays red
    // one table, and no second list
    assert.equal(d.querySelectorAll('#panel-rig table').length, 1);
    assert.equal(d.querySelectorAll('#panel-rig h2').length, 0);
    assert.equal(d.querySelectorAll('#r-table a, #r-done a').length, 0); // text, never a link
    // sessions count in Needs you and the tab; the rig stays free beside them
    assert.match(text(d.getElementById('r-readouts')), /^Rig now Free Nothing booked Claude session c-run is running Free from Now No live bookings left Needs you 1 h-you$/);
    const c = d.getElementById('count-rig');
    assert.equal(text(c), '6');
    assert.equal(c.className, 'count');
    assert.equal(c.title, '0 live bookings, 6 Claude sessions, 1 waiting on you');
    assert.equal(text(d.getElementById('r-note')), '');

    // the rig stopped sending 40 minutes ago
    data.rig.writer = { pushed_at: m(-45), alive_at: m(-40), sessions_at: m(-40) };
    data.rig.sessions = [ses('c-run', 'running', -43), ses('g-chat', 'waiting_chat', -400), ses('a-done', 'finished', -60, { ended: m(-60) }), ses('no-end', 'failed', -70)];
    d.querySelector('#r-fresh button').click();
    await settle();
    const q = rows('r-table'), p = rows('r-done');
    like(q[0], { Session: `c-run ${tag}`, Status: 'Running', 'Last seen alive': `Rig not sending Last seen ${T}` });
    like(q[1], { Session: `g-chat ${tag}`, Status: 'Waiting for a chat', 'Last seen alive': `Updated ${T}` });
    like(p[1], { Session: `no-end ${tag}`, Status: `Failed Last seen ${T}`, 'Actual end': 'Not given' });
    assert.match(text(d.getElementById('r-note')), /can't tell which Claude sessions are still open/);
    assert.ok(c.classList.contains('info')); // nothing waits on Gary now

    // the rig dropped the files: nothing is left of them
    data.rig.sessions = [];
    d.querySelector('#r-fresh button').click();
    await settle();
    assert.deepEqual([rowsIn(d, OPEN).length, said(d), text(d.getElementById('r-queued'))], [0, 'Nothing was running when the rig last sent.', 'Queued 0 waiting']);
    assert.equal(d.getElementById('r-done'), null);
    assert.ok(c.classList.contains('zero'));
    assert.equal(text(d.getElementById('r-note')), '');
  });
});

// Gary, 26/12/26: "i suggest to have 3 sections. Baton, queued and finished (collapsed)".
test('Rig tab: three sections in one table, Finished folded until he opens it', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  const book = (job, start, holds, claimed) => ({ project: 'localllm', job, event: 'claim', ts: m(claimed), planned_start: m(start), eta_end: m(start + 60), holds });
  const ses = (session, state, over) => ({ project: 'localllm', session, step: '2', worker: 'claude-rig', state, started: m(-30), since: m(-5), ts: m(-1), ...over });
  data.rig = { now: m(0), writer: { pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1), workers_at: m(-1) },
    alive: [{ project: 'localllm', job: 'chest', state: 'running', ts: m(-1) }],
    lines: [book('chest', -20, ['gpu'], -40), { project: 'localllm', job: 'chest', event: 'start', ts: m(-20) }, book('timed', 40, ['gpu'], -10),
      book('old', -300, ['gpu'], -310), { project: 'localllm', job: 'old', event: 'end', ts: m(-200), rc: 1 }],
    sessions: [ses('CH-1', 'waiting_job', { waits_for: 'localllm/chest' }), ses('RB-1', 'running'), ses('UI-1', 'waiting_chat', { waits_for: 'UI-1: look' }), ses('P2-S14g', 'queued', { waits_for: 'claude-rig, busy with RB-1' })],
    workers: [] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const names = (id) => rowsIn(d, [id]).map((tr) => (tr.querySelector('.work') || tr.querySelector('.job')).textContent);
    assert.equal(d.querySelectorAll('#panel-rig table').length, 1);
    // each heading spans the whole table
    const heads = [...d.querySelectorAll('#r-table .sec th')];
    assert.deepEqual(heads.map(text), ['Baton 1 job and 1 session running', 'Queued 3 waiting', 'Finished 1, 1 failed Show']);
    heads.forEach((h) => assert.equal(h.colSpan, d.querySelectorAll('#r-table thead th').length));
    // Baton holds what runs and nothing else; CH-1 names chest, so it is in chest's row
    assert.deepEqual(names('r-baton'), ['chest', 'RB-1, step 2']);
    assert.deepEqual(names('r-queued'), ['P2-S14g, step 2', 'timed', 'UI-1, step 2']);
    assert.match(text(rowsIn(d, ['r-baton'])[0]), /chest 20 min of the 1 h booked Time, not work done claude-rig, CH-1 step 2 /);
    assert.match(text(rowsIn(d, ['r-queued'])[0]), /Queued Waits for claude-rig, busy with RB-1/);
    assert.match(text(rowsIn(d, ['r-queued'])[1]), /Booked Waits for chest/);

    // Finished opens on a press and stays as he left it when the board reads again
    const fold = () => d.getElementById('r-done-sum');
    const state = () => [d.getElementById('r-done').hidden, fold().getAttribute('aria-expanded'), text(fold())];
    const again = async () => { d.querySelector('#r-fresh button').click(); await settle(); };
    assert.deepEqual(state(), [true, 'false', 'Finished 1, 1 failed Show']);
    fold().click();
    assert.deepEqual(state(), [false, 'true', 'Finished 1, 1 failed Hide']);
    fold().focus();
    await again();
    assert.deepEqual(state(), [false, 'true', 'Finished 1, 1 failed Hide']);
    assert.equal(d.activeElement, fold()); // a keyboard user keeps their place
    fold().click();
    await again();
    assert.equal(state()[0], true);

    // sessions only: the rig is free, and the card names who is working beside that
    data.rig.lines = [];
    data.rig.alive = [];
    data.rig.sessions = [ses('RB-1', 'running'), ses('RT-1', 'running', { worker: undefined }), ses('dead', 'running', { ts: m(-60) })];
    await again();
    assert.equal(text(d.querySelector('#r-readouts .readout')), 'Rig now Free Nothing booked claude-rig is on RB-1 Claude session RT-1 is running');
    assert.equal(text(d.querySelector('#r-baton .sec')), 'Baton 2 sessions running, 1 with no sign of life');
    assert.equal(d.getElementById('r-done-sum'), null);

    // the rig went down 20 minutes ago (26/12/26, its first crash): nothing is called running
    data.rig.writer = { pushed_at: m(-21), alive_at: m(-20), sessions_at: m(-20), workers_at: m(-20) };
    data.rig.sessions = [ses('RB-1', 'running', { ts: m(-22) })];
    await again();
    assert.equal(text(d.querySelector('#r-baton .sec')), 'Baton not known, 1 session open when the rig last sent');
    assert.equal(text(d.querySelector('#r-readouts .readout')), 'Rig now Free Nothing booked');
    data.rig.sessions = [];
    await again();
    assert.equal(text(d.querySelector('#r-baton .sec')), 'Baton not known, the rig has stopped sending');
    assert.equal(said(d), 'Nothing was running when the rig last sent.');
  });
});

// Gary, 26/12/26: "claude-rig gets its own separate line", and World Sim's rig threads theirs.
test('Rig tab: a line per piece of rig work says who has the baton and since when', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const hrs = (min) => { const p = new Date(now + min * 60e3 + 8 * H).toISOString(); const day = (x) => new Date(x + 8 * H).toISOString().slice(0, 10); return (day(now + min * 60e3) === day(now) ? '' : `${p.slice(8, 10)}/${p.slice(5, 7)}/${p.slice(2, 4)} `) + `${p.slice(11, 13)}${p.slice(14, 16)} hrs`; };
  const data = sampleData(now);
  const line = (session, state, over) => ({ project: 'localllm', session, step: '3a', worker: 'claude-rig', state, started: m(-90), ts: m(-2), since: m(-22), ...over });
  data.rig = { now: m(0), last_received: null, writer: { pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1), workers_at: m(-1) }, alive: [],
    lines: [{ project: 'localllm', job: 'ui2-live-2', event: 'claim', ts: m(-30), planned_start: m(20), eta_end: m(80), holds: ['gpu', 'fence', '8080'] }],
    sessions: [
      line('UI-2', 'running'), line('UI-3', 'queued', { start_by: m(5) }), line('UI-4', 'queued', { start_by: m(-9) }),
      line('UI-5', 'waiting_job', { waits_for: 'localllm/ui2-live-2' }), line('UI-1', 'waiting_chat', { waits_for: 'UI-1: is the button right?' }),
      line('CH-1', 'needs_gary', { waits_for: 'open the Chrome window' }), line('RT-1', 'finished', { ended: m(-22), next: 'Open CH-1' }),
      line('rig-tidy', 'running', { project: 'worldsim', worker: 'World Sim rig', step: 'pytest', ts: m(-300), signs: false, progress: '4 of 5' })],
    workers: [{ project: 'localllm', worker: 'claude-rig', ts: m(-3), next_look: m(2) }] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const rows = (id) => Object.fromEntries(rowsIn(d, id === 'r-table' ? OPEN : [id]).filter((tr) => tr.classList.contains('ses')).map((tr) => {
      const c = Object.fromEntries([...tr.querySelectorAll('td')].map((td) => [td.dataset.l, text(td)]));
      return [c.Session, c];
    }));
    const r = rows('r-table');
    const since = `Since ${hrs(-22)} (22 min)`;
    const st = (k) => r[k].Status;
    // the worker first, then the piece of work and its step
    assert.deepEqual(Object.keys(r).sort(), ['UI-1', 'UI-2', 'UI-3', 'UI-4', 'UI-5', 'CH-1'].map((s) => `claude-rig ${s}, step 3a Claude session`).concat("World Sim rig rig-tidy, step pytest Claude session 4 of 5 The session's own count, written " + hrs(-300)).sort());
    const k = (s) => `claude-rig ${s}, step 3a Claude session`;
    assert.equal(st(k('UI-2')), `Working ${since}`);
    assert.equal(st(k('UI-3')), `Queued ${since} Starts by ${hrs(5)}`);
    assert.equal(st(k('UI-4')), `Queued ${since} Not started by ${hrs(-9)}`);
    assert.equal(st(k('UI-5')), `Waiting for a job Waits for localllm/ui2-live-2 ${since}`);
    assert.equal(st(k('UI-1')), `With a chat UI-1: is the button right? ${since}`);
    assert.equal(st(k('CH-1')), `Waiting for you For you: open the Chrome window ${since}`);
    assert.equal(r[k('CH-1')]['Needs you'], 'Yes');
    // nothing signs World Sim's line, and it is 5 hours old: it says when, never "No sign of life"
    const ws = r["World Sim rig rig-tidy, step pytest Claude session 4 of 5 The session's own count, written " + hrs(-300)];
    assert.equal(ws.Project, 'World Sim');
    assert.equal(ws.Status, `Working ${since}`);
    assert.match(ws['Last seen alive'], /^Updated \d\d\/\d\d\/\d\d \d{4} hrs$/);
    // the time it ended says it all for a finished one
    assert.equal(rows('r-done')[k('RT-1')].Status, `Finished Open next: Open CH-1 Last seen ${L8(now - 2 * 60e3)}`);
    // claude-rig has work in hand, so no idle line
    assert.equal(said(d), '');

    const again = async () => { d.querySelector('#r-fresh button').click(); await settle(); return said(d); };
    data.rig.sessions = [line('UI-1', 'waiting_chat')];
    assert.equal(await again(), `Nothing is running now. | claude-rig idle, last looked ${hrs(-3)}`);
    data.rig.workers = [{ project: 'localllm', worker: 'claude-rig <b>', ts: m(-40) }];
    assert.equal(await again(), `Nothing is running now. | claude-rig <b> has not looked for work since ${hrs(-40)}.`);
    assert.ok(d.querySelector('#r-queued .says .late'));
    assert.equal(d.querySelectorAll('#r-baton .says').length, 1); // its looks are no business of Baton's
    data.rig.sessions = [line('UI-3', 'queued', { worker: undefined })];
    assert.match(await again(), /, so its queued work may not start\.$/);
    data.rig.writer.workers_at = m(-38);
    data.rig.sessions = [];
    assert.match(await again(), /last looked .* The rig has stopped sending/);
    data.rig.workers = undefined; // a database without the new part
    assert.equal(await again(), 'Nothing is running now.');
  });
});

test('Rig tab: two jobs side by side, and a job past its end', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  const run = (project, job, holds, eta) => [{ project, job, event: 'claim', ts: m(-90), planned_start: m(-60), eta_end: m(eta), holds }, { project, job, event: 'start', ts: m(-60), eta_end: m(eta) }];
  data.rig = { now: m(0), writer: { pushed_at: m(-1), alive_at: m(-1) }, sessions: [],
    alive: [{ project: 'localllm', job: 'chest', state: 'running', ts: m(-3) }],
    lines: [...run('localllm', 'chest', ['gpu', 'fence', '8080', 'heavy-ok'], 200), ...run('worldsim', 'pytest', ['heavy'], 10)] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const cards = () => [...d.querySelectorAll('#r-readouts .readout')];
    const at = (min) => new Date(now + min * 60e3 + 8 * H).toISOString().slice(11, 16).replace(':', '');
    assert.equal(text(cards()[0]), 'Rig now 2 jobs chest, Local LLM, seen 3 min ago pytest, World Sim');
    assert.match(text(cards()[1]), new RegExp(`^Free from ${at(200)} hrs `));
    const rows = () => rowsIn(d, OPEN).map(text);
    assert.equal(rows().length, 2);
    assert.ok(rows().every((r) => / Running /.test(r) && !/Overlaps/.test(r)));
    assert.match(rows()[0], /gpu, fence, 8080, heavy-ok/);
    const again = async () => { d.querySelector('#r-fresh button').click(); await settle(); };

    // one of the two lost: the card turns red and says which
    data.rig.alive[0].ts = m(-30);
    await again();
    assert.ok(cards()[0].classList.contains('r-stop'));
    assert.match(text(cards()[0]), /chest, Local LLM, no sign of life pytest, World Sim$/);

    // the same pair without heavy-ok is a real clash, on both rows
    data.rig.lines = [...run('localllm', 'timed', ['gpu'], 200), ...run('worldsim', 'pytest', ['heavy'], 10)];
    await again();
    assert.match(rows()[0], /Overlaps pytest/);
    assert.match(rows()[1], /Overlaps timed/);

    // still running past its expected end: the rig is not called free
    data.rig.lines = run('worldsim', 'pytest', ['heavy'], -10);
    await again();
    assert.equal(text(cards()[0]), 'Rig now pytest World Sim');
    assert.equal(text(cards()[1]), 'Free from Not known pytest is 10 min late');
    assert.match(rows()[0], /Running 1 h, 10 min late 50 min was booked\. .* Not known 10 min late No$/);
    assert.doesNotMatch(text(d.getElementById('r-baton')), /\bover\b/);
    data.rig.lines = [];
    await again();
    assert.equal(text(cards()[1]), 'Free from Now No live bookings left');
  });
});

// Gary, 25/12/26: "isnt there a failed job a couple hours ago?"
test('Rig tab: failures show, jobs by exit code and sessions that started again', () => {
  const now = Date.now();
  const at = (h) => new Date(now + h * H).toISOString();
  const data = sampleData(now);
  const job = (name, h, end) => [{ project: 'localllm', job: name, event: 'start', ts: at(h - 1), eta_end: at(h + 1), holds: ['gpu'] }, { project: 'localllm', job: name, event: 'end', ts: at(h), ...end }];
  const ses = (over) => ({ project: 'localllm', session: 'RT-1', started: at(-4), ...over });
  data.rig = { now: at(0), writer: { pushed_at: at(0), alive_at: at(0), sessions_at: at(0) }, alive: [],
    lines: [...job('rt1-check', -2, { rc: 1 }), ...job('fine', -3, { rc: 0 }), ...job('no-code', -5, {})],
    sessions: [ses({ step: '1', state: 'failed', ts: at(-2.5), ended: at(-2.5), next: 'The chat reads the log.' }), ses({ step: '3', state: 'running', ts: at(0) })] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const rows = (id) => rowsIn(d, id === 'r-table' ? OPEN : [id]).map((tr) => [text(tr.querySelector('.job')), text(tr.querySelector('td[data-l="Status"]'))]);
    assert.deepEqual(rows('r-table'), [['RT-1', 'Running']]);
    assert.deepEqual(rows('r-done'), [['rt1-check', 'Failed Exit code 1'], ['RT-1', 'Failed Note: The chat reads the log.'], ['fine', 'Done'], ['no-code', 'Done']]);
    assert.equal(text(d.getElementById('r-done-sum')), 'Finished 4, 2 failed Show');
    assert.ok(d.querySelector('#r-done .st.s-failed'));
    assert.equal(text(d.getElementById('count-rig')), '1'); // a failure is not something open
  });
});

// His screenshot of 26/12/26 1513 hrs: "the failed shouldnt be in the baton? the baton is a sacred place"
test('Rig tab: failed work that needs Gary is never in Baton, and each is named in Needs you', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  const failed = (session, step, min) => ({ project: 'localllm', session, step, worker: 'claude-rig', state: 'failed', started: m(-70), since: m(min), ts: m(min), ended: m(min), open: true, next: 'Stopped.' });
  data.rig = { now: m(0), writer: { pushed_at: m(-9), alive_at: m(-4), sessions_at: m(-4), workers_at: m(-4) },
    alive: [{ project: 'localllm', job: 'vault-index', state: 'running', ts: m(-4), progress: '360 of 2275 notes' }],
    lines: [{ project: 'localllm', job: 'vault-index', event: 'claim', ts: m(-9), planned_start: m(-9), eta_end: m(33), holds: ['heavy'] }, { project: 'localllm', job: 'vault-index', event: 'start', ts: m(-9) },
      { project: 'localllm', job: 'vault-suite', event: 'start', ts: m(-14), eta_end: m(-10), holds: ['heavy'] }, { project: 'localllm', job: 'vault-suite', event: 'end', ts: m(-12), rc: 0 }],
    sessions: [failed('RB-1', '2', -24), failed('P2-S14g', '3', -5)],
    workers: [{ project: 'localllm', worker: 'claude-rig', ts: m(-4), next_look: m(1) }] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const names = (id) => rowsIn(d, [id]).map((tr) => (tr.querySelector('.work') || tr.querySelector('.job')).textContent);
    assert.deepEqual([...d.querySelectorAll('#r-table .sec th')].map(text), ['Baton 1 job running', 'Queued 0 waiting', 'Finished 3, 2 failed, 2 need you Show']);
    assert.deepEqual([names('r-baton'), names('r-queued')], [['vault-index'], []]);
    assert.deepEqual(names('r-done'), ['P2-S14g, step 3', 'RB-1, step 2', 'vault-suite']); // on top, though the suite ended after RB-1
    assert.equal(d.querySelectorAll('#r-baton .says').length, 0);
    assert.match(text(d.querySelector('#r-queued .says')), /^claude-rig idle, last looked /);
    assert.match(text(d.getElementById('r-readouts')), /Needs you 2 P2-S14g, RB-1$/);
    assert.equal(d.getElementById('count-rig').className, 'count');
  });
});

test('Rig tab: a failed session needs Gary, on top of Finished, until it is dealt with', () => {
  const now = Date.now();
  const at = (h) => new Date(now + h * H).toISOString();
  const data = sampleData(now);
  const failed = { project: 'localllm', session: 'RT-1', step: '3', state: 'failed', started: at(-4), ts: at(-2), ended: at(-2), progress: '2 of 6 checks', waits_for: 'localllm/rt1-fit', next: 'The chat reads the log.', open: true };
  data.rig = { now: at(0), writer: { pushed_at: at(0), alive_at: at(0), sessions_at: at(0) }, alive: [], lines: [], sessions: [failed] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const row = (id) => Object.fromEntries(rowsIn(d, id === 'r-table' ? OPEN : [id]).flatMap((tr) => [...tr.querySelectorAll('td')]).map((td) => [td.dataset.l, text(td)]));
    assert.equal(rowsIn(d, OPEN).length, 0);
    const r = row('r-done');
    assert.equal(r.Session, 'RT-1 Claude session Step 3 2 of 6 checks');
    assert.equal(r.Status, 'Failed Waited for localllm/rt1-fit Note: The chat reads the log.');
    assert.match(r['Actual end'], /^\d\d\/\d\d\/\d\d ?\d{4} hrs$/);
    assert.equal(r['Needs you'], 'Yes');
    // still folded, and its heading says so
    assert.equal(d.getElementById('r-done').hidden, true);
    assert.equal(text(d.getElementById('r-done-sum')), 'Finished 1, 1 failed, 1 needs you Show');
    assert.equal(text(d.querySelector('#r-done-sum .sec-y')), '1 needs you');
    assert.match(text(d.getElementById('r-readouts')), /Needs you 1 RT-1$/);
    const c = d.getElementById('count-rig');
    assert.equal(c.className, 'count'); // the colour of something that needs Gary
    assert.equal(c.title, '0 live bookings, 1 Claude session, 1 waiting on you');

    // dealt with, or a database without the flag: folded, nothing asked
    data.rig.sessions = [{ ...failed, open: undefined }];
    d.querySelector('#r-fresh button').click();
    await settle();
    assert.equal(rowsIn(d, OPEN).length, 0);
    assert.equal(row('r-done')['Needs you'], 'No');
    assert.equal(row('r-done').Session, 'RT-1 Claude session Step 3 2 of 6 checks');
    assert.equal(text(d.getElementById('r-done-sum')), 'Finished 1, 1 failed Show');
    assert.match(text(d.getElementById('r-readouts')), /Needs you 0 Nothing waiting$/);
  });
});

// Gary, 25/12/26: keep all the information from the two tables in the combined one.
test('Rig tab: the one table drops no field of a job or a session, open or finished', () => {
  const now = Date.now();
  const at = (h) => new Date(now + h * H).toISOString();
  const show = (h) => { const p = new Date(now + (h + 8) * H).toISOString(); return `${p.slice(8, 10)}/${p.slice(5, 7)}/${p.slice(2, 4)} ${p.slice(11, 13)}${p.slice(14, 16)} hrs`; };
  const short = (h) => L.hrs(now + h * H, now);
  const data = sampleData(now);
  const job = (name, base, end) => [
    { project: 'worldsim', job: name, event: 'claim', ts: at(base), planned_start: at(base + 1), eta_end: at(base + 9), holds: ['gpu', 'fence'], needs_gary: 'approve', approved_ts: at(base + 0.5) },
    { project: 'worldsim', job: name, event: 'start', ts: at(base + 2), eta_end: at(base + 9) },
    ...(end ? [{ project: 'worldsim', job: name, event: 'end', ts: at(end) }] : [])];
  data.rig = { now: at(0), writer: { pushed_at: at(-0.1), alive_at: at(0), sessions_at: at(0) },
    lines: [...job('fit', -5), ...job('old-fit', -30, -22.5)],
    alive: [{ project: 'worldsim', job: 'fit', state: 'running', ts: at(-0.05), progress: '1 of 10' }],
    sessions: [
      { project: 'localllm', session: 'RT-1', step: '3', state: 'waiting_job', started: at(-4), ts: at(-0.1), progress: '2 of 6 checks', waits_for: 'worldsim/fit', next: 'Read the fit' },
      { project: 'localllm', session: 'RT-0', step: '7', state: 'failed', started: at(-9), ts: at(-7), ended: at(-6), progress: '4 of 6 checks', waits_for: 'worldsim/old-fit', next: 'The chat reads the log' }] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const has = (tr, wants) => wants.forEach((w) => assert.ok(text(tr).includes(w), `"${w}" missing in: ${text(tr)}`));
    const open = rowsIn(d, OPEN), done = rowsIn(d, ['r-done']);
    assert.deepEqual(open.map((tr) => text(tr.querySelector('.job'))), ['fit']); // the session is in its job's row
    assert.deepEqual(done.map((tr) => text(tr.querySelector('.job'))), ['RT-0', 'old-fit']); // newest end first
    has(open[0], ['World Sim', 'fit', 'gpu, fence', show(-5), show(-3), show(4), 'Not yet', 'Running', '3 min ago', '1 of 10', '4 h', 'No', `Approved ${show(-4.5)}`]);
    has(open[0], ['Local LLM: Claude session, RT-1 step 3', `RT-1 from ${short(-4)}`, 'RT-1 on this job', 'RT-1, open next: Read the fit', `RT-1 6 min ago, ${short(-0.1)}`, 'RT-1: 2 of 6 checks']);
    assert.doesNotMatch(text(open[0]), /wait/i);
    has(done[0], ['Local LLM', 'RT-0', 'Claude session', 'Step 7', show(-9), show(-6), 'Failed', 'Waited for worldsim/old-fit', 'Note: The chat reads the log', `Last seen ${show(-7)}`, '4 of 6 checks', 'No']);
    has(done[1], ['World Sim', 'old-fit', 'gpu, fence', show(-30), show(-28), show(-21), show(-22.5), 'Done', 'No', `Approved ${show(-29.5)}`]);
    // every cell a phone shows as its own line says what it is
    [...open, ...done].forEach((tr) => tr.querySelectorAll('td').forEach((td) => assert.ok(td.dataset.l)));
    assert.equal(open[0].classList.contains('ses'), false);
    assert.equal(done[0].classList.contains('ses'), true);
  });
});

// His screenshot of 26/12/26 2024 hrs: "if it is not running why is it in baton"
test('Rig tab: a running job and the session that works on it are one row', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const hrs = (min) => L.hrs(now + min * 60e3, now);
  const data = sampleData(now);
  const ses = (session, over) => ({ project: 'localllm', session, step: '2b', worker: 'claude-rig', state: 'running', started: m(-65), since: m(-10), ts: m(-5), waits_for: 'localllm/ui3-attack-6', ...over });
  const claim = { project: 'localllm', job: 'ui3-attack-6', event: 'claim', ts: m(-6), planned_start: m(-6), eta_end: m(7), holds: ['heavy'] };
  const start = { project: 'localllm', job: 'ui3-attack-6', event: 'start', ts: m(-6) };
  data.rig = { now: m(0), writer: { pushed_at: m(-5), alive_at: m(-4), sessions_at: m(-4), workers_at: m(-4) },
    alive: [{ project: 'localllm', job: 'ui3-attack-6', state: 'running', ts: m(-5) }], lines: [claim, start], sessions: [ses('UI-3')], workers: [] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const again = async () => { d.querySelector('#r-fresh button').click(); await settle(); };
    const row = (id, i = 0) => { const tr = rowsIn(d, [id])[i]; return tr && Object.fromEntries([...tr.querySelectorAll('td')].map((td) => [td.dataset.l, text(td)])); };
    const head = (id) => text(d.querySelector(`#${id} .sec`));
    assert.deepEqual([head('r-baton'), rowsIn(d, ['r-baton']).length, text(d.getElementById('count-rig'))], ['Baton 1 job running', 1, '1']);
    let r = row('r-baton');
    assert.equal(r.Job, 'ui3-attack-6 6 min of the 13 min booked Time, not work done claude-rig, UI-3 step 2b');
    assert.equal(r.Status, `Running UI-3 working since ${hrs(-10)} (10 min)`);
    assert.ok(r.Started.endsWith(`UI-3 from ${hrs(-65)}`));
    assert.ok(r['Last seen alive'].endsWith(`UI-3 5 min ago, ${hrs(-5)}`));
    assert.equal(r['Needs you'], 'No');
    assert.doesNotMatch(text(d.getElementById('r-baton')), /wait/i);

    // two on the same job, one of which needs him
    data.rig.sessions = [ses('UI-3', { ts: m(-30) }), ses('CH-1', { state: 'needs_gary' })];
    await again();
    r = row('r-baton');
    assert.equal(rowsIn(d, OPEN).length, 1);
    assert.equal(r.Job, 'ui3-attack-6 6 min of the 13 min booked Time, not work done claude-rig, CH-1 step 2b claude-rig, UI-3 step 2b');
    assert.equal(r['Needs you'], 'Yes CH-1');
    assert.match(r.Status, /CH-1 needs you since/);
    assert.ok(r['Last seen alive'].endsWith(`UI-3 no sign of life since ${hrs(-30)}`));
    assert.match(text(d.getElementById('r-readouts')), /Needs you 1 CH-1$/);

    // the rig went silent
    data.rig.sessions = [ses('UI-3', { ts: m(-32) })];
    data.rig.writer = { pushed_at: m(-31), alive_at: m(-31), sessions_at: m(-31), workers_at: m(-31) };
    await again();
    assert.match(head('r-baton'), /^Baton not known, /);
    assert.ok(row('r-baton')['Last seen alive'].endsWith(`UI-3 last seen ${hrs(-32)}`));

    // the job ended and the line still names it: a row of its own that waits for nothing
    data.rig.writer = { pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1), workers_at: m(-1) };
    data.rig.sessions = [ses('UI-3', { ts: m(-1) })];
    data.rig.lines = [claim, start, { project: 'localllm', job: 'ui3-attack-6', event: 'end', ts: m(-2), rc: 0 }];
    await again();
    assert.equal(head('r-baton'), 'Baton 1 session running');
    assert.equal(row('r-baton').Status, `Working localllm/ui3-attack-6 ended ${hrs(-2)} Since ${hrs(-10)} (10 min)`);

    // the job is only booked: the session is in Queued under it, and reads as waiting
    data.rig.lines = [{ ...claim, planned_start: m(30), eta_end: m(60) }];
    await again();
    assert.equal(head('r-baton'), 'Baton 0 running');
    assert.match(row('r-queued', 1).Status, /^Waiting for a job Waits for localllm\/ui3-attack-6 /);

    // it names something the board has never seen: still no waiting in Baton
    data.rig.sessions = [ses('UI-3', { waits_for: 'a check' })];
    await again();
    assert.match(row('r-baton').Status, /^Working With a check /);
  });
});

// His ask of 30/12/26: "also for the job in the baton can i have a job progress bar"
test('Rig tab: a running job has a bar, of its own steps or of its booked time, and never a full one', () => {
  const now = Date.now();
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const hrs = (min) => L.hrs(now + min * 60e3, now);
  const data = sampleData(now);
  const job = (name, s, e) => [{ project: 'localllm', job: name, event: 'claim', ts: m(s - 1), planned_start: m(s), eta_end: m(e), holds: ['x'] }, { project: 'localllm', job: name, event: 'start', ts: m(s) }];
  const sig = (name, progress, min = -2) => ({ project: 'localllm', job: name, state: 'running', ts: m(min), progress });
  const ses = (session, over) => ({ project: 'localllm', session, worker: 'claude-rig', state: 'running', started: m(-30), ts: m(-1), ...over });
  data.rig = { now: m(0), writer: { pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1) },
    lines: [...job('steps', -50, 60), ...job('last', -49, 60), ...job('many', -48, 60), ...job('plain', -12.5, 5.5), ...job('over', -46.5, -16.5), ...job('gone', -45, 15),
      { project: 'localllm', job: 'later', event: 'claim', ts: m(-3), planned_start: m(70), eta_end: m(90), holds: ['x'] }, ...job('ended', -100, -80), { project: 'localllm', job: 'ended', event: 'end', ts: m(-85), rc: 0 }],
    alive: [sig('steps', '3 of 9 checks'), sig('last', 'merges 4 of 4'), sig('many', '14 of 52 weeks'), sig('plain', 'loading'), sig('over'), sig('gone', '', -30), sig('later', '1 of 2'), sig('ended', '2 of 2')],
    sessions: [ses('A-1', { progress: '2 of 6 checks' }), ses('A-2', { progress: 'reading' }), ses('A-3', { state: 'queued', progress: '1 of 6' })] };
  return page({ signedIn: true, data }, async ({ w, d, calls }) => {
    d.getElementById('tab-rig').click();
    const again = async () => { d.querySelector('#r-fresh button').click(); await settle(); };
    const row = (name) => rowsIn(d, ['r-baton']).find((tr) => (tr.querySelector('.work') || tr.querySelector('.job')).textContent === name);
    const parts = (name) => [...row(name).querySelectorAll('.lane i')].map((i) => i.className);
    const words = (name) => text(row(name).querySelector('.prog'));
    // the step it names is in work, those before it are done
    assert.deepEqual(parts('steps'), ['done', 'done', 'doing', ...Array(6).fill('left')]);
    assert.equal(words('steps'), "3 of 9 checks The job's own count");
    assert.deepEqual(parts('last'), ['done', 'done', 'done', 'doing']); // sec1g-suites read so for 41 min, until its end line came: a power cut had stopped it
    assert.equal(words('last'), "merges 4 of 4 The job's own count, and it has not ended");
    // too many for a block each: three lengths
    assert.deepEqual([...row('many').querySelectorAll('.lane i')].map((i) => [i.className, i.style.flexGrow]), [['done', '13'], ['doing', '1'], ['left', '38']]);
    // no count: booked time, in another shape, and its text stays where it was
    assert.deepEqual(parts('plain'), ['used', 'left']);
    assert.ok(row('plain').querySelector('.b-time') && !row('plain').querySelector('.b-steps'));
    assert.equal(words('plain'), '12 min of the 18 min booked Time, not work done');
    assert.match(text(row('plain').querySelector('td.alive')), / loading$/);
    assert.deepEqual(parts('over'), ['used', 'over']);
    assert.equal(words('over'), 'Running 46 min, 16 min late 30 min was booked. Time, not work done');
    // no sign of life: the bar stands where the job was last seen
    assert.ok(row('gone').querySelector('.p-off'));
    assert.equal(words('gone'), `15 min of the 1 h booked Time up to ${hrs(-30)}, not work done`);
    // sessions: a count only. Nothing in Queued or Finished
    assert.equal(words('A-1'), "2 of 6 checks The session's own count");
    assert.equal(row('A-2').querySelector('.prog'), null);
    assert.equal(d.querySelectorAll('#r-table .prog').length, 7);
    assert.equal(d.querySelectorAll('#r-baton .prog').length, 7);
    assert.ok([...d.querySelectorAll('.lane')].every((x) => x.getAttribute('aria-hidden') === 'true'));
    assert.match(text(d.getElementById('r-table')), /framed one is the step last named.*A striped bar is booked time, not work done\.$/);

    // time moves with each read, and stops when the read fails: no call beyond the page's own
    const at = Date.now();
    const asked = calls.rpc.length;
    w.eval(`Date.now = () => ${at + 3 * 60e3}`);
    data.rig.now = m(3);
    await again();
    assert.equal(words('plain'), '15 min of the 18 min booked Time, not work done');
    assert.equal(calls.rpc.length - asked, 6);
    Object.defineProperty(data, 'rig', { get: () => { throw new Error('offline'); } });
    w.eval(`Date.now = () => ${at + 9 * 60e3}`);
    await again();
    assert.ok(d.getElementById('r-baton').classList.contains('off'));
    assert.equal(words('plain'), `15 min of the 18 min booked Time up to ${hrs(3)}, not work done`);
    assert.equal(words('steps'), `3 of 9 checks The job's own count, last known ${hrs(-2)}`);
  });
});

test('Rig tab: a phone clock that is an hour fast calls no live job dead', () => {
  const now = Date.now() - H; // the server's clock, as the phone sees it
  const m = (min) => new Date(now + min * 60e3).toISOString();
  const data = sampleData(now);
  data.rig = { now: m(0), writer: { pushed_at: m(-5), alive_at: m(-1) }, lines: [
    { project: 'localllm', job: 'pilot', event: 'start', ts: m(-30), eta_end: m(300), holds: ['gpu'] }],
    alive: [{ project: 'localllm', job: 'pilot', state: 'running', ts: m(-3) }] };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    assert.match(text(d.querySelector('td.alive')), /^3 min ago /);
  });
});

test('Rig tab: finished and cancelled jobs show expected and actual end side by side', () => {
  const data = sampleData(Date.now());
  // as the rig writes them: closing lines repeat their own ts as planned_start and eta_end
  const line = (job, event, ts, planned_start, eta_end) => ({ project: 'localllm', job, event, ts, planned_start, eta_end, holds: ['gpu'] });
  const cl = '2026-12-23T13:54:00Z', eta = '2026-12-23T22:54:00Z', end = '2026-12-23T17:31:00Z';
  data.rig = { lines: [
    line('s11-v2', 'claim', cl, cl, eta), line('s11-v2', 'start', cl, cl, eta), line('s11-v2', 'end', end, end, end),
    line('dropped', 'claim', cl, '2026-12-23T14:00:00Z', eta), line('dropped', 'cancel', end, end, end),
    line('cut-off', 'end', cl, cl, cl), // its claim is older than the lines kept
  ], writer: null, last_received: null };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const row = (job) => {
      const tr = rowsIn(d, ['r-done']).find((x) => text(x.querySelector('.job')) === job);
      return Object.fromEntries([...tr.querySelectorAll('td')].map((td) => [td.dataset.l, text(td)]));
    };
    const a = row('s11-v2'), b = row('dropped'), c = row('cut-off');
    assert.match(a['Expected end'], /^24\/12\/26 ?0654 hrs$/);
    assert.match(a['Actual end'], /^24\/12\/26 ?0131 hrs$/);
    assert.match(b.Start, /^23\/12\/26 ?2200 hrs$/);
    assert.match(b['Expected end'], /^24\/12\/26 ?0654 hrs$/);
    assert.match(b['Actual end'], /^24\/12\/26 ?0131 hrs cancelled$/);
    assert.equal(c['Expected end'], '');
    assert.match(c['Actual end'], /^23\/12\/26 ?2154 hrs$/);
  });
});

test('Rig count shows a running job that needs nothing from Gary', () => {
  const data = sampleData(Date.now());
  const H2 = (h) => new Date(Date.now() + h * H).toISOString();
  data.rig = { lines: [
    { project: 'localllm', job: 'chest-go-B02', event: 'claim', ts: H2(-6), planned_start: H2(-1), eta_end: H2(9), holds: ['gpu', 'fence', '8080'], needs_gary: 'no', approved_ts: H2(-6) },
    { project: 'localllm', job: 'chest-go-B02', event: 'start', ts: H2(-1), eta_end: H2(9) },
  ], writer: null, last_received: null };
  return page({ signedIn: true, data }, async ({ d }) => {
    const c = d.getElementById('count-rig');
    assert.equal(text(c), '1');
    assert.ok(c.classList.contains('info'));
    assert.equal(c.classList.contains('zero'), false);
    d.getElementById('tab-rig').click();
    assert.match(text(rowsIn(d, OPEN)[0]), /chest-go-B02 .*Running/);
  });
});

test('Rig tab: D: and E: free space with warn and stop marks', () => {
  const now = Date.now();
  const data = sampleData(now);
  data.rig.writer = { pushed_at: new Date(now - 5 * 60e3).toISOString(), lines_sent: 5, free_d_gb: 85.46, free_e_gb: 31.2 };
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-rig').click();
    const [dd, ee] = [...d.querySelectorAll('#r-disks .readout')];
    assert.equal(text(dd), 'D: free 85.5 GB Low, 100 GB mark');
    assert.ok(dd.classList.contains('r-warn'));
    assert.equal(text(ee), 'E: free 31.2 GB Very low, 40 GB mark');
    assert.ok(ee.classList.contains('r-stop'));
    // plenty left: normal colour, with when the figures were sent
    data.rig.writer.free_d_gb = 412.3; data.rig.writer.free_e_gb = null;
    d.querySelector('#r-fresh button').click();
    await settle();
    const [d2, e2] = [...d.querySelectorAll('#r-disks .readout')];
    assert.match(text(d2), /^D: free 412\.3 GB Sent \d{4} hrs, \d{2}\/\d{2}\/\d{2}$/);
    assert.equal(d2.className, 'readout');
    assert.match(text(e2), /^E: free not read Sent /);
    // the dial over each figure: a live needle on D:, and E: switched off with its needle below zero
    const turn = (r) => Number(r.querySelector('.dial path').getAttribute('transform').match(/rotate\((-?[\d.]+)/)[1]);
    assert.equal(d2.querySelector('.dial').className, 'dial');
    assert.ok(turn(d2) > 0 && turn(d2) < 54);
    assert.ok(e2.classList.contains('r-off'));
    assert.equal(e2.querySelector('.dial').className, 'dial off');
    assert.equal(turn(e2), -60);
  });
});

// Today's date in Singapore as YYYY-MM-DD, and a day before it.
const sgtDay = (ms) => new Date(ms + 8 * H).toISOString().slice(0, 10);
function sampleNews(runDate) {
  return { latest: { run_date: runDate, received_at: new Date().toISOString(), data: {
    run_date: runDate, run_date_display: 'x', start_sgt: '0707', end_sgt: '0721', sites_read: 8, sites_total: 9,
    sites: [
      { name: 'CNA', status: 'OK', note: '', headlines: [
        { title: 'Budget <img src=x onerror=alert(1)>', time: '0650', summary: 'Sum one.', link: 'https://www.channelnewsasia.com/a' },
        { title: 'Sneaky', time: '0640', summary: '', link: 'javascript:alert(1)', topic: 'Geopolitics' }] },
      { name: 'BBC', status: 'BOT CHECK', note: 'Check page shown', headlines: [] },
      { name: 'AP', status: 'PARTIAL', note: '', headlines: [{ title: 'Storm', time: '', summary: '', link: 'http://apnews.com/b' }] },
    ],
    breach_watch: [{ title: 'Big breach', time: '0600', sites: ['CNA', 'Reuters'], summary: 'Data leak.', link: 'https://www.reuters.com/c' }],
  } } };
}

test('News tab: breach watch first, site chips, safe links, run time', () => {
  const data = sampleData(Date.now());
  data.news = sampleNews(sgtDay(Date.now()));
  return page({ signedIn: true, data }, async ({ d, calls }) => {
    assert.ok(calls.rpc.includes('board_news'));
    d.getElementById('tab-news').click();
    assert.equal(d.getElementById('panel-news').hidden, false);
    assert.equal(d.getElementById('panel-rig').hidden, true);
    // breach watch on top, with its link and sites
    const br = d.querySelector('#n-breach .breach');
    assert.match(text(br), /^BREACH WATCH Big breach 0600 hrs · CNA, Reuters Data leak\.$/);
    assert.equal(br.querySelector('a').getAttribute('href'), 'https://www.reuters.com/c');
    // one card per topic in Gary's order, each headline with its site
    const cards = [...d.querySelectorAll('#n-sites .topic')];
    assert.deepEqual(cards.map((c) => text(c.querySelector('.top'))),
      ['Singapore 1', 'AI and tech 0', 'Geopolitics 1', 'Chemistry 0', 'Weather and hazards 1']);
    assert.match(text(cards[0]), /Budget <img.*0650 hrs · CNA Sum one\./);
    assert.match(text(cards[2]), /Sneaky 0640 hrs · CNA/); // CNA story with no Singapore word: tagged by the feeder
    assert.match(text(cards[4]), /Storm AP/);
    assert.match(text(cards[1]), /Nothing today\./);
    assert.match(text(d.getElementById('n-sites')), /1 of 3 headlines carry the feeder's topic/);
    // titles are text, links only https
    assert.equal(d.querySelectorAll('#n-sites img').length, 0);
    const links = [...cards[0].querySelectorAll('a')];
    assert.equal(links.length, 1);
    assert.equal(links[0].getAttribute('href'), 'https://www.channelnewsasia.com/a');
    assert.equal(links[0].rel, 'noopener noreferrer');
    assert.match(text(links[0]), /Budget <img/);
    assert.equal(cards[2].querySelector('a'), null); // javascript: not linked
    assert.equal(cards[4].querySelector('a'), null); // http: not linked
    // site status chips under Sources, opened because some are not OK
    const src = d.querySelector('#n-sites details.sources');
    assert.equal(src.open, true);
    assert.equal(text(src.querySelector('summary')), 'Sources: 3 sites, 2 not OK');
    const sites = [...src.querySelectorAll('.site')];
    assert.deepEqual(sites.map((c) => text(c.querySelector('.top'))), ['CNA OK', 'BBC BOT CHECK', 'AP PARTIAL']);
    assert.deepEqual(sites.map((c) => c.querySelector('.chip').className), ['chip t-ok', 'chip t-fail', 'chip t-watch']);
    assert.match(text(sites[1]), /Check page shown · 0 headlines/);
    // run time, sites read, no stale note; count is the breach items
    assert.match(text(d.getElementById('n-fresh')), /^Run \d\d\/\d\d\/\d\d, 0707 to 0721 hrs, 8 of 9 sites read\./);
    assert.match(text(d.getElementById('n-readouts')), /Sites read 8 of 9 .*Breach watch 1 Big breach/);
    assert.equal(text(d.getElementById('n-note')), '');
    assert.equal(text(d.getElementById('count-news')), '1');
  });
});

test('News tab: flagged out of date when the newest run is before today', () => {
  const data = sampleData(Date.now());
  data.news = sampleNews(sgtDay(Date.now() - 24 * H));
  data.news.latest.data.breach_watch = [];
  return page({ signedIn: true, data }, async ({ d }) => {
    d.getElementById('tab-news').click();
    assert.match(text(d.getElementById('n-note')), /^Out of date The newest news is from \d\d\/\d\d\/\d\d, before today\./);
    assert.equal(d.getElementById('n-breach').children.length, 0);
    assert.ok(d.getElementById('count-news').classList.contains('zero'));
  });
});

function sampleRelay(now) {
  const m = (min) => new Date(now + min * 60e3).toISOString();
  return { now: m(0),
    members: [['Local LLM', 'chat'], ['World Sim (Chat)', 'chat'], ['Setup chat', 'chat'], ['Duet main', 'duet'], ['Duet claude-setup', 'duet'], ['World Sim (Code)', 'code'], ['Odd <b>one</b>', 'robot']]
      .map(([name, side]) => ({ name, side })),
    pairs: [{ a: 'World Sim (Chat)', b: 'Local LLM' }, { a: 'World Sim (Chat)', b: 'World Sim (Code)' }, { a: 'Local LLM', b: 'Duet main' }],
    flow: [
      { from: 'World Sim (Chat)', to: 'World Sim (Code)', last: m(-30), waiting: 2, oldest: m(-90) },
      { from: 'World Sim (Code)', to: 'World Sim (Chat)', last: m(-120), waiting: 0, oldest: null },
      { from: 'Local LLM', to: 'World Sim (Chat)', last: m(-180), waiting: 0, oldest: null },
      { from: 'Setup chat', to: 'Duet main', last: m(-4000), waiting: 1, oldest: m(-4000) }, // no connection now, still waits
      { from: 'Local LLM', to: 'Setup chat', last: m(-5000), waiting: 0, oldest: null }, // read, no connection now
    ] };
}

test('Relay tab: what waits, then every name with who it can message', () => {
  const now = Date.now();
  const data = sampleData(now);
  data.relay = sampleRelay(now);
  return page({ signedIn: true, data }, async ({ d, w, calls }) => {
    assert.ok(calls.rpc.includes('board_relay'));
    const c = d.getElementById('count-relay');
    assert.equal(c.hidden, false);
    assert.equal(text(c), '3');
    d.getElementById('tab-relay').click();
    assert.equal(d.getElementById('panel-relay').hidden, false);
    assert.equal(d.getElementById('panel-news').hidden, true);
    assert.equal(text(d.getElementById('y-readouts')),
      'To read 3 In 2 chats Connections 3 7 names, 3 with none Last message 30 min ago World Sim (Chat) to World Sim (Code)');
    // the longest wait first, under the name that has to read it
    const T = '\\d\\d/\\d\\d/\\d\\d \\d{4} hrs';
    const box = [...d.querySelectorAll('#y-inbox .row')].map(text);
    assert.equal(text(d.querySelector('#y-inbox h2')), 'Say "check relay" in');
    assert.match(box[0], new RegExp(`^Duet main 1 to read 1 from Setup chat, sent ${T} These two have no connection any more\\.$`));
    assert.match(box[1], new RegExp(`^World Sim \\(Code\\) 2 to read 2 from World Sim \\(Chat\\), oldest sent ${T}$`));
    // every name, under its side
    const cards = () => Object.fromEntries([...d.querySelectorAll('#y-map .peer')].map((x) => [text(x.querySelector('.name')), text(x)]));
    assert.deepEqual([...d.querySelectorAll('#y-map h3')].map(text), ['Chat projects (3)', 'Duet channels (2)', 'Code projects (1)', 'Other (1)']);
    const all = cards();
    assert.equal(all['Local LLM'], 'Local LLM 2 Duet Duet main none kept Chat World Sim (Chat) 3 h ago');
    // last used is the newest message either way; what waits names the chat that has to read it
    assert.equal(all['World Sim (Chat)'], 'World Sim (Chat) 2 Chat Local LLM 3 h ago Code World Sim (Code) 30 min ago 2 waiting in World Sim (Code)');
    assert.equal(all['World Sim (Code)'], 'World Sim (Code) 1 Chat World Sim (Chat) 30 min ago 2 waiting in World Sim (Code)');
    // no connection: still listed; a message that waits for such a name still shows, a read one does not
    assert.equal(all['Duet claude-setup'], 'Duet claude-setup No connection');
    assert.equal(all['Setup chat'], 'Setup chat No connection Duet Duet main 3 d ago 1 waiting in Duet main No connection any more');
    assert.equal(all['Odd <b>one</b>'], 'Odd <b>one</b> No connection'); // text, never markup
    assert.equal(d.querySelectorAll('#panel-relay a').length, 0);
    assert.match(text(d.getElementById('y-map')), /not that it was never used/);

    // find narrows the names; what you typed survives a refresh
    const find = d.getElementById('y-find');
    find.value = 'SIM world';
    find.dispatchEvent(new w.Event('input'));
    assert.deepEqual(Object.keys(cards()), ['World Sim (Chat)', 'World Sim (Code)']);
    d.querySelector('#y-fresh button').click();
    await settle();
    assert.equal(find.value, 'SIM world');
    assert.equal(Object.keys(cards()).length, 2);
    find.value = 'nobody';
    find.dispatchEvent(new w.Event('input'));
    assert.match(text(d.getElementById('y-map')), /No name on the relay matches that/);

    // all read: no count on the tab, no list on top
    data.relay.flow.forEach((f) => { f.waiting = 0; f.oldest = null; });
    d.querySelector('#y-fresh button').click();
    await settle();
    assert.equal(c.hidden, true);
    assert.equal(d.getElementById('y-inbox').childNodes.length, 0);
    assert.match(text(d.getElementById('y-readouts')), /^To read 0 Nothing waiting /);
  });
});

test('Relay tab: a fault in the relay read stays on its own tab', async () => {
  for (const relayError of [{ code: 'PGRST202', message: 'Could not find the function' }, { code: '42501', message: 'permission denied for table msg' }]) {
    await page({ signedIn: true, data: sampleData(Date.now()), relayError }, async ({ d, calls }) => {
      assert.equal(calls.signOut, 0);
      assert.equal(d.getElementById('app').hidden, false);
      assert.equal(d.querySelectorAll('#p-live .row').length, 3);
      assert.equal(d.getElementById('p-err').hidden, true);
      assert.equal(text(d.getElementById('y-err')), 'Could not read the relay.');
      assert.equal(d.getElementById('count-relay').hidden, true);
    });
  }
});

test('no fresh reading looks switched off on every tab, and what needs Gary stays lit', () => {
  const now = Date.now(), data = sampleData(now);
  data.rig.writer = { pushed_at: new Date(now - 60e3).toISOString(), free_d_gb: 200, free_e_gb: 200 };
  data.news = sampleNews(sgtDay(now));
  data.relay = sampleRelay(now);
  return page({ signedIn: true, data }, async ({ d, w }) => {
    const looks = (id) => [...d.querySelectorAll(`#${id} .readout`)].map((r) => r.className);
    const boxes = ['p-readouts', 'r-readouts', 'r-disks', 'n-readouts', 'y-readouts'];
    boxes.forEach((id) => assert.ok(!looks(id).join(' ').includes('r-off'), id));
    assert.equal(d.getElementById('r-baton').className, '');
    // the board can't be reached: counters and dials go dark, needs and trouble stay lit
    const real = w.supabase.createClient().rpc;
    w.supabase.createClient().rpc = async () => ({ data: null, error: { message: 'network' } });
    d.querySelector('#p-fresh button').click();
    await settle();
    assert.deepEqual(looks('p-readouts'), ['readout r-need', 'readout r-block', 'readout r-off']);
    assert.deepEqual(looks('r-readouts'), ['readout r-off', 'readout r-off', 'readout r-need']);
    assert.deepEqual(looks('r-disks'), ['readout r-off', 'readout r-off']);
    assert.equal(d.querySelectorAll('#r-disks .dial.off').length, 2);
    assert.deepEqual(looks('n-readouts'), ['readout r-off', 'readout r-off', 'readout r-need']);
    assert.deepEqual(looks('y-readouts'), ['readout r-need', 'readout r-off', 'readout r-off']);
    assert.equal(d.getElementById('r-baton').className, 'off');
    assert.match(text(d.getElementById('p-err')), /Could not reach the board\. Showing what was read at/);
    // and they light up again with the next good read
    w.supabase.createClient().rpc = real;
    d.querySelector('#p-fresh button').click();
    await settle();
    boxes.forEach((id) => assert.ok(!looks(id).join(' ').includes('r-off'), id));
    assert.equal(d.getElementById('r-baton').className, '');
  });
});

test('news from before today switches its screens off', () => {
  const data = sampleData(Date.now());
  data.news = sampleNews(sgtDay(Date.now() - 24 * H));
  return page({ signedIn: true, data }, async ({ d }) => {
    assert.equal(d.getElementById('n-sites').classList.contains('off'), true);
    assert.equal(d.querySelector('#n-readouts .readout').className, 'readout r-off');
  });
});

test('banner links to the Daily Journaling project', () => page({ signedIn: true, data: sampleData(Date.now()) }, async ({ d }) => {
  const a = d.getElementById('journal');
  assert.equal(text(a), 'Daily Journaling');
  assert.equal(a.getAttribute('href'), 'https://claude.ai/project/019ec409-5a04-7023-8a1c-0137cf9d699b');
  assert.equal(a.target, '_blank');
  assert.equal(a.rel, 'noopener noreferrer');
}));

test('News tab: nothing sent yet', () => page({ signedIn: true, data: sampleData(Date.now()) }, async ({ d }) => {
  d.getElementById('tab-news').click();
  assert.match(text(d.getElementById('n-sites')), /No news on the board yet/);
}));

test('an account not on the board is signed out', () => page({ signedIn: true, member: false, data: sampleData(Date.now()) }, async ({ d, calls }) => {
  assert.equal(calls.signOut, 1);
  assert.equal(d.getElementById('app').hidden, true);
  assert.match(text(d.getElementById('signin-err')), /can't read the board/);
}));

// ---------- Apps tab (all made up) ----------
function sampleApps(now) {
  const iso = (h) => new Date(now + h * H).toISOString();
  return {
    now: iso(0),
    live: { shop: { left: 2, shared: 1, basket: 3, newest: ['test apples', '<b>test</b> soap'], changed: iso(-5) }, travel: { failed: true }, aichat: { week: 12, models: 3, last: iso(-1) } },
    apps: [
      { id: 'list', name: 'Test list', section: 'Every day', link: 'https://example.test/list/', live: 'shop' },
      { id: 'trips', name: 'Test trips', section: 'Every day', link: 'https://example.test/trips/', live: 'travel', line: 'Two test steps wait. Start with the first.', version: 'v1.2.3', to_test: true, by: 'Test project', at: iso(-30) },
      { id: 'photo', name: 'Test photo', section: 'Tools', link: 'https://example.test/photo/', line: 'Old words.', to_test: true, by: 'Test project', at: iso(-24 * 31) },
      { id: 'plan', name: 'Test plan', section: 'Tools', link: null, no_link: 'Not built yet' },
      { id: 'page', name: 'Test page', section: 'Tools', link: 'https://example.test/page/', line: 'Opens the test page.', to_test: false, by: 'Test project', at: iso(-24 * 90) },
      { id: 'hunt', name: 'Test hunt', section: 'Tools', link: 'javascript:alert(1)', card: 'jobhunt' },
    ],
  };
}
const tiles = (d) => [...d.querySelectorAll('#a-list .app')];

test('Apps tab: first, open on start, a tile for each app with its status and a way in', () => {
  const data = sampleData(Date.now());
  data.apps = sampleApps(Date.now());
  return page({ signedIn: true, data }, async ({ d }) => {
    assert.equal(d.querySelector('[role=tab]').id, 'tab-apps');
    assert.equal(d.getElementById('panel-apps').hidden, false);
    assert.equal(d.getElementById('panel-progress').hidden, true);
    assert.deepEqual([...d.querySelectorAll('#a-list h2')].map(text), ['Every day', 'Tools']);
    const [list, trips, photo, plan, page, hunt] = tiles(d);
    assert.match(text(list), /^Test list 2 to buy 2 things left to buy, 1 on the Shared list\. Newest: test apples and <b>test<\/b> soap\. 3 in the basket\. Last change /);
    assert.equal(list.querySelector('b'), null);
    const a = list.querySelector('a.push');
    assert.equal(a.getAttribute('href'), 'https://example.test/list/');
    assert.equal(a.target, '_blank');
    assert.equal(a.rel, 'noopener noreferrer');
    // the written line comes first; the read that failed is dark, and the tile is not
    assert.match(text(trips), /^Test trips To test Two test steps wait\. Start with the first\. v1\.2\.3, Test project, .* Could not be read just now\./);
    assert.deepEqual([...trips.querySelectorAll('.ln')].map((l) => l.className), ['ln', 'ln off']);
    assert.equal(trips.className, 'app');
    // written over 30 days ago: dark, but the words and the button stay
    assert.equal(photo.className, 'app off first');
    assert.match(text(photo), /Out of date Old words\. .*May be out of date/);
    assert.ok(photo.querySelector('a.push'));
    // nothing to open: no link, an empty slot
    assert.equal(plan.querySelector('a'), null);
    assert.match(text(plan), /No status written yet\. Not built yet$/);
    // only says what it opens: lit however old, with no writer, date or empty line under it
    assert.equal(text(page), 'Test page Ready Opens the test page. Open');
    assert.equal(page.className, 'app');
    assert.equal(page.querySelector('small'), null);
    // an address that is not https is never a link, and a card gives its next line
    assert.equal(hunt.querySelector('a'), null);
    assert.match(text(hunt), /Needs you Reply to recruiter Progress card, /);
    assert.match(text(d.getElementById('a-fresh')), /2 of 6 with no fresh status/);
  });
});

test('Apps tab: each section has rows of its own, six lists in one and nine apps in two, in the list\'s order', () => {
  const data = sampleData(Date.now());
  const some = (section, n) => Array.from({ length: n }, (_, i) => ({ id: `${section}-${i}`, name: `${section} ${i}`, section, link: 'https://example.test/', line: 'Opens a test page.' }));
  data.apps = { live: {}, apps: [...some('lists', 6), ...some('apps', 9), ...some('one', 1)] };
  return page({ signedIn: true, data }, async ({ d }) => {
    const groups = [...d.getElementById('a-list').children];
    assert.deepEqual(groups.map((g) => [g.className, text(g.querySelector('h2')), g.querySelectorAll('.set > .app').length]),
      [['grp x6', 'lists', 6], ['grp x5', 'apps', 9], ['grp x4', 'one', 1]]);
    assert.deepEqual(tiles(d).map((t) => text(t.querySelector('h3'))), data.apps.apps.map((a) => a.name));
  });
});

test('Apps tab: a tile with an address for the rig opens it on Windows, and says it works there only', async () => {
  const data = sampleData(Date.now());
  data.apps = { live: {}, apps: [{ id: 'chat', name: 'Test chat', section: 'Tools', link: 'https://phone.example.test/', rig_link: 'http://localhost:12345/', live: 'rig' },
    { id: 'held', name: 'Test held', section: 'Tools', link: null, rig_link: null, no_link: 'Not linked yet', live: 'rig' }] };
  data.rig.writer = { pushed_at: new Date().toISOString() };
  await page({ signedIn: true, data, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, async ({ d }) => {
    const [chat, held] = tiles(d), a = chat.querySelector('a.push');
    assert.equal(a.getAttribute('href'), 'http://localhost:12345/');
    assert.equal(a.rel, 'noopener noreferrer');
    assert.equal(text(a), 'Open Rig only');
    assert.match(text(chat), /^Test chat Card in use gate-rerun \(World Sim\) has the rig's card until about .* hrs\. Rig tab, read /);
    assert.equal(held.querySelector('a'), null);
    assert.match(text(held), /Not linked yet$/);
  });
  await page({ signedIn: true, data, ua: 'Mozilla/5.0 (Linux; Android 16; Pixel)' }, async ({ d }) => {
    const a = tiles(d)[0].querySelector('a.push');
    assert.equal(a.getAttribute('href'), 'https://phone.example.test/');
    assert.equal(text(a), 'Open');
  });
});

test('Apps tab: when its read fails the tab says so, the rest shows and nobody is signed out', () => {
  const data = sampleData(Date.now());
  return page({ signedIn: true, data, appsError: { code: '42501', message: 'not allowed' } }, async ({ d, calls }) => {
    assert.equal(calls.signOut, 0);
    assert.match(text(d.getElementById('a-err')), /Could not read the list of apps\./);
    assert.equal(tiles(d).length, 0);
    assert.ok(d.querySelectorAll('#p-live .row').length);
  });
});

test('Apps tab: a later failed read keeps the tiles and their links, all dark', () => {
  const data = sampleData(Date.now());
  data.apps = sampleApps(Date.now());
  return page({ signedIn: true, data }, async ({ d, w }) => {
    w.supabase.createClient().rpc = async () => ({ data: null, error: { message: 'network' } });
    [...d.querySelectorAll('#a-fresh button')].pop().click();
    await settle();
    assert.equal(tiles(d).length, 6);
    assert.ok(tiles(d).every((t) => t.classList.contains('off')));
    assert.equal(d.querySelectorAll('#a-list a.push').length, 4);
    assert.match(text(d.getElementById('a-err')), /Showing what was read at/);
  });
});

// ---------- Apps tab: arranging ----------
const fifteen = () => {
  const some = (section, n) => Array.from({ length: n }, (_, i) => ({ id: `${section}-${i}`, name: `${section} ${i}`, section, link: 'https://example.test/', line: 'Opens a test page.' }));
  const data = sampleData(Date.now());
  data.apps = { live: {}, apps: [...some('lists', 6), ...some('apps', 9)] };
  return data;
};
const names = (d) => tiles(d).map((t) => text(t.querySelector('h3')));
const key = (d, id, k) => { const g = d.getElementById('grip-' + id); g.focus(); g.dispatchEvent(new d.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); };

test('Arrange: a grid of names and grips with nothing to open, kept for him when he presses Done', () => {
  const data = fifteen();
  return page({ signedIn: true, data, wide: true }, async ({ d, w, calls }) => {
    assert.equal(d.getElementById('a-bar').hidden, true);
    d.getElementById('a-arrange').click();
    assert.equal(d.getElementById('a-bar').hidden, false);
    assert.equal(d.querySelectorAll('#a-list a').length, 0);
    assert.equal(d.querySelectorAll('#a-fresh button').length, 0);
    assert.deepEqual([...d.querySelectorAll('.grp')].map((g) => [g.querySelectorAll('.cell').length, g.querySelectorAll('.plate').length]), [[12, 6], [15, 9]]);
    assert.equal(d.getElementById('grip-apps-0').getAttribute('aria-label'), 'Move apps 0. apps, row 1, place 1. Use the arrow keys.');
    key(d, 'apps-0', 'ArrowUp');
    assert.equal(d.activeElement.id, 'grip-apps-0');
    assert.equal(text(d.getElementById('a-say')), 'apps 0: lists, row 1, place 1.');
    assert.match(text(d.getElementById('a-hint')), /^Not saved yet\./);
    // a refresh while he is at it changes nothing on this tab
    const plates = () => [...d.querySelectorAll('.plate h3')].map(text), before = plates();
    d.dispatchEvent(new w.Event('visibilitychange'));
    await settle();
    assert.deepEqual(plates(), before);
    assert.ok(!calls.rpc.includes('board_apps_arrange'));
    d.getElementById('a-done').click();
    await settle();
    assert.equal(d.getElementById('a-bar').hidden, true);
    assert.match(text(d.getElementById('a-fresh')), /^Order saved\. Checked /);
    assert.deepEqual(data.apps.layout.map((s) => [s.name, s.across, s.rows.map((r) => r.length)]), [['lists', 6, [6, 1]], ['apps', 5, [4, 4]]]);
    assert.deepEqual(names(d), ['apps 0', 'lists 0', 'lists 1', 'lists 2', 'lists 3', 'lists 4', 'lists 5', ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `apps ${i}`)]);
    // the tiles that start a row there, and his order again after the next read
    assert.deepEqual(tiles(d).filter((t) => t.classList.contains('first')).map((t) => text(t.querySelector('h3'))), ['apps 0', 'lists 5', 'apps 1', 'apps 5']);
    [...d.querySelectorAll('#a-fresh button')].pop().click();
    await settle();
    assert.equal(names(d)[0], 'apps 0');
    assert.match(text(d.getElementById('a-fresh')), /^Checked /);
  });
});

test('Arrange: a save that fails says so, never looks saved, and keeps his order for another try', () => {
  const data = fifteen();
  const answers = [{ data: null, error: { message: 'network' } }, { data: null, error: { code: 'PGRST202', message: 'no such function' } }, { data: null, error: null }, { data: [], error: null }];
  return page({ signedIn: true, data, save: () => answers.shift() }, async ({ d, calls }) => {
    d.getElementById('a-arrange').click();
    key(d, 'lists-0', 'ArrowRight');
    for (let i = 0; i < 4; i++) {
      d.getElementById('a-done').click();
      assert.equal(text(d.getElementById('a-done')), 'Saving');
      assert.equal(d.getElementById('grip-lists-0').disabled, true);
      await settle();
      assert.match(text(d.getElementById('a-bar-err')), /^Not saved\. Your order is still here/);
      assert.equal(d.getElementById('a-bar').hidden, false);
      assert.equal(text(d.querySelectorAll('.plate h3')[1]), 'lists 0');
      assert.equal(d.getElementById('grip-lists-0').disabled, false);
    }
    assert.doesNotMatch(text(d.getElementById('a-fresh')), /saved/);
    assert.equal(calls.signOut, 0);
    d.getElementById('a-done').click();
    await settle();
    assert.equal(d.getElementById('a-bar-err').hidden, true);
    assert.deepEqual(names(d).slice(0, 2), ['lists 1', 'lists 0']);
  });
});

test('Arrange: Cancel forgets, Done with nothing moved writes nothing', () => page({ signedIn: true, data: fifteen() }, async ({ d, calls }) => {
  const before = names(d);
  d.getElementById('a-arrange').click();
  key(d, 'apps-3', 'ArrowLeft');
  d.getElementById('a-cancel').click();
  assert.deepEqual(names(d), before);
  d.getElementById('a-arrange').click();
  d.getElementById('a-done').click();
  await settle();
  assert.deepEqual(names(d), before);
  assert.ok(!calls.rpc.includes('board_apps_arrange'));
  assert.ok(d.querySelectorAll('#a-list a.push').length);
}));

test('Arrange: a read that set out before the save does not bring the old order back', () => {
  const data = fifteen();
  return page({ signedIn: true, data }, async ({ d, w }) => {
    const client = w.supabase.createClient(), real = client.rpc;
    let let_go;
    const old = { data: { ...data.apps }, error: null };
    client.rpc = async (name, args) => { if (name !== 'board_apps') return real(name, args); await new Promise((r) => { let_go = r; }); return old; };
    [...d.querySelectorAll('#a-fresh button')].pop().click();
    d.getElementById('a-arrange').click();
    key(d, 'lists-0', 'ArrowRight');
    d.getElementById('a-done').click();
    await settle();
    assert.equal(names(d)[1], 'lists 0');
    let_go();
    await settle();
    assert.equal(names(d)[1], 'lists 0');
  });
});

test('Arrange: in a row, 4, 5 or 6, as he says; signing out ends it', () => page({ signedIn: true, data: fifteen(), wide: true }, async ({ d }) => {
  d.getElementById('a-arrange').click();
  const on = () => [...d.querySelectorAll('.ks [aria-pressed=true]')].map((b) => b.id);
  assert.deepEqual(on(), ['k-0-6', 'k-1-5']);
  d.getElementById('k-0-4').click();
  assert.deepEqual(on(), ['k-0-4', 'k-1-5']);
  assert.equal(d.activeElement.id, 'k-0-4');
  assert.equal(d.querySelector('.grp').className, 'grp x4');
  d.getElementById('signout').click();
  await settle();
  assert.equal(d.getElementById('a-bar').hidden, true);
  assert.equal(d.body.classList.contains('arranging'), false);
}));

test('Arrange: he adds a section, puts a tile in it, and it is there after Done', () => {
  const data = fifteen();
  return page({ signedIn: true, data }, async ({ d, calls }) => {
    const heads = () => [...d.querySelectorAll('#a-list h2')].map(text), $ = (id) => d.getElementById(id);
    const type = (v) => { $('sec-input').value = v; $('sec-input').dispatchEvent(new d.defaultView.Event('input', { bubbles: true })); };
    const press = (k) => $('sec-input').dispatchEvent(new d.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    $('a-arrange').click();
    // the board's own two keep their names, since a new app goes by them
    assert.equal(d.querySelectorAll('[id^=sec-name], [id^=sec-off]').length, 0);
    $('a-add').click();
    assert.equal(d.activeElement.id, 'sec-input');
    assert.equal($('a-add').disabled, true);
    press('Enter');
    assert.equal(text($('sec-err')), 'Type a name first.');
    type('APPS');
    assert.equal($('sec-err').hidden, true);
    $('sec-keep').click();
    assert.equal(text($('sec-err')), 'There is already a section called apps.');
    // what he typed stays while he moves a tile
    type('<i>Tols</i>');
    key(d, 'apps-0', 'ArrowRight');
    assert.equal($('sec-input').value, '<i>Tols</i>');
    press('Enter');
    assert.deepEqual(heads(), ['lists', 'apps', '<i>Tols</i>']); // text, never markup
    assert.equal(d.querySelector('#a-list i'), null);
    assert.match(text(d.querySelectorAll('.grp')[2]), /Shows once it has a tile/);
    assert.equal(text($('a-say')), 'Section <i>Tols</i> added. Drag tiles into it.');
    // the way back from a typing mistake
    $('sec-name-2').click();
    type('Tools');
    press('Escape');
    assert.deepEqual(heads()[2], '<i>Tols</i>');
    $('sec-name-2').click();
    type('Tools');
    press('Enter');
    assert.deepEqual(heads(), ['lists', 'apps', 'Tools']);
    assert.ok($('sec-off-2'));
    key(d, 'apps-8', 'ArrowDown');
    assert.equal($('sec-off-2'), null); // it has a tile now
    $('sec-up-2').click();
    $('sec-up-1').click();
    assert.deepEqual(heads(), ['Tools', 'lists', 'apps']);
    assert.equal(d.activeElement.id, 'sec-down-0');
    assert.ok(!calls.rpc.includes('board_apps_arrange'));
    $('a-done').click();
    await settle();
    assert.deepEqual(heads(), ['Tools', 'lists', 'apps']);
    assert.deepEqual(data.apps.layout.map((s) => Object.keys(s).sort().join()), Array(3).fill('across,name,rows'));
    assert.deepEqual(data.apps.layout[0], { name: 'Tools', across: 5, rows: [['apps-8']] });
    // still his to rename the next time
    $('a-arrange').click();
    assert.ok($('sec-name-0') && !$('sec-name-1'));
  });
});

test('Arrange: Done takes a name still in its box, stops at one it can\'t use, and Cancel forgets a section', () => {
  const data = fifteen();
  return page({ signedIn: true, data }, async ({ d, calls }) => {
    const $ = (id) => d.getElementById(id);
    const type = (v) => { $('sec-input').value = v; $('sec-input').dispatchEvent(new d.defaultView.Event('input', { bubbles: true })); };
    $('a-arrange').click();
    $('a-add').click();
    type('Gone');
    $('sec-keep').click();
    $('a-cancel').click();
    $('a-arrange').click();
    assert.equal(d.querySelectorAll('.grp').length, 2);
    $('a-add').click();
    type('lists');
    $('a-done').click();
    await settle();
    assert.match(text($('sec-err')), /already a section called lists/);
    assert.equal($('a-bar').hidden, false);
    assert.ok(!calls.rpc.includes('board_apps_arrange'));
    type('Tools');
    $('a-done').click();
    await settle();
    assert.deepEqual(data.apps.layout.map((s) => s.name), ['lists', 'apps', 'Tools']);
    // empty: kept, not shown, and there to fill or remove the next time
    assert.equal(d.querySelectorAll('.grp').length, 2);
    $('a-arrange').click();
    assert.equal(d.querySelectorAll('.grp').length, 3);
    $('sec-off-2').click();
    assert.equal(d.querySelectorAll('.grp').length, 2);
    // an empty box is no reason to stay
    $('a-add').click();
    $('a-done').click();
    await settle();
    assert.equal($('a-bar').hidden, true);
    assert.equal(data.apps.layout.length, 2);
  });
});

test('a reload stays on the tab in use; it is kept for this window only', async () => {
  const data = sampleData(Date.now());
  await page({ signedIn: true, data }, async ({ d, w }) => {
    d.getElementById('tab-rig').click();
    assert.equal(w.sessionStorage.getItem('sb-tab'), 'rig');
    assert.equal(w.localStorage.getItem('sb-tab'), null);
  });
  await page({ signedIn: true, data, tab: 'rig' }, async ({ d }) => assert.equal(d.getElementById('panel-rig').hidden, false));
});

// A service worker registration the test can hand new workers to. update() fails while down is set.
function fakeWorker() {
  const worker = (state) => Object.assign(new EventTarget(), { state, got: [], postMessage(m) { this.got.push(m); } });
  const reg = Object.assign(new EventTarget(), { waiting: null, installing: null, looks: 0, down: false,
    update: async () => { reg.looks++; if (reg.down) throw new Error('offline'); } });
  const sw = Object.assign(new EventTarget(), { controller: {}, register: async () => reg });
  // A new version comes in: found, downloaded, then waiting.
  const release = (w = worker('installing')) => { reg.installing = w; reg.dispatchEvent(new Event('updatefound')); w.state = 'installed'; reg.installing = null; reg.waiting = w; w.dispatchEvent(new Event('statechange')); return w; };
  return { sw, reg, release, worker };
}
// Puts the app out of view or back in, at a moment some minutes after the start.
function viewer(d, w) {
  const start = w.Date.now();
  let seen = 'visible';
  Object.defineProperty(d, 'visibilityState', { configurable: true, get: () => seen });
  const at = (min) => { w.Date.now = () => start + min * 60e3; };
  return { at, go: async (state, min) => { at(min); seen = state; d.dispatchEvent(new w.Event('visibilitychange')); await settle(); } };
}

test('new version: looked for on coming back, at most once in 3 minutes, and every hour in view', () => {
  const f = fakeWorker();
  return page({ signedIn: true, data: sampleData(Date.now()), sw: f.sw }, async ({ d, w }) => {
    const v = viewer(d, w), bar = d.getElementById('update');
    assert.equal(f.reg.looks, 0); // the browser looked by itself when the page loaded
    await v.go('hidden', 10);
    assert.equal(f.reg.looks, 0);
    await v.go('visible', 11);
    assert.equal(f.reg.looks, 1);
    await v.go('hidden', 12); await v.go('visible', 13);
    assert.equal(f.reg.looks, 1);
    await v.go('visible', 14.5);
    assert.equal(f.reg.looks, 2);
    assert.equal(bar.hidden, true); // a look that finds nothing says nothing

    v.at(74); w.__hour(); await settle();
    assert.equal(f.reg.looks, 3);
    await v.go('hidden', 75); v.at(134); w.__hour(); await settle();
    assert.equal(f.reg.looks, 3); // not while nobody sees it

    // offline: silent, and tried again the next time without the wait
    f.reg.down = true;
    await v.go('visible', 140);
    assert.deepEqual([f.reg.looks, bar.hidden], [4, true]);
    f.reg.down = false;
    await v.go('visible', 140.5);
    assert.equal(f.reg.looks, 5);

    const first = f.release();
    assert.equal(bar.hidden, false);
    assert.equal(text(bar), 'A new version is ready. Reload');
    assert.deepEqual(first.got, []); // nothing reloads by itself
    const second = f.release(); // an even newer one before he pressed
    d.getElementById('reload').click();
    assert.deepEqual([first.got, second.got], [[], ['skip-waiting']]);
  });
});

test('new version: one that already waits is offered when he comes back, and no first install is', async () => {
  const f = fakeWorker();
  await page({ signedIn: true, data: sampleData(Date.now()), sw: f.sw }, async ({ d, w }) => {
    const v = viewer(d, w);
    f.reg.waiting = f.worker('installed'); // it came while nothing here was told, such as in another window
    await v.go('visible', 1);
    assert.deepEqual([d.getElementById('update').hidden, f.reg.looks], [false, 0]);
  });
  const g = fakeWorker();
  g.sw.controller = null; // the very first visit has no older version to leave
  await page({ data: sampleData(Date.now()), sw: g.sw }, async ({ d }) => { g.release(); assert.equal(d.getElementById('update').hidden, true); });
  // one that was still coming in when the page asked
  const h = fakeWorker(), w1 = h.reg.installing = h.worker('installing');
  await page({ data: sampleData(Date.now()), sw: h.sw }, async ({ d }) => { w1.state = 'installed'; w1.dispatchEvent(new Event('statechange')); assert.equal(d.getElementById('update').hidden, false); });
});

test('no em dashes anywhere on the page once drawn', () => page({ signedIn: true, data: sampleData(Date.now()) }, async ({ d }) => {
  d.getElementById('r-done-sum').click();
  assert.doesNotMatch(d.body.textContent, /\u2014/);
}));

// ---------- the model's own sessions in the Rig tab (01/01/27). Made-up data only ----------
const mTime = (now) => (min) => new Date(now + min * 60e3).toISOString();
const mSession = (now) => (job, kind, status, over) => ({ id: `s-${job}`, job, kind, status, who: 'Gary', device: 'Rig', model: 'sample-30b', start: mTime(now)(-28), last_seen: mTime(now)(-1), ...over });
// A rig that sends, with one World Sim job behind whatever lines says.
function modelRig(now, lines, sessions) {
  const m = mTime(now), data = sampleData(now);
  data.rig = { now: m(0), alive: [], sessions: [], workers: [], writer: { pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1), workers_at: m(-1) }, lines };
  data.llm = { now: m(0), writer: { sent_at: m(-1), unread: 0, more: 0 }, sessions };
  return data;
}
const mBook = (now) => (project, job, a, b, end) => { const m = mTime(now), x = { project, job, holds: ['gpu', '8080'] };
  return [{ ...x, event: 'claim', ts: m(Math.min(a, 0) - 5), planned_start: m(a), eta_end: m(b) }, ...(a <= 0 ? [{ ...x, event: 'start', ts: m(a) }] : []), ...(end === undefined ? [] : [{ ...x, event: 'end', ts: m(end), rc: 0 }])]; };
const rigCells = (d, id) => [...d.querySelectorAll(`#${id} ${DATA}`)].map((tr) => Object.fromEntries([...tr.querySelectorAll('td')].map((c) => [c.dataset.l, text(c)])));
const rigHead = (d, id) => text(d.querySelector(`#${id} .sec`));
const reread = async (d) => { d.querySelector('#r-fresh button').click(); await settle(); };

test('Rig tab: a chat has the baton until the minutes he has set after the last message, and says so', () => {
  const now = Date.now(), ses = mSession(now), book = mBook(now), m = mTime(now), hrs = (min) => `${L.hstr(now + min * 60e3)} hrs`;
  const data = modelRig(now, [...book('localllm', 'ui-chat-x', -28, 32), ...book('worldsim', 'sample-gate', 45, 200)], [ses('ui-chat-x', 'chat', 'running', { device: 'Phone', quiet_min: 15 })]);
  return page({ signedIn: true, data }, async ({ d, calls }) => {
    assert.ok(calls.rpc.includes('board_llm'));
    assert.equal(d.getElementById('tab-llm'), null);
    d.getElementById('tab-rig').click();
    const look = () => [...d.querySelectorAll('#r-readouts .readout')].map(text);
    assert.equal(look()[0], 'Rig now Chat Local LLM, seen 1 min ago In use. Has the rig until 15 min after the last message');
    assert.match(look()[1], /, later if the chat goes on$/);
    let [r] = rigCells(d, 'r-baton');
    assert.equal(rigHead(d, 'r-baton'), 'Baton 1 job running');
    assert.deepEqual([r.Project, r.Job, r['Expected end'], r.Status, r['Free in'], r['Needs you']], ['Local LLM', 'Chat Phone, ui-chat-x', 'Not fixed', 'In use Has the rig until 15 min after the last message', 'Not fixed', 'No']);
    assert.match(r['Last seen alive'], /^1 min ago /);
    assert.equal(d.querySelector('#r-baton .prog'), null); // its slot is a formality: no bar of it
    assert.equal(rigCells(d, 'r-queued')[0].Status, 'Booked Waits for the chat');
    assert.doesNotMatch(text(d.getElementById('panel-rig')), /sample-30b|rails/);

    data.llm.sessions = [ses('ui-chat-x', 'chat', 'running', { until: m(50) })]; // World Sim's job waits, so it has an end now
    await reread(d);
    [r] = rigCells(d, 'r-baton');
    assert.equal(r.Status, `In use A job is waiting, hands over at ${L.hrs(now + 50 * 60e3, now)}`);
    assert.ok(r['Expected end'].endsWith(hrs(50)));
    assert.match(r['Free in'], /^(49|50) min$/);

    data.llm.sessions = [ses('ui-chat-x', 'chat', 'idle', { device: 'Phone', quiet_min: 15, until: m(6) })];
    await reread(d);
    [r] = rigCells(d, 'r-baton');
    assert.match(r.Status, new RegExp(`^Quiet for [89] min Lets go of the rig at ${L.hrs(now + 6 * 60e3, now)}$`));
    assert.ok(d.querySelector('#r-baton .s-quiet'));
    assert.ok(r['Expected end'].endsWith(hrs(6)));
    assert.match(r['Free in'], /^[56] min$/);
    assert.match(look()[1], /, if the chat stays quiet$/);
  });
});

test("Rig tab: a chat whose booked end is pushed back keeps its first start, and its bar doesn't begin again", () => {
  const now = Date.now(), ses = mSession(now), m = mTime(now), x = { project: 'localllm', job: 'ui-chat-x', holds: ['gpu', '8080'] };
  const push = (ts, eta) => ({ ...x, event: 'start', ts: m(ts), planned_start: m(-95), eta_end: m(eta) });
  const data = modelRig(now, [...mBook(now)('localllm', 'ui-chat-x', -95, -35), push(-65, -5), push(-35, 25)], []);
  return page({ signedIn: true, data }, async ({ d }) => {
    const begun = (r) => assert.ok(r.Started.endsWith(`${L.hstr(now - 95 * 60e3)} hrs`), r.Started);
    let rows = rigCells(d, 'r-baton');
    assert.equal(rows.length, 1);
    begun(rows[0]);
    assert.match(rows[0]['Free in'], /^(24|25) min$/);
    assert.match(rows[0].Job, /^ui-chat-x 1 h 35 min of the 2 h booked Time, not work done/);

    data.llm.sessions = [ses('ui-chat-x', 'chat', 'running', { quiet_min: 15 })]; // the same once the model's own list comes
    await reread(d);
    rows = rigCells(d, 'r-baton');
    begun(rows[0]);
    assert.equal(rows[0]['Free in'], 'Not fixed');

    data.llm.sessions = [ses('ui-chat-x', 'task', 'waiting')]; // its booking runs on, so nothing in Baton says it waits
    await reread(d);
    assert.equal(rigCells(d, 'r-baton')[0].Status, 'Running');
  });
});

test('Rig tab: a task shows its steps and when it is expected to end, and one that gave the rig away waits in Queued', () => {
  const now = Date.now(), ses = mSession(now), book = mBook(now), m = mTime(now), hrs = (min) => `${L.hstr(now + min * 60e3)} hrs`;
  const data = modelRig(now, book('localllm', 'ui-task-9', -70, 60), [ses('ui-task-9', 'task', 'running', { progress: '3 of 9 steps', until: m(41) }), ses('ui-chat-gone', 'chat', 'idle')]);
  return page({ signedIn: true, data }, async ({ d }) => {
    const [r] = rigCells(d, 'r-baton');
    assert.equal(r.Job, "Task Rig, ui-task-9 3 of 9 steps The task's own count");
    assert.equal(r.Status, `Running Has the rig until about ${L.hrs(now + 41 * 60e3, now)}`);
    assert.ok(d.querySelector('#r-baton .b-steps'));
    assert.ok(r['Expected end'].endsWith(hrs(41)));
    assert.equal(rigCells(d, 'r-queued').length, 0); // an open chat without the rig has no row
    assert.match(text(d.getElementById('r-table')), /1 chat of the model is open and doesn't hold the rig\./);
    assert.equal(text(d.getElementById('count-rig')), '1');

    data.rig.lines = [...book('localllm', 'ui-task-9', -70, 60, -20), ...book('worldsim', 'sample-gate', -19, 90)];
    data.llm.sessions = [ses('ui-task-9', 'task', 'waiting', { progress: '3 of 9 steps' })];
    await reread(d);
    assert.deepEqual(rigCells(d, 'r-baton').map((x) => x.Job.split(' ')[0]), ['sample-gate']);
    const [q] = rigCells(d, 'r-queued');
    assert.deepEqual([q.Project, q.Session, q.Holds, q.Status, q['Needs you']], ['Local LLM', 'Task Rig, ui-task-9', '', 'Waiting Gave the rig to another job, goes on when it is free', 'No']);
    assert.equal(rigHead(d, 'r-queued'), 'Queued 1 waiting');
  });
});

test('Rig tab: ended sessions stand with their booking, and an error is a failed job that asks nothing of him', () => {
  const now = Date.now(), ses = mSession(now), book = mBook(now), m = mTime(now);
  const data = modelRig(now, [...book('localllm', 'a', -90, -30, -40), ...book('localllm', 'b', -200, -130, -140), ...book('localllm', 'bare', -300, -250, -260)],
    [ses('a', 'task', 'ended', { how: 'error', end: m(-40), progress: '2 of 9 steps' }), ses('b', 'chat', 'ended', { how: 'context full', end: m(-140), device: 'Laptop' }), ses('old', 'image', 'ended', { end: m(-900), device: undefined, job: '<b>x</b>' })]);
  return page({ signedIn: true, data }, async ({ d }) => {
    assert.equal(d.getElementById('r-done').hidden, true);
    assert.equal(text(d.getElementById('r-done-sum')), 'Finished 4, 1 failed Show');
    const r = rigCells(d, 'r-done');
    assert.deepEqual(r.map((x) => [x.Job || x.Session, x.Status, x['Needs you']]), [['Task Rig, a 2 of 9 steps', 'Failed It ended with an error', 'No'], ['Chat Laptop, b', 'Context full', 'No'], ['bare', 'Done', 'No'], ['Image Gary, <b>x</b>', 'Ended How was not given', 'No']]);
    assert.equal(d.querySelector('#panel-rig td b b'), null); // text, never HTML
    assert.match(text(d.getElementById('r-readouts')), /^Rig now Free Nothing booked .* Needs you 0 /);
    assert.equal(text(d.getElementById('count-rig')), '0');
  });
});

test('Rig tab: with no list, an old one or a failed read the bookings stand, and nothing is said of a session now', () => {
  const now = Date.now(), ses = mSession(now), m = mTime(now), name = 'ui-task-9';
  const data = modelRig(now, mBook(now)('localllm', name, -70, 41), []), opts = { signedIn: true, data };
  data.llm = undefined; // as it is before Local LLM's page writes any file
  return page(opts, async ({ d }) => {
    const note = () => text(d.getElementById('r-note')), row = () => rigCells(d, 'r-baton')[0];
    assert.deepEqual([row().Job.split(' ')[0], row().Status, note()], [name, 'Running', '']);
    assert.match(text(d.getElementById('r-readouts')), /^Rig now ui-task-9 Local LLM Free from /);

    data.llm = { now: m(0), writer: { sent_at: m(-20), unread: 2, more: 0 }, sessions: [ses(name, 'task', 'running', { until: m(41), last_seen: m(-22) })] };
    await reread(d);
    assert.match(row().Status, /^Running Running when last seen, expected until about (\d\d\/\d\d\/\d\d )?\d{4} hrs$/);
    assert.match(row()['Last seen alive'], /^Not known now /);
    assert.match(note(), /^Note The list of the model's own sessions last came .* who has the rig is right, but not what a chat or a task is doing now\.$/);
    assert.match(text(d.getElementById('r-table')), /2 session files of the model could not be read/);
    assert.equal(d.getElementById('r-baton').className, ''); // the baton itself is known

    data.llm.writer = { sent_at: m(-1), unread: 0, more: 0 };
    await reread(d);
    assert.match(row()['Last seen alive'], /^No sign of life /);
    assert.equal(rigHead(d, 'r-baton'), 'Baton 0 running, 1 with no sign of life');

    data.llm.sessions = [ses(name, 'task', 'running')];
    opts.llmError = { code: '42501', message: 'not allowed' }; // no reason to sign him out
    await reread(d);
    assert.match(text(d.getElementById('r-merr')), /^Could not read the model's own sessions\. Showing what was read at \d{4} hrs\.$/);
    assert.match(row().Status, /when last seen/);
    assert.equal(d.getElementById('app').hidden, false);
  });
});

test('Rig tab: a session that runs with no booking is a note, and the rig is then not called free', () => {
  const now = Date.now(), data = modelRig(now, [], [mSession(now)('ui-task-9', 'task', 'running')]);
  return page({ signedIn: true, data }, async ({ d }) => {
    assert.match(text(d.getElementById('r-note')), /^Note 1 task of the model says it runs, but no job on the rig has started for it\. /);
    assert.match(text(d.getElementById('r-readouts')), /^Rig now Not known The model runs with no booking Free from Not known The model runs with no booking /);
    assert.equal(text(d.getElementById('r-baton')), 'Baton 0 running No booked job is running.');
  });
});

test('a window that was left on the old LLM tab opens on the Rig tab', () => page({ signedIn: true, data: sampleData(Date.now()), tab: 'llm' }, async ({ d, w }) => {
  assert.equal(d.getElementById('panel-rig').hidden, false);
  assert.equal(w.sessionStorage.getItem('sb-tab'), 'rig');
}));

// Made-up states, never the real ones: this repo is public.
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 16) Chrome/140', WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140';
const noSessions = (now) => ({ now: mTime(now)(0), writer: { sent_at: mTime(now)(-1), unread: 0, more: 0 }, sessions: [] });
test('Rig tab: no rails on the phone, and they are not even asked for', () => {
  const data = sampleData(Date.now());
  data.llm = noSessions(Date.now());
  data.rails = { written: new Date().toISOString(), limits: [{ name: 'time', on: false }] };
  return page({ signedIn: true, data, ua: PHONE_UA }, async ({ d, w, calls }) => {
    assert.equal(calls.rails, false);
    assert.equal(d.getElementById('r-rails').childNodes.length, 0);
    assert.doesNotMatch(text(d.getElementById('panel-rig')), /rails?\b/i);
    w.localStorage.setItem('statusboard-this-is-the-rig', 'yes'); // the mark alone is not enough on a phone
    d.querySelector('#r-fresh button').click();
    await settle();
    assert.equal(calls.rails, false);
    assert.equal(d.getElementById('r-rails').childNodes.length, 0);
  });
});

test('Rig tab: rails on the rig, once he has said that it is the rig, and never on when that is not known', () => {
  const data = sampleData(Date.now()), opts = { signedIn: true, data, ua: WINDOWS_UA }, now = Date.now(), m = (min) => new Date(now + min * 60e3).toISOString();
  return page(opts, async ({ d, w, calls }) => {
    const again = async () => { d.querySelector('#r-fresh button').click(); await settle(); };
    const box = d.getElementById('r-rails'), states = () => [...box.querySelectorAll('[data-l=State]')].map(text);
    // a Windows computer that is not marked, such as the laptop: one line, no rails, none asked for
    assert.equal(text(box), 'The rails show on the rig only. This is the rig');
    assert.equal(calls.rails, false);
    d.getElementById('r-rig-yes').click();
    assert.match(text(box), /^The model's rails Loading\. /);
    assert.equal(d.activeElement.id, 'r-rig-no');
    await settle();
    assert.equal(calls.rails, true);
    assert.equal(w.localStorage.getItem('statusboard-this-is-the-rig'), 'yes');
    assert.equal(text(box), "The model's rails The rig sends no rails now, so the board can't tell which are on. This browser is marked as the rig. Not the rig");

    data.llm = noSessions(now);
    data.rails = { written: m(-2), always_on: 'Always on: made-up rule.', other: 1, limits: [
      { name: 'tool_calls', on: true, since: m(-60), values: { order: 7, chat: 1234 } }, { name: 'time', on: false }, { name: 'loop_stop', on: true }, { name: 'same_call', on: true }] };
    await again();
    assert.deepEqual([...box.querySelectorAll('tbody tr')].slice(0, 2).map(text).map((t) => t.replace(/\d{2}\/\d{2}\/\d{2} \d{4} hrs/, 'T')), ['Limit on tool calls On Since T', 'Limit on files changed Not given']);
    assert.match(text(box), /^The model's rails 3 on, 1 off, 5 not given\. Written on the rig .* Limit on time Off /);
    assert.match(text(box), / Always on: made-up rule\. The rig names 1 more that this board doesn't know yet\. This browser /);
    assert.doesNotMatch(text(box), /1,?234/); // on or off, no numbers
    assert.equal(box.querySelectorAll('input, a, select, table button').length, 0); // no switch yet

    for (const stop of [() => { data.rails.written = m(-13); }, () => { data.llm.writer.sent_at = m(-15); data.rails.written = m(-16); }, () => { data.llm = noSessions(now); data.rails.written = m(-1); opts.llmError = { code: 'x', message: 'network' }; }]) {
      stop();
      await again();
      assert.equal(box.querySelector('table').className, 'rails off');
      assert.ok(states().every((t) => t.startsWith('Not known')), states().join());
      assert.match(text(box), /^The model's rails Not known now\. Last written on the rig /);
      assert.doesNotMatch(text(box), /made-up rule|\d on, /);
    }
    opts.llmError = null;
    d.getElementById('r-rig-no').click(); // the way back, and what was read goes with it
    assert.equal(text(box), 'The rails show on the rig only. This is the rig');
    await again();
    assert.equal(calls.rails, false);
    assert.equal(w.localStorage.getItem('statusboard-this-is-the-rig'), null);
  });
});
