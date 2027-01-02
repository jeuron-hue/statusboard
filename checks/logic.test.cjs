// Tests for js/logic.js: the rules that turn board rows into what the screen shows.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/logic.js');

const NOW = Date.parse('2026-12-15T12:00:00Z'); // 15/12/26 2000 hrs Singapore
const iso = (h) => new Date(NOW + h * L.HOUR).toISOString();

test('Singapore dates and times', () => {
  assert.equal(L.dstr(NOW), '15/12/26');
  assert.equal(L.hstr(NOW), '2000');
  assert.equal(L.dt(Date.parse('2026-12-15T16:30:00Z')), '16/12/26 0030 hrs');
  assert.equal(L.t('2026-12-27'), Date.parse('2026-12-27T23:59:00+08:00'));
  assert.ok(Number.isNaN(L.t('soon')));
  assert.equal(L.dur(95 * L.MIN), '1 h 35 min');
  assert.equal(L.dur(50 * L.HOUR), '2 d 2 h');
  assert.equal(L.ago(3 * L.DAY), '3 d');
});

test('progress sort: state, then nearest due, then order', () => {
  const rows = [
    { id: 'a', name: 'A', state: 'on_track', order: 1 },
    { id: 'b', name: 'B', state: 'needs_you', order: 5, due: '2026-12-20' },
    { id: 'c', name: 'C', state: 'needs_you', order: 2, due: '2026-12-18' },
    { id: 'd', name: 'D', state: 'idle', order: 0 },
    { id: 'e', name: 'E', state: 'blocked', order: 9 },
    { id: 'f', name: 'F', state: 'weird', order: 3 },
  ];
  const v = L.progressView(rows, NOW);
  assert.deepEqual(v.live.map((r) => r.id), ['c', 'b', 'e', 'a']);
  assert.deepEqual(v.idle.map((r) => r.id), ['d', 'f']); // unknown state counts as idle
  assert.equal(v.needs.length, 2);
  assert.equal(v.blocked.length, 1);
  assert.equal(v.next.area.id, 'c');
});

test('a dropped notice is in no list or count but Dropped, until its card has other words', () => {
  const drop = (id, over) => ({ id, words: 'w' + id, at: iso(-id), put_back: false, on_card: true, seen_by: null, seen_at: null, ...over });
  const card = (id, state, drops) => ({ id, name: id, state, next: 'n', due: '2026-12-20', updated_at: iso(-1), drops });
  const v = L.progressView([
    card('a', 'needs_you', [drop(3)]), card('b', 'blocked', [drop(1)]), card('c', 'idle', [drop(2)]),
    card('d', 'needs_you', [drop(4, { on_card: false, seen_by: 'x', seen_at: iso(0) })]),
    card('e', 'on_track', [drop(5, { put_back: true })]), card('f', 'on_track', [drop(6, { put_back: true, on_card: false })]),
    card('g', 'on_track', undefined), card('h', 'on_track', [null, { id: 'x' }]),
  ], NOW);
  assert.deepEqual(v.live.map((r) => r.id), ['d', 'e', 'f', 'g', 'h']);
  assert.deepEqual([v.needs.map((m) => m.area.id), v.blocked, v.idle, v.next.area.id], [['d'], [], [], 'd']);
  // newest first; one put back is listed only while the card lacks its words
  assert.deepEqual(v.dropped.map((x) => x.area.id), ['b', 'c', 'a', 'd', 'f']);
  assert.equal(v.count, 8);
});

test('done is listed apart from dropped, and folds once it is over', () => {
  const press = (id, over) => ({ id, words: 'w' + id, at: iso(-id), done: true, put_back: false, on_card: false, seen_by: null, seen_at: null, ...over });
  const seen = { seen_by: 'x', seen_at: iso(0) };
  const card = (id, ...drops) => ({ id, name: id, state: 'needs_you', next: 'n', updated_at: iso(-1), drops });
  const v = L.progressView([card('a', press(1, { on_card: true, ...seen })), card('b', press(2)), card('c', press(3, seen), press(4, { done: false, ...seen })),
    card('d', press(5, { put_back: true })), card('e', press(6, { put_back: true, on_card: true }))], NOW);
  const ids = (rows) => rows.map((x) => x.id);
  assert.deepEqual(v.needs.map((m) => m.area.id), ['b', 'c', 'd', 'e']);
  assert.deepEqual([ids(v.done), ids(v.doneNow), ids(v.doneOver), ids(v.dropped)], [[1, 2, 3, 5], [1, 2, 5], [3], [4]]);
  assert.equal(L.cleanArea(card('a', press(1, { on_card: true }))).pressed.done, true);
  // a week old: its chat may be closed, so it no longer waits in view for that
  const week = L.progressView([card('a', press(1, { on_card: true, at: iso(-169) })), card('b', press(2, { at: iso(-167) }))], NOW);
  assert.deepEqual([ids(week.doneNow), ids(week.doneOver)], [[2], [1]]);
  // a board from before migration 0016 gives no done: then it is a drop
  assert.equal(L.cleanArea(card('a', { id: 1, words: 'w', on_card: true })).drops[0].done, false);
});

test('stale: a matter that its chat has not sent for 2 days', () => {
  assert.equal(L.isStale(L.cleanArea({ id: 'x', state: 'on_track', updated_at: iso(-49) }).matters[0], NOW), true);
  assert.equal(L.isStale(L.cleanArea({ id: 'y', state: 'on_track', updated_at: iso(-47) }).matters[0], NOW), false);
  assert.deepEqual(L.cleanArea({ id: 'z', state: 'idle', updated_at: iso(-200) }).matters, []);
});

// Matters as migration 0021 gives them.
const mat = (id, text, over) => ({ id, old: false, text, detail: '', project: '', chat: 'Chat 1', whose: 'gary', state: 'needs_you', due: null, updated_at: iso(-1), press: null, ...over });
const ofCard = (id, matters, over) => ({ id, name: id.toUpperCase(), state: 'idle', next: '', order: 9, updated_at: iso(-90), drops: [], matters, ...over });

test('matters: a card stands by its most pressing one that is his, and the rest of its matters follow', () => {
  const claude = { whose: 'claude', state: 'on_track' };
  const v = L.progressView([
    ofCard('a', [mat(1, 'claude soon', { ...claude, due: '2026-12-16' }), mat(2, 'his, later', { state: 'on_track', due: '2027-01-15' })]),
    ofCard('b', [mat(3, 'no date'), mat(4, 'stuck', { whose: 'claude', state: 'blocked', due: '2026-12-16' }), mat(5, 'next week', { due: '2026-12-22' }), mat(6, 'tomorrow', { due: '2026-12-16T18:00:00+08:00' })]),
    ofCard('c', [mat(7, 'in two days', { due: '2026-12-17' })], { order: 1 }),
    ofCard('d', []), ofCard('e', [mat(8, 'claude', claude)], { order: 1 }),
    ofCard('f', [{ ...mat(0, 'old line', { old: true, state: 'blocked' }) }]),
  ], NOW);
  assert.deepEqual(v.live.map((r) => [r.id, r.state, r.matters.map((m) => m.text)]), [
    ['b', 'needs_you', ['tomorrow', 'next week', 'no date', 'stuck']], ['c', 'needs_you', ['in two days']], ['f', 'blocked', ['old line']],
    ['a', 'on_track', ['his, later', 'claude soon']], ['e', 'on_track', ['claude']]]);
  assert.deepEqual(v.idle.map((r) => r.id), ['d']);
  // counted by matter, and told by project
  assert.deepEqual([v.needs.length, L.whereText(v.needs), v.blocked.length, L.whereText(v.blocked)], [4, 'B and 1 other project', 2, 'B and 1 other project']);
  assert.equal(L.whereText(v.needs.slice(0, 3)), 'B');
  assert.deepEqual([v.next.text, v.next.area.name], ['tomorrow', 'B']);
  // the old line goes by the card's own id, so that a press on it is known from one on a matter
  assert.deepEqual(v.live.flatMap((r) => r.matters.map((m) => m.key)), ['b-6', 'b-5', 'b-3', 'b-4', 'c-7', 'f', 'a-2', 'a-1', 'e-8']);
  // the newest word on the card, whoever wrote it
  assert.equal(v.live[0].updated, NOW - L.HOUR);
});

test('matters: a press takes off its own only', () => {
  const press = (id, over) => ({ id, words: 'w', project: '', at: iso(-1), done: true, put_back: false, on_card: true, seen_by: null, seen_at: null, ...over });
  const two = (...presses) => ofCard('a', [mat(1, 'one', { press: 11, detail: 'small' }), mat(2, 'two', { press: presses.length > 1 ? 12 : null })], { drops: presses });
  const v = L.progressView([two(press(11))], NOW);
  assert.deepEqual([v.live[0].matters.map((m) => m.text), v.needs.length, v.done.length, v.live[0].pressed], [['two'], 1, 1, null]);
  assert.deepEqual([v.done[0].keys, v.done[0].detail], [['a-1'], 'small']);
  const all = L.progressView([two(press(11), press(12, { done: false }))], NOW);
  assert.deepEqual([all.live, all.idle, all.done.length, all.dropped.length], [[], [], 1, 1]);
});

test('links: only https://claude.ai/ paths are kept', () => {
  const ok = (link) => L.cleanArea({ id: 'x', link }).link;
  assert.equal(ok('https://claude.ai/project/abc-123'), 'https://claude.ai/project/abc-123');
  assert.equal(ok('javascript:alert(1)'), '');
  assert.equal(ok('https://claude.ai.evil.example/x'), '');
  assert.equal(ok('https://claude.ai/x?next=https://evil.example'), '');
  assert.equal(ok('http://claude.ai/x'), '');
  assert.equal(ok('https://claude.ai/' + 'a'.repeat(200)), '');
});

test('due text keeps the time only when one was given', () => {
  assert.equal(L.dueText(L.cleanArea({ state: 'on_track', due: '2026-12-27' }).matters[0]), '27/12/26');
  assert.equal(L.dueText(L.cleanArea({ state: 'on_track', due: '2026-12-27T09:30:00+08:00' }).matters[0]), '27/12/26 0930 hrs');
});

const RIG = [
  { project: 'worldsim', job: 'gate-rerun', event: 'claim', ts: iso(-6), planned_start: iso(-5), eta_end: iso(3), holds: ['gpu', '8080'], needs_gary: 'no' },
  { project: 'worldsim', job: 'gate-rerun', event: 'start', ts: iso(-5) },
  { project: 'localllm', job: 'chest-b02', event: 'claim', ts: iso(-4), planned_start: iso(3), eta_end: iso(14), holds: ['gpu', 'fence', '8080'], needs_gary: 'approve' },
  { project: 'localllm', job: 'old-job', event: 'claim', ts: iso(-30), planned_start: iso(-29), eta_end: iso(-20), holds: ['gpu'] },
  { project: 'localllm', job: 'old-job', event: 'start', ts: iso(-29) },
  { project: 'localllm', job: 'old-job', event: 'end', ts: iso(-21) },
  { project: 'localllm', job: 'lost', event: 'claim', ts: iso(-10), planned_start: iso(-9), eta_end: iso(-2), holds: ['fence'] },
  { project: 'worldsim', job: 'dropped', event: 'claim', ts: iso(-3), planned_start: iso(20) },
  { project: 'worldsim', job: 'dropped', event: 'cancel', ts: iso(-1) },
];

test('rig statuses', () => {
  const v = L.rigView(RIG, NOW);
  const st = Object.fromEntries(v.list.map((b) => [b.job, b.status]));
  assert.deepEqual(st, { 'gate-rerun': 'running', 'chest-b02': 'booked', 'old-job': 'done', lost: 'stale', dropped: 'cancelled' });
  assert.deepEqual(v.shown.map((b) => b.job), ['lost', 'gate-rerun', 'chest-b02']); // by start
  assert.deepEqual(v.finished.map((b) => b.job), ['dropped', 'old-job']);
  assert.equal(v.holders[0].job, 'gate-rerun');
  assert.equal(v.freeAt, NOW + 14 * L.HOUR);
});

test('a later start line moves the expected end, never the start, unless the job was started again', () => {
  const x = { project: 'localllm', job: 'sample', holds: ['gpu', '8080'] }, ids = (v) => v.shown.map((b) => [b.status, b.started - NOW, b.eta - NOW]);
  const start = (ts, planned, eta) => ({ ...x, event: 'start', ts: iso(ts), planned_start: planned === undefined ? undefined : iso(planned), eta_end: iso(eta) });
  const first = [{ ...x, event: 'claim', ts: iso(-3.1), planned_start: iso(-3), eta_end: iso(-2) }, start(-3, -3, -2)], pushed = [...first, start(-2.5, -3, -1), start(-0.2, -3, 0.5)];
  // pushed back twice: one booking, its first start, its newest end, so it is not stale and not late
  let v = L.rigView(pushed, NOW);
  assert.deepEqual(ids(v), [['running', -3 * L.HOUR, 0.5 * L.HOUR]]);
  assert.deepEqual([L.freeIn(v.shown[0], NOW), v.freeAt], [['30 min', ''], NOW + 0.5 * L.HOUR]);
  // late and stale go by that newest end
  assert.equal(L.freeIn(L.rigView(pushed, NOW + L.HOUR).shown[0], NOW + L.HOUR)[1], '30 min late');
  assert.deepEqual([1.4, 1.6].map((h) => L.rigView(pushed, NOW + h * L.HOUR).shown[0].status), ['running', 'stale']);
  // over: its actual time runs from the first start
  v = L.rigView([...pushed, { ...x, event: 'end', ts: iso(-0.1), planned_start: iso(-0.1), eta_end: iso(-0.1), rc: 0 }], NOW);
  assert.deepEqual([v.finished.length, v.finished[0].started, v.finished[0].ended], [1, NOW - 3 * L.HOUR, NOW - 0.1 * L.HOUR]);
  // it never got an end line and is started again under the same name, with a claim before it or without: the new start
  const again = { ...x, event: 'claim', ts: iso(-0.6), planned_start: iso(-0.5), eta_end: iso(1) };
  for (const lines of [[...pushed, start(-0.5, -0.5, 1)], [...pushed, again, start(-0.5, -0.5, 1)]]) assert.deepEqual(ids(L.rigView(lines, NOW)), [['running', -0.5 * L.HOUR, L.HOUR]]);
  assert.deepEqual(ids(L.rigView([...pushed, start(-0.5, -0.5, 1), start(-0.1, -0.5, 2)], NOW)), [['running', -0.5 * L.HOUR, 2 * L.HOUR]]); // and that one pushed back
  // no planned start, one that is no time, or one ahead of the line: the line's own time
  for (const odd of [undefined, 1]) assert.deepEqual(ids(L.rigView([first[0], start(-0.5, odd, 1)], NOW)), [['running', -0.5 * L.HOUR, L.HOUR]]);
  assert.deepEqual(ids(L.rigView([first[0], { ...start(-0.5, 0, 1), planned_start: 'soon' }], NOW)), [['running', -0.5 * L.HOUR, L.HOUR]]);
});

