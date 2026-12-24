// Page test: loads index.html in jsdom with a fake Supabase client, signs in, and checks
// what each tab shows. No network: the fake answers the four board_* reads.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const H = 3600e3;

function sampleData(now) {
  const iso = (h) => new Date(now + h * H).toISOString();
  return {
    progress: [
      { id: 'localllm', name: 'Local LLM', state: 'on_track', next: 'P2-S10e grade', whose: 'claude', updated_at: iso(-1), source: 'brief', order: 1, link: 'https://claude.ai/project/abc' },
      { id: 'jobhunt', name: 'Job hunt <img src=x onerror=alert(1)>', state: 'needs_you', next: 'Reply to recruiter', whose: 'gary', updated_at: iso(-2), due: '2026-12-31', order: 5, link: 'javascript:alert(1)' },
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

function fakeSupabase(opts) {
  const calls = { signIn: [], signOut: 0, rpc: [] };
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
    rpc: async (name) => {
      calls.rpc.push(name);
      if (!session) return { data: null, error: { code: '42501', message: 'not allowed' } };
      if (opts.member === false) return { data: null, error: { code: '42501', message: 'not allowed' } };
      if (name === 'board_me') return { data: { name: 'Gary' }, error: null };
      if (name === 'board_progress') return { data: opts.data.progress, error: null };
      if (name === 'board_rig') return { data: opts.data.rig, error: null };
      if (name === 'board_news') return { data: opts.data.news || { latest: null }, error: null };
      return { data: null, error: { message: 'unknown' } };
    },
  };
  return { client, calls };
}

async function boot(opts) {
  const html = src('index.html').replace(/<script src="[^"]+"><\/script>\n/g, '');
  const dom = new JSDOM(html, { url: 'https://example.test/statusboard/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const fake = fakeSupabase(opts);
  w.supabase = { createClient: () => fake.client };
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

test('signed out: only the sign-in form shows', () => page({ signedIn: false, data: sampleData(Date.now()) }, async ({ d }) => {
  assert.equal(d.getElementById('signin').hidden, false);
  assert.equal(d.getElementById('app').hidden, true);
}));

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
  assert.deepEqual(rows.map((r) => r.className), ['row needs_you', 'row blocked', 'row on_track']);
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
  assert.match(text(d.getElementById('p-readouts')), /Needs you 1 .*Blocked 1 .*Next date 31\/12\/26/);
}));

test('Rig tab: live bookings, needs you, finished folded, writer note', () => page({ signedIn: true, data: sampleData(Date.now()) }, async ({ d }) => {
  d.getElementById('tab-rig').click();
  assert.equal(d.getElementById('panel-rig').hidden, false);
  assert.equal(d.getElementById('panel-progress').hidden, true);
  const trs = [...d.querySelectorAll('#r-table tbody tr')];
  assert.equal(trs.length, 2);
  assert.match(text(trs[0]), /World Sim gate-rerun gpu, 8080 .*Running Overlaps chest-b02 3 h No/);
  assert.match(text(trs[1]), /Local LLM chest-b02 .*Booked .*Approve/);
  assert.ok(trs[1].querySelector('.warn')); // overlaps gate-rerun on gpu
  assert.equal(trs[0].querySelectorAll('td').length, 10);
  assert.equal(trs[0].querySelector('td').dataset.l, 'Project');
  assert.equal(text(d.getElementById('r-done-sum')), 'Show finished (1)');
  assert.match(text(d.getElementById('r-note')), /not sending the board here yet/);
  // the Rig count is live bookings (2), in the needs-you colour because chest-b02 waits on Gary
  assert.equal(text(d.getElementById('count-rig')), '2');
  assert.equal(d.getElementById('count-rig').classList.contains('info'), false);
  assert.match(d.getElementById('count-rig').title, /2 live bookings, 1 waiting on you/);
  assert.match(text(d.getElementById('r-readouts')), /Rig now gate-rerun World Sim/);
  // no figures from the rig yet: both drives say not read
  assert.match(text(d.getElementById('r-disks')), /^D: free not read Not sent yet E: free not read Not sent yet$/);
  // headings in the order the rig page uses
  assert.deepEqual([...d.querySelectorAll('#r-table th')].map(text),
    ['Project', 'Job', 'Holds', 'Booked at', 'Start', 'Expected end', 'Actual end', 'Status', 'Free in', 'Needs you']);
  // a live job shows its expected end and has no actual end yet
  const col = (tr, l) => [...tr.querySelectorAll('td')].find((td) => td.dataset.l === l);
  trs.forEach((tr) => {
    assert.match(text(col(tr, 'Expected end')), /hrs$/);
    assert.equal(text(col(tr, 'Actual end')), 'Not yet');
  });
}));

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
      const tr = [...d.querySelectorAll('#r-done tbody tr')].find((x) => text(x.querySelector('.job')) === job);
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
    assert.match(text(d.querySelector('#r-table tbody tr')), /chest-go-B02 .*Running/);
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
    assert.equal(e2.className, 'readout');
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

test('no em dashes anywhere on the page once drawn', () => page({ signedIn: true, data: sampleData(Date.now()) }, async ({ d }) => {
  d.getElementById('r-done-wrap').open = true;
  assert.doesNotMatch(d.body.textContent, /\u2014/);
}));
