// statusboard app: sign-in, reading the board, drawing the four tabs.
// Reads only through the board_* functions in Supabase (schema board, travelboard project).
// The key below is the project's publishable key: it identifies the project and grants
// nothing by itself. Every read checks the signed-in account is on board.members.
(function () {
  'use strict';
  const APP_VERSION = '0.9.1';
  const SUPABASE_URL = 'https://nnnnonspfljdkrxstslw.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_uvuGUpCgEIMgWzDSBwOi8Q_56z6Us-_';
  const POLL_MS = 60e3;
  const L = window.SBLogic;
  const $ = (id) => document.getElementById(id);

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { storageKey: 'sb-statusboard-auth', storage: window.localStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });

  // ---------- small DOM helpers (text only, never HTML from data) ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function add(parent, ...kids) { kids.forEach((k) => k && parent.appendChild(k)); return parent; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
  function readout(label, value, small, cls) {
    const d = el('div', 'readout' + (cls ? ' ' + cls : ''));
    add(d, el('span', null, label), el('b', null, value), small ? el('small', null, small) : null);
    return d;
  }
  function showErr(id, msg) { const e = $(id); e.textContent = msg || ''; e.hidden = !msg; }

  // ---------- state ----------
  let progressRows = null, progressAt = NaN;
  let rigData = null, rigAt = NaN;
  let newsData = null, newsAt = NaN;
  let relayData = null, relayAt = NaN;
  let timer = null, busy = false;

  // ---------- Progress tab ----------
  function drawProgress() {
    const now = Date.now();
    const v = L.progressView(progressRows || [], now);
    const ro = clear($('p-readouts'));
    add(ro,
      readout('Needs you', String(v.needs.length), v.needs[0] ? v.needs[0].name : 'Nothing waiting', v.needs.length ? 'r-need' : ''),
      readout('Blocked', String(v.blocked.length), v.blocked[0] ? v.blocked[0].name : 'None', v.blocked.length ? 'r-block' : ''),
      readout('Next date', v.next ? L.dstr(v.next.due) : 'None', v.next ? v.next.name : 'No dates set'));
    setCount('count-progress', v.needs.length, `${v.needs.length} need you`);

    const fresh = clear($('p-fresh'));
    fresh.append(Number.isFinite(v.latest) ? `Last change ${L.dt(v.latest)} (${L.ago(now - v.latest)} ago). ` : 'No updates yet. ');
    if (Number.isFinite(progressAt)) fresh.append(`Checked ${L.hstr(progressAt)} hrs.`);
    add(fresh, refreshButton());

    const list = clear($('p-live'));
    if (!v.live.length) add(list, el('p', 'empty', progressRows ? 'Nothing active.' : 'Loading.'));
    v.live.forEach((r) => add(list, areaRow(r, now)));
    const wrap = $('p-idle-wrap');
    wrap.hidden = !v.idle.length;
    $('p-idle-sum').textContent = `Show idle (${v.idle.length})`;
    const idle = clear($('p-idle'));
    v.idle.forEach((r) => add(idle, areaRow(r, now)));
  }
  function areaRow(r, now) {
    const row = el('article', 'row ' + r.state);
    const top = add(el('div', 'top'), el('span', 'name', r.name), el('span', 'tag ' + r.state, L.STATE[r.state][0]));
    add(row, top);
    if (r.next) add(row, el('p', 'next', r.next));
    if (r.detail) add(row, el('p', 'detail', r.detail));
    const meta = el('div', 'meta');
    if (r.whose) add(meta, el('span', 'who', r.whose === 'gary' ? 'Your move' : "Claude's move"));
    if (Number.isFinite(r.due)) add(meta, el('span', 'due', 'Due ' + L.dueText(r)));
    if (Number.isFinite(r.updated)) {
      const stale = L.isStale(r, now);
      add(meta, el('span', stale ? 'old' : null, `Updated ${L.dt(r.updated)}` + (stale ? `, ${L.ago(now - r.updated)} ago` : '')));
    }
    if (r.source) add(meta, el('span', null, 'by ' + r.source));
    add(row, meta);
    if (r.link) {
      const a = el('a', 'btn open', r.state === 'needs_you' || r.state === 'blocked' ? 'Open channel to act' : 'Open channel');
      a.href = r.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
      add(row, a);
    }
    return row;
  }

  // ---------- Rig tab ----------
  function timeCell(label, ms) {
    const td = el('td', 't');
    td.dataset.l = label;
    if (Number.isFinite(ms)) add(td, el('small', null, L.dstr(ms)), document.createTextNode(L.hstr(ms) + ' hrs'));
    return td;
  }
  function cell(label, ...kids) { const td = el('td'); td.dataset.l = label; add(td, ...kids); return td; }
  // Last seen alive, for live bookings. The words claim only that the job was open at that time.
  function aliveCell(a, clock) {
    const td = cell('Last seen');
    td.className = 'alive';
    const chip = (cls, words) => add(td, el('span', 'al a-' + cls, words));
    const line = (words) => add(td, el('small', null, words));
    if (a.kind === 'unknown') { chip('unknown', 'Unknown'); line('Sends no signal'); return td; }
    if (a.kind === 'fresh') { chip('fresh', L.agoText(clock - a.ts)); line(`${L.hstr(a.ts)} hrs${a.queued ? ', in the queue' : ''}`); }
    else { chip(a.kind, a.kind === 'lost' ? 'No sign of life' : 'Rig not sending'); line(`Last seen ${L.dt(a.ts)}`); }
    if (a.progress) line(a.progress);
    return td;
  }
  // alive (live table only) gives each booking's aliveOf result; finished jobs have no such column.
  function rigTable(list, clashes, now, alive) {
    const tbl = el('table', 'stack');
    const head = add(el('tr'), ...['Project', 'Job', 'Holds', 'Booked at', 'Start', 'Expected end', 'Actual end', 'Status', ...(alive ? ['Last seen alive'] : []), 'Free in', 'Needs you'].map((h) => el('th', null, h)));
    add(tbl, add(el('thead'), head));
    const body = el('tbody');
    list.forEach((b) => {
      const tr = el('tr');
      const proj = el('span', 'ptag p' + L.pidx(b.project), L.pname(b.project));
      const start = Number.isFinite(b.started) ? b.started : b.planned;
      const actual = timeCell('Actual end', L.actualEnd(b));
      if (L.live(b.status)) add(actual, el('span', 'muted', 'Not yet'));
      else if (b.status === 'cancelled') add(actual, document.createTextNode(' '), el('small', null, 'cancelled'));
      const st = cell('Status', el('span', 'st s-' + b.status, L.STATUS_WORD[b.status]));
      clashes.filter((c) => c.a === b || c.b === b).forEach((c) => {
        const other = c.a === b ? c.b : c.a;
        add(st, el('span', 'warn', `Overlaps ${other.job}`));
      });
      let needs;
      if (L.waitsOnGary(b)) {
        needs = add(el('span', 'needs ask'), el('b', null, b.needs === 'approve' ? 'Approve' : 'Start'));
      } else if (b.needs === 'approve' && Number.isFinite(b.approved)) {
        needs = add(el('span', 'needs'), document.createTextNode('No'), el('small', null, `Approved ${L.dt(b.approved)}`));
      } else {
        needs = el('span', 'needs muted', 'No');
      }
      add(tr,
        cell('Project', proj),
        cell('Job', el('span', 'job', b.job)),
        cell('Holds', document.createTextNode(b.holds.length ? b.holds.join(', ') : 'none listed')),
        timeCell('Booked at', b.claimTs),
        timeCell(b.started ? 'Started' : 'Start', start),
        timeCell('Expected end', b.eta),
        actual,
        st,
        alive ? aliveCell(alive.of(b), alive.clock) : null,
        cell('Free in', document.createTextNode(L.freeIn(b, now))),
        cell('Needs you', needs));
      add(body, tr);
    });
    return add(tbl, body);
  }
  // Claude sessions that run on the rig with no window, in the same table format as the jobs
  // (Gary's pick, 25/12/26): open ones first, ended ones below them. Every string is drawn as
  // text, never a link: "next" is written by a session on the rig, not by this app.
  const SESSION_CHIP = { needs_gary: 'booked', queued: 'booked', waiting_job: 'booked', waiting_chat: 'booked', running: 'running', finished: 'done', failed: 'stale' };
  function sessionTable(list, clock) {
    const tbl = el('table', 'stack ses');
    add(tbl, add(el('thead'), add(el('tr'), ...['Project', 'Session', 'Step', 'Start', 'Actual end', 'Status', 'Last seen alive', 'Waits for', 'Open next', 'Needs you'].map((h) => el('th', null, h)))));
    const body = el('tbody');
    list.forEach((s) => {
      const end = timeCell('Actual end', s.over ? s.ended : NaN);
      if (!s.over) add(end, el('span', 'muted', 'Not yet'));
      else if (!Number.isFinite(s.ended)) add(end, el('span', 'muted', 'Not given'));
      // A state with no process to sign for it only says when it last changed. An ended session
      // needs neither: its end says it.
      let seen = cell('Last seen');
      if (s.kind) seen = aliveCell({ kind: s.kind, ts: s.ts }, clock);
      else if (!(s.over && Number.isFinite(s.ended)) && Number.isFinite(s.ts)) { seen.className = 'alive'; add(seen, el('small', null, `Updated ${L.dt(s.ts)}`)); }
      const words = (label, cls, v) => { const td = v ? cell(label, el('span', null, v)) : cell(label); td.className = cls; return td; };
      const step = words('Step', 'words', s.step);
      if (s.progress) add(step, el('small', null, s.progress));
      add(body, add(el('tr'),
        cell('Project', el('span', 'ptag p' + L.pidx(s.project), L.pname(s.project))),
        words('Session', 'words job', s.session),
        step,
        timeCell('Start', s.started),
        end,
        cell('Status', el('span', 'st s-' + SESSION_CHIP[s.state], s.word)),
        seen,
        words('Waits for', 'words', s.over ? '' : s.waitsFor),
        words('Open next', 'words wide', s.next),
        cell('Needs you', s.state === 'needs_gary' ? add(el('span', 'needs ask'), el('b', null, 'Yes')) : el('span', 'needs muted', 'No'))));
    });
    return add(tbl, body);
  }
  function drawSessions(v, clock) {
    const box = clear($('r-sessions'));
    const list = [...v.open, ...v.ended];
    box.hidden = !list.length;
    if (box.hidden) return;
    add(box, el('h2', null, 'Claude sessions'), sessionTable(list, clock));
    if (v.signing) add(box, el('p', 'fresh', 'Last seen alive means the session was open then, not that it is getting anywhere.'));
  }
  function drawRig() {
    const now = Date.now();
    const lines = rigData && Array.isArray(rigData.lines) ? rigData.lines : [];
    const v = L.rigView(lines, now);
    // Signals are judged at the moment they were read, by the server's clock, so neither a phone
    // clock that is off nor a phone that lost its connection makes a live job look dead.
    const readAt = Number.isFinite(L.t(rigData && rigData.now)) ? L.t(rigData.now) : Number.isFinite(rigAt) ? rigAt : now;
    const signals = L.aliveSet(rigData, readAt);
    const alive = { of: (b) => L.aliveOf(b, signals), clock: readAt + (Number.isFinite(rigAt) ? now - rigAt : 0) };
    const ses = L.sessionsView(rigData, readAt);
    const ha = v.holder ? alive.of(v.holder) : null;
    const seen = !ha ? '' : ha.kind === 'fresh' ? `, seen ${L.agoText(alive.clock - ha.ts)}` : ha.kind === 'lost' ? ', no sign of life' : '';
    const needs = [...v.needs.map((b) => b.job), ...ses.needs.map((s) => s.session)];
    const ro = clear($('r-readouts'));
    add(ro,
      readout('Rig now', v.holder ? v.holder.job : 'Free', v.holder ? L.pname(v.holder.project) + seen : (v.shown.length ? 'Next: ' + v.shown[0].job : 'Nothing booked'), !ha ? '' : ha.kind === 'lost' ? 'r-stop' : 'r-ok'),
      readout('Free from', v.freeAt > now + L.MIN ? L.hstr(v.freeAt) + ' hrs' : 'Now', v.freeAt > now + L.MIN ? L.dstr(v.freeAt) : 'No live bookings left', ''),
      readout('Needs you', String(needs.length), needs[0] || 'Nothing waiting', needs.length ? 'r-need' : ''));
    // The tab count adds the sessions that need Gary, so it never reads 0 while one does.
    setCount('count-rig', v.shown.length + ses.needs.length, `${v.shown.length} live booking${v.shown.length === 1 ? '' : 's'}, ${v.needs.length} waiting on you`
      + (ses.needs.length ? `; ${ses.needs.length} Claude session${ses.needs.length === 1 ? ' needs' : 's need'} you` : ''), needs.length > 0);

    const fresh = clear($('r-fresh'));
    const last = rigData && rigData.writer && rigData.writer.pushed_at ? L.t(rigData.writer.pushed_at) : NaN;
    fresh.append(Number.isFinite(last) ? `Rig sent the board ${L.dt(last)} (${L.ago(now - last)} ago). ` : '');
    if (Number.isFinite(rigAt)) fresh.append(`Checked ${L.hstr(rigAt)} hrs.`);
    add(fresh, refreshButton());

    // D: and E: free space, sent by the rig with each push (null = not read or not sent yet).
    const w = (rigData && rigData.writer) || {};
    const disks = clear($('r-disks'));
    const sent = Number.isFinite(last) ? `Sent ${L.hstr(last)} hrs, ${L.dstr(last)}` : 'Not sent yet';
    [['D: free', w.free_d_gb], ['E: free', w.free_e_gb]].forEach(([label, gb]) => {
      const m = L.diskMark(gb);
      add(disks, readout(label, L.diskText(gb), L.DISK_WORD[m] || sent, m === 'stop' ? 'r-stop' : m === 'warn' ? 'r-warn' : ''));
    });

    const note = clear($('r-note'));
    const jobsQuiet = signals.quiet && v.shown.length > 0, sesQuiet = ses.quiet && ses.open.length > 0;
    if (rigData && (!Number.isFinite(last) || now - last > L.WRITER_QUIET)) {
      const n = el('div', 'note');
      add(n, el('span', 'stamp', 'Note'),
        el('p', null, Number.isFinite(last)
          ? `The rig has not sent the board for ${L.ago(now - last)}. What shows here may be out of date.`
          : 'The rig is not sending the board here yet. This tab fills once the rig writer is set up.'));
      add(note, n);
    } else if (jobsQuiet || sesQuiet) {
      const what = [jobsQuiet ? 'jobs' : '', sesQuiet ? 'Claude sessions' : ''].filter(Boolean).join(' and ');
      const lastSign = Math.max(jobsQuiet ? signals.sent : 0, sesQuiet ? ses.sent : 0);
      add(note, add(el('div', 'note'), el('span', 'stamp', 'Note'),
        el('p', null, `The rig last sent its alive signals ${L.dt(lastSign)}. The PC may be asleep or offline, or the sender may have stopped, so the board can't tell which ${what} are still open.`)));
    }

    const tbl = clear($('r-table'));
    if (v.shown.length) {
      add(tbl, rigTable(v.shown, v.clashes, now, alive),
        el('p', 'fresh', 'Last seen alive means the job was open then, not that it is getting anywhere. Unknown means it sends no signal, not that it has stopped.'));
    } else add(tbl, el('p', 'empty', rigData ? 'No live bookings.' : 'Loading.'));
    drawSessions(ses, alive.clock);
    const wrap = $('r-done-wrap');
    wrap.hidden = !v.finished.length;
    $('r-done-sum').textContent = `Show finished (${v.finished.length})`;
    const done = clear($('r-done'));
    if (v.finished.length) add(done, rigTable(v.finished, [], now));
  }

  // ---------- News tab ----------
  // Every string comes from news.json, which the rig feeder builds from news sites: drawn as text
  // only, and a title is a link only when L.safeLink allows it (https, no user name or password).
  function headline(h, cls, extra) {
    const item = el('li', cls);
    const title = h.link ? el('a', 'hl', h.title) : el('span', 'hl', h.title);
    if (h.link) { title.href = h.link; title.target = '_blank'; title.rel = 'noopener noreferrer'; }
    add(item, title);
    const meta = [h.time ? h.time + (/^\d{4}$/.test(h.time) ? ' hrs' : '') : '', extra || ''].filter(Boolean).join(' · ');
    if (meta) add(item, el('small', 'hmeta', meta));
    if (h.summary) add(item, el('p', 'hsum', h.summary));
    return item;
  }
  function drawNews() {
    const now = Date.now();
    const v = L.newsView(newsData, now);
    const ro = clear($('n-readouts'));
    const note = clear($('n-note'));
    const breach = clear($('n-breach'));
    const list = clear($('n-sites'));
    const fresh = clear($('n-fresh'));
    if (!v.has) {
      setCount('count-news', 0, 'No news yet');
      add(ro, readout('News run', 'None', 'Nothing sent yet'), readout('Sites read', '0', ''), readout('Breach watch', '0', ''));
      if (Number.isFinite(newsAt)) fresh.append(`Checked ${L.hstr(newsAt)} hrs.`);
      add(fresh, refreshButton());
      add(list, el('p', 'empty', newsData ? 'No news on the board yet. It fills once the rig sends news.json.' : 'Loading.'));
      return;
    }
    add(ro,
      readout('News run', Number.isFinite(v.runMs) ? L.dstr(v.runMs) : '?', v.start && v.end ? `${v.start} to ${v.end} hrs` : '', v.stale ? 'r-block' : 'r-ok'),
      readout('Sites read', `${v.read} of ${v.total}`, `${v.headlines} headline${v.headlines === 1 ? '' : 's'}`, v.read < v.total ? 'r-block' : ''),
      readout('Breach watch', String(v.breach.length), v.breach[0] ? v.breach[0].title : 'Nothing flagged', v.breach.length ? 'r-need' : ''));
    setCount('count-news', v.breach.length, `${v.breach.length} breach watch item${v.breach.length === 1 ? '' : 's'}` + (v.stale ? ', news is out of date' : ''));
    fresh.append(L.runText(v) + '. ');
    if (Number.isFinite(v.received)) fresh.append(`Rig sent it ${L.dt(v.received)}. `);
    if (Number.isFinite(newsAt)) fresh.append(`Checked ${L.hstr(newsAt)} hrs.`);
    add(fresh, refreshButton());
    if (v.stale) {
      const n = el('div', 'note stale');
      add(n, el('span', 'stamp', 'Out of date'),
        el('p', null, `The newest news is from ${Number.isFinite(v.runMs) ? L.dstr(v.runMs) : 'an unknown day'}, before today. The feeder may not have run yet, or the rig has not sent today's file.`));
      add(note, n);
    }
    if (v.breach.length) {
      const box = el('div', 'breach');
      add(box, el('h2', 'breach-h', 'BREACH WATCH'));
      const ul = el('ul', 'hls');
      v.breach.forEach((b) => add(ul, headline(b, null, b.sites.join(', '))));
      add(breach, add(box, ul));
    }
    // Headlines by topic (Gary's order), each with the site it came from.
    const raw = newsData && newsData.latest && typeof newsData.latest.data === 'object' ? newsData.latest.data : null;
    const tp = L.newsTopics(v, raw);
    tp.groups.forEach((g) => {
      const card = el('article', 'topic');
      add(card, add(el('div', 'top'), el('h2', 'name', g.name), el('span', 'tcount', String(g.items.length))));
      if (g.items.length) {
        const ul = el('ul', 'hls');
        g.items.forEach((h) => add(ul, headline(h, null, h.site)));
        add(card, ul);
      } else add(card, el('p', 'detail', 'Nothing today.'));
      add(list, card);
    });
    if (tp.total && tp.tagged < tp.total) {
      add(list, el('p', 'fresh tnote', tp.tagged
        ? `${tp.tagged} of ${tp.total} headlines carry the feeder's topic; the app sorted the rest by key words and the site's usual beat.`
        : 'The app sorted these by key words and the site\'s usual beat; the feeder does not give topics yet.'));
    }
    // Each site's status, folded away under the topics.
    const wrap = el('details', 'sources');
    const bad = v.sites.filter((x) => x.status !== 'OK').length;
    add(wrap, el('summary', null, `Sources: ${v.sites.length} site${v.sites.length === 1 ? '' : 's'}` + (bad ? `, ${bad} not OK` : ', all OK')));
    v.sites.forEach((x) => {
      const row = el('div', 'site t-' + x.tone);
      add(row, add(el('div', 'top'), el('span', 'name', x.name), el('span', 'chip t-' + x.tone, x.status)));
      add(row, el('p', 'detail', [x.note, `${x.headlines.length} headline${x.headlines.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')));
      add(wrap, row);
    });
    if (bad) wrap.open = true;
    add(list, wrap);
  }

  // ---------- Relay tab ----------
  // Who may message whom, read live from the relay's own tables. Names, counts and times only.
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const sideTag = (side) => el('span', 'ptag p' + L.sideOf(side)[2], L.sideOf(side)[0]);
  function relayInbox(b) {
    const card = el('article', 'row needs_you');
    add(card, add(el('div', 'top'), el('span', 'name', b.name), el('span', 'tag needs_you', `${b.total} to read`)));
    b.from.forEach((f) => {
      const when = Number.isFinite(f.oldest) ? (f.n > 1 ? `, oldest sent ${L.dt(f.oldest)}` : `, sent ${L.dt(f.oldest)}`) : '';
      add(card, el('p', 'next', `${f.n} from ${f.name}${when}`));
      if (!f.paired) add(card, el('p', 'detail', 'These two have no connection any more.'));
    });
    return card;
  }
  function relayCard(m, clock) {
    const card = el('article', 'peer' + (m.connections ? '' : ' alone'));
    add(card, add(el('div', 'top'), el('h4', 'name', m.name), el('span', 'tcount', m.connections ? String(m.connections) : 'No connection')));
    if (!m.links.length) return card;
    const ul = el('ul', 'peers');
    m.links.forEach((l) => {
      const li = add(el('li'), sideTag(l.side), el('span', 'pn', l.name),
        el('span', 'when', Number.isFinite(l.last) ? L.agoText(clock - l.last) : 'none kept'));
      if (l.here) add(li, el('span', 'wait', `${l.here} waiting in ${m.name}`));
      if (l.there) add(li, el('span', 'wait', `${l.there} waiting in ${l.name}`));
      if (!l.paired) add(li, el('span', 'wait gone', 'No connection any more'));
      add(ul, li);
    });
    return add(card, ul);
  }
  function drawRelay() {
    const now = Date.now();
    const v = L.relayView(relayData);
    // Ages run on the server's clock, so a phone clock that is off does not bend them.
    const read = L.t(relayData && relayData.now);
    const clock = Number.isFinite(read) && Number.isFinite(relayAt) ? read + (now - relayAt) : now;
    add(clear($('y-readouts')),
      readout('To read', String(v.waiting), v.inbox.length ? `In ${plural(v.inbox.length, 'chat')}` : 'Nothing waiting', v.waiting ? 'r-need' : ''),
      readout('Connections', String(v.connections), plural(v.names, 'name') + (v.alone ? `, ${v.alone} with none` : '')),
      readout('Last message', v.last ? L.agoText(clock - v.last.at) : 'None', v.last ? `${v.last.from} to ${v.last.to}` : 'None kept'));
    setCount('count-relay', v.waiting, `${plural(v.waiting, 'message')} to read on the relay`);
    $('count-relay').hidden = !v.waiting;

    const fresh = clear($('y-fresh'));
    if (Number.isFinite(relayAt)) fresh.append(`Checked ${L.hstr(relayAt)} hrs.`);
    add(fresh, refreshButton());

    const inbox = clear($('y-inbox'));
    if (v.inbox.length) {
      const list = el('div', 'list');
      v.inbox.forEach((b) => add(list, relayInbox(b)));
      add(inbox, el('h2', 'y-h', 'Say "check relay" in'), list);
    }
    drawRelayMap(v, clock);
  }
  function drawRelayMap(v, clock) {
    const map = clear($('y-map'));
    if (!v.names) { add(map, el('p', 'empty', relayData ? 'No names on the relay.' : 'Loading.')); return; }
    const groups = L.relayFind(v.groups, $('y-find').value);
    if (!groups.length) { add(map, el('p', 'empty', 'No name on the relay matches that.')); return; }
    const cols = el('div', 'sides');
    groups.forEach((g) => {
      const box = add(el('div', 'side'), el('h3', 'ses-h', `${g.title} (${g.members.length})`));
      g.members.forEach((m) => add(box, relayCard(m, clock)));
      add(cols, box);
    });
    add(map, cols, el('p', 'fresh', 'The relay clears a message 7 days after it is read, or when it expires, normally after 14 days, if nobody reads it. "None kept" means no message is left to date it by, not that it was never used.'));
  }
  $('y-find').addEventListener('input', () => drawRelay());

  // ---------- shared ----------
  // Tab counts. Progress counts areas that need Gary. Rig counts live bookings (running, booked
  // or stale), shown in the needs-you colour only when one of them waits on Gary.
  function setCount(id, n, label, ask) {
    const c = $(id);
    c.textContent = String(n);
    c.title = label;
    c.classList.toggle('zero', !n);
    c.classList.toggle('info', !!n && ask === false);
  }
  function refreshButton() {
    const b = el('button', null, 'Refresh');
    b.type = 'button';
    b.addEventListener('click', () => load());
    return b;
  }
  function stamp() {
    const now = Date.now();
    $('stamp').textContent = `SB · ${L.dstr(now)} · ${L.hstr(now)} hrs`;
  }
  async function rpc(name) {
    const { data, error } = await sb.rpc(name);
    if (error) throw error;
    return data;
  }
  const notAllowed = (e) => e && (e.code === '42501' || /not allowed/i.test(e.message || ''));

  async function load() {
    if (busy) return;
    busy = true;
    stamp();
    try {
      const [p, r, n, y] = await Promise.allSettled([rpc('board_progress'), rpc('board_rig'), rpc('board_news'), rpc('board_relay')]);
      if ([p, r, n].some((x) => x.status === 'rejected' && notAllowed(x.reason))) { await refused(); return; }
      if (p.status === 'fulfilled') { progressRows = Array.isArray(p.value) ? p.value : []; progressAt = Date.now(); showErr('p-err', ''); }
      else showErr('p-err', `Could not reach the board.${Number.isFinite(progressAt) ? ` Showing what was read at ${L.hstr(progressAt)} hrs.` : ''}`);
      if (r.status === 'fulfilled') { rigData = r.value || {}; rigAt = Date.now(); showErr('r-err', ''); }
      else showErr('r-err', `Could not reach the board.${Number.isFinite(rigAt) ? ` Showing what was read at ${L.hstr(rigAt)} hrs.` : ''}`);
      if (n.status === 'fulfilled') { newsData = n.value || {}; newsAt = Date.now(); showErr('n-err', ''); }
      else showErr('n-err', `Could not reach the board.${Number.isFinite(newsAt) ? ` Showing what was read at ${L.hstr(newsAt)} hrs.` : ''}`);
      // The relay's tables belong to another app: a fault there shows on its own tab and never signs anyone out.
      if (y.status === 'fulfilled') { relayData = y.value || {}; relayAt = Date.now(); showErr('y-err', ''); }
      else showErr('y-err', `Could not read the relay.${Number.isFinite(relayAt) ? ` Showing what was read at ${L.hstr(relayAt)} hrs.` : ''}`);
      drawProgress();
      drawRig();
      drawNews();
      drawRelay();
    } finally {
      busy = false;
    }
  }
  function startPolling() {
    stopPolling();
    timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, POLL_MS);
  }
  function stopPolling() { if (timer) clearInterval(timer); timer = null; }

  // ---------- tabs ----------
  const TABS = ['progress', 'rig', 'news', 'relay'];
  function pick(name, focus) {
    TABS.forEach((t) => {
      const on = t === name;
      const tab = $('tab-' + t);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
      if (on && focus) tab.focus();
    });
    try { localStorage.setItem('sb-tab', name); } catch (e) { /* private mode */ }
  }
  TABS.forEach((t, i) => {
    const tab = $('tab-' + t);
    tab.addEventListener('click', () => pick(t));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        pick(TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length], true);
      }
    });
  });

  // ---------- sign-in ----------
  function signedOutView(msg) {
    stopPolling();
    progressRows = null; rigData = null; newsData = null; relayData = null; progressAt = NaN; rigAt = NaN; newsAt = NaN; relayAt = NaN;
    $('y-find').value = '';
    $('app').hidden = true;
    $('signout').hidden = true;
    $('signin').hidden = false;
    $('who').textContent = "Gary's projects, the shared rig, the rig news and the relay";
    showErr('signin-err', msg || '');
  }
  async function refused() {
    await sb.auth.signOut();
    signedOutView("This sign-in can't read the board.");
  }
  async function signedInView() {
    let me;
    try { me = await rpc('board_me'); }
    catch (e) {
      if (notAllowed(e)) { await refused(); return; }
      me = null;
    }
    $('signin').hidden = true;
    $('app').hidden = false;
    $('signout').hidden = false;
    $('who').textContent = me && me.name ? `Signed in as ${me.name}` : 'Signed in';
    let tab = 'progress';
    try { const s = localStorage.getItem('sb-tab'); if (TABS.includes(s)) tab = s; } catch (e) { /* private mode */ }
    pick(tab);
    drawProgress();
    drawRig();
    drawNews();
    drawRelay();
    await load();
    startPolling();
  }
  $('signin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = L.loginEmail($('name').value);
    const password = $('pw').value;
    if (!email || !password) { showErr('signin-err', 'Enter your name and password.'); return; }
    $('go').disabled = true;
    showErr('signin-err', '');
    const { error } = await sb.auth.signInWithPassword({ email, password });
    $('go').disabled = false;
    $('pw').value = '';
    if (error) { showErr('signin-err', 'That name and password did not work.'); return; }
    await signedInView();
  });
  $('signout').addEventListener('click', async () => { await sb.auth.signOut(); signedOutView(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('app').hidden) load(); });

  // ---------- installable: service worker and update prompt ----------
  $('version').textContent = 'v' + APP_VERSION;
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      const offer = (w) => { if (w && navigator.serviceWorker.controller) { $('update').hidden = false; $('reload').onclick = () => w.postMessage('skip-waiting'); } };
      if (reg.waiting) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
      });
    }).catch(() => { /* app still works without offline */ });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  }

  // ---------- start ----------
  stamp();
  sb.auth.getSession().then(({ data }) => (data && data.session ? signedInView() : signedOutView()))
    .catch(() => signedOutView());
  window.__statusboard = { APP_VERSION };
})();