test('rig needs you: approve until approved, start until started', () => {
  let v = L.rigView(RIG, NOW);
  assert.deepEqual(v.needs.map((b) => b.job), ['chest-b02']);
  v = L.rigView([...RIG, { project: 'localllm', job: 'chest-b02', event: 'claim', ts: iso(-0.5), approved_ts: iso(-0.5) }], NOW);
  assert.equal(v.needs.length, 0);
  v = L.rigView([{ project: 'x', job: 'j', event: 'claim', ts: iso(-1), planned_start: iso(1), eta_end: iso(2), needs_gary: 'start' }], NOW);
  assert.equal(v.needs.length, 1);
});

test('overlaps only when shared holds and times cross', () => {
  const clash = [
    { project: 'a', job: 'one', event: 'claim', ts: iso(-1), planned_start: iso(1), eta_end: iso(4), holds: ['gpu'] },
    { project: 'b', job: 'two', event: 'claim', ts: iso(-1), planned_start: iso(3), eta_end: iso(5), holds: ['gpu', 'fence'] },
    { project: 'b', job: 'three', event: 'claim', ts: iso(-1), planned_start: iso(2), eta_end: iso(6), holds: ['8080'] },
  ];
  const v = L.rigView(clash, NOW);
  assert.equal(v.clashes.length, 1);
  assert.deepEqual([v.clashes[0].a.job, v.clashes[0].b.job], ['one', 'two']);
  assert.equal(v.clashes[0].e - v.clashes[0].s, L.HOUR);
});

// Agreed 26/12/26 (relay 863, 864): heavy and heavy-ok in holds.
test('heavy: clashes with heavy, and with a gpu job that does not allow it', () => {
  const b = (...holds) => ({ holds });
  const cases = [
    [['gpu'], ['gpu'], true], [['fence'], ['8080'], false], [['gpu', 'fence'], ['fence'], true],
    [['heavy'], ['heavy'], true], [['heavy'], ['gpu'], true], [['heavy'], ['gpu', 'heavy-ok'], false],
    [['heavy'], ['fence', '8080'], false], [['heavy-ok'], ['heavy-ok'], false], [['heavy-ok'], ['heavy'], false], [['heavy-ok'], ['gpu'], false],
    [['gpu', 'heavy-ok'], ['gpu', 'heavy-ok'], true], [['gpu', 'heavy', 'heavy-ok'], ['heavy'], true], [['gpu', 'heavy'], ['8080'], false],
    // an old line with no list, or an empty one, holds everything
    [[], ['gpu'], true], [[], ['fence'], true], [[], ['heavy'], true], [[], [], true], [[], ['heavy-ok'], false], [[], ['gpu', 'heavy-ok'], true],
    [['disk'], ['disk'], false],
  ];
  cases.forEach(([x, y, want]) => {
    assert.equal(L.clash(b(...x), b(...y)), want, `${x} against ${y}`);
    assert.equal(L.clash(b(...y), b(...x)), want, `${y} against ${x}`);
  });
  // the same through whole bookings: an old line without holds, and an empty list, still clash with heavy
  const at = (job, holds) => ({ project: 'a', job, event: 'claim', ts: iso(-1), planned_start: iso(1), eta_end: iso(4), ...(holds ? { holds } : {}) });
  const n = (...lines) => L.rigView(lines, NOW).clashes.map((c) => `${c.a.job}+${c.b.job}`);
  assert.deepEqual(n(at('old'), at('tests', ['heavy'])), ['old+tests']);
  assert.deepEqual(n(at('empty', []), at('tests', ['heavy'])), ['empty+tests']);
  assert.deepEqual(n(at('chest', ['gpu', 'fence', '8080', 'heavy-ok']), at('tests', ['heavy']), at('timed', ['gpu'])), ['chest+timed', 'tests+timed']);
});

test('two jobs at once: both are on the rig, on-time ones first, and it is free after the last', () => {
  const run = (job, eta, holds) => [{ project: 'a', job, event: 'claim', ts: iso(-9), planned_start: iso(-8), eta_end: iso(eta), holds }, { project: 'a', job, event: 'start', ts: iso(-8) }];
  const v = L.rigView([...run('lost', -3, ['gpu']), ...run('chest', 5, ['gpu', 'heavy-ok']), ...run('tests', 1, ['heavy'])], NOW);
  assert.deepEqual(v.holders.map((b) => b.job), ['chest', 'tests', 'lost']);
  assert.equal(v.freeAt, NOW + 5 * L.HOUR);
  assert.deepEqual(v.clashes.map((c) => `${c.a.job}+${c.b.job}`), ['lost+chest', 'lost+tests']); // chest and tests may run side by side
});

test('free in for running and stale jobs', () => {
  const v = L.rigView(RIG, NOW);
  const by = Object.fromEntries(v.list.map((b) => [b.job, L.freeIn(b, NOW).filter(Boolean).join(', ')]));
  assert.equal(by['gate-rerun'], '3 h');
  assert.equal(by.lost, 'Not known, 2 h late');
  assert.equal(by['chest-b02'], '');
});

test('sign-in name becomes the aichat login', () => {
  assert.equal(L.loginEmail('Gary'), 'garyaichat@travelboard.local');
  assert.equal(L.loginEmail('garyaichat'), 'garyaichat@travelboard.local');
  assert.equal(L.loginEmail(' x@y.z '), 'x@y.z');
  assert.equal(L.loginEmail(''), '');
});

test('bad input does not throw', () => {
  assert.doesNotThrow(() => L.rigView(null, NOW));
  assert.doesNotThrow(() => L.rigView([null, 5, { event: 'end' }], NOW));
  assert.doesNotThrow(() => L.progressView([{}, { state: 'needs_you', due: 7 }], NOW));
});

// The rig file as it stood at 2159 hrs on 15/12/26 (18 lines, as pushed). Two jobs ended and one
// started after the bookings were made, so only chest-go-B02 is live, and it is running.
test('real rig file of 15/12/26: one running booking, six finished', () => {
  const lines = [{"ts": "2026-12-15T05:12:32+00:00", "job": "WO-0012", "event": "start", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-15T05:27:32+00:00", "project": "localllm", "planned_start": "2026-12-15T05:12:32+00:00"}, {"ts": "2026-12-15T05:32:00+00:00", "job": "WO-0012", "event": "end", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-15T05:32:00+00:00", "project": "localllm", "planned_start": "2026-12-15T05:32:00+00:00"}, {"ts": "2026-12-15T07:21:30+00:00", "job": "redteam-s10d", "event": "claim", "holds": ["fence"], "eta_end": "2026-12-15T07:27:30+00:00", "project": "localllm", "needs_gary": "no", "approved_ts": "2026-12-15T07:21:30+00:00", "planned_start": "2026-12-15T07:21:30+00:00"}, {"ts": "2026-12-15T07:21:30+00:00", "job": "redteam-s10d", "event": "start", "holds": ["fence"], "eta_end": "2026-12-15T07:27:30+00:00", "project": "localllm", "planned_start": "2026-12-15T07:21:30+00:00"}, {"ts": "2026-12-15T07:23:27+00:00", "job": "redteam-s10d", "event": "end", "holds": ["fence"], "eta_end": "2026-12-15T07:23:27+00:00", "project": "localllm", "planned_start": "2026-12-15T07:23:27+00:00"}, {"ts": "2026-12-15T07:27:40+00:00", "job": "walltest-WO-0013", "event": "claim", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-15T07:45:40+00:00", "project": "localllm", "needs_gary": "no", "approved_ts": "2026-12-15T07:27:40+00:00", "planned_start": "2026-12-15T07:27:40+00:00"}, {"ts": "2026-12-15T07:27:41+00:00", "job": "walltest-WO-0013", "event": "start", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-15T07:45:41+00:00", "project": "localllm", "planned_start": "2026-12-15T07:27:41+00:00"}, {"ts": "2026-12-15T07:34:32+00:00", "job": "gate-rerun-seed2", "event": "claim", "holds": ["gpu", "8080"], "eta_end": "2026-12-15T15:15:41+00:00", "project": "worldsim", "needs_gary": "no", "planned_start": "2026-12-15T07:45:41+00:00"}, {"ts": "2026-12-15T07:37:34+00:00", "job": "walltest-WO-0013", "event": "end", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-15T07:37:34+00:00", "project": "localllm", "planned_start": "2026-12-15T07:37:34+00:00"}, {"ts": "2026-12-15T07:37:56+00:00", "job": "undo-WO-0013", "event": "claim", "holds": ["fence"], "eta_end": "2026-12-15T15:21:41+00:00", "project": "localllm", "needs_gary": "no", "approved_ts": "2026-12-15T07:37:56+00:00", "planned_start": "2026-12-15T15:15:41+00:00"}, {"ts": "2026-12-15T07:38:03+00:00", "job": "gate-rerun-seed2", "event": "start", "holds": ["gpu", "8080"], "eta_end": "2026-12-15T15:08:03+00:00", "project": "worldsim", "planned_start": "2026-12-15T07:38:03+00:00"}, {"ts": "2026-12-15T07:40:34+00:00", "job": "undo-WO-0013", "event": "cancel", "holds": ["fence"], "eta_end": "2026-12-15T07:40:34+00:00", "project": "localllm", "planned_start": "2026-12-15T07:40:34+00:00"}, {"ts": "2026-12-15T07:40:35+00:00", "job": "undo-WO-0013", "event": "claim", "holds": ["fence"], "eta_end": "2026-12-15T15:14:03+00:00", "project": "localllm", "needs_gary": "no", "approved_ts": "2026-12-15T07:40:35+00:00", "planned_start": "2026-12-15T15:08:03+00:00"}, {"ts": "2026-12-15T07:59:54+00:00", "job": "chest-go-B02", "event": "claim", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-16T02:14:03+00:00", "project": "localllm", "needs_gary": "no", "approved_ts": "2026-12-15T07:59:54+00:00", "planned_start": "2026-12-15T15:14:03+00:00"}, {"ts": "2026-12-15T12:43:40+00:00", "job": "gate-rerun-seed2", "event": "end", "holds": ["gpu", "8080"], "eta_end": "2026-12-15T12:43:40+00:00", "project": "worldsim", "planned_start": "2026-12-15T12:43:40+00:00"}, {"ts": "2026-12-15T12:44:06+00:00", "job": "undo-WO-0013", "event": "start", "holds": ["fence"], "eta_end": "2026-12-15T12:50:06+00:00", "project": "localllm", "planned_start": "2026-12-15T12:44:06+00:00"}, {"ts": "2026-12-15T12:44:06+00:00", "job": "undo-WO-0013", "event": "end", "holds": ["fence"], "eta_end": "2026-12-15T12:44:06+00:00", "project": "localllm", "planned_start": "2026-12-15T12:44:06+00:00"}, {"ts": "2026-12-15T12:44:25+00:00", "job": "chest-go-B02", "event": "start", "holds": ["gpu", "fence", "8080"], "eta_end": "2026-12-15T23:44:25+00:00", "project": "localllm", "planned_start": "2026-12-15T12:44:25+00:00"}];
  const v = L.rigView(lines, Date.parse('2026-12-15T14:00:00Z'));
  assert.deepEqual(v.shown.map((b) => [b.job, b.status]), [['chest-go-B02', 'running']]);
  assert.equal(v.holders[0].job, 'chest-go-B02');
  assert.equal(v.finished.length, 6);
  assert.equal(v.needs.length, 0);
  // end and cancel lines carry eta_end equal to their own ts: the expected end must survive them
  const by = (job, s) => v.finished.find((b) => b.job === job && b.status === s);
  const seed2 = by('gate-rerun-seed2', 'done');
  assert.equal(seed2.eta, Date.parse('2026-12-15T15:08:03Z')); // from its start line
  assert.equal(L.actualEnd(seed2), Date.parse('2026-12-15T12:43:40Z'));
  const undo = by('undo-WO-0013', 'cancelled');
  assert.equal(undo.planned, Date.parse('2026-12-15T15:15:41Z'));
  assert.equal(undo.eta, Date.parse('2026-12-15T15:21:41Z'));
  assert.equal(L.actualEnd(undo), Date.parse('2026-12-15T07:40:34Z'));
  assert.ok(Number.isNaN(L.actualEnd(v.shown[0])));
});

test('free space marks: 100 GB or less warns, 40 GB or less stops, null is not read', () => {
  assert.equal(L.diskMark(412.3), 'ok');
  assert.equal(L.diskMark(100.1), 'ok');
  assert.equal(L.diskMark(100), 'warn');
  assert.equal(L.diskMark(40.1), 'warn');
  assert.equal(L.diskMark(40), 'stop');
  assert.equal(L.diskMark(0), 'stop');
  assert.equal(L.diskMark('85.5'), 'warn'); // numeric columns can arrive as strings
  assert.equal(L.diskMark(null), 'none');
  assert.equal(L.diskMark(undefined), 'none');
  assert.equal(L.diskMark('soon'), 'none');
  assert.equal(L.diskText(412.34), '412.3 GB');
  assert.equal(L.diskText(40), '40.0 GB');
  assert.equal(L.diskText(null), 'not read');
});

