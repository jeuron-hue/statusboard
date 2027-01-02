// statusboard logic: everything that turns rows into what the screen shows.
// No DOM and no network here, so checks/logic.test.cjs can run it in Node.
//
// Progress rules (15/12/26, one card for each project since 02/01/27): a card holds matters, each with its
// text, whose move it is, its date and the chat that wrote it. They sort needs_you, blocked, on_track;
// then Gary's own moves; then nearest due date. A card stands where its first matter stands, then by order.
// One with none is idle and folds away. A matter is stale 2 days after its chat last sent it. The Open
// button only for https://claude.ai/ links. What a chat wrote the old way, one line for the whole card,
// is one matter signed with its source.
// Drop rules (29/12/26): Gary drops a matter, and board_progress then gives the press with the card and its
// id with the matter (press; the database compares the words). That matter is then in none of the counts and
// lists, only in the Dropped section, and the others on the card stay. A drop stays listed there a
// while, with whether its chat has seen it.
// Done (30/12/26) is the same press with another meaning, he did it instead of he does not want it,
// and has a section of its own. More of those come in, so the ones that are over fold there: its chat
// has seen it and the card has other words, or a week has gone by, since a closed chat never reads it.
// Rig rules come from the Rig booking board page (15/12/26): claims lines become bookings
// keyed project|job; status cancelled, done, stale (no end 1 h past eta_end), running, booked;
// live bookings sorted by start; finished ones folded under Finished. The rig's end and
// cancel lines repeat their own time as planned_start and eta_end, so a booking keeps its planned
// start and expected end from its claim and start lines, and its actual end from the line's ts. A later
// start line of the same booking moves its expected end, never its start (02/01/27, see bookings).
// A job whose end line carries an exit code (rc) other than 0 failed (25/12/26). With no rc it
// reads Done, since the rig gave nothing to say otherwise.
// Alive rules (24/12/26): the rig's job runner signs each job, queued ones too, every 5 minutes.
// Over 12 minutes old means no sign of life; no signal at all means unknown, never dead, because
// some jobs run without the runner; and when the rig itself has stopped sending, no job is
// called dead for it. A signal shows the job is open, not that it is getting anywhere.
// Session rules (24/12/26): Claude sessions that run on the rig with no window share the jobs'
// table (25/12/26, see rigRows) but are never bookings, so they change neither Rig now, Free from
// nor the overlap check. The 12 minute rule holds for the states with a process behind them
// (queued, running, waiting for a job). One that waits on Gary or a chat may have none, so it is
// never called dead. A finished session stays under Finished until the rig drops its file. A
// failed attempt stays 8 days, also when the session starts again under the same name, so one
// session can have several rows (the database keeps them, migration 0009). A failure the rig still
// sends (open, migration 0010) is not dealt with: it stays in the open table and needs Gary until
// the session runs again or the rig drops its file. Then it folds with the rest.
// Baton rules (26/12/26, one format for Local LLM and World Sim, relay 863 to 866): a session file
// may name its worker (claude-rig, claude-rig window, World Sim rig). Its row then reads the worker
// first, then the piece of work, then who has the baton, which is the state plus waits_for, and
// since when. signs false means nothing rewrites its time, so it is never called dead. A file with
// no worker shows as before. A worker that looks for work by itself also has a line for when it has
// nothing to do (workersView): idle, or that its looks have stopped, never idle without a fresh look.
// Holds (same day): heavy is a job that needs the processor or memory, heavy-ok on a gpu booking
// lets heavy work run beside it. See clash. So two jobs can rightly run at once.
// Bar rules (30/12/26): each job in the baton has a bar. One that reports a count, such as "3 of 9 checks",
// shows its steps, and the step it names counts as in work, never as done, since jobs write "4 of 4"
// while the fourth still runs. One with no count shows the booked time it has used, which says nothing
// of the work. Neither is ever full while the job is open. With no fresh sign the bar stops. See barOf.
// Model rules (01/01/27, format settled with Local LLM 25/12/26 and 01/01/27): the local model's own
// sessions. Each books the rig like any other job and names that booking, so a chat or a task is one row
// of the Rig tab (Gary: "U can combine them"), and its place there goes by the booking alone: a session
// never gets into Baton by its own word. See joinModels and modelSays. Every open one signs, idle ones
// too, so the 12 minute rule holds for all of them. A chat has no fixed end: it keeps the rig until some
// minutes after the last message, which only Local LLM's page sets and sees to. An ended one says how in its own
// word, and an error is a failure like a job's exit code. With no list, an old one or a failed read the
// bookings stand as they are. See llmView.
// Its rails (same day) are on or off, and only a browser marked as the rig's own shows them. On and off
// are said only while Local LLM's page keeps writing them; after 12 minutes without, each reads "Not
// known", never on. See llmRails.
// News rules (19/12/26): the rig news feeder's news.json, newest run_date only; stale when that
// date is before today in Singapore; every string is cut to length and drawn as text; a
// headline links only to an https address with no user name or password in it. Headlines are
// grouped by Gary's news topics (20/12/26), see newsTopics.
// Relay rules (24/12/26): the relay's own tables say who may message whom, each connection both
// ways. Unread belongs to the receiver, since that is the chat Gary tells to "check relay". The
// relay clears old messages, so no message found means none kept, never "not used". A message
// that waits between two names with no connection any more still shows.
// Apps rules (29/12/26): one tile for each app, list and page of Gary's, from board.apps. Its words
// are the line its own project wrote, then a sentence made here from the app's own figures, the
// morning's news or its Progress card. Each line says when it is from. A line is dark, never calm,
// when its read failed or it is old: a written one after 30 days, a card by the Progress rule, news
// from before today. So is a card whose notice he dropped or marked done, though that is no missing
// reading.
// A written line with no version and no waiting test only says what the tile opens:
// it does not age and shows no writer or date. The word Tested is never used, since nobody told us of
// a test. The tile's lamp is the most pressing of its lit lines; with none lit it is out.
// A tile may have a second address, for the rig itself: a Windows computer opens that one, all else
// the first. A line can also say who has the rig's card, by the Rig tab's own rules.
(function (root) {
  'use strict';
  const HOUR = 3600e3, MIN = 60e3, DAY = 24 * HOUR;
  const PROGRESS_STALE = 2 * DAY;
  const AWAY_OVER = 7 * DAY;
  const RIG_STALE_AFTER = HOUR;
  const WRITER_QUIET = 2 * HOUR;
  const ALIVE_LOST = 12 * MIN;
  const LOOK_EVERY = 5 * MIN; // how often a worker looks for work when its file does not say
  const START_GRACE = 3 * MIN; // a start takes this long to reach the page

  const STATE = { needs_you: ['Needs you', 0], blocked: ['Blocked', 1], on_track: ['On track', 2], idle: ['Idle', 3] };
  // Projects that book the rig: name, then the ways their key may be spelt, written without
  // spaces, hyphens or capitals. The place in this list picks the plate, .ptag.k0 and up in
  // css/app.css. A project that is not here gets a plate by itself (plateOf), so a new one
  // needs no release; add it only when it should have a name or colour of its own.
  const PROJECTS = [
    ['Local LLM', 'localllm', 'llm'],
    ['World Sim', 'worldsim', 'worldsimulator', 'ws'],
    ['Nursery', 'nursery'],
    ['AI Chat', 'aichat', 'aichatinterface', 'apichat', 'apichatinterface', 'aigroupchat'],
    ['Weather', 'weather', 'weatherprediction', 'weatherboard', 'weatherfleet'],
    ['Retouch', 'retouch'],
    ['Filter', 'filter'],
    ['Travelboard', 'travelboard', 'travel'],
    ['I Can Tell', 'icantell', 'cantell'],
    ['Reflux', 'reflux'],
    ['Chemistry Notes', 'chemistrynotes', 'chemistry', 'chemnotes', 'chemlab', 'chem'],
    ['Home Cooking', 'homecooking', 'cooking', 'recipes', 'recipedb'],
    ['Gadgets and IT', 'gadgetsandit', 'gadgetsit', 'gadgetsgamesandit', 'gadgetsgamesit', 'gadgets', 'it'],
  ];
  const OWN_PLATES = 4; // the first four book the rig most; no unlisted project shares their plates
  const STATUS_WORD = { booked: 'Booked', running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled', stale: 'Stale' };

  // Claude sessions on the rig: words, whether a process should be signing, place in the list.
  const SESSION = {
    needs_gary: ['Waiting for you', false, 0], running: ['Running', true, 2], waiting_job: ['Waiting for a job', true, 3],
    waiting_chat: ['Waiting for a chat', false, 4], queued: ['Queued', true, 5], failed: ['Failed', false, 6], finished: ['Finished', false, 6],
  };

  // The same states on a line that names its worker, where they say who has the baton.
  const BATON = { running: 'Working', waiting_chat: 'With a chat' };

  // ---------- time, always Singapore ----------
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function parts(ms) { const o = {}; for (const p of fmt.formatToParts(new Date(ms))) o[p.type] = p.value; return o; }
  const dstr = (ms) => { const p = parts(ms); return `${p.day}/${p.month}/${p.year}`; };
  const hstr = (ms) => { const p = parts(ms); return `${p.hour}${p.minute}`; };
  const dt = (ms) => `${dstr(ms)} ${hstr(ms)} hrs`;
  // The hour alone when it is the same day in Singapore as now, else with the date.
  const hrs = (ms, now) => (dstr(ms) === dstr(now) ? `${hstr(ms)} hrs` : dt(ms));
  const sgtHour = (ms) => Number(parts(ms).hour);
  // A bare date (2026-12-27) means the end of that day in Singapore.
  const t = (s) => {
    if (typeof s !== 'string' || !s) return NaN;
    const v = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T23:59:00+08:00' : s);
    return Number.isFinite(v) ? v : NaN;
  };
  function dur(ms) {
    const m = Math.round(Math.abs(ms) / MIN);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60), r = m % 60;
    if (h < 48) return r ? `${h} h ${r} min` : `${h} h`;
    return `${Math.floor(h / 24)} d ${h % 24} h`;
  }
  function ago(ms) {
    const m = Math.round(Math.max(0, ms) / MIN);
    if (m < 60) return `${m} min`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} h`;
    return `${Math.round(h / 24)} d`;
  }

  // ---------- Progress ----------
  const LINK_OK = /^https:\/\/claude\.ai\/[A-Za-z0-9_\-\/]*$/;
  // One thing on a card. A card's old line (next) is one too, signed with its source, and has the card's own
  // key; the others are known by their number on the board.
  function cleanMatter(m, card) {
    const due = typeof m.due === 'string' ? m.due : '', str240 = (v) => (v ? String(v).slice(0, 240) : '');
    return {
      key: m.old ? card : `${card}-${m.id}`,
      state: STATE[m.state] ? m.state : 'idle',
      text: str240(m.text),
      raw: typeof m.text === 'string' ? m.text : '', // uncut: what the board compares a press with
      detail: str240(m.detail),
      project: m.project ? String(m.project).slice(0, 40) : '',
      whose: m.whose === 'gary' || m.whose === 'claude' ? m.whose : '',
      chat: m.chat ? String(m.chat).slice(0, 60) : '',
      updated: t(m.updated_at),
      due: t(due),
      dueTime: due.length > 10,
      press: Number.isInteger(m.press) ? m.press : 0,
    };
  }
  function cleanArea(d) {
    d = d || {};
    const id = String(d.id || ''), name = String(d.name || d.id || '').slice(0, 60);
    const drops = (Array.isArray(d.drops) ? d.drops : []).filter((x) => x && Number.isInteger(x.id)).map((x) => ({
      id: x.id, words: String(x.words || '').slice(0, 240), project: String(x.project || '').slice(0, 40), source: String(x.source || '').slice(0, 60), at: t(x.at),
      done: x.done === true, back: x.put_back === true, here: x.on_card === true, seenBy: String(x.seen_by || '').slice(0, 60), seenAt: t(x.seen_at),
    }));
    // A board from before the matters gives the one line only.
    const given = Array.isArray(d.matters) ? d.matters
      : [{ old: true, text: d.next, detail: d.detail, whose: d.whose, state: d.state, due: d.due, chat: d.source, updated_at: d.updated_at, press: (drops.find((x) => x.here && !x.back) || {}).id }];
    const all = given.filter((m) => m && typeof m === 'object').map((m) => cleanMatter(m, id)).filter((m) => m.state !== 'idle');
    const matters = all.filter((m) => !m.press).sort(matterSort);
    // The matters that a press took off: which they are, and their small text, which the press did not cover.
    drops.forEach((x) => { const off = all.filter((m) => m.press === x.id); x.keys = off.map((m) => m.key); x.detail = off.length ? off[0].detail : ''; });
    const updated = [t(d.updated_at), ...all.map((m) => m.updated)].filter(Number.isFinite);
    return {
      id, name, drops, matters,
      // The card stands where its most pressing matter stands. With none left it is idle, or pressed when he took all of them off.
      state: matters.length ? matters[0].state : 'idle',
      pressed: (!matters.length && drops.find((x) => x.here && !x.back)) || null,
      next: d.next ? String(d.next).slice(0, 240) : '',
      detail: d.detail ? String(d.detail).slice(0, 240) : '',
      updated: updated.length ? Math.max(...updated) : NaN,
      source: d.source ? String(d.source).slice(0, 60) : '',
      order: Number.isFinite(d.order) ? d.order : 99,
      link: typeof d.link === 'string' && d.link.length <= 200 && LINK_OK.test(d.link) ? d.link : '',
    };
  }
  // What calls for Gary comes first, then what is stuck, then the rest. Within each his own moves come first, then the nearest date.
  function matterSort(a, b) {
    const mine = (m) => (m.whose === 'gary' ? 0 : 1), by = (m) => (Number.isFinite(m.due) ? m.due : Infinity);
    return STATE[a.state][1] - STATE[b.state][1] || mine(a) - mine(b) || (by(a) === by(b) ? 0 : by(a) - by(b));
  }
  function areaSort(a, b) {
    return (a.matters.length && b.matters.length ? matterSort(a.matters[0], b.matters[0]) : b.matters.length - a.matters.length) || a.order - b.order || a.name.localeCompare(b.name);
  }
  // A matter that its chat has not sent again for 2 days.
  const isStale = (m, now) => Number.isFinite(m.updated) && now - m.updated > PROGRESS_STALE;
  function progressView(rows, now) {
    const all = rows.map(cleanArea).sort(areaSort);
    // One he put back is listed only while the card lacks its words. Once it has them, the card says it.
    const newest = (x) => (Number.isFinite(x.at) ? x.at : 0);
    const away = all.flatMap((r) => r.drops.filter((x) => !(x.back && x.here)).map((x) => ({ ...x, area: r }))).sort((a, b) => newest(b) - newest(a) || b.id - a.id);
    // Over: its chat knows and has other words. So is one a week old: a closed chat never reads it.
    const done = away.filter((x) => x.done), over = (x) => (!x.back && !x.here && Number.isFinite(x.seenAt)) || now - x.at > AWAY_OVER;
    const live = all.filter((r) => r.matters.length);
    const idle = all.filter((r) => !r.matters.length && !r.pressed);
    const each = live.flatMap((r) => r.matters.map((m) => ({ ...m, area: r })));
    const needs = each.filter((m) => m.state === 'needs_you');
    const blocked = each.filter((m) => m.state === 'blocked');
    const dated = each.filter((m) => Number.isFinite(m.due) && m.due >= now - DAY).sort((a, b) => a.due - b.due);
    const latest = all.map((r) => r.updated).filter(Number.isFinite);
    return { live, idle, needs, blocked, next: dated[0] || null, latest: latest.length ? Math.max(...latest) : NaN, count: all.length,
      dropped: away.filter((x) => !x.done), done, doneNow: done.filter((x) => !over(x)), doneOver: done.filter(over) };
  }
  // "RP course", or "RP course and 2 other projects": where the matters of a list are.
  function whereText(list) {
    const names = [...new Set(list.map((m) => m.area.name))], more = names.length - 1;
    return names[0] + (more > 0 ? ` and ${more} other project${more === 1 ? '' : 's'}` : '');
  }
  const dueText = (r) => (r.dueTime ? dt(r.due) : dstr(r.due));

  // ---------- Rig ----------
  function bookings(lines) {
    const open = new Map(), all = [];
    (Array.isArray(lines) ? lines : []).forEach((ln, i) => {
      if (!ln || typeof ln !== 'object') return;
      const key = `${ln.project}|${ln.job}`;
      const ev = ln.event;
      let b = open.get(key);
      if (!b && (ev === 'claim' || ev === 'start' || ev === 'end' || ev === 'cancel')) {
        b = { project: String(ln.project || '?'), job: String(ln.job || '?'), claimTs: t(ln.ts), order: i, holds: [] };
        all.push(b); open.set(key, b);
      }
      if (!b) return;
      if (Array.isArray(ln.holds) && ln.holds.length) b.holds = ln.holds.map(String);
      const closing = ev === 'end' || ev === 'cancel';
      if (ln.planned_start && !closing) b.planned = t(ln.planned_start);
      if (ln.eta_end && !closing) b.eta = t(ln.eta_end);
      if (ln.needs_gary) b.needs = String(ln.needs_gary);
      if (ln.approved_ts) b.approved = t(ln.approved_ts);
      if (ev === 'claim' && !Number.isFinite(b.claimed)) b.claimed = t(ln.ts);
      // One booking can have more than one start line: while a chat keeps the rig, Local LLM's page pushes its
      // booked end back with another, and there ts is the push and planned_start the true start (relay 1118).
      // Not simply the first line, since a job that never ended and is started again has a new planned_start.
      if (ev === 'start') { const at = t(ln.ts), from = t(ln.planned_start); b.started = from < at ? from : at; }
      if (ev === 'end') { b.ended = t(ln.ts); if (Number.isInteger(ln.rc)) b.rc = ln.rc; open.delete(key); }
      if (ev === 'cancel') { b.cancelled = t(ln.ts); open.delete(key); }
    });
    return all;
  }
  function status(b, now) {
    if (b.cancelled) return 'cancelled';
    if (b.ended) return b.rc ? 'failed' : 'done';
    if (Number.isFinite(b.eta) && now > b.eta + RIG_STALE_AFTER) return 'stale';
    return b.started ? 'running' : 'booked';
  }
  const live = (s) => s === 'booked' || s === 'running' || s === 'stale';
  // When a job really finished: its end, or the moment it was cancelled. NaN while it is live.
  const actualEnd = (b) => (Number.isFinite(b.ended) ? b.ended : Number.isFinite(b.cancelled) ? b.cancelled : NaN);
  function span(b) {
    const s = Number.isFinite(b.started) ? b.started : Number.isFinite(b.planned) ? b.planned : b.claimTs;
    const done = actualEnd(b);
    return [s, Number.isFinite(done) ? done : b.eta];
  }
  // What two bookings can clash on. A booking that lists nothing is read as holding the whole rig,
  // since old lines came without a list. heavy-ok is a permission, not a thing held.
  const ALL_HOLDS = ['gpu', 'fence', '8080', 'heavy'];
  const holdsOf = (b) => (b.holds.length ? b.holds : ALL_HOLDS);
  function clash(a, b) {
    const x = holdsOf(a), y = holdsOf(b);
    const crowds = (p, q) => p.includes('heavy') && q.includes('gpu') && !q.includes('heavy-ok');
    return ALL_HOLDS.some((h) => x.includes(h) && y.includes(h)) || crowds(x, y) || crowds(y, x);
  }
  function overlaps(list) {
    const L = list.filter((b) => live(b.status));
    const out = [];
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const [a1, a2] = span(L[i]), [b1, b2] = span(L[j]);
      if (![a1, a2, b1, b2].every(Number.isFinite)) continue;
      const s = Math.max(a1, b1), e = Math.min(a2, b2);
      if (e <= s) continue;
      if (!clash(L[i], L[j])) continue;
      out.push({ s, e, a: L[i], b: L[j] });
    }
    return out;
  }
  const waitsOnGary = (b) => live(b.status) && ((b.needs === 'approve' && !Number.isFinite(b.approved)) || (b.needs === 'start' && !b.started));
  // "23 min late", in whole minutes that have passed, or '' in the first one. The one word for what runs past
  // its expected end, never "over": Gary read "23 min over the 1 h booked" as 23 minutes used, and "Free in
  // 23 min over" as free in 23 minutes (01/01/27).
  const lateBy = (ms) => (ms >= MIN ? `${dur(Math.floor(ms / MIN) * MIN)} late` : '');
  // When a job on the rig lets it go, as [word, small text]. Past its expected end there is no figure to give.
  function freeIn(b, now) {
    if (!(b.status === 'running' || b.status === 'stale') || !Number.isFinite(b.eta)) return ['', ''];
    return b.eta >= now ? [dur(b.eta - now), ''] : ['Not known', lateBy(now - b.eta)];
  }
  function rigView(lines, now) {
    const list = bookings(lines);
    list.forEach((b) => (b.status = status(b, now)));
    const clashes = overlaps(list);
    const startOf = (b) => { const v = span(b)[0]; return Number.isFinite(v) ? v : Infinity; };
    const sorted = [...list].sort((a, b) => startOf(a) - startOf(b) || a.order - b.order);
    const shown = sorted.filter((b) => live(b.status));
    const finished = sorted.filter((b) => !live(b.status)).reverse();
    // Everything on the rig now, jobs that keep to their time first. More than one is right when
    // their holds don't clash.
    const holders = [...shown.filter((b) => b.status === 'running'), ...shown.filter((b) => b.status === 'stale' && b.started)];
    const ends = shown.map((b) => span(b)[1]).filter(Number.isFinite);
    const freeAt = ends.length ? Math.max(now, ...ends) : now;
    const needs = shown.filter(waitsOnGary);
    return { list, shown, finished, clashes, holders, freeAt, needs };
  }
  // Alive signals as board_rig returns them: one per job, plus when the rig last sent the set
  // (alive_at, null until its first send). at is the moment they were read, by the server's clock.
  const isQuiet = (sent, at) => Number.isFinite(sent) && at - sent > ALIVE_LOST;
  // A signal's kind: old by the time of the last send means lost, else the rig stopped or it is fresh.
  const signKind = (ts, set) => ((set.quiet ? set.sent : set.at) - ts > ALIVE_LOST ? 'lost' : set.quiet ? 'quiet' : 'fresh');
  function aliveSet(data, at) {
    const sent = t(data && data.writer && data.writer.alive_at);
    const jobs = new Map();
    (data && Array.isArray(data.alive) ? data.alive : []).forEach((s) => {
      const ts = s && typeof s === 'object' ? t(s.ts) : NaN;
      if (!Number.isFinite(ts)) return;
      jobs.set(`${s.project}|${s.job}`, { ts, waiting: s.state === 'waiting', progress: typeof s.progress === 'string' ? s.progress.trim().slice(0, 60) : '' });
    });
    return { jobs, sent, at, quiet: isQuiet(sent, at) };
  }
  // What to say about one live booking:
  //   fresh    seen within 12 minutes
  //   lost     no sign of life: the rig was still sending, but this job's signal had gone old
  //   quiet    the rig stopped sending while this job still looked alive, so nobody can tell
  //   unknown  no signal, or one left behind by an earlier job of the same name
  function aliveOf(b, set) {
    const s = set.jobs.get(`${b.project}|${b.job}`);
    if (!s || !Number.isFinite(set.sent) || s.ts < b.claimTs - MIN) return { kind: 'unknown' };
    return { kind: signKind(s.ts, set), ts: s.ts, progress: s.progress, queued: s.waiting && b.status === 'booked' };
  }
  // A booking and the model's session in it each give a sign, and one fresh sign is enough: the better one
  // counts, or the later of two alike.
  const SIGN = ['unknown', 'lost', 'quiet', 'fresh'];
  function aliveWith(a, s) {
    if (!s || !s.sign) return a;
    const d = SIGN.indexOf(s.sign) - SIGN.indexOf(a.kind), mine = d > 0 || (!d && s.ts > a.ts);
    return { ...(mine ? { kind: s.sign, ts: s.ts } : a), queued: a.queued, progress: a.progress || s.progress };
  }
  // Claude sessions as board_rig returns them, at the moment they were read by the server's clock.
  // open: still going or waiting, those that need Gary first, then those with no sign of life.
  // A failure not dealt with is open and needs Gary too.
  // ended: finished and failed, newest end first. kind is fresh, lost or quiet as in aliveOf, or
  // '' for a state that has no process to sign for it.
  function sessionsView(data, at) {
    const sent = t(data && data.writer && data.writer.sessions_at);
    const set = { sent, at, quiet: isQuiet(sent, at) };
    const all = [];
    (data && Array.isArray(data.sessions) ? data.sessions : []).forEach((s) => {
      if (!s || typeof s !== 'object' || !Object.hasOwn(SESSION, s.state)) return;
      const ts = t(s.ts);
      const [word, signs, rank] = SESSION[s.state];
      const kind = signs && s.signs !== false && Number.isFinite(ts) ? signKind(ts, set) : '';
      const worker = str(s.worker, 40);
      const startBy = s.state === 'queued' ? t(s.start_by) : NaN;
      const stuck = s.state === 'failed' && s.open === true;
      all.push({
        project: str(s.project, 40) || '?', session: str(s.session, 60) || '?', step: str(s.step, 60), state: s.state, word: (worker && BATON[s.state]) || word, kind, ts,
        worker, since: t(s.since), startBy, late: !set.quiet && at - startBy > START_GRACE,
        started: t(s.started), ended: t(s.ended), over: s.state === 'finished' || s.state === 'failed', needs: s.state === 'needs_gary' || stuck,
        progress: str(s.progress, 60), waitsFor: str(s.waits_for, 120), next: str(s.next, 120), rank: stuck ? 0 : kind === 'lost' ? 1 : rank,
      });
    });
    const when = (s) => { const v = s.over && Number.isFinite(s.ended) ? s.ended : s.ts; return Number.isFinite(v) ? v : 0; };
    all.sort((a, b) => a.rank - b.rank || when(b) - when(a) || a.session.localeCompare(b.session));
    const open = all.filter((s) => !s.over || s.needs);
    return { open, ended: all.filter((s) => s.over && !s.needs), needs: open.filter((s) => s.needs), sent, quiet: set.quiet };
  }
  // How far a read of the rig can be trusted: at is when the page read it, readAt the same moment by
  // the server's clock, last when the rig last sent its bookings. dead: what is on the rig now can't
  // be told, because the rig went quiet or the page's last read failed.
  function rigState(data, at, now, cut) {
    const said = t(data && data.now);
    const readAt = Number.isFinite(said) ? said : Number.isFinite(at) ? at : now;
    const signals = aliveSet(data, readAt), ses = sessionsView(data, readAt);
    const last = t(data && data.writer && data.writer.pushed_at);
    const quiet = signals.quiet || ses.quiet;
    const mute = !Number.isFinite(last) || now - last > WRITER_QUIET, silent = quiet || mute;
    // The last moment the rig was known to be sending, for what may not run on by itself (barOf).
    const known = Math.min(readAt, ...[signals.quiet && signals.sent, ses.quiet && ses.sent, mute && last].filter(Number.isFinite));
    return { readAt, signals, ses, last, quiet, silent, dead: silent || !!cut, known };
  }
  // The workers that look for work by themselves and have none in hand, one small line each:
  //   idle     looked when it should have
  //   stopped  the next look is well overdue. Said for one with work queued too, which can't start.
  //   quiet    the rig stopped sending while it still looked, so nobody can tell
  // A session with no worker named may be this one's, so it is not called idle beside it.
  function workersView(data, at, ses) {
    const sent = t(data && data.writer && data.writer.workers_at);
    const quiet = isQuiet(sent, at);
    const out = [];
    (data && Array.isArray(data.workers) ? data.workers : []).forEach((w) => {
      const ts = w && typeof w === 'object' ? t(w.ts) : NaN;
      const worker = str(w && w.worker, 40);
      if (!worker || !Number.isFinite(ts)) return;
      const next = t(w.next_look);
      const due = next > ts ? next : ts + LOOK_EVERY;
      const kind = (quiet ? sent : at) - due > ALIVE_LOST - LOOK_EVERY ? 'stopped' : quiet ? 'quiet' : 'idle';
      const mine = ses.open.filter((s) => s.project === str(w.project, 40) && (s.worker === worker || !s.worker));
      const queued = mine.some((s) => s.state === 'queued');
      if (mine.some((s) => s.state === 'running') || (queued && kind !== 'stopped')) return;
      out.push({ worker, ts, kind, queued });
    });
    return out.sort((a, b) => a.worker.localeCompare(b.worker));
  }
  // The Rig tab's one table in three sections (Gary, 26/12/26), as rows of { b: booking } or
  // { s: session }.
  // baton: only what is running now ("the baton is a sacred place"). A job past its end or a line
  //   with no sign of life stays, since it may still be running.
  // queued: everything open that is not running: lines that wait for Gary, then what will start,
  //   in that order, then lines that wait for a chat or a job.
  // done: everything that has ended, bookings and sessions, failed or not: failures that need
  //   Gary on top, then the newest end first.
  // A job in the baton and the session that names it are one piece of work, so one row: the
  // session is in the job's row as with (Gary, 26/12/26: "if it is not running why is it in
  // baton", of a line that read "Waits for" the job above it). A session that names a booked job
  // sits right under that job in queued, whatever its state: held marks one that calls itself
  // running. waits_for is the only thing that ties the two, so any other stands on its own, and
  // was is the job it still names when that job is over.
  // running counts the rows of the baton section. isLost says whether a booking has gone without a
  // sign of life.
  const waitsForJob = (s, b) => s.waitsFor === `${b.project}/${b.job}` || (s.waitsFor === b.job && s.project === b.project);
  // models is joinModels' answer: its rows are { m: session of the model }.
  function rigRows(v, ses, now, isLost, models) {
    const own = models || { waiting: [], ended: [] };
    const rest = new Set(ses.open);
    const baton = [], queued = [];
    const was = (s) => ['queued', 'running', 'waiting_job'].includes(s.state) && s.waitsFor
      && v.finished.filter((b) => waitsForJob(s, b)).sort((a, b) => (actualEnd(b) || 0) - (actualEnd(a) || 0))[0];
    const take = (to, list) => list.forEach((s) => { if (rest.delete(s)) { const o = was(s); to.push(o ? { s, was: o } : { s }); } });
    const naming = (b, states) => [...rest].filter((s) => states.includes(s.state) && s.waitsFor && waitsForJob(s, b));
    const jobRow = (b) => { const list = naming(b, ['running', 'waiting_job', 'needs_gary']); list.forEach((s) => rest.delete(s)); return { b, with: list }; };
    const jobs = v.shown.filter((b) => b.status === 'running');
    const stale = v.shown.filter((b) => b.status === 'stale' && b.started);
    const booked = v.shown.filter((b) => !jobs.includes(b) && !stale.includes(b));
    baton.push(...jobs.map(jobRow));
    const late = stale.map(jobRow);
    const alone = [...rest].filter((s) => s.state === 'running' && !(s.waitsFor && booked.some((b) => waitsForJob(s, b))));
    take(baton, alone.filter((s) => s.kind !== 'lost'));
    take(baton, alone);
    baton.push(...late);

    const needFailed = ses.needs.filter((s) => s.state === 'failed');
    needFailed.forEach((s) => rest.delete(s));
    const asks = ses.needs.filter((s) => rest.has(s)).length;
    take(queued, ses.needs);

    // A queued session has nothing but its worker to wait for, so with no time of its own it
    // counts as next. A booking goes by its planned start.
    const next = [];
    const num = (x, other) => (Number.isFinite(x) ? x : other);
    booked.forEach((b) => {
      const rows = [{ b }];
      naming(b, ['queued', 'waiting_job', 'running']).forEach((s) => { rest.delete(s); rows.push(s.state === 'running' ? { s, held: true } : { s }); });
      next.push({ at: num(span(b)[0], Infinity), rows });
    });
    [...rest].filter((s) => s.state === 'queued').forEach((s) => { const rows = []; take(rows, [s]); next.push({ at: num(s.startBy, now), since: num(s.since, s.ts), rows }); });
    next.sort((x, y) => (x.at === y.at ? (x.since || 0) - (y.since || 0) : x.at < y.at ? -1 : 1)).forEach((n) => queued.push(...n.rows));
    const waiting = asks + next.length + rest.size + own.waiting.length;
    take(queued, [...rest]);
    queued.push(...own.waiting);

    const lostJobs = isLost ? jobs.filter(isLost).length : 0;
    const lostAlone = alone.filter((s) => s.kind === 'lost').length;
    const endOf = (r) => { const x = r.m || r.s, e = r.b ? actualEnd(r.b) : [x.end, x.ended, x.ts].find(Number.isFinite); return Number.isFinite(e) ? e : 0; };
    const byEnd = (list) => list.sort((a, b) => endOf(b) - endOf(a));
    const done = [...byEnd(needFailed.map((s) => ({ s }))), ...byEnd([...v.finished.map((b) => ({ b })), ...ses.ended.map((s) => ({ s })), ...own.ended])];
    return {
      baton, queued, waiting, done, needs: needFailed.length,
      failed: done.filter((r) => (r.b ? r.b.status === 'failed' : r.m ? r.m.how === 'error' : r.s.state === 'failed')).length,
      running: { jobs: jobs.length - lostJobs, sessions: alone.length - lostAlone, lost: lostJobs + lostAlone, stale: stale.length },
      alone: alone.filter((s) => s.kind !== 'lost'),
    };
  }
  // The one count in a progress text: "14 of 52 weeks" gives 14 and 52. With none, with two, or with one
  // that can't be steps (5 of 3, 1.5 of 4) it is null, so that nobody guesses which one is the job's.
  const COUNT = /(^|[^\w.,/-])(\d{1,3}(?:,\d{3})+|\d{1,7}) (?:out )?of (\d{1,3}(?:,\d{3})+|\d{1,7})(?!\w|[.,/-]\d| ?%)/g;
  function stepsIn(v) {
    const all = [...String(v || '').replace(/\s+/g, ' ').matchAll(COUNT)];
    if (all.length !== 1) return null;
    const [n, of] = all[0].slice(2).map((x) => Number(x.replace(/,/g, '')));
    return of > 0 && n <= of ? { n, of } : null;
  }
  // The bar of one row in the baton, or null when there is nothing to draw one from. x has the progress
  // text, start and end (a job's start and its booked end), kind and ts (the row's own signal), clock (now by the
  // server's clock), and dead and known from rigState.
  //   steps  done, doing (the step it names, 0 or 1) and left
  //   time   used and left of the booked slot, or, past the slot, booked and over
  // at is NaN while the bar is live. Else it is the moment the bar stopped at: the row's last sign, or
  // when the rig was last known to send. wrote is when a count was written that nothing signs (a session
  // with signs false), since it may be hours old while its bar is live.
  function barOf({ progress, start, end, kind, ts, clock, dead, known }) {
    const gone = kind === 'lost' || kind === 'quiet';
    const signed = Number.isFinite(ts);
    const c = stepsIn(progress);
    if (c) return { kind: 'steps', ...c, done: Math.max(0, c.n - 1), doing: c.n ? 1 : 0, left: c.n ? c.of - c.n : c.of, at: gone || dead ? (signed ? ts : known) : NaN, wrote: kind === '' && signed ? ts : NaN };
    if (!(end > start)) return null;
    const at = gone && signed ? ts : dead ? known : NaN;
    const spent = Math.max(0, (Number.isFinite(at) ? at : clock) - start), slot = end - start;
    if (!Number.isFinite(spent)) return null;
    return { kind: 'time', slot, used: Math.min(spent, slot), left: Math.max(0, slot - spent), over: Math.max(0, spent - slot), past: spent >= slot, at };
  }
  // A bar in words: what it shows, and what that is worth. Minutes are whole ones that have passed, so
  // the words never run ahead of the time.
  function barWords(bar, progress, who, now) {
    const min = (ms) => dur(Math.floor(ms / MIN) * MIN), off = Number.isFinite(bar.at);
    if (bar.kind === 'steps') return [progress, `The ${who}'s own count${off ? `, last known ${hrs(bar.at, now)}` : Number.isFinite(bar.wrote) ? `, written ${hrs(bar.wrote, now)}` : bar.left ? '' : ', and it has not ended'}`];
    const note = off ? `Time up to ${hrs(bar.at, now)}, not work done` : 'Time, not work done';
    if (!bar.past) return [`${min(bar.used)} of the ${dur(bar.slot)} booked`, note];
    return [[`${off ? 'Ran' : 'Running'} ${min(bar.used + bar.over)}`, lateBy(bar.over)].filter(Boolean).join(', '), `${dur(bar.slot)} was booked. ${note}`];
  }
  // The baton section's count in words, such as "1 job and 1 session running". When the rig has
  // stopped sending nobody can tell, so it says what was open at the last send instead.
  function runningText(n, quiet) {
    const many = (k, word) => (k ? `${k} ${word}${k === 1 ? '' : 's'}` : '');
    const on = [many(n.jobs, 'job'), many(n.sessions, 'session')].filter(Boolean).join(' and ');
    const now = !quiet ? `${on || '0'} running` : on ? `not known, ${on} open when the rig last sent` : 'not known, the rig has stopped sending';
    return [now, n.lost ? `${n.lost} with no sign of life` : '', n.stale ? `${n.stale} more than 1 h late` : ''].filter(Boolean).join(', ');
  }
  // What a booked job waits for, by the rule the rig's booking script follows (relay 863, 867):
  // the live bookings it clashes with that already run, or were claimed before it.
  function jobWaits(b, shown, name = (o) => o.job) {
    if (b.status !== 'booked') return [];
    const before = (o) => o.claimTs < b.claimTs || (o.claimTs === b.claimTs && o.order < b.order);
    return shown.filter((o) => o !== b && (o.status === 'running' || (o.status === 'booked' && before(o))) && clash(o, b)).map(name);
  }
  const agoText = (ms) => (ms < MIN ? 'just now' : `${ago(ms)} ago`);
  // Free space on the rig's D: and E: drives (note B, agreed 16/12/26): the rig sends GB with one
  // decimal; 100 GB or less is the warn mark, 40 GB or less the stop mark. Null means the rig
  // could not read that drive, or has not sent figures yet: shown as "not read".
  const DISK_WARN_GB = 100, DISK_STOP_GB = 40;
  function diskMark(gb) {
    if (gb === null || gb === undefined || gb === '') return 'none';
    const v = Number(gb);
    if (!Number.isFinite(v)) return 'none';
    if (v <= DISK_STOP_GB) return 'stop';
    if (v <= DISK_WARN_GB) return 'warn';
    return 'ok';
  }
  const diskText = (gb) => (diskMark(gb) === 'none' ? 'not read' : `${Number(gb).toFixed(1)} GB`);
  const DISK_WORD = { ok: '', warn: 'Low, 100 GB mark', stop: 'Very low, 40 GB mark', none: '' };

  // ---------- The local model's sessions ----------
  const MODEL_KIND = { chat: 'Chat', task: 'Task', order: 'Work order', image: 'Image' };
  const MODEL_STATUS = { running: 'Running', idle: 'Idle', waiting: 'Waiting', queued: 'Queued' }; // who gets a booking first, if two name it
  const MODEL_HOW = { done: 'Done', loop: 'Stuck in a loop', time: 'Time was up', stopped: 'Stopped', 'context full': 'Context full', error: 'Error' };
  // data is board_llm's answer, at when the page read it, cut whether the last read failed.
  //   has      the rig has sent the list at least once. Without it nothing can be said of any session.
  //   quiet    the list has not come for over 12 minutes, though it should every 5. Why is not known:
  //            the rig may be off, or only this list stuck.
  //   dead     what the model does now can't be told: never sent, quiet, or the read failed
  //   list     every session, those with a sign of life first. A session's sign is a kind as in aliveOf,
  //            '' once it has ended. job is the name it booked the rig under.
  function llmView(data, at, now, cut) {
    const said = t(data && data.now), w = (data && data.writer) || {};
    const readAt = Number.isFinite(said) ? said : Number.isFinite(at) ? at : now;
    const sent = t(w.sent_at), has = Number.isFinite(sent), dead = !has || isQuiet(sent, readAt) || !!cut;
    const set = { sent, at: readAt, quiet: isQuiet(sent, readAt) };
    const list = (data && Array.isArray(data.sessions) ? data.sessions : []).filter((s) => s && typeof s === 'object' && (s.status === 'ended' || Object.hasOwn(MODEL_STATUS, s.status))).map((s) => {
      const over = s.status === 'ended', ts = t(s.last_seen), how = over && Object.hasOwn(MODEL_HOW, s.how) ? s.how : '';
      const sign = over || !Number.isFinite(ts) ? '' : signKind(ts, set), chat = s.kind === 'chat';
      return {
        id: str(s.id, 60) || '?', job: str(s.job, 60), chat, kind: Object.hasOwn(MODEL_KIND, s.kind) ? MODEL_KIND[s.kind] : 'Session', status: s.status, over, how,
        word: over ? MODEL_HOW[how] || 'Ended' : chat && s.status === 'running' ? 'In use' : MODEL_STATUS[s.status], sign, ts, sure: !over && !dead && sign !== 'lost',
        start: t(s.start), end: over ? t(s.end) : NaN, until: over ? NaN : t(s.until), keeps: chat && Number.isInteger(s.quiet_min) && s.quiet_min > 0 ? s.quiet_min * MIN : NaN, from: str(s.device, 40) || str(s.who, 60), progress: str(s.progress, 60),
      };
    });
    const order = [...Object.keys(MODEL_STATUS), 'ended'];
    const when = (s) => [s.end, s.ts, s.start].find(Number.isFinite) || 0;
    list.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || Number(a.sign === 'lost') - Number(b.sign === 'lost') || when(b) - when(a) || a.id.localeCompare(b.id));
    const unread = Number.isFinite(w.unread) && w.unread > 0 ? w.unread : 0;
    return { has, sent, readAt, quiet: set.quiet, dead, list, unread };
  }
  // Ties the model's sessions (m, an llmView) to the rig's bookings (v, a rigView): a session books the rig
  // like any other job and names that booking, so both are one row. The newest booking of that name gets the
  // session as b.m. Where a row stands goes by the booking alone, never by what a session says of itself:
  // the baton is only for a booking that has started. What has no open booking:
  //   waiting  waits for the rig or has not booked yet, a row of its own in queued
  //   ended    its booking is not on the board any more, a row of its own in finished
  //   open     idle without the rig, such as a chat he left: counted, no row
  //   gone     open by its file but with no sign of life: counted, no row
  //   loose    says it runs, and no booking of it has started. That should not happen, so it gets a note,
  //            but not in the first minutes after a start or an end, since the two come apart.
  // An error makes its booking a failed one, as a job's exit code does.
  const SETTLE = 5 * MIN;
  function joinModels(v, m) {
    const out = { waiting: [], ended: [], open: [], gone: [], loose: [] }, newest = new Map();
    v.list.forEach((b) => { if (bareKey(b.project) === 'localllm') newest.set(b.job, b); });
    m.list.forEach((s) => {
      const b = s.job ? newest.get(s.job) : undefined, mine = !!b && !b.m;
      if (mine) b.m = s;
      if (s.over) {
        if (!mine) out.ended.push({ m: s });
        else if (s.how === 'error' && b.status === 'done') b.status = 'failed';
        return;
      }
      if (mine && live(b.status) && (b.started || s.status !== 'running')) return;
      if (s.status === 'waiting' || s.status === 'queued') out.waiting.push({ m: s });
      else if (s.sign === 'lost') out.gone.push(s);
      else if (s.status === 'idle') out.open.push(s);
      else if (!m.dead && m.readAt - Math.max(...[s.start, b && actualEnd(b)].filter(Number.isFinite), 0) > SETTLE) out.loose.push(s);
    });
    return out;
  }
  // What a session with the rig says of itself: its status in words, how long it keeps the rig, and until
  // (NaN: not fixed). A chat keeps the rig for some minutes after the last message, keeps here. He sets how many in
  // Local LLM's page ("please put in 2 switches so I can adjust the amount of time"), so no number of its own
  // stands here, and a chat that gives none gets none. An idle one's until is that moment, so with keeps it also
  // tells since when it is quiet. A chat in use has no limit while nothing waits behind it (Gary, 01/01/27: "chatting on a timer" is "a little scary"). Once a job
  // does, a timer runs and until is when the chat hands over. How long that is, is the other time he sets there.
  // With no fresh word of it nothing here is said as if it were now.
  const afterLast = (s, words) => (s.keeps > 0 ? `${dur(s.keeps)} after ${words}` : `a while after ${words}`);
  function modelSays(s, clock) {
    const has = Number.isFinite(s.until), at = has ? hrs(s.until, clock) : '', past = has && s.until <= clock;
    if (!s.sure) return { word: '', line: `${s.word === 'Idle' ? 'Quiet' : s.word} when last seen${has ? `, expected until ${s.chat ? '' : 'about '}${at}` : ''}`, until: NaN };
    // Its booking has started and it still says it waits: the two lines come apart for a moment. What is in
    // the baton never reads as waiting, so the booking's own word stands.
    if (s.status === 'waiting' || s.status === 'queued') return { word: '', line: '', until: s.until };
    if (s.status === 'idle') {
      const quiet = has && !past ? clock - (s.until - s.keeps) : NaN;
      return { word: quiet >= MIN ? `Quiet for ${dur(Math.floor(quiet / MIN) * MIN)}` : 'Quiet', line: !has ? `Lets go of the rig ${s.chat ? afterLast(s, 'the last message') : 'by itself'}` : past ? `Was due to let go of the rig at ${at}` : `Lets go of the rig at ${at}`, until: s.until };
    }
    if (s.chat && has) return { word: s.word, line: past ? `A job is waiting, was due to hand over at ${at}` : `A job is waiting, hands over at ${at}`, until: s.until };
    if (s.chat) return { word: s.word, line: `Has the rig until ${afterLast(s, 'the last message')}`, until: NaN };
    return { word: s.word, line: !has ? '' : past ? `Was expected to end about ${at}` : `Has the rig until about ${at}`, until: s.until };
  }
  const capital = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  // "2 chats and 1 task"
  function countModels(list) {
    const n = new Map();
    list.forEach((s) => n.set(s.kind, (n.get(s.kind) || 0) + 1));
    return [...n].map(([k, c]) => `${c} ${k.toLowerCase()}${c === 1 ? '' : 's'}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
  }
  // One quiet line on the sessions that are open and have no row, or ''.
  function openText(j, dead) {
    const many = (list) => (list.length === 1 ? 'is' : 'are');
    return [
      j.open.length ? (dead ? `${countModels(j.open)} of the model ${j.open.length === 1 ? 'was' : 'were'} open without the rig when last seen.` : `${countModels(j.open)} of the model ${many(j.open)} open and ${j.open.length === 1 ? "doesn't" : "don't"} hold the rig.`) : '',
      j.gone.length ? `${countModels(j.gone)} of the model never closed and ${j.gone.length === 1 ? 'gives' : 'give'} no sign of life.` : '',
    ].filter(Boolean).join(' ');
  }
  // When the rig is free, as [word, small text]. A chat has no fixed end: in use it ends when he does, and a
  // quiet one goes on if he writes again. A job past its expected end gives no time to go by either.
  function rigFree(v, now) {
    const run = (b) => b.status === 'running' && b.m && !b.m.over, says = (b) => modelSays(b.m, now);
    // A chat nobody has fresh word of may be in use, so it counts as that.
    const quiet = (b) => b.m.sure && b.m.status === 'idle';
    const inUse = v.shown.find((b) => run(b) && b.m.chat && !quiet(b) && !Number.isFinite(says(b).until)), idle = v.shown.find((b) => run(b) && b.m.chat && quiet(b));
    const ends = v.shown.filter((b) => b !== inUse).map((b) => (run(b) && Number.isFinite(says(b).until) ? b.m.until : span(b)[1])).filter(Number.isFinite);
    const at = Math.max(now, ...ends);
    if (at > now + MIN) return [hstr(at) + ' hrs', dstr(at) + (inUse ? ', later if the chat goes on' : idle ? ', if the chat stays quiet' : '')];
    if (inUse) return ['Not known', capital(afterLast(inUse.m, "the chat's last message"))];
    const on = v.holders[0];
    if (on) return ['Not known', `${on.m ? `The ${on.m.kind.toLowerCase()}` : on.job} is ${!Number.isFinite(on.eta) ? 'running with no end given' : lateBy(now - on.eta) || 'at its expected end'}`];
    return ['Now', v.shown.length ? 'No booking with an end ahead' : 'No live bookings left'];
  }
  // The model's rails, in the order of Local LLM's own list. On means the rail is up. No numbers: those
  // are in Local LLM's page (Gary: "the rails are rither on or off").
  const RAILS = { tool_calls: 'Limit on tool calls', files_changed: 'Limit on files changed', files_trashed: 'Limit on files put in the trash', text_read: 'Limit on text read', time: 'Limit on time',
    loop_stop: 'Loop stop', same_call: 'Same call three times is refused', outside_images: 'Outside images blocked in replies', private_answers: "Private answers kept where Claude can't read them" };
  // data is board_llm's answer and v its llmView. state is never (none came), old (nobody can tell now) or
  // known. Every rail has a row, so one that the file left out shows as not given.
  function llmRails(data, v) {
    const d = data && data.rails && typeof data.rails === 'object' ? data.rails : {}, list = Array.isArray(d.limits) ? d.limits : [];
    const written = t(d.written), came = v.has && Number.isFinite(written);
    const state = !came ? 'never' : v.dead || v.readAt - written > ALIVE_LOST ? 'old' : 'known';
    const rows = Object.entries(RAILS).map(([key, name]) => {
      const e = list.find((x) => x && x.name === key && typeof x.on === 'boolean');
      return { key, name, on: e ? e.on : null, since: t(e && e.since) };
    });
    return { state, written, rows, on: rows.filter((r) => r.on).length, off: rows.filter((r) => r.on === false).length,
      missing: rows.filter((r) => r.on === null).length, always: str(d.always_on, 200), other: Number.isInteger(d.other) && d.other > 0 ? d.other : 0 };
  }

  // ---------- Project name plates ----------
  const PLATE = new Map(PROJECTS.flatMap(([, ...keys], i) => keys.map((k) => [k, i])));
  const bareKey = (p) => String(p ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  // the place in PROJECTS, or -1. "World Sim (Code)" is World Sim: a chat or code ending is dropped.
  function listedAt(p) {
    const k = bareKey(p);
    return PLATE.get(k) ?? PLATE.get(k.replace(/(chat|code)$/, '')) ?? -1;
  }
  const ALL_CAPS = ['ai', 'api', 'cv', 'db', 'gpu', 'llm', 'pc', 'pdf', 'rp', 'tv', 'ui'];
  const SMALL_WORDS = ['and', 'for', 'in', 'of', 'on', 'the', 'to'];
  // A key nobody listed, made readable: "stock-watch" and "stockWatch" read Stock Watch.
  function tidyName(p) {
    const words = String(p ?? '').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').split(/[\s_-]+/).filter(Boolean);
    return words.map((w, i) => {
      if (ALL_CAPS.includes(w.toLowerCase())) return w.toUpperCase();
      if (i && SMALL_WORDS.includes(w.toLowerCase())) return w.toLowerCase();
      return w.replace(/\p{L}/u, (c) => c.toUpperCase());
    }).join(' ').slice(0, 40).trim();
  }
  const pname = (p) => (listedAt(p) >= 0 ? PROJECTS[listedAt(p)][0] : bareKey(p) ? tidyName(p) : '?');
  // The plate's class. An unlisted project's comes from its key alone, so it is the same on every
  // load and device. Only a line that names no project has the blank, dashed plate.
  function plateOf(p) {
    const at = listedAt(p), k = bareKey(p);
    if (at >= 0) return 'k' + at;
    if (!k) return 'blank';
    let h = 2166136261;
    for (const c of k) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0;
    return 'k' + (OWN_PLATES + (h % (PROJECTS.length - OWN_PLATES)));
  }

  // ---------- News ----------
  const NEWS_STATUS = ['OK', 'PARTIAL', 'BOT CHECK', 'CONSENT WALL', 'PERMISSION PROMPT', 'TIMEOUT', 'ERROR'];
  // Chip colour: OK green, PARTIAL watch, anything else (blocked, timed out, error) fail.
  const newsTone = (st) => (st === 'OK' ? 'ok' : st === 'PARTIAL' ? 'watch' : 'fail');
  const str = (v, n) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, n) : '');
  // The rig's own address on the Apps tab, and nowhere else: a program on that very computer, so
  // plain http to localhost with a port and nothing after it. Or an address safeLink lets through.
  function rigLink(v) {
    const m = /^http:\/\/localhost:([1-9]\d{1,4})\/$/.exec(typeof v === 'string' ? v : '');
    return m ? (Number(m[1]) < 65536 ? v : null) : safeLink(v);
  }
  const onWindows = (ua) => /\bWindows NT\b/.test(String(ua || ''));
  function safeLink(v) {
    if (typeof v !== 'string' || !v || v.length > 2000) return '';
    let u;
    try { u = new URL(v); } catch (e) { return ''; }
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return '';
    return u.href;
  }
  // Today's date in Singapore as YYYY-MM-DD, to compare with run_date.
  function sgtDate(ms) { const p = parts(ms); return `20${p.year}-${p.month}-${p.day}`; }
  const hhmm = (v) => (typeof v === 'string' && /^\d{4}$/.test(v) ? v : '');
  function cleanHeadline(h) {
    h = h && typeof h === 'object' ? h : {};
    return { title: str(h.title, 300) || '(no title)', time: str(h.time, 16), summary: str(h.summary, 600), link: safeLink(h.link) };
  }
  function newsView(res, now) {
    const latest = res && typeof res === 'object' && res.latest && typeof res.latest === 'object' ? res.latest : null;
    const d = latest && latest.data && typeof latest.data === 'object' ? latest.data : null;
    if (!d) return { has: false };
    const runDate = typeof d.run_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.run_date) ? d.run_date : str(latest.run_date, 10);
    const sites = (Array.isArray(d.sites) ? d.sites : []).slice(0, 20).map((x) => {
      x = x && typeof x === 'object' ? x : {};
      const status = NEWS_STATUS.includes(x.status) ? x.status : 'ERROR';
      return {
        name: str(x.name, 60) || '?', status, tone: newsTone(status), note: str(x.note, 300),
        headlines: (Array.isArray(x.headlines) ? x.headlines : []).slice(0, 40).map(cleanHeadline),
      };
    });
    const breach = (Array.isArray(d.breach_watch) ? d.breach_watch : []).slice(0, 40).map((b) => {
      const h = cleanHeadline(b);
      h.sites = (Array.isArray(b && b.sites) ? b.sites : []).slice(0, 12).map((s) => str(s, 60)).filter(Boolean);
      return h;
    });
    const read = Number.isFinite(d.sites_read) ? d.sites_read : sites.filter((x) => x.status === 'OK' || x.status === 'PARTIAL').length;
    const total = Number.isFinite(d.sites_total) ? d.sites_total : sites.length;
    return {
      has: true, runDate, runMs: t(runDate), start: hhmm(d.start_sgt), end: hhmm(d.end_sgt), read, total,
      sites, breach, stale: !runDate || runDate < sgtDate(now), received: t(latest.received_at),
      headlines: sites.reduce((n, x) => n + x.headlines.length, 0),
    };
  }
  function runText(v) {
    const when = v.start && v.end ? `${v.start} to ${v.end} hrs` : v.start ? `from ${v.start} hrs` : '';
    return [Number.isFinite(v.runMs) ? 'Run ' + dstr(v.runMs) : 'Run date not given', when, `${v.read} of ${v.total} sites read`].filter(Boolean).join(', ');
  }

  // News topics (20/12/26, Gary's order from his news preferences). A headline keeps the
  // feeder's own "topic" when it names one of these. Otherwise the app guesses: key words in
  // the title and summary first (Singapore, then weather, chemistry, AI and tech), then the
  // site's usual beat, and world news sites fall to Geopolitics.
  const NEWS_TOPICS = ['Singapore', 'AI and tech', 'Geopolitics', 'Chemistry', 'Weather and hazards'];
  const topicKey = (v) => String(v).toLowerCase().replace(/[^a-z]/g, '').replace(/and/g, '');
  const TOPIC_BY_KEY = {};
  NEWS_TOPICS.forEach((n) => { TOPIC_BY_KEY[topicKey(n)] = n; });
  Object.assign(TOPIC_BY_KEY, { aitech: 'AI and tech', ai: 'AI and tech', tech: 'AI and tech', technology: 'AI and tech',
    weather: 'Weather and hazards', hazards: 'Weather and hazards', world: 'Geopolitics', chem: 'Chemistry', sg: 'Singapore' });
  function feederTopic(v) {
    if (typeof v !== 'string' || !v || v.length > 40) return '';
    return TOPIC_BY_KEY[topicKey(v)] || '';
  }
  const TOPIC_WORDS = [
    ['Singapore', /\bsingapore(an|ans)?\b|\bpaynow\b|\bsengkang\b|\btampines\b|\bjurong\b|\bwoodlands\b|\bchangi\b/i, /\b(CPF|HDB|BTO|MRT|LTA|PDPC|MAS|NEA|MOM|MOH|SAF|SPF|PUB|CSA|NRIC)\b/],
    ['Weather and hazards', /\bweather\b|\bstorms?\b|\btyphoons?\b|\bcyclones?\b|\bhurricanes?\b|\bfloods?\b|\bflooding\b|\bearthquakes?\b|\bquakes?\b|\btsunamis?\b|\bvolcan(o|oes|ic)\b|\beruption\b|\bwildfires?\b|\bbushfires?\b|\bheat ?waves?\b|\bhaze\b|\bmonsoon\b|\blandslides?\b|\bdroughts?\b|\brainfall\b|\bblizzards?\b|\btornado(es)?\b|\bel ni[nñ]o\b|\bla ni[nñ]a\b/i],
    ['Chemistry', /\bchemi(cal|cals|stry|st|sts)\b|\bmolecul(e|es|ar)\b|\bcatalys(t|ts|is)\b|\bpolymers?\b|\bpharma(ceutical|ceuticals)?\b|\breagents?\b|\bsolvents?\b|\benzymes?\b|\bpfas\b|\bsynthesis\b|\bc&en\b/i],
    ['AI and tech', /\bartificial intelligence\b|\bopenai\b|\banthropic\b|\bchatgpt\b|\bnvidia\b|\bsemiconductors?\b|\bchips?\b|\bchipmakers?\b|\bsoftware\b|\bsmartphones?\b|\biphone\b|\bgoogle\b|\bmicrosoft\b|\bapple\b|\brobots?\b|\bcyber\w*\b|\bhack(s|ed|er|ers|ing)?\b|\bdata breach(es)?\b|\bquantum\b|\btech\b|\btechnology\b/i, /\bAIs?\b/],
  ];
  const SITE_TOPIC = { 'cna': 'Singapore', 'straits times': 'Singapore', 'business times': 'Singapore', 'the verge': 'AI and tech', 'c&en': 'Chemistry' };
  function guessTopic(h, site) {
    const text = `${h.title} ${h.summary}`;
    for (const [topic, ...res] of TOPIC_WORDS) if (res.some((re) => re.test(text))) return topic;
    return SITE_TOPIC[String(site || '').toLowerCase()] || 'Geopolitics';
  }
  // Sort key for a headline time: "20/12/26 0607 hrs" or a bare "0607" (that run's day).
  function timeKey(time, runDate) {
    let m = /^(\d\d)\/(\d\d)\/(\d\d)\s+(\d{4})/.exec(time || '');
    if (m) return `${m[3]}${m[2]}${m[1]}${m[4]}`;
    m = /^(\d{4})$/.exec(time || '');
    const r = /^\d\d(\d\d)-(\d\d)-(\d\d)$/.exec(runDate || '');
    return m && r ? `${r[1]}${r[2]}${r[3]}${m[1]}` : '';
  }
  // Every headline of every site under its topic, in Gary's topic order, newest first inside a
  // topic (no time goes last). Each keeps the site it came from. Empty topics stay, so Gary sees
  // the topic had nothing today.
  function newsTopics(v, raw) {
    const rawSites = raw && Array.isArray(raw.sites) ? raw.sites : [];
    const groups = NEWS_TOPICS.map((name) => ({ name, items: [] }));
    let tagged = 0, total = 0;
    (v.sites || []).forEach((x, i) => {
      const rs = rawSites[i] && typeof rawSites[i] === 'object' ? rawSites[i] : {};
      const rh = Array.isArray(rs.headlines) ? rs.headlines : [];
      x.headlines.forEach((h, j) => {
        const given = feederTopic(rh[j] && rh[j].topic) || feederTopic(rs.topic);
        if (given) tagged += 1;
        total += 1;
        const topic = given || guessTopic(h, x.name);
        groups.find((g) => g.name === topic).items.push(Object.assign({}, h, { site: x.name, key: timeKey(h.time, v.runDate), order: total }));
      });
    });
    groups.forEach((g) => g.items.sort((a, b) => (a.key === b.key ? a.order - b.order : !a.key ? 1 : !b.key ? -1 : a.key < b.key ? 1 : -1)));
    return { groups, tagged, total };
  }

  // ---------- Relay ----------
  const SIDES = { chat: ['Chat', 'Chat projects', 0], duet: ['Duet', 'Duet channels', 1], code: ['Code', 'Code projects', 2] };
  const sideOf = (s) => (Object.hasOwn(SIDES, s) ? SIDES[s] : ['Other', 'Other', 3]);
  // board_relay as the page shows it:
  //   groups  every name under its side, A to Z, with one link per name it can message. here is
  //           how many messages wait in this name's chat from the other, there is the reverse.
  //   inbox   the chats with something to read, longest wait first, and who it came from.
  function relayView(res) {
    const list = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');
    const names = new Map();
    const get = (raw, side) => {
      const name = str(raw, 80);
      if (!name) return null;
      if (!names.has(name)) names.set(name, { name, side: '', links: new Map() });
      const m = names.get(name);
      if (side) m.side = str(side, 20);
      return m;
    };
    const link = (a, b) => {
      if (!a.links.has(b.name)) a.links.set(b.name, { to: b, paired: false, last: NaN, here: 0, there: 0 });
      return a.links.get(b.name);
    };
    list(res && res.members).forEach((m) => get(m.name, m.side));
    let connections = 0;
    list(res && res.pairs).forEach((p) => {
      const a = get(p.a), b = get(p.b);
      if (!a || !b || a === b) return;
      if (!link(a, b).paired) connections += 1;
      link(a, b).paired = link(b, a).paired = true;
    });
    const inbox = new Map();
    let last = null, waiting = 0;
    list(res && res.flow).forEach((f) => {
      const from = get(f.from), to = get(f.to), at = t(f.last), oldest = t(f.oldest);
      if (!from || !to || from === to) return;
      const n = Number.isInteger(f.waiting) && f.waiting > 0 ? f.waiting : 0;
      if (Number.isFinite(at) && (!last || at > last.at)) last = { at, from: from.name, to: to.name };
      if (!n && !from.links.has(to.name)) return; // read, and no connection now: nothing to show
      const there = link(from, to), here = link(to, from);
      if (Number.isFinite(at)) there.last = here.last = Number.isFinite(here.last) ? Math.max(here.last, at) : at;
      if (!n) return;
      there.there = here.here = n;
      waiting += n;
      if (!inbox.has(to.name)) inbox.set(to.name, { name: to.name, side: to.side, total: 0, oldest: NaN, from: [] });
      const box = inbox.get(to.name);
      box.total += n;
      if (Number.isFinite(oldest)) box.oldest = Number.isFinite(box.oldest) ? Math.min(box.oldest, oldest) : oldest;
      box.from.push({ name: from.name, n, oldest, paired: here.paired });
    });
    const az = (a, b) => a.localeCompare(b, 'en');
    const wait = (v) => (Number.isFinite(v) ? v : Infinity);
    const byWait = (a, b) => (wait(a.oldest) < wait(b.oldest) ? -1 : wait(a.oldest) > wait(b.oldest) ? 1 : az(a.name, b.name));
    const people = [...names.values()].sort((a, b) => az(a.name, b.name)).map((m) => {
      const links = [...m.links.values()].sort((a, b) => Number(b.paired) - Number(a.paired) || az(a.to.name, b.to.name))
        .map((l) => ({ name: l.to.name, side: l.to.side, paired: l.paired, last: l.last, here: l.here, there: l.there }));
      return { name: m.name, side: m.side, links, connections: links.filter((l) => l.paired).length };
    });
    const groups = [];
    people.forEach((m) => {
      const [, title, rank] = sideOf(m.side);
      let g = groups.find((x) => x.title === title);
      if (!g) groups.push(g = { title, rank, members: [] });
      g.members.push(m);
    });
    groups.sort((a, b) => a.rank - b.rank);
    const boxes = [...inbox.values()].sort(byWait);
    boxes.forEach((b) => b.from.sort(byWait));
    return { groups, inbox: boxes, waiting, connections, names: people.length, alone: people.filter((m) => !m.connections).length, last };
  }
  // The find box: names that hold every word typed, in any order and any case.
  function relayFind(groups, q) {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    return groups.map((g) => ({ ...g, members: g.members.filter((m) => words.every((w) => m.name.toLowerCase().includes(w))) })).filter((g) => g.members.length);
  }

  // ---------- Apps ----------
  const LINE_OLD = 30 * DAY; // written lines change at a release or a passed test, so they age slowly
  // Lamps, the most pressing first.
  const LAMPS = ['fail', 'watch', 'wait', 'ok', 'idle'];
  const CARD_LAMP = { needs_you: 'watch', blocked: 'fail', on_track: 'ok', idle: 'idle' };
  const count = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const listed = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
  // One sentence or two for each app that keeps figures of its own.
  const LIVE = {
    shop(d) {
      const left = num(d.left), basket = num(d.basket), shared = num(d.shared);
      const names = (Array.isArray(d.newest) ? d.newest : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 3);
      const on = shared ? `, ${shared === left ? (left === 1 ? 'on the Shared list' : 'all on the Shared list') : `${shared} on the Shared list`}` : '';
      const text = left ? `${count(left, 'thing')} left to buy${on}.${names.length ? ` Newest: ${listed(names)}.` : ''}` : 'Nothing left to buy.';
      return { text: text + (basket ? ` ${basket} in the basket.` : ''), at: t(d.changed), when: 'Last change', lamp: left ? 'wait' : 'idle', word: left ? `${left} to buy` : 'Nothing to buy' };
    },
    aichat(d) {
      const week = num(d.week), last = t(d.last);
      return { text: week ? `${count(week, 'reply', 'replies')} from ${count(num(d.models), 'AI')} in the last 7 days.` : 'No replies in the last 7 days.', at: last, when: 'Last reply', lamp: week ? 'ok' : 'idle', word: week ? 'In use' : 'Quiet' };
    },
    travel(d) {
      const all = num(d.entries), week = num(d.week), day = /^\d{4}-\d{2}-\d{2}$/.test(d.newest) ? t(d.newest) : NaN;
      return { text: `${week ? `${count(week, 'new entry', 'new entries')} in the last 7 days` : 'No new entries in the last 7 days'}, ${all} in all.`, at: day, when: 'Newest is from', dateOnly: true, lamp: week ? 'ok' : 'idle', word: week ? 'In use' : 'Quiet' };
    },
  };
  const NOT_READ = { text: 'Could not be read just now.', meta: '', off: true };
  function writtenLine(a, now, cut) {
    const text = str(a.line, 200), at = t(a.at);
    if (!text) return null;
    const test = a.to_test === true, version = str(a.version, 20);
    const lamp = test ? 'wait' : 'ok', word = test ? 'To test' : 'Ready';
    if (!test && !version) return { text, meta: '', old: false, off: cut, lamp, word };
    const old = !(now - at <= LINE_OLD);
    const meta = [version, str(a.by, 40), Number.isFinite(at) ? dt(at) : ''].filter(Boolean).join(', ');
    return { text, meta: meta + (old ? '. May be out of date' : ''), old, off: old || cut, lamp, word };
  }
  function liveLine(kind, d, cut) {
    if (!d || typeof d !== 'object' || d.failed) return NOT_READ;
    const l = LIVE[kind](d);
    return { text: l.text, meta: Number.isFinite(l.at) ? `${l.when} ${l.dateOnly ? dstr(l.at) : dt(l.at)}` : '', off: cut, lamp: l.lamp, word: l.word };
  }
  function newsLine(res, now, cut) {
    if (!res) return NOT_READ;
    const v = newsView(res, now);
    if (!v.has) return { text: 'No news on the board yet.', meta: '', off: true };
    const b = v.breach.length;
    return {
      text: `${count(v.headlines, 'headline')} from ${count(v.read, 'site')}. ${b ? `Breach watch has ${count(b, 'item')}.` : 'Nothing on breach watch.'}`,
      meta: `Rig news of ${Number.isFinite(v.runMs) ? dstr(v.runMs) : 'an unknown day'}` + (v.stale ? '. Out of date' : ''),
      old: v.stale, off: v.stale || cut, lamp: b ? 'watch' : 'ok', word: b ? 'Breach watch' : 'In today',
    };
  }
  function cardLine(id, rows, now, cut) {
    if (!Array.isArray(rows)) return NOT_READ;
    const raw = rows.find((r) => r && r.id === id);
    if (!raw) return { text: 'No Progress card for this yet.', meta: '', off: true };
    const r = cleanArea(raw), away = r.pressed, m = r.matters[0];
    if (away) {
      const how = away.done ? 'done' : 'dropped';
      return { text: `${away.done ? 'You marked its notice done.' : 'You dropped its notice.'} No new one yet.`, meta: `Progress card${Number.isFinite(away.at) ? `, ${how} ${dt(away.at)}` : ''}`, off: true, away: cut ? '' : away.done ? 'Done' : 'Dropped' };
    }
    const old = !!m && isStale(m, now), more = r.matters.length - 1, at = m ? m.updated : r.updated;
    return {
      text: (m ? (m.project && m.text ? `${m.project}: ` : '') + m.text : r.next) || 'Nothing noted.',
      meta: (more > 0 ? `${more} more on the ` : '') + `Progress card${Number.isFinite(at) ? `, ${dt(at)}` : ''}` + (old ? '. May be out of date' : ''),
      old, off: old || cut, lamp: CARD_LAMP[r.state], word: STATE[r.state][0],
    };
  }
  // Who has the rig's graphics card, from the Rig tab's own read. A job that only keeps the processor
  // busy does not have it. It says nothing of what the app would do meanwhile, since nobody knows here.
  function rigLine(data, at, now, cut) {
    if (!data) return NOT_READ;
    const r = rigState(data, at, now, cut);
    if (!Number.isFinite(r.last)) return { text: 'The rig has not sent the board yet.', meta: '', off: true };
    const v = rigView(data.lines, now);
    const card = (b) => holdsOf(b).includes('gpu');
    const on = v.holders.filter(card), next = v.shown.find((b) => b.status === 'booked' && card(b));
    const names = listed(on.map((b) => `${b.job} (${pname(b.project)})`)), has = on.length > 1 ? 'have' : 'has';
    const meta = `Rig tab, read ${hrs(r.readAt, now)}`;
    if (r.silent) {
      const then = on.length ? `${names} had the card` : 'the card was free';
      return { text: `Not known now. When the rig last sent, ${hrs(r.last, now)}, ${then}.`, meta, off: true };
    }
    if (!on.length) {
      const start = next ? span(next)[0] : NaN;
      return { text: `The rig's card is free.${next ? ` Next: ${next.job} (${pname(next.project)})${Number.isFinite(start) ? `, planned for ${hrs(start, now)}` : ''}.` : ''}`, meta, off: !!cut, lamp: 'ok', word: 'Card free' };
    }
    // As on the Rig tab, a job at or past its end, or with none given, leaves no time to go by.
    const ends = on.map((b) => b.eta), known = ends.every((e) => e > now + MIN);
    const lost = on.some((b) => aliveOf(b, r.signals).kind === 'lost');
    const until = known ? ` until about ${hrs(Math.max(...ends), now)}.` : `. When it ends is not known: ${ends.every((e) => Number.isFinite(e)) ? 'it is at its expected end or late' : 'no end was given'}.`;
    return { text: `${names} ${has} the rig's card${until}${lost ? ' No sign of life from it.' : ''}`, meta, off: !!cut, lamp: lost ? 'fail' : 'wait', word: lost ? 'No sign of life' : 'Card in use' };
  }
  // res is board_apps' answer, progress and news the other tabs' own reads, cut the tabs whose last
  // read failed. here: rig and rigAt, the Rig tab's read and when, and windows, true on a Windows
  // computer. Gives the sections in Gary's order, each with its rows of ids, how many tiles go across,
  // and its tiles; first is true on a tile that starts a row. A section can be empty. given: the
  // sections that the board itself names, where a new tile would go.
  function appsView(res, progress, news, cut, now, here = {}) {
    const live = (res && res.live) || {};
    const byId = Object.create(null);
    let dark = 0, total = 0;
    const known = (res && Array.isArray(res.apps) ? res.apps : []).filter((a) => a && a.id)
      .map((a) => ({ ...a, id: str(a.id, 40), section: str(a.section, 40) || 'Other' }));
    known.forEach((a) => {
      const lines = [writtenLine(a, now, !!cut.apps)];
      if (a.live === 'news') lines.push(newsLine(news, now, !!cut.news));
      else if (a.live === 'rig') lines.push(rigLine(here.rig, here.rigAt, now, !!cut.rig));
      else if (Object.prototype.hasOwnProperty.call(LIVE, a.live)) lines.push(liveLine(a.live, live[a.live], !!cut.apps));
      if (a.card) lines.push(cardLine(a.card, progress, now, !!cut.progress));
      const shown = lines.filter(Boolean);
      if (!shown.length) shown.push({ text: 'No status written yet.', meta: '', off: true });
      const best = shown.filter((l) => !l.off).sort((x, y) => LAMPS.indexOf(x.lamp) - LAMPS.indexOf(y.lamp))[0];
      const link = (here.windows && rigLink(a.rig_link)) || safeLink(a.link);
      byId[a.id] = {
        id: a.id, name: str(a.name, 40) || a.id, link, rigOnly: !!link && link.startsWith('http:'), noLink: str(a.no_link, 20) || 'No link yet',
        lines: shown, lamp: best ? best.lamp : 'off', word: best ? best.word : shown.some((l) => l.old) ? 'Out of date' : (shown.find((l) => l.away) || { away: 'No reading' }).away,
      };
      total++;
      if (!best && !shown.some((l) => l.away)) dark++;
    });
    const sections = layoutOf(known, res && res.layout).map((s) => ({ ...s, apps: s.rows.flatMap((r) => r.map((id, i) => ({ ...byId[id], first: !i }))) }));
    return { sections, total, dark, given: [...new Set(known.map((a) => a.section))] };
  }

  // ---------- Apps: which tile goes where (Gary, 29/12/26: "a grid that i can rearrange") ----------
  // A layout is a list of sections, each { name, across, rows }: rows of tile ids, at most across (4, 5
  // or 6) in a row on a wide screen. A row may be short, since Gary says what sits in a row and no
  // rule fills it up. Narrower screens show the same order and take no notice of the rows.
  const ACROSS = [4, 5, 6];
  // How many of a section's n tiles go across until he says otherwise: whichever takes the fewest
  // rows, and of those the fewest across, since a wider tile is easier to read.
  function across(n) {
    return ACROSS.reduce((best, k) => (Math.ceil(n / k) < Math.ceil(n / best) ? k : best));
  }
  const chunk = (ids, k) => Array.from({ length: Math.ceil(ids.length / k) }, (_, i) => ids.slice(i * k, i * k + k));
  // apps: the tiles in the board's order, saved: the layout Gary saved, or nothing. A tile that his
  // layout does not know goes to the end of its own section, and a section it does not know to the end
  // of the page, so a new app always shows. A tile that is gone from the board leaves no hole.
  function layoutOf(apps, saved) {
    const left = new Map(apps.map((a) => [a.id, a]));
    const out = (Array.isArray(saved) ? saved : []).filter((s) => s && s.name && Array.isArray(s.rows)).map((s) => {
      const k = ACROSS.includes(s.across) ? s.across : 0;
      const rows = s.rows.map((r) => (Array.isArray(r) ? r : []).filter((id) => left.delete(id))).filter((r) => r.length);
      return { name: str(s.name, 40), across: k || across(rows.flat().length), rows };
    });
    const had = out.length;
    [...left.values()].forEach((a) => {
      let s = out.find((x) => x.name === a.section);
      if (!s) out.push(s = { name: a.section, across: 0, rows: [] });
      const last = s.rows[s.rows.length - 1];
      if (last && (!s.across || last.length < s.across)) last.push(a.id); else s.rows.push([a.id]);
    });
    out.slice(had).forEach((s) => { const ids = s.rows.flat(); s.across = across(ids.length); s.rows = chunk(ids, s.across); });
    out.forEach((s) => { s.rows = s.rows.flatMap((r) => chunk(r, s.across)); });
    return out;
  }
  const copy = (lay) => lay.map((s) => ({ ...s, rows: s.rows.map((r) => r.slice()) }));
  const tidy = (lay) => lay.map((s) => ({ ...s, rows: s.rows.filter((r) => r.length) }));
  // Where a tile is: section s, row r, place c in the row, and i, its place in the section.
  function whereIs(lay, id) {
    for (let s = 0; s < lay.length; s++) {
      for (let r = 0, i = 0; r < lay[s].rows.length; i += lay[s].rows[r].length, r++) {
        const c = lay[s].rows[r].indexOf(id);
        if (c >= 0) return { s, r, c, i: i + c };
      }
    }
    return null;
  }
  // Puts the tile at place c of row r. A row that gets one too many hands its last tile to the next.
  function put(sec, id, r, c) {
    for (let give = id, at = c; give !== undefined; r++, at = 0) {
      while (sec.rows.length <= r) sec.rows.push([]);
      const row = sec.rows[r];
      row.splice(Math.min(at, row.length), 0, give);
      give = row.length > sec.across ? row.pop() : undefined;
    }
  }
  // The layout with the tile dropped on a cell of the grid. A row left empty stays, so nothing else
  // moves while he is still dragging; tidy takes it away once he lets go. lay itself is not changed.
  function moveTo(lay, id, s, r, c) {
    const out = copy(lay), from = whereIs(out, id);
    if (!from || !out[s]) return out;
    out[from.s].rows[from.r].splice(from.c, 1);
    put(out[s], id, Math.min(Math.max(0, r), lay[s].rows.length), Math.max(0, c));
    return out;
  }
  // True when the rows simply follow on, each full but the last: he has cut none of them short.
  const flows = (sec) => sec.rows.slice(0, -1).every((r) => r.length === sec.across);
  // The same on a screen that takes no notice of rows: the tile becomes number i of the section. There
  // he can't see what it does to the rows, so a section whose rows follow on keeps doing so.
  function moveToPlace(lay, id, s, i) {
    const out = copy(lay), from = whereIs(out, id);
    if (!from || !out[s] || (from.s === s && from.i === i)) return out;
    out[from.s].rows[from.r].splice(from.c, 1);
    const rest = out[s].rows.flat(), n = Math.min(Math.max(0, i), rest.length);
    // Next to the tile it was dropped on: after it when he moves down the section, before it when up.
    const after = n === rest.length || (from.s === s && n > from.i);
    const by = rest.length && whereIs(out, rest[after ? n - 1 : n]);
    if (by) put(out[s], id, by.r, by.c + (after ? 1 : 0)); else put(out[s], id, 0, 0);
    [from.s, s].forEach((x) => { if (flows(lay[x])) out[x].rows = chunk(out[x].rows.flat(), out[x].across); });
    return out;
  }
  // Another number across. Rows that simply follow on are filled up again; rows he has cut short stay
  // as they are, and one that is now too long goes on in the next.
  function setAcross(lay, s, k) {
    const out = copy(lay), sec = out[s];
    if (!sec || !ACROSS.includes(k)) return out;
    sec.rows = flows(sec) ? chunk(sec.rows.flat(), k) : sec.rows.flatMap((r) => chunk(r, k));
    sec.across = k;
    return out;
  }
  // Where an arrow key takes the tile, as a new layout, or null at the edge. cols: how many go across
  // on this screen, or 0 when it is wide enough for the rows. Past the end of a section is the next.
  function moveByKey(lay, id, key, cols) {
    const at = whereIs(lay, id);
    if (!at) return null;
    const { s, r, c, i } = at, rows = lay[s].rows, back = key === 'ArrowLeft' || key === 'ArrowUp';
    const size = (x) => lay[x].rows.flat().length;
    if (!cols) {
      if (key === 'ArrowLeft' && c) return moveTo(lay, id, s, r, c - 1);
      if (key === 'ArrowRight' && c < rows[r].length - 1) return moveTo(lay, id, s, r, c + 1);
      if (key === 'ArrowLeft' && r) return moveTo(lay, id, s, r - 1, rows[r - 1].length === lay[s].across ? rows[r - 1].length - 1 : rows[r - 1].length);
      if (key === 'ArrowUp' && r) return moveTo(lay, id, s, r - 1, c);
      if (!back && (r < rows.length - 1 || rows[r].length > 1)) return moveTo(lay, id, s, r + 1, key === 'ArrowDown' ? c : 0);
      if (back && s) return moveTo(lay, id, s - 1, Math.max(0, lay[s - 1].rows.length - 1), key === 'ArrowUp' ? c : lay[s - 1].across);
      return !back && lay[s + 1] ? moveTo(lay, id, s + 1, 0, key === 'ArrowDown' ? c : 0) : null;
    }
    const n = size(s), step = i + (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : back ? -cols : cols);
    const to = step >= n && Math.floor(i / cols) < Math.floor((n - 1) / cols) ? n - 1 : step;
    if (to >= 0 && to < n) return moveToPlace(lay, id, s, to);
    if (back) return s ? moveToPlace(lay, id, s - 1, size(s - 1)) : null;
    return lay[s + 1] ? moveToPlace(lay, id, s + 1, 0) : null;
  }
  // ---------- Apps: sections of his own (Gary, 29/12/26: "let me add new sections myself") ----------
  const SECTIONS_MOST = 12, NAME_MOST = 40; // as board.apps_layout_ok has it
  const sectionName = (v) => String(v || '').replace(/\s+/g, ' ').trim();
  // Why section at can't have this name, in plain words, or '' when it can. at is -1 for a new one.
  function nameTrouble(lay, at, v) {
    const name = sectionName(v), same = (s, i) => i !== at && sectionName(s.name).toLowerCase() === name.toLowerCase();
    if (at < 0 && lay.length >= SECTIONS_MOST) return `${SECTIONS_MOST} sections is the most the board keeps.`;
    if (!name) return 'Type a name first.';
    if (name.length > NAME_MOST) return `That name is too long: ${NAME_MOST} characters is the most.`;
    const taken = lay.find(same);
    return taken ? `There is already a section called ${taken.name}.` : '';
  }
  // A new section goes to the end, as many across as the one above it, so the grid goes on as it was.
  const addSection = (lay, v) => [...copy(lay), { name: sectionName(v), across: lay.length ? lay[lay.length - 1].across : ACROSS[0], rows: [] }];
  const renameSection = (lay, at, v) => copy(lay).map((s, i) => (i === at ? { ...s, name: sectionName(v) } : s));
  // Only an empty one goes, so no tile can go with it.
  const removeSection = (lay, at) => copy(lay).filter((s, i) => i !== at || s.rows.flat().length);
  function moveSection(lay, at, by) {
    const out = copy(lay);
    if (out[at] && out[at + by]) out.splice(at + by, 0, ...out.splice(at, 1));
    return out;
  }
  const sameLayout = (a, b) => JSON.stringify(a.map((s) => [s.name, s.across, s.rows])) === JSON.stringify(b.map((s) => [s.name, s.across, s.rows]));

  // A bare name signs in as that person's aichat login, as aichat does: gary -> garyaichat@travelboard.local.
  function loginEmail(name) {
    let e = String(name || '').trim().toLowerCase();
    if (!e) return '';
    if (!e.includes('@')) e = e.replace(/aichat$/, '') + 'aichat@travelboard.local';
    return e;
  }

  const api = {
    HOUR, MIN, DAY, PROGRESS_STALE, RIG_STALE_AFTER, WRITER_QUIET, ALIVE_LOST, STATE, PROJECTS, STATUS_WORD,
    dstr, hstr, dt, hrs, sgtHour, t, dur, ago,
    cleanArea, isStale, progressView, whereText, dueText,
    bookings, status, live, actualEnd, span, clash, overlaps, waitsOnGary, freeIn, lateBy, rigView, aliveSet, aliveOf, rigState, sessionsView, workersView, rigRows, runningText, stepsIn, barOf, barWords, jobWaits, agoText, pname, plateOf,
    llmView, llmRails, joinModels, modelSays, countModels, capital, openText, rigFree, aliveWith,
    DISK_WARN_GB, DISK_STOP_GB, DISK_WORD, diskMark, diskText,
    NEWS_STATUS, newsTone, safeLink, sgtDate, newsView, runText,
    NEWS_TOPICS, feederTopic, guessTopic, timeKey, newsTopics,
    sideOf, relayView, relayFind,
    LINE_OLD, appsView, rigLink, onWindows,
    ACROSS, across, layoutOf, whereIs, moveTo, moveToPlace, moveByKey, setAcross, tidy, sameLayout,
    SECTIONS_MOST, NAME_MOST, nameTrouble, addSection, renameSection, removeSection, moveSection,
    loginEmail,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SBLogic = api;
})(typeof self !== 'undefined' ? self : this);