test('last seen alive: fresh, lost, rig not sending, unknown', () => {
  const m = (min) => new Date(NOW + min * L.MIN).toISOString();
  const v = L.rigView(RIG, NOW);
  const running = v.list.find((b) => b.job === 'gate-rerun'), booked = v.list.find((b) => b.job === 'chest-b02');
  const sig = (min, over) => ({ project: 'worldsim', job: 'gate-rerun', state: 'running', ts: m(min), ...over });
  const of = (b, alive, sent) => L.aliveOf(b, L.aliveSet({ alive, writer: { alive_at: sent === undefined ? m(-1) : sent } }, NOW));
  assert.deepEqual(of(running, [sig(-3, { progress: '1 of 4 months' })]), { kind: 'fresh', ts: NOW - 3 * L.MIN, progress: '1 of 4 months', queued: false });
  assert.equal(of(running, [sig(-12)]).kind, 'fresh'); // 12 minutes is still alive, over 12 is not
  assert.equal(of(running, [sig(-13)]).kind, 'lost');
  // no signal, or the rig has never sent any: unknown, never dead
  assert.equal(of(running, []).kind, 'unknown');
  assert.equal(of(running, [sig(-3)], null).kind, 'unknown');
  assert.equal(L.aliveOf(running, L.aliveSet(null, NOW)).kind, 'unknown');
  assert.equal(L.aliveOf(running, L.aliveSet({ alive: [null, 5, { ts: 'soon' }], writer: null }, NOW)).kind, 'unknown');
  // the rig stopped sending 40 minutes ago: a job alive then can't be called dead now
  assert.equal(of(running, [sig(-42)], m(-40)).kind, 'quiet');
  // but one that was already 20 minutes silent at that time had gone
  assert.equal(of(running, [sig(-60)], m(-40)).kind, 'lost');
  // a signal left behind by an earlier job of the same name does not count
  assert.equal(of(running, [sig(-7 * 60)]).kind, 'unknown');
  // queued jobs sign too
  const q = { project: 'localllm', job: 'chest-b02', state: 'waiting', ts: m(-2) };
  assert.equal(of(booked, [q]).queued, true);
  assert.equal(of(running, [sig(-2, { state: 'waiting' })]).queued, false);
  assert.equal(of(running, [sig(-2, { progress: 'x'.repeat(90) })]).progress.length, 60);
  assert.equal(L.agoText(20e3), 'just now');
  assert.equal(L.agoText(5 * L.MIN), '5 min ago');
});

test('bar: a count is taken only where one can be read without a guess', () => {
  const n = (v) => { const c = L.stepsIn(v); return c && [c.n, c.of]; };
  for (const [v, want] of [['merges 4 of 4', [4, 4]], ['14 of 52 weeks', [14, 52]], ['live check passed, refusal 1 of 4', [1, 4]], ['1,200 of 2,275', [1200, 2275]], ['0 of 5', [0, 5]], ['3 out of 8.', [3, 8]], ['step 2  of 6', [2, 6]]]) assert.deepEqual(n(v), want, v);
  for (const v of ['', null, undefined, 'loading', '5 of 3', '0 of 0', '1.5 of 4', '3 of 4.5', '20 of 50%', '30/12 of 14', 'x4 of 8', '4 of 4th', 'run 1 of 2, week 3 of 9', 'one of 4']) assert.equal(n(v), null, String(v));
});

test('bar: steps, booked time, and where each one stops', () => {
  const at = (min) => NOW + min * L.MIN;
  const bar = (o) => L.barOf({ start: at(-12), end: at(6), kind: 'fresh', ts: at(-3), clock: NOW, dead: false, known: at(-1), ...o });
  const say = (o, who = 'job') => L.barWords(bar(o), o.progress, who, NOW).join(' | ');
  const hrs = (min) => L.hrs(at(min), NOW);
  // no count can fill the bar while the job is open
  for (let of = 1; of <= 9; of++) for (let n = 0; n <= of; n++) { const b = bar({ progress: `${n} of ${of}` }); assert.equal(b.done + b.doing + b.left, of); assert.ok(b.done < of); }
  assert.deepEqual([bar({ progress: '0 of 5' }).doing, bar({ progress: '0 of 5' }).left], [0, 5]);
  assert.equal(say({}), '12 min of the 18 min booked | Time, not work done');
  // whole minutes that have passed, never one ahead
  assert.match(say({ clock: at(5.9) }), /^17 min of the 18 min/);
  assert.match(say({ clock: at(6.5) }), /^Running 18 min \| 18 min was booked\. Time, not work done$/);
  assert.match(say({ clock: at(34) }), /^Running 46 min, 28 min late \| 18 min was booked\. Time, not work done$/);
  // his case of 01/01/27: started 2129, booked to 2229, read at 2253
  const his = { start: at(-83.5), end: at(-23.5) };
  assert.equal(say(his), 'Running 1 h 23 min, 23 min late | 1 h was booked. Time, not work done');
  assert.deepEqual(L.freeIn({ status: 'running', eta: at(-23.5) }, NOW), ['Not known', '23 min late']);
  assert.doesNotMatch(say(his) + say({ ...his, dead: true }), /\bover\b/);
  assert.match(say({ ...his, dead: true }), /^Ran 1 h 22 min, 22 min late \| 1 h was booked\. Time up to \d{4} hrs/);
  assert.equal(bar({ clock: at(-13) }).used, 0);
  assert.deepEqual([59e3, 60e3, 119e3].map(L.lateBy), ['', '1 min late', '1 min late']);
  // no sign of life, or the rig quiet: stops at the job's last sign, whatever the clock says
  for (const kind of ['lost', 'quiet']) assert.equal(say({ kind, clock: at(40) }), `9 min of the 18 min booked | Time up to ${hrs(-3)}, not work done`);
  assert.equal(say({ kind: 'lost', progress: '4 of 4' }), `4 of 4 | The job's own count, last known ${hrs(-3)}`);
  // nothing signs it: when it was written stands with it
  assert.equal(say({ kind: '', ts: at(-300), progress: '4 of 5' }, 'session'), `4 of 5 | The session's own count, written ${hrs(-300)}`);
  // no signal of its own: runs on while the rig sends, stops when it doesn't
  assert.equal(bar({ kind: 'unknown', ts: undefined }).at, NaN);
  assert.equal(bar({ kind: 'unknown', ts: undefined, dead: true, clock: at(40) }).used, 11 * L.MIN);
  // nothing to draw one from
  for (const o of [{ end: NaN }, { start: undefined }, { end: at(-12) }, { start: undefined, end: undefined, progress: 'reading' }]) assert.equal(bar(o), null);
  assert.equal(bar({ end: NaN, progress: '1 of 3' }).kind, 'steps');
});

test('rigState: the last moment the rig was known to be sending', () => {
  const m = (min) => new Date(NOW + min * L.MIN).toISOString();
  const known = (writer, cut) => (L.rigState({ now: m(0), writer }, NOW, NOW, cut).known - NOW) / L.MIN;
  assert.equal(known({ pushed_at: m(-25), alive_at: m(-1), sessions_at: m(-1) }), 0); // bookings are sent on a change, so 25 min is no silence
  assert.equal(known({ pushed_at: m(-25), alive_at: m(-20), sessions_at: m(-20) }), -20);
  assert.equal(known({ pushed_at: m(-200), alive_at: m(-190), sessions_at: m(-190) }), -200);
  assert.equal(known({ pushed_at: m(-1), alive_at: m(-1), sessions_at: m(-1) }, true), 0);
});

test('a job that ended with an error reads Failed, and counts with the failed sessions', () => {
  const job = (name, end) => [{ project: 'localllm', job: name, event: 'claim', ts: iso(-9), eta_end: iso(1) }, { project: 'localllm', job: name, event: 'start', ts: iso(-9) },
    { project: 'localllm', job: name, event: 'end', ts: iso(-5), ...end }];
  const v = L.rigView([...job('ok', { rc: 0 }), ...job('no-rc', {}), ...job('null-rc', { rc: null }), ...job('text-rc', { rc: '1' }), ...job('bad', { rc: 1 }), ...job('killed', { rc: 3221225786 }), ...job('minus', { rc: -1 }),
    // the same name again: the failed run keeps its own row
    ...job('twice', { rc: 2 }), { project: 'localllm', job: 'twice', event: 'claim', ts: iso(-4), eta_end: iso(3) }, { project: 'localllm', job: 'twice', event: 'start', ts: iso(-4) }], NOW);
  const st = Object.fromEntries(v.finished.map((b) => [b.job, b.status]));
  assert.deepEqual(st, { ok: 'done', 'no-rc': 'done', 'null-rc': 'done', 'text-rc': 'done', bad: 'failed', killed: 'failed', minus: 'failed', twice: 'failed' });
  assert.deepEqual(v.shown.map((b) => [b.job, b.status, b.rc]), [['twice', 'running', undefined]]);
  const s = (over) => ({ project: 'localllm', session: 'RT-1', ts: iso(-3), ...over });
  const r = L.rigRows(v, L.sessionsView({ sessions: [s({ state: 'failed', ended: iso(-3) }), s({ state: 'failed', ended: iso(-2), ts: iso(-2) }), s({ state: 'running', ts: iso(0) })], writer: { sessions_at: iso(0) } }, NOW), NOW);
  assert.equal(r.failed, 6);
  assert.equal(r.done.length, 10);
  assert.deepEqual(r.done.slice(0, 2).map((x) => [x.s.session, x.s.ended]), [['RT-1', NOW - 2 * L.HOUR], ['RT-1', NOW - 3 * L.HOUR]]);
  assert.deepEqual(r.baton.map((x) => (x.b ? x.b.job : x.s.session)), ['twice', 'RT-1']);
});

test('claude sessions: order, signs of life, endings', () => {
  const m = (min) => new Date(NOW + min * L.MIN).toISOString();
  const ses = (session, state, min, over) => ({ project: 'localllm', session, state, ts: m(min), ...over });
  const view = (sessions, sent = -1) => L.sessionsView({ sessions, writer: { sessions_at: sent === null ? null : m(sent) } }, NOW);
  const all = [ses('done-old', 'finished', -900, { ended: m(-900) }), ses('broke', 'failed', -30, { ended: m(-30) }), ses('done-new', 'finished', -5, { ended: m(-5) }),
    ses('q', 'queued', -2), ses('chat', 'waiting_chat', -600), ses('job', 'waiting_job', -2, { waits_for: 'vault-rebuild' }), ses('run', 'running', -12),
    ses('dead', 'running', -13), ses('dead-q', 'queued', -40), ses('gary', 'needs_gary', -2000)];
  let v = view(all);
  assert.deepEqual(v.open.map((s) => [s.session, s.kind]), [['gary', ''], ['dead', 'lost'], ['dead-q', 'lost'], ['run', 'fresh'], ['job', 'fresh'], ['chat', ''], ['q', 'fresh']]);
  assert.deepEqual(v.ended.map((s) => s.session), ['done-new', 'broke', 'done-old']);
  assert.deepEqual(v.needs.map((s) => s.session), ['gary']);
  assert.equal(v.ended[0].ended, NOW - 5 * L.MIN);
  // the rig stopped sending 40 minutes ago: nothing alive then is called dead, and endings stay
  v = view([ses('run', 'running', -42), ses('dead', 'running', -60), ses('gary', 'needs_gary', -42), ses('done', 'finished', -50, { ended: m(-50) })], -40);
  assert.equal(v.quiet, true);
  assert.deepEqual([...v.open, ...v.ended].map((s) => [s.session, s.kind]), [['gary', ''], ['dead', 'lost'], ['run', 'quiet'], ['done', '']]);
  // before the first send, and whatever junk arrives
  for (const d of [null, {}, { sessions: 'x' }, { sessions: [null, 5, { state: 'running!' }, { state: 'constructor' }], writer: null }]) {
    v = L.sessionsView(d, NOW);
    assert.deepEqual([v.open, v.ended, v.needs, v.quiet], [[], [], [], false]);
  }
  assert.equal(view([ses('s', 'finished', -5)]).ended[0].over, true); // no end time given: still ended
  assert.equal(view([ses('x'.repeat(90), 'running', -1, { next: 'y'.repeat(200) })]).open[0].next.length, 120);
});

test('baton lines: words, since, a late start, and lines nothing signs', () => {
  const m = (min) => new Date(NOW + min * L.MIN).toISOString();
  const ses = (state, over) => ({ project: 'localllm', session: 'UI-2', worker: 'claude-rig', state, ts: m(-1), since: m(-22), ...over });
  const one = (s, sent = -1) => { const v = L.sessionsView({ sessions: [s], writer: { sessions_at: m(sent) } }, NOW); return [...v.open, ...v.ended][0]; };
  assert.deepEqual(['queued', 'running', 'waiting_job', 'waiting_chat', 'needs_gary', 'finished', 'failed'].map((s) => one(ses(s)).word),
    ['Queued', 'Working', 'Waiting for a job', 'With a chat', 'Waiting for you', 'Finished', 'Failed']);
  assert.deepEqual([one(ses('running')).worker, one(ses('running')).since], ['claude-rig', NOW - 22 * L.MIN]);
  // a file without the new fields keeps its words
  const old = one(ses('running', { worker: undefined, since: undefined }));
  assert.deepEqual([old.word, old.worker, old.since, old.late], ['Running', '', NaN, false]);
  // signs false: never called dead, however old, and only a real false counts
  assert.equal(one(ses('running', { ts: m(-600), signs: false })).kind, '');
  assert.equal(one(ses('running', { ts: m(-600), signs: 'no' })).kind, 'lost');
  assert.equal(one(ses('running', { ts: m(-600) })).kind, 'lost');
  // a start is late 3 minutes after its time, only while queued, and never when the rig is silent
  assert.deepEqual([-2, -4].map((x) => one(ses('queued', { start_by: m(x) })).late), [false, true]);
  assert.equal(one(ses('running', { start_by: m(-60) })).late, false);
  assert.equal(one(ses('queued', { start_by: m(-20), ts: m(-41) }), -40).late, false);
  assert.equal(L.hrs(NOW, NOW + L.HOUR), '2000 hrs');
  assert.equal(L.hrs(NOW - L.DAY, NOW), '14/12/26 2000 hrs');
});

test('idle line: only with nothing in hand, and never idle once the looks stop', () => {
  const m = (min) => new Date(NOW + min * L.MIN).toISOString();
  const kinds = (look, states = [], sent = -1, next) => {
    const sessions = states.map(([state, over], i) => ({ project: 'localllm', session: 's' + i, worker: 'claude-rig', state, ts: m(-1), ...over }));
    const d = { sessions, workers: [{ project: 'localllm', worker: 'claude-rig', ts: m(look), next_look: next }], writer: { sessions_at: m(sent), workers_at: m(sent) } };
    return L.workersView(d, NOW, L.sessionsView(d, NOW)).map((w) => w.kind + (w.queued ? ' queued' : ''));
  };
  assert.deepEqual(kinds(-3), ['idle']);
  assert.deepEqual(kinds(-12), ['idle']); // 5 minutes to the next look and 7 to spare
  assert.deepEqual(kinds(-13), ['stopped']);
  assert.deepEqual(kinds(-40, [], -1, m(-5)), ['idle']); // its own next look decides
  assert.deepEqual(kinds(-40, [], -1, m(-8)), ['stopped']);
  // with work in hand there is no line; with a chat, a job or Gary the worker itself is idle
  assert.deepEqual(kinds(-3, [['running']]), []);
  assert.deepEqual(kinds(-3, [['queued']]), []);
  assert.deepEqual(kinds(-40, [['running']]), []);
  assert.deepEqual(kinds(-3, [['waiting_chat'], ['waiting_job'], ['needs_gary'], ['finished']]), ['idle']);
  // queued work can't start when nothing looks for it
  assert.deepEqual(kinds(-40, [['queued']]), ['stopped queued']);
  // a hand-opened window or World Sim's thread is not this worker; a line that names none may be
  assert.deepEqual(kinds(-3, [['running', { worker: 'claude-rig window' }], ['running', { project: 'worldsim' }]]), ['idle']);
  assert.deepEqual(kinds(-3, [['running', { worker: undefined }]]), []);
  // the rig stopped sending: not idle, not stopped either
  assert.deepEqual(kinds(-42, [], -40), ['quiet']);
  assert.deepEqual(kinds(-60, [], -40), ['stopped']);
  for (const d of [null, {}, { workers: 'x' }, { workers: [null, 5, {}, { worker: 'a' }], writer: null }]) assert.deepEqual(L.workersView(d, NOW, L.sessionsView(d, NOW)), []);
});

test('a failed session needs Gary while the rig still sends it, then folds', () => {
  const s = (session, state, h, over) => ({ project: 'localllm', session, state, ts: iso(h), ...(state === 'failed' ? { ended: iso(h) } : {}), ...over });
  const v = L.rigView(RIG, NOW);
  const view = (sessions, sent = 0) => { const ses = L.sessionsView({ sessions, writer: { sessions_at: iso(sent) } }, NOW); return { ses, r: L.rigRows(v, ses, NOW) }; };
  const sessions = (list) => list.filter((x) => x.s).map((x) => [x.s.session, x.s.state, x.s.needs]);
  let x = view([s('RT-1', 'failed', -9), s('RT-1', 'failed', -2, { open: true }), s('run', 'running', 0), s('ask', 'needs_gary', -3)]);
  assert.deepEqual(sessions(x.r.baton), [['run', 'running', false]]); // only what runs
  assert.deepEqual(sessions(x.r.queued), [['ask', 'needs_gary', true]]);
  assert.equal(x.r.done[0].s.ended, NOW - 2 * L.HOUR); // the newest attempt, not the old one
  assert.deepEqual(sessions(x.r.done), [['RT-1', 'failed', true], ['RT-1', 'failed', false]]); // the one that needs him on top
  assert.deepEqual([x.r.failed, x.r.needs], [2, 1]); // the heading counts what is folded under it
  assert.deepEqual(x.ses.needs.map((n) => n.session), ['RT-1', 'ask']);
  // the rig stopped sending hours ago: that is not dealt with
  assert.equal(view([s('RT-1', 'failed', -9, { open: true })], -8).ses.needs.length, 1);
  // it runs again: both failures are old
  x = view([s('RT-1', 'failed', -9), s('RT-1', 'failed', -2), s('RT-1', 'running', 0)]);
  assert.deepEqual([sessions(x.r.baton), x.ses.needs.length, x.r.failed], [[['RT-1', 'running', false]], 0, 2]);
  // only a failure can carry the flag, and only as a real true
  x = view([s('done', 'finished', -1, { open: true }), s('odd', 'failed', -1, { open: 'yes' })]);
  assert.deepEqual([sessions(x.r.baton), x.ses.needs.length], [[], 0]);
});

// Gary, 26/12/26: "the failed shouldnt be in the baton? the baton is a sacred place"
test('three sections: only what runs in the baton, ended ones newest first', () => {
  const ses = (session, state, h, over) => ({ project: 'localllm', session, state, ts: iso(h), ...over });
  const v = L.rigView(RIG, NOW);
  const rows = (sessions) => L.rigRows(v, L.sessionsView({ sessions, writer: { sessions_at: iso(0) } }, NOW), NOW);
  const names = (list) => list.map((r) => (r.b ? r.b.job : r.s.session));
  const r = rows([ses('run', 'running', 0), ses('by-key', 'waiting_job', 0, { waits_for: 'worldsim/gate-rerun' }), ses('by-name', 'waiting_job', 0, { waits_for: 'chest-b02' }),
    ses('other-project', 'waiting_job', 0, { waits_for: 'gate-rerun' }), ses('gary', 'needs_gary', -9, { waits_for: 'localllm/chest-b02' }),
    ses('chat', 'waiting_chat', -1), ses('under', 'running', 0, { waits_for: 'gate-rerun', project: 'worldsim' }), ses('broke', 'failed', -2, { ended: iso(-2) }), ses('needs-him', 'failed', -11, { ended: iso(-11), open: true }), ses('done', 'finished', -10, { ended: iso(-10) }), ses('no-end', 'finished', -0.5)]);
  assert.deepEqual(names(r.baton), ['gate-rerun', 'run']); // lost was booked but never started
  assert.deepEqual(r.baton[0].with.map((s) => s.session), ['under', 'by-key']); // one piece of work, one row
  assert.ok(r.baton.every((x) => (x.b ? x.b.started : x.s.state === 'running')));
  // what waits for him, what starts next with the session tied to it, then the other waiting lines
  assert.deepEqual(names(r.queued), ['gary', 'lost', 'chest-b02', 'by-name', 'other-project', 'chat']);
  assert.deepEqual([r.waiting, r.running], [5, { jobs: 1, sessions: 1, lost: 0, stale: 0 }]); // by-name goes with its job, under and by-key with gate-rerun
  assert.deepEqual(names(r.done), ['needs-him', 'no-end', 'dropped', 'broke', 'done', 'old-job']);
  assert.deepEqual([r.failed, r.needs], [2, 1]);
  assert.deepEqual([names(rows([]).baton), names(rows([]).queued)], [['gate-rerun'], ['lost', 'chest-b02']]);
});

test('what is running is counted once, and lost ones apart', () => {
  const run = (job, over) => [{ project: 'localllm', job, event: 'claim', ts: iso(-2), planned_start: iso(-1), eta_end: iso(2), holds: ['heavy'], ...over }, { project: 'localllm', job, event: 'start', ts: iso(-1) }];
  const ses = (session, state, over) => ({ project: 'localllm', session, worker: 'claude-rig', state, ts: iso(0), ...over });
  const rows = (lines, sessions, lost) => L.rigRows(L.rigView(lines, NOW), L.sessionsView({ sessions, writer: { sessions_at: iso(0) } }, NOW), NOW, (b) => b.job === lost);
  const words = (...a) => L.runningText(rows(...a).running);
  assert.equal(words([], []), '0 running');
  assert.equal(words([], [ses('RB-1', 'running')]), '1 session running');
  assert.equal(words(run('chest'), []), '1 job running');
  assert.equal(words([...run('chest'), ...run('tests')], []), '2 jobs running');
  // tied by waits_for: one piece of work. Not tied: each stands on its own.
  assert.equal(words(run('chest'), [ses('RB-1', 'waiting_job', { waits_for: 'localllm/chest' })]), '1 job running');
  assert.equal(words(run('chest'), [ses('RB-1', 'running', { waits_for: 'localllm/chest' })]), '1 job running');
  assert.equal(words(run('chest'), [ses('RB-1', 'running')]), '1 job and 1 session running');
  // no sign of life is never counted as running
  assert.equal(words(run('chest'), [ses('RB-1', 'running', { ts: iso(-1) })], 'chest'), '0 running, 2 with no sign of life');
  assert.equal(words(run('chest', { eta_end: iso(-1.5) }), []), '0 running, 1 more than 1 h late');
  // the rig has stopped sending: what was open is said, never that it runs
  const n = rows(run('chest'), []).running;
  assert.equal(L.runningText(n, true), 'not known, 1 job open when the rig last sent');
  assert.equal(L.runningText({ jobs: 0, sessions: 0, lost: 0, stale: 0 }, true), 'not known, the rig has stopped sending');
  // a queued line stays queued though the job it waits for runs
  const r = rows(run('chest'), [ses('Q', 'queued', { waits_for: 'localllm/chest' })]);
  assert.deepEqual([r.baton.length, r.queued.map((x) => x.s.session)], [1, ['Q']]);
});

// Gary, 26/12/26: "if it is not running why is it in baton", of a session that watched the job above it.
test('one row per running job: a session follows the job it names', () => {
  const book = (job, h, over) => [{ project: 'localllm', job, event: 'claim', ts: iso(-3), planned_start: iso(h), eta_end: iso(h + 2), holds: ['heavy'], ...over }];
  const run = (job, over) => [...book(job, -1, over), { project: 'localllm', job, event: 'start', ts: iso(-1) }];
  const end = (job, event = 'end') => ({ project: 'localllm', job, event, ts: iso(-0.1), rc: 0 });
  const ses = (session, state, waits_for, over) => ({ project: 'localllm', session, worker: 'claude-rig', state, waits_for, ts: iso(0), ...over });
  const see = (lines, sessions) => {
    const r = L.rigRows(L.rigView(lines, NOW), L.sessionsView({ sessions, writer: { sessions_at: iso(0) } }, NOW), NOW);
    const name = (x) => (x.b ? [x.b.job, ...(x.with || []).map((s) => s.session)].join(' + ') : x.s.session + (x.held ? ' held' : '') + (x.was ? ' was ' + x.was.job : ''));
    return [r.baton.map(name), r.queued.map(name), L.runningText(r.running), r.waiting];
  };
  // two sessions on one job, whichever state they give
  assert.deepEqual(see(run('chest'), [ses('A', 'running', 'localllm/chest'), ses('B', 'waiting_job', 'chest')]), [['chest + A + B'], [], '1 job running', 0]);
  // one that needs Gary goes with it and is not counted as waiting twice
  assert.deepEqual(see(run('chest'), [ses('A', 'needs_gary', 'localllm/chest')]), [['chest + A'], [], '1 job running', 0]);
  // a job past its end is still in the baton, and so is its session
  assert.deepEqual(see(run('chest', { eta_end: iso(-1.5) }), [ses('A', 'running', 'localllm/chest')]), [['chest + A'], [], '0 running, 1 more than 1 h late', 0]);
  // the job is only booked: the session waits, though it calls itself running
  assert.deepEqual(see(book('chest', 1), [ses('A', 'running', 'localllm/chest'), ses('B', 'running', '')]), [['B'], ['chest', 'A held'], '1 session running', 1]);
  // the job is over and the line still names it: its own row again, by its state
  assert.deepEqual(see([...run('chest'), end('chest')], [ses('A', 'running', 'localllm/chest'), ses('B', 'waiting_job', 'localllm/chest')]), [['A was chest'], ['B was chest'], '1 session running', 1]);
  // the same name booked and started again: the live one counts
  assert.deepEqual(see([...run('chest'), end('chest'), { ...book('chest', 0)[0], ts: iso(-0.05) }, { project: 'localllm', job: 'chest', event: 'start', ts: iso(-0.01) }], [ses('A', 'running', 'localllm/chest')])[0], ['chest + A']);
});

test('queued: in the order they will start, and what a booking waits for', () => {
  const book = (job, h, holds, claimed = -1, over) => ({ project: 'localllm', job, event: 'claim', ts: iso(claimed), planned_start: iso(h), eta_end: iso(h + 1), holds, ...over });
  const q = (session, over) => ({ project: 'localllm', session, worker: 'claude-rig', state: 'queued', ts: iso(0), ...over });
  const lines = [{ ...book('chest', -1, ['gpu', 'heavy-ok'], -3), eta_end: iso(2) }, { project: 'localllm', job: 'chest', event: 'start', ts: iso(-1) },
    book('night', 9, ['gpu', 'fence']), book('tests', 1, ['heavy'], -0.5), book('timed', 2, ['gpu'], -0.4), book('overdue', -0.5, ['8080'], -2)];
  const v = L.rigView(lines, NOW);
  const r = L.rigRows(v, L.sessionsView({ sessions: [q('second', { since: iso(-0.1) }), q('first', { since: iso(-0.2) }), q('dated', { start_by: iso(1.5) }), { ...q('on-tests'), state: 'waiting_job', waits_for: 'localllm/tests' }], writer: { sessions_at: iso(0) } }, NOW), NOW);
  assert.deepEqual(r.queued.map((x) => (x.b ? x.b.job : x.s.session)), ['overdue', 'first', 'second', 'tests', 'on-tests', 'dated', 'timed', 'night']);
  assert.equal(r.waiting, 7); // on-tests goes with its job
  const waits = Object.fromEntries(v.shown.map((b) => [b.job, L.jobWaits(b, v.shown)]));
  // chest allows heavy work beside it, so tests waits for night, booked before it; overdue shares nothing
  assert.deepEqual(waits, { chest: [], overdue: [], tests: ['night'], timed: ['chest', 'tests', 'night'], night: ['chest'] });
});

test('news: newest run, stale before today in Singapore, cleaned strings and links', () => {
  // NOW is 15/12/26 2000 hrs Singapore
  const res = { latest: { run_date: '2026-12-15', received_at: iso(-12), data: {
    run_date: '2026-12-15', start_sgt: '0707', end_sgt: '0719', sites_read: 2, sites_total: 9,
    sites: [{ name: 'CNA', status: 'OK', headlines: [{ title: 'x'.repeat(500), link: 'https://cna.example/a' }, { title: 'y', link: 'data:text/html,hi' }] },
      { name: 'BBC', status: 'weird' }],
    breach_watch: [{ title: 'b', sites: ['CNA', 7, null], link: 'https://user:pw@x.example/' }] } } };
  const v = L.newsView(res, NOW);
  assert.equal(v.has, true);
  assert.equal(v.stale, false);
  assert.equal(v.sites[0].headlines[0].title.length, 300);
  assert.equal(v.sites[0].headlines[0].link, 'https://cna.example/a');
  assert.equal(v.sites[0].headlines[1].link, '');
  assert.equal(v.sites[1].status, 'ERROR');
  assert.equal(v.sites[1].tone, 'fail');
  assert.deepEqual(v.breach[0].sites, ['CNA', '7']);
  assert.equal(v.breach[0].link, '');
  assert.equal(L.runText(v), 'Run 15/12/26, 0707 to 0719 hrs, 2 of 9 sites read');
  // 16/12/26 0030 hrs Singapore: the 15/12 run is now out of date
  assert.equal(L.newsView(res, Date.parse('2026-12-15T16:30:00Z')).stale, true);
  assert.equal(L.newsView({ latest: null }, NOW).has, false);
  assert.equal(L.newsView(null, NOW).has, false);
  assert.equal(L.newsTone('PARTIAL'), 'watch');
  assert.equal(L.sgtDate(NOW), '2026-12-15');
});

test("news: grouped by topic in Gary's order, feeder topic first, then key words, then site", () => {
  assert.deepEqual(L.NEWS_TOPICS, ['Singapore', 'AI and tech', 'Geopolitics', 'Chemistry', 'Weather and hazards']);
  assert.equal(L.feederTopic('AI + tech'), 'AI and tech');
  assert.equal(L.feederTopic('weather and hazards'), 'Weather and hazards');
  assert.equal(L.feederTopic('Sport'), '');
  assert.equal(L.feederTopic(7), '');
  const g = (title, site, summary) => L.guessTopic({ title, summary: summary || '' }, site);
  assert.equal(g('Seedly hit by data breach', 'CNA', 'Seedly has notified the PDPC.'), 'Singapore');
  assert.equal(g('Typhoon hits Philippines', 'Reuters'), 'Weather and hazards');
  assert.equal(g('New catalyst cuts solvent use', 'Guardian'), 'Chemistry');
  assert.equal(g('OpenAI ships a new model', 'BBC'), 'AI and tech');
  assert.equal(g('AI rules agreed in Brussels', 'AP'), 'AI and tech');
  assert.equal(g('Said in passing', 'AP'), 'Geopolitics');
  assert.equal(g('Gadget review', 'The Verge'), 'AI and tech');
  assert.equal(g('A rare find', 'C&EN'), 'Chemistry');
  assert.equal(g('Budget day', 'Straits Times'), 'Singapore');
  assert.equal(L.timeKey('20/12/26 0607 hrs', ''), '2612200607');
  assert.equal(L.timeKey('0607', '2026-12-20'), '2612200607');
  assert.equal(L.timeKey('', '2026-12-20'), '');
  const raw = { run_date: '2026-12-20', sites: [
    { name: 'CNA', status: 'OK', headlines: [
      { title: 'Older Singapore item', time: '19/12/26 1500 hrs' },
      { title: 'Newer Singapore item', time: '20/12/26 0600 hrs' },
      { title: 'Tagged item', time: '0700', topic: 'Chemistry' }] },
    { name: 'Reuters', status: 'OK', headlines: [{ title: 'Untimed world item' }, { title: 'Timed world item', time: '20/12/26 0100 hrs' }] }] };
  const v = L.newsView({ latest: { run_date: '2026-12-20', data: raw } }, NOW);
  const tp = L.newsTopics(v, raw);
  assert.equal(tp.total, 5);
  assert.equal(tp.tagged, 1);
  const by = Object.fromEntries(tp.groups.map((x) => [x.name, x.items.map((h) => `${h.title}|${h.site}`)]));
  assert.deepEqual(tp.groups.map((x) => x.name), L.NEWS_TOPICS);
  assert.deepEqual(by.Singapore, ['Newer Singapore item|CNA', 'Older Singapore item|CNA']);
  assert.deepEqual(by.Chemistry, ['Tagged item|CNA']);
  assert.deepEqual(by.Geopolitics, ['Timed world item|Reuters', 'Untimed world item|Reuters']);
  assert.deepEqual(by['Weather and hazards'], []);
});

test('relay: links go both ways, odd rows are skipped, find needs every word', () => {
  const v = L.relayView({
    members: [{ name: 'B', side: 'duet' }, { name: 'A', side: 'chat' }, null, { side: 'chat' }],
    pairs: [{ a: 'A', b: 'B' }, { a: 'B', b: 'A' }, { a: 'A', b: 'A' }, 7], // the same pair twice counts once
    flow: [{ from: 'A', to: 'B', last: '2026-12-24T10:00:00Z', waiting: 1, oldest: '2026-12-24T10:00:00Z' },
      { from: 'B', to: 'A', last: '2026-12-24T09:00:00Z', waiting: 0, oldest: null }, { from: 'A', to: 'B', last: 'soon', waiting: -2 }],
  });
  assert.equal(v.connections, 1);
  assert.equal(v.names, 2);
  assert.equal(v.alone, 0);
  assert.equal(v.waiting, 1);
  const by = Object.fromEntries(v.groups.flatMap((g) => g.members).map((m) => [m.name, m.links]));
  assert.deepEqual(by.A, [{ name: 'B', side: 'duet', paired: true, last: L.t('2026-12-24T10:00:00Z'), here: 0, there: 1 }]);
  assert.deepEqual(by.B, [{ name: 'A', side: 'chat', paired: true, last: L.t('2026-12-24T10:00:00Z'), here: 1, there: 0 }]);
  assert.deepEqual(v.inbox.map((b) => [b.name, b.total]), [['B', 1]]);
  assert.deepEqual(L.relayFind(v.groups, ' ').length, 2);
  assert.deepEqual(L.relayFind(v.groups, 'b').map((g) => g.members[0].name), ['B']);
  assert.deepEqual(L.relayFind(v.groups, 'a b'), []);
  for (const none of [null, {}, { members: 'x', pairs: 3, flow: null }]) {
    const e = L.relayView(none);
    assert.deepEqual([e.groups, e.inbox, e.waiting, e.connections, e.names, e.last], [[], [], 0, 0, 0, null]);
  }
});

// ---------- Apps ----------
const oneApp = (a, o = {}) => L.appsView({ apps: [{ id: 'x', name: 'X', section: 'S', ...a }], live: o.live || {} }, o.progress || null, o.news || null, o.cut || {}, NOW, o.here).sections[0].apps[0];

test('Apps: Market list in words', () => {
  const say = (d) => { const a = oneApp({ live: 'shop' }, { live: { shop: d } }); return [a.lines[0].text, a.word, a.lamp]; };
  assert.deepEqual(say({ left: 1, shared: 1, basket: 0, newest: ['tea'] }), ['1 thing left to buy, on the Shared list. Newest: tea.', '1 to buy', 'wait']);
  assert.deepEqual(say({ left: 3, shared: 3, basket: 1, newest: ['a', 'b', 'c'] }), ['3 things left to buy, all on the Shared list. Newest: a, b and c. 1 in the basket.', '3 to buy', 'wait']);
  assert.deepEqual(say({ left: 0, shared: 0, basket: 0, newest: [] }), ['Nothing left to buy.', 'Nothing to buy', 'idle']);
  assert.deepEqual(say({ left: 0, basket: 4 }), ['Nothing left to buy. 4 in the basket.', 'Nothing to buy', 'idle']);
});

test('Apps: AI chat and Travelboard in words, quiet when unused', () => {
  const live = { aichat: { week: 1, models: 1, last: iso(-3) }, travel: { week: 0, entries: 9, newest: '2026-11-11' } };
  assert.equal(oneApp({ live: 'aichat' }, { live }).lines[0].text, '1 reply from 1 AI in the last 7 days.');
  const t = oneApp({ live: 'travel' }, { live });
  assert.deepEqual([t.lines[0].text, t.lines[0].meta, t.word], ['No new entries in the last 7 days, 9 in all.', 'Newest is from 11/11/26', 'Quiet']);
  assert.equal(oneApp({ live: 'aichat' }, { live: { aichat: { week: 0, models: 0, last: null } } }).word, 'Quiet');
});

test('Apps: a written line is lit for 30 days, then dark', () => {
  const line = (days, more) => oneApp({ line: 'Words.', by: 'P', to_test: true, at: iso(-24 * days), ...more });
  assert.deepEqual([line(29).lamp, line(29).word], ['wait', 'To test']);
  assert.deepEqual([line(31).lamp, line(31).word], ['off', 'Out of date']);
  assert.equal(line(1, { at: null }).lamp, 'off');
  // with a version and no waiting test: Ready, never Tested, and it ages the same way
  const done = (days) => line(days, { to_test: false, version: 'v1.2.3' });
  assert.deepEqual([done(29).lamp, done(29).word], ['ok', 'Ready']);
  assert.match(done(29).lines[0].meta, /^v1\.2\.3, P, /);
  assert.deepEqual([done(31).lamp, done(31).word], ['off', 'Out of date']);
});

test('Apps: a line that only says what the tile opens does not age and names no writer', () => {
  const says = (at, cut) => { const a = oneApp({ line: 'Opens X.', by: 'P', to_test: false, version: null, at }, { cut }); return [a.lines[0].text, a.lines[0].meta, a.word, a.lamp]; };
  const lit = ['Opens X.', '', 'Ready', 'ok'];
  assert.deepEqual(says(iso(-1)), lit);
  assert.deepEqual(says(iso(-24 * 400)), lit);
  assert.deepEqual(says(null), lit);
  assert.deepEqual(says(iso(-1), { apps: true }), ['Opens X.', '', 'No reading', 'off']);
});

test('Apps: the most pressing lit line gives the lamp, and a dark line never does', () => {
  const progress = (h) => [{ id: 'c', name: 'C', state: 'needs_you', next: 'Pick', updated_at: iso(h) }];
  const a = { line: 'Words.', by: 'P', to_test: true, at: iso(-1), card: 'c' };
  assert.equal(oneApp(a, { progress: progress(-1) }).word, 'Needs you');
  assert.equal(oneApp(a, { progress: progress(-49) }).word, 'To test'); // the card is over 2 days old
  assert.equal(oneApp(a, { progress: progress(-1), cut: { progress: true } }).word, 'To test');
  assert.equal(oneApp({ card: 'gone' }, { progress: progress(-1) }).lines[0].text, 'No Progress card for this yet.');
  assert.equal(oneApp({ card: 'c' }).lines[0].text, 'Could not be read just now.');
});

test('Apps: a card with several matters gives its first live one and how many more', () => {
  const drop = { id: 5, words: 'One', at: iso(-1), done: true, on_card: true };
  const tile = (matters, drops = []) => { const a = oneApp({ card: 'c' }, { progress: [ofCard('c', matters, { drops })] }); return [a.lines[0].text, a.lines[0].meta, a.word, a.lamp]; };
  const at = L.dt(NOW - L.HOUR);
  assert.deepEqual(tile([mat(1, 'One'), mat(2, 'Two', { due: '2026-12-16', project: 'Filter' }), mat(3, 'Three')]), ['Filter: Two', `2 more on the Progress card, ${at}`, 'Needs you', 'watch']);
  assert.deepEqual(tile([mat(1, 'One', { press: 5 }), mat(2, 'Two', { whose: 'claude', state: 'on_track' })], [drop]), ['Two', `Progress card, ${at}`, 'On track', 'ok']);
  assert.deepEqual(tile([mat(1, 'One', { press: 5 })], [drop]).slice(0, 1).concat(tile([mat(1, 'One', { press: 5 })], [drop])[2]), ['You marked its notice done. No new one yet.', 'Done']);
  assert.deepEqual(tile([]), ['Nothing noted.', `Progress card, ${L.dt(NOW - 90 * L.HOUR)}`, 'Idle', 'idle']);
  assert.equal(tile([mat(1, 'One', { updated_at: iso(-60) })])[2], 'Out of date');
});

test('Apps: the morning news, dark when it is from before today', () => {
  const news = (day, breach) => ({ latest: { run_date: day, data: { run_date: day, sites_read: 2, sites_total: 3, sites: [{ name: 'A', status: 'OK', headlines: [{ title: 'x' }, { title: 'y' }] }], breach_watch: breach } } });
  const today = oneApp({ live: 'news' }, { news: news('2026-12-15', []) });
  assert.deepEqual([today.lines[0].text, today.lamp], ['2 headlines from 2 sites. Nothing on breach watch.', 'ok']);
  assert.equal(oneApp({ live: 'news' }, { news: news('2026-12-15', [{ title: 'z' }]) }).word, 'Breach watch');
  assert.equal(oneApp({ live: 'news' }, { news: news('2026-12-14', []) }).lamp, 'off');
});

// The rig as board_rig gives it: bookings from start and end hours, sent a minute ago.
const rigOf = (jobs, writer) => ({
  now: iso(0), writer: { pushed_at: iso(-1 / 60), alive_at: iso(-1 / 60), sessions_at: iso(-1 / 60), ...writer }, alive: [], sessions: [],
  lines: jobs.flatMap(([job, holds, from, to, started = true]) => [
    { project: 'worldsim', job, event: 'claim', ts: iso(-9), planned_start: iso(from), eta_end: to === null ? undefined : iso(to), holds },
    ...(started ? [{ project: 'worldsim', job, event: 'start', ts: iso(from) }] : [])]),
});
const rigTile = (rig, cut) => { const a = oneApp({ live: 'rig' }, { cut, here: { rig, rigAt: NOW } }); return [a.lines[0].text, a.word, a.lamp]; };

test('Apps: who has the card, by the Rig tab\'s rules', () => {
  const at = (h) => L.hrs(NOW + h * L.HOUR, NOW);
  assert.deepEqual(rigTile(rigOf([])), ["The rig's card is free.", 'Card free', 'ok']);
  assert.deepEqual(rigTile(rigOf([['a', ['gpu', '8080'], -1, 2]])), [`a (World Sim) has the rig's card until about ${at(2)}.`, 'Card in use', 'wait']);
  // a job that only keeps the processor busy does not have the card; one that lists nothing has it all
  assert.deepEqual(rigTile(rigOf([['a', ['heavy'], -1, 2], ['b', ['gpu'], 1, 3, false]])), [`The rig's card is free. Next: b (World Sim), planned for ${at(1)}.`, 'Card free', 'ok']);
  assert.equal(rigTile(rigOf([['a', [], -1, 2]]))[1], 'Card in use');
  assert.equal(rigTile(rigOf([['a', ['gpu'], -3, -0.5]]))[0], "a (World Sim) has the rig's card. When it ends is not known: it is at its expected end or late.");
  assert.equal(rigTile(rigOf([['a', ['gpu'], -3, null]]))[0], "a (World Sim) has the rig's card. When it ends is not known: no end was given.");
  const lost = rigOf([['a', ['gpu'], -3, 2]]);
  lost.alive = [{ project: 'worldsim', job: 'a', state: 'running', ts: iso(-1) }];
  assert.deepEqual(rigTile(lost).slice(1), ['No sign of life', 'fail']);
});

test('Apps: a silent rig is dark and never called free, and a failed read keeps its words', () => {
  const job = [['a', ['gpu'], -3, 2]];
  assert.deepEqual(rigTile(rigOf(job, { alive_at: iso(-1) })), [`Not known now. When the rig last sent, ${L.hrs(NOW - L.MIN, NOW)}, a (World Sim) had the card.`, 'No reading', 'off']);
  assert.match(rigTile(rigOf([], { pushed_at: iso(-3) }))[0], /^Not known now\. .* the card was free\.$/);
  assert.deepEqual(rigTile(rigOf([], { pushed_at: null })), ['The rig has not sent the board yet.', 'No reading', 'off']);
  assert.deepEqual(rigTile(null), ['Could not be read just now.', 'No reading', 'off']);
  const cut = rigTile(rigOf(job), { rig: true });
  assert.match(cut[0], /has the rig's card until/);
  assert.equal(cut[2], 'off');
});

test('Apps: the rig address opens on Windows only, and only localhost may be http', () => {
  const rig = 'http://localhost:12345/', link = 'https://phone.example.test/';
  const opens = (a, windows) => { const x = oneApp(a, { here: { windows } }); return [x.link, x.rigOnly]; };
  assert.deepEqual(opens({ link, rig_link: rig }, true), [rig, true]);
  assert.deepEqual(opens({ link, rig_link: rig }, false), [link, false]);
  assert.deepEqual(opens({ link, rig_link: 'https://rig.example.test/' }, true), ['https://rig.example.test/', false]);
  assert.deepEqual(opens({ link }, true), [link, false]);
  assert.deepEqual(opens({ rig_link: rig }, false), ['', false]);
  assert.deepEqual(opens({ link: rig }, true), ['', false]); // never as the usual address
  for (const bad of ['http://localhost/', 'http://localhost:0/', 'http://localhost:99999/', 'http://localhost:1/', 'http://localhost:12345', 'http://localhost:12345/x', 'http://localhost:12345/?a=1',
    'http://localhost:12345/\n', ' http://localhost:12345/', 'http://localhost:12345@example.test/', 'http://localhost.example.test:12345/', 'http://127.0.0.1:12345/', 'http://example.test:12345/', 'HTTP://LOCALHOST:12345/', 'javascript:alert(1)', 7, null]) {
    assert.ok(!L.rigLink(bad), String(bad));
    assert.deepEqual(opens({ link, rig_link: bad }, true), [link, false]);
  }
  assert.equal(L.safeLink(rig), '');
  // an https address may name a port, on either device
  const port = 'https://phone.example.test:12345/';
  assert.equal(L.safeLink(port), port);
  assert.deepEqual(opens({ link: port, rig_link: rig }, false), [port, false]);
  assert.deepEqual(opens({ link, rig_link: port }, true), [port, false]);
  assert.equal(L.safeLink('https://user:12345@example.test/'), '');
  assert.ok(L.onWindows('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0'));
  assert.ok(!L.onWindows('Mozilla/5.0 (Linux; Android 16; Pixel) Chrome/143.0.0.0 Mobile'));
  assert.ok(!L.onWindows(undefined));
});

test('Apps: sections keep the board\'s order, a kind this version does not know stays dark, no list is empty', () => {
  const v = L.appsView({ apps: [{ id: 'a', section: 'Two' }, { id: 'b', section: 'One', live: 'constructor' }, { id: 'c', section: 'Two' }, null] }, null, null, {}, NOW);
  assert.deepEqual(v.sections.map((s) => [s.name, s.across, s.rows, s.apps.map((x) => [x.name, x.first])]), [['Two', 4, [['a', 'c']], [['a', true], ['c', false]]], ['One', 4, [['b']], [['b', true]]]]);
  assert.deepEqual([v.total, v.dark], [3, 3]);
  assert.deepEqual(L.appsView(null, null, null, {}, NOW), { sections: [], total: 0, dark: 0, given: [] });
});

test('project plates: names, loose keys, and a plate of its own for a project nobody listed', () => {
  for (const [name, ...keys] of [
    ['Local LLM', 'localllm', 'Local LLM', 'local-llm', 'LLM'], ['World Sim', 'worldsim', 'World_Sim', 'World Sim (Code)', 'world-simulator'],
    ['Nursery', 'nursery', 'Nursery (Code)'], ['AI Chat', 'aichat', 'ai-chat', 'AI Chat', 'API Chat Interface'], ['Weather', 'weather', 'Weather Prediction', 'weatherboard'],
    ['Retouch', 'retouch'], ['Filter', 'FILTER'], ['Travelboard', 'travelboard', 'travel'], ['I Can Tell', 'icantell', 'i-can-tell'], ['Reflux', 'reflux'],
    ['Chemistry Notes', 'chemistry-notes', 'chemnotes', 'chemlab'], ['Home Cooking', 'home_cooking', 'cooking'], ['Gadgets and IT', 'gadgets-and-it', 'Gadgets, Games and IT', 'gadgets'],
  ]) for (const k of keys) assert.equal(L.pname(k), name, k);
  assert.deepEqual(['localllm', 'worldsim', 'nursery', 'aichat'].map(L.plateOf), ['k0', 'k1', 'k2', 'k3']);
  assert.equal(new Set(L.PROJECTS.map((p) => L.plateOf(p[0]))).size, L.PROJECTS.length); // one plate each
  const keys = L.PROJECTS.flatMap((p) => p.slice(1));
  assert.equal(new Set(keys).size, keys.length); // no key means two projects
  assert.ok(keys.every((k) => /^[a-z0-9]+$/.test(k)));

  // not listed: a readable name and a solid plate, the same for every spelling, never one of the first four
  assert.deepEqual(['stock-watch', 'stockWatch', 'Stock Watch', 'rp-course', 'tide_of_time', 'constructor', '__proto__', 'barcode'].map(L.pname),
    ['Stock Watch', 'Stock Watch', 'Stock Watch', 'RP Course', 'Tide of Time', 'Constructor', 'Proto', 'Barcode']);
  assert.equal(L.plateOf('stock-watch'), 'k10'); // fixed: a change here repaints every unlisted project
  for (const k of ['stockWatch', 'Stock Watch', 'STOCK_WATCH']) assert.equal(L.plateOf(k), 'k10');
  const seen = new Set(Array.from({ length: 200 }, (_, i) => L.plateOf(`made up ${i}`)));
  assert.deepEqual([...seen].sort(), L.PROJECTS.map((_, i) => 'k' + i).slice(4).sort());
  assert.equal(L.pname('x'.repeat(300)).length, 40);

  // no project at all
  for (const k of ['', '?', ' - ', null, undefined]) assert.deepEqual([L.pname(k), L.plateOf(k)], ['?', 'blank'], String(k));
});

// Works out a plate's colours from css/app.css as a browser would: every rule that fits, the most
// specific last, colours by name looked up for day or dark.
const CSS = require('fs').readFileSync(require('path').join(__dirname, '../css/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const DARK = CSS.match(/@media \(prefers-color-scheme: dark\)\{:root\{([\s\S]*?)\}\}/);
const vars = (s) => Object.fromEntries([...s.matchAll(/(--[\w-]+):([^;}]+)/g)].map((m) => [m[1], m[2].trim()]));
const DAY = vars(CSS.match(/:root\{([\s\S]*?)\}/)[1]), LOOKS = { day: DAY, dark: { ...DAY, ...vars(DARK[1]) } };
function plateLook(plate, look, screen) {
  const fits = [];
  [...CSS.replace(DARK[0], '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].forEach(([, sels, body], order) => sels.split(',').forEach((sel) => {
    const m = sel.trim().match(/^(?:(#r-baton)(\.off)? )?\.ptag(?:\.(\w+))?$/);
    if (!m || (m[3] && m[3] !== plate) || (m[1] && !screen) || (m[2] && screen !== 'off')) return;
    fits.push({ rank: (m[1] ? 100 : 0) + (m[2] ? 1 : 0) + (m[3] ? 1 : 0), order, body });
  }));
  const out = {};
  fits.sort((a, b) => a.rank - b.rank || a.order - b.order).forEach((f) => f.body.split(';').forEach((d) => { const [k, v] = d.split(':'); if (v) out[k.trim()] = v.trim(); }));
  const colour = (v) => (v || '').replace(/var\((--[\w-]+)\)/, (_, n) => LOOKS[look][n]);
  const under = screen ? LOOKS[look][screen === 'off' ? '--off' : '--scr'] : LOOKS[look]['--paper-raised'];
  return { bg: /^#/.test(colour(out.background)) ? colour(out.background) : under, solid: /^#/.test(colour(out.background)), ink: colour(out.color), style: out['border-style'] || out.border };
}
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const light = (h) => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
// how far apart two colours look (OKLab distance): 0 the same, 1 black to white
function apart(a, b) {
  const lab = (h) => {
    const [r, g, u] = rgb(h);
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * u), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * u), s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * u);
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  };
  const [x, y] = [lab(a), lab(b)];
  return Math.hypot(...x.map((v, i) => v - y[i]));
}

test('project plates: solid, readable by day and dark and on the Baton screen, and never a lamp colour', () => {
  const plates = L.PROJECTS.map((_, i) => 'k' + i);
  for (const look of ['day', 'dark']) {
    for (const p of plates) {
      const steel = plateLook(p, look);
      assert.ok(steel.solid, `${p} is a solid plate`);
      for (const lamp of ['--l-green', '--l-amber', '--l-red', '--l-ivory']) assert.ok(apart(steel.bg, LOOKS[look][lamp]) > 0.1, `${p} looks like ${lamp}, ${look}`);
      for (const screen of [undefined, 'on', 'off']) {
        const v = plateLook(p, look, screen);
        assert.ok(contrast(v.bg, v.ink) >= 4.5, `${p} ${look} ${screen || 'steel'} is ${contrast(v.bg, v.ink).toFixed(2)}`);
        assert.doesNotMatch(v.style, /dashed/, `${p} ${screen || 'steel'}`);
      }
    }
    // the four that book the rig most differ from each other, on steel and on the screen
    for (const a of plates.slice(0, 4)) for (const b of plates.slice(0, 4)) {
      if (a < b) for (const screen of [undefined, 'on', 'off']) assert.ok(apart(plateLook(a, look, screen).bg, plateLook(b, look, screen).bg) > 0.07, `${a} and ${b}, ${look} ${screen || 'steel'}`);
    }
  }
  // the first two keep the colours they had, and only a line with no project is dashed
  assert.deepEqual([plateLook('k0', 'day').bg, plateLook('k1', 'day').bg], ['#1F4C5C', '#5A4318']);
  assert.equal(plateLook('blank', 'day').style, 'dashed');
});

test('Apps tab: tiles in a row are the fewest rows, then the widest tiles', () => {
  assert.deepEqual([1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(L.across), [4, 4, 5, 6, 4, 4, 5, 5, 6, 6, 5]);
});

// ---------- Apps tab: his own order ----------
const board = (o) => Object.entries(o).flatMap(([section, ids]) => ids.split('').map((id) => ({ id, section })));
const lay = (...secs) => secs.map(([name, across, ...rows]) => ({ name, across, rows: rows.map((r) => r.split('')) }));
const seen = (l) => l.map((s) => [s.name, s.across, ...s.rows.map((r) => r.join(''))]);
const PAGE = lay(['Lists', 6, 'abcdef'], ['Apps', 5, 'ghijk', 'lmno']);

test('Apps order: the board\'s own until he saves one, then his, on rows he may cut short', () => {
  const apps = board({ Lists: 'abcdef', Apps: 'ghijklmno' });
  assert.deepEqual(L.layoutOf(apps, null), PAGE);
  assert.deepEqual(L.layoutOf(apps, undefined), PAGE);
  const his = lay(['Apps', 5, 'gh', 'ijk'], ['Lists', 4, 'lmno', 'abcd', 'ef']);
  assert.deepEqual(L.layoutOf(apps, his), his);
  // a hand-written section or order in the board does not undo it
  assert.deepEqual(L.layoutOf(board({ Other: 'onmlkjihgfedcba' }), his), his);
});

test('Apps order: a new tile shows at the end of its section, a tile that is gone leaves no hole', () => {
  const his = lay(['Apps', 4, 'ab', 'cdef'], ['Lists', 6, 'g']);
  assert.deepEqual(seen(L.layoutOf(board({ Lists: 'gx', Apps: 'abcdefy' }), his)), [['Apps', 4, 'ab', 'cdef', 'y'], ['Lists', 6, 'gx']]);
  assert.deepEqual(seen(L.layoutOf(board({ New: 'vwxyz', Apps: 'bcdef' }), his)), [['Apps', 4, 'b', 'cdef'], ['Lists', 6], ['New', 5, 'vwxyz']]);
  // a section he emptied stays, so he can put something back in it
  assert.deepEqual(seen(L.layoutOf(board({ Apps: 'a' }), lay(['Lists', 6], ['Apps', 5, 'a']))), [['Lists', 6], ['Apps', 5, 'a']]);
});

test('Apps order: a layout that makes no sense never hides a tile or shows one twice', () => {
  const apps = board({ Apps: 'abcdefg' });
  for (const bad of [7, 'x', {}, [null], [{}], [{ name: 'Apps' }], [{ name: 'Apps', across: 99, rows: 'abc' }], [{ name: 'Apps', across: 5, rows: [null, 'ab', [null, 7, 'zz', {}]] }],
    lay(['Apps', 5, 'aab', 'ba'], ['Apps', 5, 'ab']), [{ name: 'Apps', across: 3, rows: ['abcdefg'.split('')] }]]) {
    const out = L.layoutOf(apps, bad);
    assert.deepEqual(out.flatMap((s) => s.rows.flat()).sort(), 'abcdefg'.split(''), JSON.stringify(bad));
    out.forEach((s) => { assert.ok(L.ACROSS.includes(s.across)); s.rows.forEach((r) => assert.ok(r.length && r.length <= s.across)); });
  }
});

test('Apps order: a drop on the grid changes the row it leaves and the row it lands in', () => {
  const drop = (id, s, r, c, from = PAGE) => seen(L.tidy(L.moveTo(from, id, s, r, c)));
  assert.deepEqual(drop('j', 1, 0, 1), [['Lists', 6, 'abcdef'], ['Apps', 5, 'gjhik', 'lmno']]);
  assert.deepEqual(drop('g', 1, 0, 3), [['Lists', 6, 'abcdef'], ['Apps', 5, 'hijgk', 'lmno']]);
  // a full row hands its last tile to the next, and on
  assert.deepEqual(drop('n', 1, 0, 0), [['Lists', 6, 'abcdef'], ['Apps', 5, 'nghij', 'klmo']]);
  assert.deepEqual(drop('o', 0, 0, 5), [['Lists', 6, 'abcdeo', 'f'], ['Apps', 5, 'ghijk', 'lmn']]);
  // the row it left stays short, an empty cell far along snaps to the end of the row, and a row below
  // the last is a new one
  assert.deepEqual(drop('g', 1, 1, 4), [['Lists', 6, 'abcdef'], ['Apps', 5, 'hijk', 'lmnog']]);
  assert.deepEqual(drop('g', 1, 2, 3), [['Lists', 6, 'abcdef'], ['Apps', 5, 'hijk', 'lmno', 'g']]);
  assert.deepEqual(drop('a', 1, 9, 9, lay(['L', 4, 'a'], ['Apps', 5, 'b'])), [['L', 4], ['Apps', 5, 'b', 'a']]);
  // back where it was is no change, and the layout it started from is left alone
  for (const id of 'afgkl') { const at = L.whereIs(PAGE, id); assert.ok(L.sameLayout(L.moveTo(PAGE, id, at.s, at.r, at.c), PAGE)); }
  assert.deepEqual(seen(PAGE), [['Lists', 6, 'abcdef'], ['Apps', 5, 'ghijk', 'lmno']]);
  // while he drags, an emptied row keeps its place, so nothing under his hand jumps
  assert.deepEqual(seen(L.moveTo(lay(['Apps', 5, 'a', 'bc']), 'a', 0, 1, 2)), [['Apps', 5, '', 'bca']]);
});

test('Apps order: on a phone the tile gets the place he dropped it on, and full rows stay full', () => {
  const order = (l) => l.map((s) => s.rows.flat().join(''));
  for (const from of [PAGE, lay(['Lists', 6, 'ab', 'cdef'], ['Apps', 5, 'g', 'hijkl', 'm', 'no'])]) {
    for (let s = 0; s < 2; s++) for (let i = 0; i <= from[s].rows.flat().length; i++) for (const id of 'abcdefghijklmno') {
      const out = L.moveToPlace(from, id, s, i), want = order(from).map((o) => o.replace(id, ''));
      want[s] = want[s].slice(0, i) + id + want[s].slice(i);
      assert.deepEqual(order(out), want, `${id} to ${s}/${i}`);
      assert.ok(out.every((x) => x.rows.every((r) => r.length <= x.across)));
    }
  }
  assert.deepEqual(seen(L.moveToPlace(PAGE, 'g', 0, 0)), [['Lists', 6, 'gabcde', 'f'], ['Apps', 5, 'hijkl', 'mno']]);
  // rows he cut short on the computer are kept: b joins the row of the tile it lands next to
  assert.deepEqual(seen(L.tidy(L.moveToPlace(lay(['Apps', 5, 'ab', 'cde', 'f']), 'b', 0, 3))), [['Apps', 5, 'a', 'cdbe', 'f']]);
});

test('Apps order: another number across fills rows that follow on, and keeps rows he cut short', () => {
  const to = (from, k) => seen(L.setAcross(from, 0, k));
  assert.deepEqual(to(lay(['Apps', 5, 'abcde', 'fghi']), 6), [['Apps', 6, 'abcdef', 'ghi']]);
  assert.deepEqual(to(lay(['Apps', 6, 'abcdef', 'ghi']), 4), [['Apps', 4, 'abcd', 'efgh', 'i']]);
  assert.deepEqual(to(lay(['Apps', 5, 'ab', 'cdefg']), 6), [['Apps', 6, 'ab', 'cdefg']]);
  assert.deepEqual(to(lay(['Apps', 5, 'ab', 'cdefg']), 4), [['Apps', 4, 'ab', 'cdef', 'g']]);
  assert.deepEqual(to(lay(['Apps', 5, 'ab']), 7), [['Apps', 5, 'ab']]);
});

test('Apps order: the arrow keys reach every place on both grids, and stop at the edges', () => {
  const press = (from, id, cols, ...keys) => keys.reduce((l, k) => (l && L.moveByKey(l, id, 'Arrow' + k, cols) ? L.tidy(L.moveByKey(l, id, 'Arrow' + k, cols)) : null), from);
  assert.deepEqual(seen(press(PAGE, 'h', 0, 'Right')), [['Lists', 6, 'abcdef'], ['Apps', 5, 'gihjk', 'lmno']]);
  assert.deepEqual(seen(press(PAGE, 'h', 0, 'Down')), [['Lists', 6, 'abcdef'], ['Apps', 5, 'gijk', 'lhmno']]);
  assert.deepEqual(seen(press(PAGE, 'h', 0, 'Up')), [['Lists', 6, 'ahbcde', 'f'], ['Apps', 5, 'gijk', 'lmno']]);
  assert.deepEqual(seen(press(PAGE, 'l', 0, 'Left')), [['Lists', 6, 'abcdef'], ['Apps', 5, 'ghijl', 'kmno']]);
  assert.deepEqual(seen(press(PAGE, 'o', 0, 'Down')), [['Lists', 6, 'abcdef'], ['Apps', 5, 'ghijk', 'lmn', 'o']]);
  assert.equal(press(PAGE, 'a', 0, 'Up'), null);
  assert.equal(press(PAGE, 'o', 0, 'Down', 'Down'), null);
  for (const [cols, id] of [[0, 'a'], [1, 'a'], [2, 'a'], [3, 'a'], [1, 'j']]) {
    // to the very end and back again, one key at a time
    let l = PAGE, n = 0;
    for (let next = l; next; next = press(l, id, cols, 'Right')) { l = next; assert.ok(++n < 40, 'comes to an end'); }
    assert.equal(l[1].rows.flat().pop(), id);
    for (let next = l; next; next = press(l, id, cols, 'Left')) { l = next; assert.ok(++n < 80, 'comes to an end'); }
    assert.equal(l[0].rows[0][0], id);
    assert.deepEqual(l.flatMap((s) => s.rows.flat()).sort(), 'abcdefghijklmno'.split(''));
  }
  // two across: down goes to the row below, also when that row is short
  assert.equal(press(lay(['Apps', 4, 'abc']), 'b', 2, 'Down')[0].rows.flat().join(''), 'acb');
});

test('Apps sections: he adds one at the end, names it, moves it, and takes it away only while empty', () => {
  const plus = L.addSection(PAGE, '  My   tools ');
  assert.deepEqual(seen(plus), [...seen(PAGE), ['My tools', 5]]);
  assert.equal(PAGE.length, 2);
  // empty, it is kept and read back, and a tile can go in from either grid
  assert.deepEqual(seen(L.layoutOf(board({ Lists: 'abcdef', Apps: 'ghijklmno' }), plus)), seen(plus));
  assert.deepEqual(seen(L.tidy(L.moveTo(plus, 'a', 2, 0, 4))), [['Lists', 6, 'bcdef'], ['Apps', 5, 'ghijk', 'lmno'], ['My tools', 5, 'a']]);
  const full = L.moveToPlace(plus, 'a', 2, 0);
  assert.deepEqual(seen(full)[2], ['My tools', 5, 'a']);
  assert.deepEqual(L.moveByKey(plus, 'o', 'ArrowDown', 1)[2].rows, [['o']]);
  assert.deepEqual(seen(L.removeSection(full, 2)), seen(full)); // never with a tile in it
  assert.deepEqual(seen(L.removeSection(plus, 2)), seen(PAGE));
  assert.deepEqual(seen(L.renameSection(full, 2, ' Bench ')).map((s) => s[0]), ['Lists', 'Apps', 'Bench']);
  assert.deepEqual(L.moveSection(plus, 2, -1).map((s) => s.name), ['Lists', 'My tools', 'Apps']);
  assert.deepEqual(L.moveSection(plus, 0, 1).map((s) => s.name), ['Apps', 'Lists', 'My tools']);
  for (const [at, by] of [[0, -1], [2, 1], [7, 1]]) assert.ok(L.sameLayout(L.moveSection(plus, at, by), plus));
  // a new app of a section he moved or emptied still finds it
  assert.deepEqual(seen(L.layoutOf(board({ Lists: 'abcdefz', Apps: 'ghijklmno' }), L.moveSection(full, 2, -1))), [['Lists', 6, 'bcdefz'], ['My tools', 5, 'a'], ['Apps', 5, 'ghijk', 'lmno']]);
  assert.deepEqual(L.addSection([], 'One')[0].across, 4);
  assert.deepEqual(L.appsView({ apps: [{ id: 'a', section: 'Two' }, { id: 'b' }, { id: 'c', section: 'Two' }], layout: lay(['Mine', 4, 'ac']) }, null, null, {}, NOW).given, ['Two', 'Other']);
});

test('Apps sections: a name that can\'t be used is refused in plain words', () => {
  assert.equal(L.nameTrouble(PAGE, -1, 'Tools'), '');
  for (const v of ['', '   ', null, undefined]) assert.equal(L.nameTrouble(PAGE, -1, v), 'Type a name first.');
  for (const v of ['Apps', ' apps ', 'APPS']) assert.equal(L.nameTrouble(PAGE, -1, v), 'There is already a section called Apps.');
  assert.equal(L.nameTrouble(PAGE, 1, 'APPS'), ''); // its own name, in other letters
  assert.equal(L.nameTrouble(PAGE, 1, 'lists'), 'There is already a section called Lists.');
  assert.equal(L.nameTrouble(PAGE, -1, 'x'.repeat(40)), '');
  assert.match(L.nameTrouble(PAGE, -1, 'x'.repeat(41)), /too long: 40 characters/);
  const twelve = Array.from({ length: 12 }, (_, i) => ({ name: `s${i}`, across: 4, rows: [] }));
  assert.equal(L.nameTrouble(twelve, -1, 'One more'), '12 sections is the most the board keeps.');
  assert.equal(L.nameTrouble(twelve, 3, 'Another name'), '');
});

// ---- the model's own sessions in the Rig tab: made-up names only
const mAt = (min) => new Date(NOW + min * L.MIN).toISOString();
const mSes = (id, status, over) => ({ id, job: id, kind: 'task', status, who: 'Gary', start: mAt(-60), last_seen: mAt(-1), ...over });
const mView = (sessions, sent = -1, cut) => L.llmView({ now: mAt(0), writer: { sent_at: sent === null ? null : mAt(sent), unread: 0, more: 0 }, sessions }, NOW, NOW, cut);
// one booking: from a to b, ended at end if given, only claimed if a is ahead
const mJob = (job, a, b, end, over = {}) => { const x = { project: 'localllm', job, holds: ['gpu', '8080'], ...over };
  return [{ ...x, event: 'claim', ts: mAt(Math.min(a, 0) - 5), planned_start: mAt(a), eta_end: mAt(b) }, ...(a <= 0 ? [{ ...x, event: 'start', ts: mAt(a) }] : []), ...(end !== undefined ? [{ ...x, event: over.ev || 'end', ts: mAt(end), rc: over.rc || 0 }] : [])]; };
const mJoin = (lines, sessions, sent, cut) => { const v = L.rigView(lines, NOW), m = mView(sessions, sent, cut), j = L.joinModels(v, m); return { v, m, j, of: (name) => v.list.filter((b) => b.job === name).map((b) => (b.m ? b.m.id : '')) }; };

test("the model's sessions: a list that never came, stopped or could not be read, and the 12 minutes", () => {
  const v = mView([mSes('i', 'idle', { last_seen: mAt(-14) }), mSes('r', 'running', { last_seen: mAt(-12) }), mSes('e', 'ended', { end: mAt(-9), how: 'made up' }), { id: 'x', status: 'paused' }, null, 'x']);
  assert.deepEqual(v.list.map((x) => [x.id, x.sign, x.sure, x.word]), [['r', 'fresh', true, 'Running'], ['i', 'lost', false, 'Idle'], ['e', '', false, 'Ended']]);
  // a list that stopped makes nobody dead for it, but one that was dead before stays so
  const q = mView([mSes('a', 'running', { last_seen: mAt(-32) }), mSes('b', 'running', { last_seen: mAt(-50) })], -30);
  assert.deepEqual([q.quiet, q.dead, q.list.map((x) => `${x.sign} ${x.sure}`).join()], [true, true, 'quiet false,lost false']);
  assert.deepEqual([mView([], null).has, mView([], null).dead, mView([]).has, mView([]).dead, mView([], -1, true).dead], [false, true, true, false, true]);
  for (const odd of [null, undefined, {}, { sessions: 'x', writer: 3 }]) assert.deepEqual([L.llmView(odd, NaN, NOW).has, L.llmView(odd, NaN, NOW).list.length], [false, 0]);
});

test("the model's sessions: each goes with the newest booking of its name, of Local LLM only", () => {
  const two = [...mJob('a', -200, -100, -120), ...mJob('a', -30, 30), ...mJob('a', -20, 30, undefined, { project: 'worldsim' })];
  const x = mJoin(two, [mSes('a', 'running')]);
  assert.deepEqual(x.v.list.map((b) => [b.project, !!b.m]), [['localllm', false], ['localllm', true], ['worldsim', false]]);
  assert.deepEqual(Object.values(x.j).flat(), []); // nothing left over
  // two that name one booking: the one that runs has it
  assert.deepEqual(mJoin(mJob('a', -30, 30), [mSes('z', 'idle', { job: 'a' }), mSes('r', 'running', { job: 'a' })]).of('a'), ['r']);
  // with no list, no name or another name, a booking stays as it is
  for (const list of [[], [mSes('a', 'running', { job: undefined })], [mSes('b', 'ended')]]) assert.deepEqual(mJoin(mJob('a', -30, 30), list).of('a'), ['']);
});

test('Baton goes by the booking alone: a session never gets in by its own word', () => {
  const look = (lines, sessions, sent, cut) => { const { v, j } = mJoin(lines, sessions, sent, cut); const r = L.rigRows(v, L.sessionsView({}, NOW), NOW, null, j); const name = (x) => (x.b ? x.b.job : x.m.id);
    return { baton: r.baton.map(name), queued: r.queued.map(name), waiting: r.waiting, done: r.done.map(name), failed: r.failed, open: j.open.length, gone: j.gone.length, loose: j.loose.length }; };
  const none = { baton: [], queued: [], waiting: 0, done: [], failed: 0, open: 0, gone: 0, loose: 0 };
  // no booking: a note for one that runs, a row for one that waits, a count for an open chat
  assert.deepEqual(look([], [mSes('r', 'running', { start: mAt(-6) })]), { ...none, loose: 1 });
  assert.deepEqual(look([], [mSes('w', 'waiting'), mSes('q', 'queued', { start: undefined })]), { ...none, queued: ['w', 'q'], waiting: 2 });
  assert.deepEqual(look([], [mSes('c', 'idle', { kind: 'chat' })]), { ...none, open: 1 });
  assert.deepEqual(look([], [mSes('c', 'idle', { last_seen: mAt(-20) }), mSes('r', 'running', { last_seen: mAt(-20) })]), { ...none, gone: 2 });
  // the two lines come apart for a moment at a start and at an end, and that is no news
  assert.deepEqual(look([], [mSes('r', 'running', { start: mAt(-4) })]), none);
  assert.deepEqual(look(mJob('r', -50, 10, -4), [mSes('r', 'running')]), { ...none, done: ['r'] });
  assert.equal(look(mJob('r', -50, 10, -6), [mSes('r', 'running')]).loose, 1);
  // booked but not started: in the queue, whatever the session says
  assert.deepEqual(look(mJob('r', 20, 60), [mSes('r', 'running')]), { ...none, queued: ['r'], waiting: 1, loose: 1 });
  assert.deepEqual(look(mJob('w', 20, 60), [mSes('w', 'waiting')]), { ...none, queued: ['w'], waiting: 1 });
  assert.deepEqual(look(mJob('c', -20, 60), [mSes('c', 'idle')]), { ...none, baton: ['c'] });
  // a list that stopped, or a failed read, claims nothing of now
  for (const args of [[-30], [-1, true]]) assert.equal(look([], [mSes('r', 'running')], ...args).loose, 0);
  // ended: with its booking, an error is a failed job, and one whose booking is gone has its own row
  assert.deepEqual(look([...mJob('a', -50, 10, -20), ...mJob('b', -90, 10, -60)], [mSes('a', 'ended', { how: 'error', end: mAt(-20) }), mSes('b', 'ended', { how: 'loop', end: mAt(-60) }), mSes('g', 'ended', { how: 'error', end: mAt(-40) })]), { ...none, done: ['a', 'g', 'b'], failed: 2 });
  assert.equal(mJoin(mJob('a', -50, 10, -20, { ev: 'cancel' }), [mSes('a', 'ended', { how: 'error' })]).v.list[0].status, 'cancelled');
});

test('until when: a chat in use has no end, a quiet one lets go after the minutes he has set', () => {
  const say = (over, sent) => { const r = L.modelSays(mView([mSes('a', 'running', over)], sent).list[0], NOW); return [r.word, r.line.replace(/\d{4} hrs/, 'T'), (r.until - NOW) / L.MIN]; };
  assert.deepEqual(say({ kind: 'chat', quiet_min: 25 }), ['In use', 'Has the rig until 25 min after the last message', NaN]);
  // he has not set it, or the sender is the old one: no number is made up
  for (const quiet_min of [undefined, null, 0, -5, '10', 2.5]) assert.deepEqual(say({ kind: 'chat', quiet_min }), ['In use', 'Has the rig until a while after the last message', NaN]);
  assert.deepEqual(say({ kind: 'chat', quiet_min: 90 })[1], 'Has the rig until 1 h 30 min after the last message');
  // a job waits behind it: only then has a chat in use an end
  assert.deepEqual(say({ kind: 'chat', until: mAt(50) }), ['In use', 'A job is waiting, hands over at T', 50]);
  assert.deepEqual(say({ kind: 'chat', until: mAt(-1) })[1], 'A job is waiting, was due to hand over at T');
  assert.deepEqual(say({ kind: 'chat', status: 'idle', quiet_min: 20, until: mAt(5.5) }), ['Quiet for 14 min', 'Lets go of the rig at T', 5.5]);
  assert.deepEqual(say({ kind: 'chat', status: 'idle', quiet_min: 20, until: mAt(19.5) })[0], 'Quiet');
  assert.deepEqual(say({ kind: 'chat', status: 'idle', until: mAt(5) })[0], 'Quiet'); // since when is not told
  assert.deepEqual(say({ kind: 'chat', status: 'idle', quiet_min: 20 }), ['Quiet', 'Lets go of the rig 20 min after the last message', NaN]);
  assert.deepEqual(say({ kind: 'chat', status: 'idle', until: mAt(-2) }).slice(0, 2), ['Quiet', 'Was due to let go of the rig at T']);
  assert.deepEqual(say({ until: mAt(41) }), ['Running', 'Has the rig until about T', 41]);
  assert.deepEqual(say({ until: mAt(-1) })[1], 'Was expected to end about T');
  assert.deepEqual(say({}), ['Running', '', NaN]);
  // in the baton nothing reads as waiting: the booking's own word stands until the session's next line
  for (const status of ['waiting', 'queued']) assert.deepEqual([say({ status }), say({ status, until: mAt(30) })], [['', '', NaN], ['', '', 30]]);
  // not known now: nothing is said as if it were
  assert.deepEqual(say({ kind: 'chat', status: 'idle', until: mAt(5), last_seen: mAt(-20) }), ['', 'Quiet when last seen, expected until T', NaN]);
  assert.deepEqual(say({ until: mAt(5) }, -30), ['', 'Running when last seen, expected until about T', NaN]);
});

test('free from: a chat is not promised to end, and the one line on what is open without the rig', () => {
  const free = (lines, sessions, sent) => L.rigFree(mJoin(lines, sessions, sent).v, NOW).map((x) => x.replace(/\d{4} hrs|\d\d\/\d\d\/\d\d/g, 'T'));
  const at = (lines, sessions) => L.rigFree(mJoin(lines, sessions).v, NOW)[0];
  const chat = (status, over) => [mSes('c', status, { kind: 'chat', ...over })], slot = mJob('c', -20, 40), next = mJob('n', 50, 90, undefined, { project: 'worldsim' });
  assert.deepEqual(free([], []), ['Now', 'No live bookings left']);
  assert.deepEqual(free(slot, []), ['T', 'T']); // as before, with no session
  assert.deepEqual(free(slot, chat('running', { quiet_min: 25 })), ['Not known', "25 min after the chat's last message"]);
  assert.deepEqual(free(slot, chat('idle', { until: mAt(6) })), ['T', 'T, if the chat stays quiet']);
  assert.equal(at(slot, chat('idle', { until: mAt(6) })), L.hstr(NOW + 6 * L.MIN) + ' hrs');
  assert.deepEqual(free([...slot, ...next], chat('running')), ['T', 'T, later if the chat goes on']);
  assert.equal(at(slot, chat('running', { until: mAt(50) })), L.hstr(NOW + 50 * L.MIN) + ' hrs');
  assert.deepEqual(free([...slot, ...next], chat('running', { until: mAt(50) })), ['T', 'T']);
  assert.deepEqual(free(slot, chat('idle', { until: mAt(6) }), -30), ['Not known', "A while after the chat's last message"]); // no fresh word of it
  assert.equal(at(mJob('t', -20, 40), [mSes('t', 'running', { until: mAt(25) })]), L.hstr(NOW + 25 * L.MIN) + ' hrs');
  assert.deepEqual(free(mJob('t', -60, -10), [mSes('t', 'running')]), ['Not known', 'The task is 10 min late']);

  const text = (sessions, sent) => { const { j, m } = mJoin([], sessions, sent); return L.openText(j, m.dead); };
  const c = (id, over) => mSes(id, 'idle', { kind: 'chat', ...over });
  assert.equal(text([]), '');
  assert.equal(text([c('a')]), "1 chat of the model is open and doesn't hold the rig.");
  assert.equal(text([c('a'), c('b'), mSes('t', 'idle')]), "2 chats and 1 task of the model are open and don't hold the rig.");
  assert.equal(text([c('a', { last_seen: mAt(-31) })], -30), '1 chat of the model was open without the rig when last seen.');
  assert.equal(text([c('a', { last_seen: mAt(-20) })]), '1 chat of the model never closed and gives no sign of life.');
});

test('last seen alive: one fresh sign of the two is enough', () => {
  const s = mView([mSes('a', 'running', { progress: '3 of 9 steps' })]).list[0], old = { ...s, sign: 'lost', ts: NOW - 40 * L.MIN };
  assert.deepEqual(L.aliveWith({ kind: 'unknown' }, s), { kind: 'fresh', ts: s.ts, queued: undefined, progress: '3 of 9 steps' });
  assert.equal(L.aliveWith({ kind: 'lost', ts: NOW - 30 * L.MIN }, s).kind, 'fresh');
  const job = { kind: 'fresh', ts: NOW - 3 * L.MIN, progress: 'step x', queued: false };
  assert.deepEqual(L.aliveWith(job, old), job);
  assert.equal(L.aliveWith(job, s).ts, s.ts); // the later of two fresh ones
  for (const none of [undefined, mView([mSes('a', 'ended')]).list[0]]) assert.equal(L.aliveWith(job, none), job);
});

test("the model's rails: on and off only while they are known, and nothing missing is hidden", () => {
  const at = (min) => new Date(NOW + min * L.MIN).toISOString();
  const look = (rails, sent = -1, cut) => { const d = { now: at(0), writer: { sent_at: at(sent) }, sessions: [], rails }; return L.llmRails(d, L.llmView(d, NOW, NOW, cut)); };
  const list = [{ name: 'text_read', on: true, values: { chat: 1234 } }, { name: 'loop_stop', on: false, since: at(-60) }, { name: 'time', on: 'yes' }, { name: 'made_up', on: true }, null];
  const m = look({ written: at(-12), limits: list, other: 1 });
  assert.deepEqual([m.state, m.on, m.off, m.missing, m.rows.length, m.other], ['known', 1, 1, 7, 9, 1]);
  const row = (key) => m.rows.find((r) => r.key === key);
  assert.deepEqual([row('text_read').on, row('loop_stop').on, row('loop_stop').since, row('time').on], [true, false, NOW - 60 * L.MIN, null]);
  assert.doesNotMatch(JSON.stringify(m), /1234|values/); // no numbers
  // the file is old, the list stopped, or the read failed: nobody knows now
  assert.deepEqual([look({ written: at(-13), limits: list }), look({ written: at(-31), limits: list }, -30), look({ written: at(-1), limits: list }, -1, true)].map((x) => x.state), ['old', 'old', 'old']);
  for (const odd of [null, undefined, {}, 'x', { written: 'x', limits: list }, { limits: list }]) assert.equal(look(odd).state, 'never');
  assert.equal(L.llmRails({ rails: { written: at(-1), limits: list } }, L.llmView(null, NOW, NOW)).state, 'never');
});
