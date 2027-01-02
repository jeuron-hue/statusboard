// statusboard app: sign-in, reading the board, drawing the six tabs.
// Reads only through the board_* functions in Supabase (schema board, travelboard project). It
// writes two things: the order Gary gives the tiles of the Apps tab, through board_apps_arrange, and
// the matters he drops or marks done on the Progress tab, through board_press and board_drop_back.
// The key below is the project's publishable key: it identifies the project and grants
// nothing by itself. Every read checks the signed-in account is on board.members.
(function () {
  'use strict';
  const APP_VERSION = '0.25.0';
  const SUPABASE_URL = 'https://nnnnonspfljdkrxstslw.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_uvuGUpCgEIMgWzDSBwOi8Q_56z6Us-_';
  const POLL_MS = 60e3;
  const CLOCK_MS = 5e3;
  const LOOK_GAP_MS = 3 * 60e3; // the least time between two looks for a new version on coming back
  const LOOK_MS = 60 * 60e3; // and how often a window that stays open looks
  const SAVE_MS = 20e3; // no answer to a save by then counts as not saved
  const UNDO_MS = 20e3; // how long the Undo bar stays after Drop or Done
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
    add(d, el('span', null, label), el('b', null, value), ...[].concat(small || []).map((s) => el('small', null, s)));
    return d;
  }
  // The meter over a drive's free space: 0 to 500 GB, the needle against the end stop above that.
  // With no fresh figure the needle lies below zero and the face is dark, so it never looks calm.
  function dial(gb, dead) {
    const d = el('div', 'dial' + (dead ? ' off' : ''));
    d.setAttribute('aria-hidden', 'true');
    const svg = $('dial').content.firstElementChild.cloneNode(true), line = svg.firstElementChild;
    line.setAttribute('fill', dead ? '#43463F' : '#14170F');
    line.setAttribute('transform', `rotate(${dead ? -60 : -54 + Math.min(512, Math.max(0, Number(gb))) * 0.216} 100 112)`);
    return add(d, svg);
  }
  function showErr(id, msg) { const e = $(id); e.textContent = msg || ''; e.hidden = !msg; }

  // ---------- state ----------
  let appsData = null, appsAt = NaN;
  let progressRows = null, progressAt = NaN;
  let rigData = null, rigAt = NaN;
  let modelData = null, modelAt = NaN;
  let newsData = null, newsAt = NaN;
  let relayData = null, relayAt = NaN;
  let timer = null, busy = false;
  // Reads that failed the last time they were tried, by tab. A tab with no fresh reading looks switched
  // off: its counters go dark, but one that needs Gary or shows trouble stays lit.
  const cut = {};
  const lamp = (cls, dead) => cls || (dead ? 'r-off' : '');

  // ---------- Apps tab ----------
  // One tile for each of Gary's apps, lists and pages. The addresses come from the board, not from
  // this file. The button's link covers the whole tile, so a press anywhere opens the app.
  // Each section says how many tiles go across on a wide screen (x4, x5 or x6), for the style sheet,
  // and a tile that starts a row there is marked .first.
  function appTile(a) {
    const tile = el('article', 'app' + (a.lamp === 'off' ? ' off' : '') + (a.first ? ' first' : ''));
    const name = el('h3', 'name', a.name);
    name.id = 'app-' + a.id;
    const win = el('div', 'win');
    a.lines.forEach((l) => add(win, add(el('div', l.off ? 'ln off' : 'ln'), el('p', null, l.text), l.meta && el('small', null, l.meta))));
    let push;
    if (a.link) {
      push = el('a', 'push', 'Open');
      push.id = 'open-' + a.id;
      push.href = a.link; push.target = '_blank'; push.rel = 'noopener noreferrer';
      // localhost means the computer the page is on, and no page can tell which computer that is.
      if (a.rigOnly) add(push, el('small', null, 'Rig only'));
      push.setAttribute('aria-labelledby', `${push.id} ${name.id}`);
    } else push = el('span', 'push none', a.noLink);
    return add(tile, add(el('div', 'top'), name, el('span', 'chip t-' + a.lamp, a.word)), win, push);
  }
  const viewApps = () => L.appsView(appsData, progressRows, newsData, cut, Date.now(), { rig: rigData, rigAt, windows: L.onWindows(navigator.userAgent) });
  function drawApps() {
    if (arr) return; // he is moving tiles: a refresh waits until he is done
    const v = viewApps();
    const fresh = clear($('a-fresh'));
    if (Number.isFinite(appsAt)) fresh.append(`${orderSaved ? 'Order saved. ' : ''}Checked ${L.hstr(appsAt)} hrs.${v.dark ? ` ${v.dark} of ${v.total} with no fresh status.` : ''}`);
    if (v.total && !cut.apps) {
      const b = el('button', null, 'Arrange');
      b.type = 'button'; b.id = 'a-arrange';
      b.addEventListener('click', startArranging);
      add(fresh, b);
    }
    add(fresh, refreshButton());
    const box = $('a-list');
    const focused = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : '';
    clear(box);
    if (!v.total) add(box, el('p', 'empty', appsData ? 'No apps on the board yet.' : cut.apps ? '' : 'Loading.'));
    v.sections.filter((s) => s.apps.length).forEach((s) => {
      const set = el('div', 'set');
      s.apps.forEach((a) => add(set, appTile(a)));
      add(box, add(el('div', 'grp x' + s.across), el('h2', null, s.name), set));
    });
    if (focused && $(focused)) $(focused).focus();
  }

  // ---------- Apps tab: arranging the tiles ----------
  // Arrange turns the tab into a grid of cells, all of one height, with a small plate in each: the
  // tile's name and a grip, no words and no link, so nothing opens by accident. A plate goes where he
  // drops it and snaps into the cell; the others make room. Done saves the order on his account,
  // Cancel forgets it. The rules for what goes where are in L (moveTo and the rest).
  // arr holds the whole of it while it lasts, and nothing on the page changes the order until Done:
  //   lay the order as it stands, was the order at the start, names each tile's name,
  //   saving true while the board is asked to keep it, drag the plate in his hand,
  //   given the sections the board names, edit the section name he is typing: { at, text, err }, where
  //   at is its place on the page, or -1 for a new one.
  let arr = null, orderSaved = false, arranged = 0;
  const WIDE = window.matchMedia ? window.matchMedia('(min-width:1260px)') : { matches: false };
  const calm = () => !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // How many go across on a screen that takes no notice of rows, as the style sheet has it.
  const flowCols = () => (window.innerWidth >= 900 ? 3 : window.innerWidth >= 600 ? 2 : 1);

  function startArranging() {
    const v = viewApps();
    const lay = v.sections.map((s) => ({ name: s.name, across: s.across, rows: s.rows }));
    arr = { lay, was: lay, names: Object.fromEntries(v.sections.flatMap((s) => s.apps.map((a) => [a.id, a.name]))), saving: false, drag: null, given: new Set(v.given), edit: null };
    orderSaved = false;
    document.body.classList.add('arranging');
    $('a-fresh').querySelectorAll('button').forEach((b) => b.remove());
    $('a-bar').hidden = false;
    say('');
    showErr('a-bar-err', '');
    drawArranging();
    $('a-done').focus({ preventScroll: true });
  }
  function stopArranging() {
    if (!arr) return;
    dropDrag();
    arr = null;
    document.body.classList.remove('arranging');
    $('a-bar').hidden = true;
  }
  const say = (words) => { $('a-say').textContent = words; };
  function placeText(id) {
    const at = L.whereIs(arr.lay, id), s = arr.lay[at.s];
    return WIDE.matches ? `${s.name}, row ${at.r + 1}, place ${at.c + 1}` : `${s.name}, place ${at.i + 1} of ${s.rows.flat().length}`;
  }
  function plate(id) {
    const p = el('article', 'app plate');
    p.dataset.id = id;
    const grip = el('button', 'grip');
    grip.type = 'button'; grip.id = 'grip-' + id; grip.disabled = arr.saving;
    grip.setAttribute('aria-label', `Move ${arr.names[id]}. ${placeText(id)}. Use the arrow keys.`);
    return add(p, el('h3', 'name', arr.names[id]), grip);
  }
  // A small button in a section's heading.
  function small(id, word, label, press) {
    const b = el('button', null, word);
    b.type = 'button'; b.id = id; b.disabled = arr.saving;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', press);
    return b;
  }
  // The box he types a section's name in. What he typed stays while he moves tiles meanwhile.
  function nameBox() {
    const fresh = arr.edit.at < 0, box = el('div', 'namer'), input = el('input'), words = el('label', null, fresh ? 'Name of the new section' : 'New name');
    input.id = 'sec-input'; input.type = 'text'; input.maxLength = L.NAME_MOST; input.autocomplete = 'off'; input.enterKeyHint = 'done';
    input.value = arr.edit.text; input.disabled = arr.saving;
    words.htmlFor = input.id;
    input.addEventListener('input', () => { arr.edit.text = input.value; arr.edit.err = ''; showErr('sec-err', ''); });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); keepName(); }
      if (e.key === 'Escape') { e.preventDefault(); closeName(); }
    });
    const err = el('p', 'err', arr.edit.err);
    err.id = 'sec-err'; err.hidden = !arr.edit.err;
    err.setAttribute('role', 'alert');
    input.setAttribute('aria-describedby', err.id);
    return add(box, words, input, small('sec-keep', fresh ? 'Add' : 'Rename', fresh ? 'Add this section' : 'Rename to this name', keepName), small('sec-back', 'Back', 'Back, leave it as it was', closeName), err);
  }
  function openName(at, text) {
    arr.edit = { at, text, err: '' };
    drawArranging();
    $('sec-input').focus();
    $('sec-input').select();
    $('sec-input').scrollIntoView({ block: 'center' });
  }
  function closeName() {
    const { at } = arr.edit;
    arr.edit = null;
    drawArranging();
    $(at < 0 ? 'a-add' : `sec-name-${at}`).focus();
  }
  // True when the name is taken over. It joins the order on the screen, and is kept with it at Done.
  function keepName() {
    const { at, text } = arr.edit, err = L.nameTrouble(arr.lay, at, text);
    if (err) { arr.edit.err = err; showErr('sec-err', err); $('sec-input').focus(); return false; }
    arr.lay = at < 0 ? L.addSection(arr.lay, text) : L.renameSection(arr.lay, at, text);
    arr.edit = null;
    const now = at < 0 ? arr.lay.length - 1 : at, { name } = arr.lay[now];
    changed(`sec-name-${now}`);
    if ($(`sec-up-${now}`)) $(`sec-up-${now}`).closest('.grp').scrollIntoView({ block: 'center' });
    say(at < 0 ? `Section ${name} added. Drag tiles into it.` : `Section renamed to ${name}.`);
    return true;
  }
  $('a-add').addEventListener('click', () => { if (arr && !arr.saving) openName(-1, ''); });

  // The grid. Every section has cells for a row more than it uses, or one cell more on a narrow
  // screen, so there is always room for another plate and the grid stays put while one is moved.
  function drawArranging() {
    const box = clear($('a-list'));
    arr.lay.forEach((s, at) => {
      const grp = el('div', 'grp x' + s.across), head = el('div', 'ahead'), set = el('div', 'set cells');
      const size = s.rows.flat().length;
      if (arr.edit && arr.edit.at === at) add(head, nameBox());
      else {
        add(head, el('h2', null, s.name), !size && el('span', 'none', 'Shows once it has a tile'));
        // The board puts a new app in the section it names, so a section of the board's keeps its name.
        // One he made he can rename, and take away while it is empty.
        if (!arr.given.has(s.name)) {
          add(head, small(`sec-name-${at}`, 'Rename', `Rename ${s.name}`, () => openName(at, s.name)));
          if (!size) add(head, small(`sec-off-${at}`, 'Remove', `Remove ${s.name}`, () => { arr.lay = L.removeSection(arr.lay, at); arr.edit = null; changed('a-add'); say(`${s.name} removed.`); }));
        }
      }
      [[-1, '\u2191', 'up'], [1, '\u2193', 'down']].forEach(([by, sign, word]) => {
        const b = small(`sec-${word}-${at}`, sign, `Move ${s.name} ${word}`, () => {
          arr.lay = L.moveSection(arr.lay, at, by);
          if (arr.edit && arr.edit.at >= 0) arr.edit = null;
          const now = at + by, end = now === 0 || now === arr.lay.length - 1;
          changed(end ? `sec-${by < 0 ? 'down' : 'up'}-${now}` : `sec-${word}-${now}`);
          say(`${s.name} is section ${now + 1} of ${arr.lay.length}.`);
          $(`sec-${word}-${now}`).closest('.grp').scrollIntoView({ block: 'nearest' });
        });
        b.disabled = b.disabled || !arr.lay[at + by];
        add(head, b);
      });
      const pickK = el('div', 'ks');
      pickK.setAttribute('role', 'group');
      pickK.setAttribute('aria-label', `${s.name}: tiles in a row`);
      add(pickK, el('span', null, 'In a row'));
      L.ACROSS.forEach((k) => {
        const b = el('button', null, String(k));
        b.type = 'button'; b.id = `k-${at}-${k}`; b.disabled = arr.saving;
        b.setAttribute('aria-pressed', String(k === s.across));
        b.addEventListener('click', () => { arr.lay = L.setAcross(arr.lay, at, k); changed(b.id); });
        add(pickK, b);
      });
      const n = WIDE.matches ? (s.rows.length + 1) * s.across : size + 1;
      for (let i = 0; i < n; i++) {
        const c = el('div', 'cell');
        Object.assign(c.dataset, WIDE.matches ? { s: at, r: Math.floor(i / s.across), c: i % s.across } : { s: at, i });
        add(set, c);
      }
      add(box, add(grp, add(head, pickK), set));
    });
    if (arr.edit && arr.edit.at < 0) add(box, add(el('div', 'grp'), add(el('div', 'ahead'), nameBox())));
    const plates = {};
    arr.lay.forEach((s) => s.rows.flat().forEach((id) => { plates[id] = plate(id); }));
    fill(arr.lay, plates);
    arr.plates = plates;
    const dirty = !L.sameLayout(arr.lay, arr.was);
    $('a-done').disabled = $('a-cancel').disabled = arr.saving;
    $('a-add').disabled = arr.saving || !!(arr.edit && arr.edit.at < 0);
    $('a-done').textContent = arr.saving ? 'Saving' : 'Done';
    $('a-hint').textContent = arr.saving ? 'Saving the order.' : dirty ? 'Not saved yet. Press Done to keep this order.' : 'Drag a tile by its grip. It snaps into place.';
  }
  // Puts every plate in its cell. The one in his hand stays out: its cell is lit instead.
  function fill(lay, plates, held) {
    const cells = [...$('a-list').querySelectorAll('.cell')];
    const cellAt = {};
    cells.forEach((c) => { cellAt[WIDE.matches ? `${c.dataset.s}/${c.dataset.r}/${c.dataset.c}` : `${c.dataset.s}/${c.dataset.i}`] = c; c.classList.remove('here'); });
    lay.forEach((s, si) => {
      let i = 0;
      s.rows.forEach((row, r) => row.forEach((id, c) => {
        const cell = cellAt[WIDE.matches ? `${si}/${r}/${c}` : `${si}/${i}`];
        i++;
        if (!cell) return;
        if (id === held) cell.classList.add('here');
        else if (plates[id].parentNode !== cell) add(cell, plates[id]);
      }));
    });
  }
  // The same, with the plates that had to make room sliding to their new cells.
  function slide(lay, held) {
    const ids = Object.keys(arr.plates).filter((id) => id !== held);
    const before = ids.map((id) => arr.plates[id].getBoundingClientRect());
    fill(lay, arr.plates, held);
    if (calm()) return;
    ids.forEach((id, i) => {
      const p = arr.plates[id], now = p.getBoundingClientRect(), x = before[i].left - now.left, y = before[i].top - now.top;
      if ((x || y) && p.animate) p.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: 'none' }], { duration: 130, easing: 'ease-out' });
    });
  }
  // After every move: draw the grid afresh, keep the focus, and say where the tile went.
  function changed(focus, id) {
    arr.lay = L.tidy(arr.lay);
    showErr('a-bar-err', '');
    drawArranging();
    if (id) say(`${arr.names[id]}: ${placeText(id)}.`);
    if ($(focus)) $(focus).focus({ preventScroll: !!id });
  }

  // One pointer for mouse, pen and finger. A mouse can take the plate anywhere; a finger only by the
  // grip, so that a swipe over the plates still scrolls the page. The plate he takes stays in the page
  // unseen, and a copy follows his hand, since a touch dies with the element it began on.
  $('a-list').addEventListener('pointerdown', (e) => {
    if (!arr || arr.saving || arr.drag || !e.isPrimary || e.button) return;
    const p = e.target.closest('.plate');
    if (!p || (e.pointerType !== 'mouse' && !e.target.closest('.grip'))) return;
    arr.drag = { id: p.dataset.id, pointer: e.pointerId, plate: p, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, lift: null, to: arr.lay, frame: 0 };
    try { $('a-list').setPointerCapture(e.pointerId); } catch (err) { /* the pointer is already gone */ }
    if (e.pointerType === 'mouse') e.preventDefault();
  });
  function lift(d) {
    const r = d.plate.getBoundingClientRect();
    d.dx = d.x0 - r.left; d.dy = d.y0 - r.top;
    d.lift = d.plate.cloneNode(true);
    d.lift.classList.add('lift');
    d.lift.setAttribute('aria-hidden', 'true');
    d.lift.querySelector('.grip').removeAttribute('id');
    d.lift.style.width = r.width + 'px';
    d.lift.style.height = r.height + 'px';
    add(document.body, d.lift);
    d.plate.classList.add('held');
    slide(d.to, d.id);
    let last = performance.now();
    const step = (t) => { creep(d, Math.min(100, t - last) / 1000); last = t; d.frame = requestAnimationFrame(step); };
    d.frame = requestAnimationFrame(step);
  }
  // Near the top or bottom of the window the page scrolls by itself, faster nearer the edge: 200 to
  // 900 px a second, whatever the screen's own rate.
  function creep(d, seconds) {
    const top = $('tab-apps').getBoundingClientRect().bottom + 30, bottom = $('a-bar').getBoundingClientRect().top - 30;
    const by = d.y < top ? d.y - top : d.y > bottom ? d.y - bottom : 0;
    if (!by) { d.carry = 0; return; }
    const at = window.scrollY;
    // whole pixels only: a fast screen asks for less than one at a time, so the rest is kept for later
    d.carry = (d.carry || 0) + Math.sign(by) * Math.min(900, 200 + 12 * Math.abs(by)) * Math.max(0, seconds);
    const whole = Math.trunc(d.carry);
    d.carry -= whole;
    window.scrollTo(0, at + whole);
    if (window.scrollY !== at) aim(d);
  }
  // The cell nearest to his hand, going by the grid and never by where the plates are at the moment.
  // With one tile across, the plate in his hand only goes up and down.
  function aim(d) {
    d.lift.style.transform = `translate(${(WIDE.matches || flowCols() > 1 ? d.x : d.x0) - d.dx}px,${d.y - d.dy}px)`;
    let best = null, least = Infinity;
    $('a-list').querySelectorAll('.cell').forEach((c) => {
      const r = c.getBoundingClientRect();
      const far = Math.hypot(Math.max(r.left - d.x, 0, d.x - r.right), Math.max(r.top - d.y, 0, d.y - r.bottom));
      if (far < least) { least = far; best = c; }
    });
    if (!best || best === d.cell) return;
    d.cell = best;
    const { s, r, c, i } = best.dataset;
    const to = WIDE.matches ? L.moveTo(arr.lay, d.id, +s, +r, +c) : L.moveToPlace(arr.lay, d.id, +s, +i);
    if (L.sameLayout(to, d.to)) return;
    d.to = to;
    slide(to, d.id);
  }
  function dropDrag() {
    const d = arr && arr.drag;
    if (!d) return null;
    arr.drag = null;
    if (d.frame) cancelAnimationFrame(d.frame);
    if (d.lift) d.lift.remove();
    try { $('a-list').releasePointerCapture(d.pointer); } catch (e) { /* already let go */ }
    return d;
  }
  $('a-list').addEventListener('pointermove', (e) => {
    const d = arr && arr.drag;
    if (!d || e.pointerId !== d.pointer) return;
    d.x = e.clientX; d.y = e.clientY;
    if (!d.lift) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < 4) return;
      lift(d);
    }
    aim(d);
  });
  // The drop, or a drag broken off (Escape, a call coming in, a second window size): then it goes back.
  function endDrag(keep) {
    const d = dropDrag();
    if (!d || !d.lift) return;
    const from = d.lift.style.transform;
    if (keep) arr.lay = d.to;
    changed('grip-' + d.id, d.id);
    const p = arr.plates[d.id], r = p.getBoundingClientRect(), m = /translate\((-?[\d.]+)px, ?(-?[\d.]+)px\)/.exec(from);
    if (m && p.animate && !calm()) p.animate([{ transform: `translate(${m[1] - r.left}px,${m[2] - r.top}px)` }, { transform: 'none' }], { duration: 130, easing: 'ease-out' });
  }
  $('a-list').addEventListener('pointerup', (e) => { if (arr && arr.drag && e.pointerId === arr.drag.pointer) endDrag(true); });
  $('a-list').addEventListener('pointercancel', (e) => { if (arr && arr.drag && e.pointerId === arr.drag.pointer) endDrag(false); });
  $('a-list').addEventListener('contextmenu', (e) => { if (arr && e.target.closest('.plate')) e.preventDefault(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && arr && arr.drag) endDrag(false); });
  $('a-list').addEventListener('keydown', (e) => {
    const grip = arr && !arr.saving && !arr.drag && /^Arrow/.test(e.key) && e.target.closest('.grip');
    if (!grip) return;
    e.preventDefault();
    const id = grip.closest('.plate').dataset.id, lay = L.moveByKey(arr.lay, id, e.key, WIDE.matches ? 0 : flowCols());
    if (!lay) { say(`${arr.names[id]} can't go further that way.`); return; }
    arr.lay = lay;
    changed(grip.id, id);
    $(grip.id).scrollIntoView({ block: 'nearest' });
  });
  // Turning the phone or changing the window: the grid is another one now.
  if (WIDE.addEventListener) WIDE.addEventListener('change', () => { if (arr) { endDrag(false); drawArranging(); } });
  window.addEventListener('beforeunload', (e) => { if (arr && !L.sameLayout(arr.lay, arr.was)) e.preventDefault(); });

  $('a-cancel').addEventListener('click', () => { stopArranging(); drawApps(); if ($('a-arrange')) $('a-arrange').focus(); });
  // Only the board's own answer counts as saved. Until then the grid stays open with his order in it.
  $('a-done').addEventListener('click', async () => {
    if (!arr || arr.saving) return;
    endDrag(true);
    // A name still in its box counts: nothing he typed is lost, and one that can't be used stops here.
    if (arr.edit && arr.edit.text.trim()) { if (!keepName()) { $('sec-input').scrollIntoView({ block: 'center' }); return; } } else arr.edit = null;
    const mine = arr;
    if (!L.sameLayout(mine.lay, mine.was)) {
      mine.saving = true;
      showErr('a-bar-err', '');
      drawArranging();
      let kept = null, late;
      try {
        kept = await Promise.race([rpc('board_apps_arrange', { p_layout: mine.lay }), new Promise((_, no) => { late = setTimeout(() => no(new Error('no answer')), SAVE_MS); })]);
        if (!Array.isArray(kept) || !L.sameLayout(kept, mine.lay)) throw new Error('not kept');
      } catch (e) {
        if (arr !== mine) return; // signed out meanwhile
        if (notAllowed(e)) { await refused(); return; }
        mine.saving = false;
        drawArranging();
        showErr('a-bar-err', 'Not saved. Your order is still here: press Done to try again.');
        return;
      } finally { clearTimeout(late); }
      if (arr !== mine) return;
      arranged++; // a read that set out before this has the old order in it
      appsData = { ...appsData, layout: kept };
      orderSaved = true;
    }
    stopArranging();
    drawApps();
    if ($('a-arrange')) $('a-arrange').focus();
  });

  // ---------- Progress tab ----------
  // A card for each project, with its matters on it: one thing each, signed by the chat that wrote it. Drop
  // moves a matter to the Dropped section at once, Done to the Done section, and the others on the card
  // stay. The Undo bar takes either back. Put back in those sections does the same later on. The board
  // keeps the press for the chat that wrote it. Only the board's own answer moves anything, so a
  // press that was not kept leaves it where it was.
  //   press   what is being saved, or null: { key }. One at a time, so no answer can overtake another.
  //   trouble the press that failed: { key, text }, shown on that card until the next press
  //   pressed counts the answers, so a read that set out before one can't bring the old cards back
  let press = null, trouble = null, pressed = 0, undo = null, undoTimer = null;
  const HOW = {
    done: { word: 'Done', busy: 'Saving', label: 'Mark as done', said: 'Done', lost: 'Not marked done', say: 'marked done. It is in the Done section.' },
    drop: { word: 'Drop', busy: 'Dropping', label: 'Drop', said: 'Dropped', lost: 'Not dropped', say: 'dropped. It is in the Dropped section.' },
  };
  const howOf = (x) => (x.done ? 'done' : 'drop'), listOf = (v, how) => (how === 'done' ? v.done : v.dropped);
  const pressKey = (how, m) => `${how}-${m.key}`, backKey = (x) => 'back-' + x.id;
  function hideUndo() { clearTimeout(undoTimer); undo = null; $('p-bar').hidden = true; document.body.classList.remove('undoing'); }
  function showUndo(x) {
    hideUndo();
    undo = x;
    $('p-said').textContent = `${HOW[howOf(x)].said}: ${x.area.name}`;
    $('p-bar').hidden = false;
    document.body.classList.add('undoing');
    undoTimer = setTimeout(hideUndo, UNDO_MS);
  }
  // Sends one press and gives the new view, or null when it was not kept.
  async function send(key, fn, args, kept, lost) {
    if (press) return null;
    press = { key }; trouble = null;
    drawProgress();
    let v = null, late, text = 'The board did not answer. Try again.';
    const mine = press;
    try {
      const res = await Promise.race([rpc(fn, args), new Promise((_, no) => { late = setTimeout(() => no(new Error('no answer')), SAVE_MS); })]);
      if (press !== mine) return null; // signed out meanwhile
      if (!res || !Array.isArray(res.cards)) throw new Error('no cards');
      pressed++;
      progressRows = res.cards; progressAt = Date.now(); cut.progress = false;
      showErr('p-err', '');
      const got = L.progressView(progressRows, Date.now());
      if (res.ok && kept(got)) v = got; else text = lost;
    } catch (e) {
      if (press !== mine) return null;
      if (notAllowed(e)) { await refused(); return null; }
    } finally { clearTimeout(late); }
    press = null;
    if (!v) trouble = { key, text };
    drawProgress();
    drawApps();
    if (!v && $(key)) $(key).focus({ preventScroll: true });
    return v;
  }
  // Done or Drop, on one matter of a live card.
  async function putAway(r, m, how) {
    const mine = (v) => listOf(v, how).find((x) => !x.back && x.keys.includes(m.key));
    const v = await send(pressKey(how, m), 'board_press', { p_card: r.id, p_project: m.project, p_text: m.raw, p_done: how === 'done' }, mine, `${HOW[how].lost}: this card has just changed. Read it again first.`);
    if (!v) return;
    showUndo(mine(v));
    $('p-say').textContent = `${r.name} ${HOW[how].say}`;
    $('p-undo').focus({ preventScroll: true });
  }
  async function putBack(x, key) {
    const v = await send(key, 'board_drop_back', { p_id: x.id }, (got) => !listOf(got, howOf(x)).some((y) => y.id === x.id), 'Not put back. Try again.');
    if (!v) return;
    if (undo && undo.id === x.id) hideUndo();
    const back = x.keys.map((k) => $(pressKey(howOf(x), { key: k }))).find(Boolean);
    $('p-say').textContent = `${x.area.name} put back.`;
    if (back) { back.focus({ preventScroll: true }); back.closest('.matter, .row').scrollIntoView({ block: 'nearest' }); } else $(x.done ? 'p-done-h' : 'p-dropped-h').focus({ preventScroll: true });
  }
  $('p-undo').addEventListener('click', () => { if (undo && !press) { clearTimeout(undoTimer); putBack(undo, 'p-undo'); } });
  // A small push-button for one of the two presses.
  function pressButton(key, word, busyWord, label, go) {
    const b = el('button', null, press && press.key === key ? busyWord : word);
    b.type = 'button'; b.id = key; b.disabled = !!press;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', go);
    return b;
  }
  function pressTrouble(key) {
    if (!trouble || trouble.key !== key) return null;
    const p = el('p', 'err', trouble.text);
    p.setAttribute('role', 'alert');
    return p;
  }
  function openButton(r) {
    if (!r.link) return null;
    const a = el('a', 'btn', r.state === 'needs_you' || r.state === 'blocked' ? 'Open channel to act' : 'Open channel');
    a.href = r.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.id = 'go-' + r.id;
    return a;
  }

  function drawProgress() {
    const now = Date.now();
    const v = L.progressView(progressRows || [], now);
    const focused = document.activeElement && $('panel-progress').contains(document.activeElement) ? document.activeElement.id : '';
    const dead = !progressRows || cut.progress;
    const ro = clear($('p-readouts'));
    add(ro,
      readout('Needs you', String(v.needs.length), v.needs.length ? L.whereText(v.needs) : 'Nothing waiting', lamp(v.needs.length ? 'r-need' : '', dead)),
      readout('Blocked', String(v.blocked.length), v.blocked.length ? L.whereText(v.blocked) : 'None', lamp(v.blocked.length ? 'r-block' : '', dead)),
      readout('Next date', v.next ? L.dstr(v.next.due) : 'None', v.next ? v.next.area.name : 'No dates set', lamp('', dead)));
    setCount('count-progress', v.needs.length, `${v.needs.length} need you`);

    const fresh = clear($('p-fresh'));
    fresh.append(Number.isFinite(v.latest) ? `Last change ${L.dt(v.latest)} (${L.ago(now - v.latest)} ago). ` : 'No updates yet. ');
    if (Number.isFinite(progressAt)) fresh.append(`Checked ${L.hstr(progressAt)} hrs.`);
    add(fresh, refreshButton());

    const list = clear($('p-live'));
    if (!v.live.length) add(list, el('p', 'empty', progressRows ? 'Nothing active.' : 'Loading.'));
    v.live.forEach((r) => add(list, r.matters.length > 1 ? manyRow(r, now) : oneRow(r, now)));
    const wrap = $('p-idle-wrap');
    wrap.hidden = !v.idle.length;
    $('p-idle-sum').textContent = `Show idle (${v.idle.length})`;
    const idle = clear($('p-idle'));
    v.idle.forEach((r) => add(idle, idleRow(r)));

    const fill = (id, rows) => { const box = clear($(id)); rows.forEach((x) => add(box, awayRow(x))); };
    $('p-done-wrap').hidden = !v.done.length;
    $('p-done-h').textContent = `Done (${v.done.length})`;
    fill('p-done', v.doneNow);
    $('p-done-over-wrap').hidden = !v.doneOver.length;
    $('p-done-over-sum').textContent = `Show earlier (${v.doneOver.length})`;
    fill('p-done-over', v.doneOver);
    $('p-dropped-wrap').hidden = !v.dropped.length;
    $('p-dropped-h').textContent = `Dropped (${v.dropped.length})`;
    fill('p-dropped', v.dropped);
    // The bar goes by itself when the press is gone, taken back elsewhere for one.
    if (undo && !press && !listOf(v, howOf(undo)).some((x) => x.id === undo.id)) hideUndo();
    $('p-undo').disabled = !!press;
    $('p-undo').textContent = press && press.key === 'p-undo' ? 'Putting back' : 'Undo';
    $('p-bar').querySelectorAll('.err').forEach((e) => e.remove());
    add($('p-bar'), pressTrouble('p-undo'));
    if (focused && $(focused) && document.activeElement !== $(focused)) $(focused).focus({ preventScroll: true });
  }
  // Which project a matter is about, on a card that covers several: the plate the Rig tab has for it.
  const aboutPlate = (project) => project && el('span', `ptag ${L.plateOf(project)}`, project);
  // A matter he dropped or marked done: switched off. While it is still on its card, its small text is here
  // too, since the press did not cover that text and it shows nowhere else.
  function awayRow(x) {
    const r = x.area, seen = Number.isFinite(x.seenAt);
    const row = el('article', 'row ' + (x.done ? 'done' : 'dropped'));
    add(row, add(el('div', 'top'), el('span', 'name', r.name), el('span', seen ? 'tag seen' : 'tag unseen', seen ? 'Seen' : 'Not seen yet')), aboutPlate(x.project));
    add(row, el('p', 'next', x.words));
    if (x.here && x.detail) add(row, el('p', 'detail', x.detail));
    const meta = el('div', 'meta');
    if (Number.isFinite(x.at)) add(meta, el('span', null, `${x.back ? 'Put back' : HOW[howOf(x)].said} ${L.dt(x.at)}`));
    if (x.source) add(meta, el('span', null, 'Posted by ' + x.source));
    if (seen) add(meta, el('span', null, `Seen by ${x.seenBy}, ${L.dt(x.seenAt)}`));
    add(row, meta);
    const key = backKey(x);
    const back = x.back ? null : pressButton(key, 'Put back', 'Putting back', `Put back: ${r.name}, ${x.words}`, () => putBack(x, key));
    if (x.back) add(row, el('p', 'detail', 'It shows again when its writer has read this, if it is still open.'));
    // The way in is on the card itself while anything of it is still live.
    return add(row, pressTrouble(key), add(el('div', 'acts'), x.here && r.pressed && openButton(r), back));
  }
  const head = (r, state) => add(el('div', 'top'), el('span', 'name', r.name), el('span', 'tag ' + state, L.STATE[state][0]));
  // The words of one matter, into a card or into its own part of one.
  function matterWords(box, r, m, now) {
    const stale = L.isStale(m, now), meta = el('div', 'meta');
    add(box, aboutPlate(m.project), m.text && el('p', 'next', m.text), m.detail && el('p', 'detail', m.detail));
    // A state that whose move it is does not tell, where the card's own tag says another.
    if (m.state !== r.state && m.state === 'blocked') add(meta, el('span', 'tag blocked', L.STATE.blocked[0]));
    if (m.whose) add(meta, el('span', 'who', m.whose === 'gary' ? 'Your move' : "Claude's move"));
    if (Number.isFinite(m.due)) add(meta, el('span', 'due', 'Due ' + L.dueText(m)));
    if (Number.isFinite(m.updated)) add(meta, el('span', stale ? 'old' : null, `Updated ${L.dt(m.updated)}` + (stale ? `, ${L.ago(now - m.updated)} ago` : '')));
    if (m.chat) add(meta, el('span', null, 'by ' + m.chat));
    return add(box, meta, pressTrouble(pressKey('done', m)), pressTrouble(pressKey('drop', m)));
  }
  function matterButtons(r, m) {
    if (!m.text) return [];
    return ['done', 'drop'].map((how) => {
      const b = pressButton(pressKey(how, m), HOW[how].word, HOW[how].busy, `${HOW[how].label}: ${r.name}, ${m.text}`, () => putAway(r, m, how));
      b.className = how === 'done' ? 'did' : 'let';
      return b;
    });
  }
  // A card with one matter is that matter, lit all over when it calls for him.
  function oneRow(r, now) {
    const m = r.matters[0], row = el('article', `row ${r.state}` + (L.isStale(m, now) ? ' old' : ''));
    const open = openButton(r), keys = matterButtons(r, m);
    matterWords(add(row, head(r, r.state)), r, m, now);
    return add(row, (open || keys.length) && add(el('div', 'acts'), open, ...keys));
  }
  // With several, the card is a plain plate and each matter a tile of its own in it, lit by its own state.
  function manyRow(r, now) {
    const row = add(el('article', 'row many'), head(r, r.state)), open = openButton(r);
    r.matters.forEach((m) => {
      const box = matterWords(el('div', `matter ${m.state}` + (L.isStale(m, now) ? ' old' : '')), r, m, now);
      add(row, add(box, add(el('div', 'acts'), ...matterButtons(r, m))));
    });
    return add(row, open && add(el('div', 'acts way'), open));
  }
  function idleRow(r) {
    const meta = add(el('div', 'meta'), Number.isFinite(r.updated) && el('span', null, `Updated ${L.dt(r.updated)}`), r.source && el('span', null, 'by ' + r.source)), open = openButton(r);
    return add(el('article', 'row idle'), head(r, 'idle'), r.next && el('p', 'next', r.next), r.detail && el('p', 'detail', r.detail), meta, open && add(el('div', 'acts'), open));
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
    const td = cell('Last seen alive');
    td.className = 'alive';
    const chip = (cls, words) => add(td, el('span', 'al a-' + cls, words));
    const line = (words) => add(td, el('small', null, words));
    if (a.kind === 'unknown') { chip('unknown', 'Unknown'); line('Sends no signal'); return td; }
    if (a.kind === 'fresh') { chip('fresh', L.agoText(clock - a.ts)); line(`${L.hstr(a.ts)} hrs${a.queued ? ', in the queue' : ''}`); }
    else { chip(a.kind, a.kind === 'lost' ? 'No sign of life' : a.silent || 'Rig not sending'); line(`Last seen ${L.dt(a.ts)}`); }
    if (a.progress) line(a.progress);
    return td;
  }
  // The bar of a running row (Gary, 30/12/26: "for the job in the baton can i have a job progress bar"),
  // under its name. Two kinds that can't be taken for each other: blocks for the steps a job counts, a
  // thin striped scale for booked time. The words under it say all of it, so the drawing is hidden from
  // a screen reader. Up to MOST_BLOCKS steps have a block each, more are drawn as one length.
  const MOST_BLOCKS = 12;
  function drawBar(b, progress, who, now) {
    const lane = el('span', `lane b-${b.kind}${b.past ? ' b-past' : ''}`);
    lane.setAttribute('aria-hidden', 'true');
    const part = (cls, size) => { if (size > 0) add(lane, el('i', cls)).lastChild.style.flexGrow = String(size); };
    if (b.kind === 'time') { part('used', b.used); part('left', b.left); part('over', b.over); }
    else if (b.of > MOST_BLOCKS) { part('done', b.done); part('doing', b.doing); part('left', b.left); }
    else ['done', 'doing', 'left'].forEach((k) => { for (let i = 0; i < b[k]; i++) part(k, 1); });
    const [say, note] = L.barWords(b, progress, who, now);
    return add(el('span', 'prog' + (Number.isFinite(b.at) ? ' p-off' : '')), lane, el('b', null, say), el('small', null, note));
  }
  // The parts of a table in sections, cols is how many columns it has.
  function tableParts(cols) {
    const wide = (tag, cls, ...kids) => { const c = add(el(tag, cls), ...kids); c.colSpan = cols; return c; };
    const head = (...kids) => { const h = wide('th', null, ...kids); h.scope = 'rowgroup'; return add(el('tr', 'sec'), h); };
    return {
      section(id, name, count) {
        const body = add(el('tbody'), head(el('span', 'sec-n', name), el('span', 'sec-c', count)));
        body.id = id;
        return body;
      },
      says: (body, words, cls) => add(body, add(el('tr', 'says'), wide('td', cls, document.createTextNode(words)))),
      // A section that folds under its own heading. more stands after the count, is says whether it is
      // open and keep gets each change, so it stays as he left it over a redraw.
      fold(id, name, count, more, is, keep) {
        const b = el('button', 'fold'), body = el('tbody');
        b.type = 'button'; b.id = id + '-sum'; body.id = id;
        b.setAttribute('aria-controls', id);
        add(b, el('span', 'sec-n', name), el('span', 'sec-c', count), more, el('span', 'sec-s'));
        const set = (open) => { body.hidden = !open; b.setAttribute('aria-expanded', String(open)); b.lastChild.textContent = open ? 'Hide' : 'Show'; };
        b.addEventListener('click', () => { const open = body.hidden; keep(open); set(open); });
        set(is);
        return [add(el('tbody'), head(b)), body];
      },
    };
  }
  // One table for jobs and Claude sessions (Gary, 25/12/26), the model's own sessions among the jobs
  // since 01/01/27 ("U can combine them"), in three sections since 26/12/26:
  // Baton and Queued always open, Finished folded until he opens it. Rows as L.rigRows gives them.
  // ctx has the live bookings, their overlaps, the time and alive, which gives a booking's aliveOf
  // result. An ended row gets no alive, and its Last seen cell stays empty.
  const COLUMNS = ['Project', 'Job or session', 'Holds', 'Booked at', 'Start', 'Expected end', 'Actual end', 'Status', 'Last seen alive', 'Free in', 'Needs you'];
  let doneOpen = false;
  function rigTable(rows, idle, ctx) {
    const { section, says, fold } = tableParts(COLUMNS.length);
    const draw = (body, list, c) => list.forEach((r) => add(body, r.b ? jobRow(r.b, c, r.with || []) : r.m ? modelRow(r.m, c) : sessionRow(r.s, c, r)));

    const n = rows.running;
    const baton = section('r-baton', 'Baton', L.runningText(n, ctx.quiet));
    if (ctx.dead) baton.className = 'off';
    if (!(n.jobs + n.sessions + n.lost + n.stale)) says(baton, ctx.quiet ? 'Nothing was running when the rig last sent.' : ctx.loose ? 'No booked job is running.' : 'Nothing is running now.');
    draw(baton, rows.baton, { ...ctx, inBaton: true });
    const queued = section('r-queued', 'Queued', `${rows.waiting} waiting`);
    idle.forEach((w) => says(queued, w.words, w.late ? 'late' : null));
    draw(queued, rows.queued, ctx);
    const tbl = add(el('table', 'stack'), add(el('thead'), add(el('tr'), ...COLUMNS.map((h) => el('th', null, h)))), baton, queued);
    if (!rows.done.length) return tbl;

    const [head, done] = fold('r-done', 'Finished', `${rows.done.length}${rows.failed ? `, ${rows.failed} failed` : ''}${rows.needs ? ', ' : ''}`,
      rows.needs ? el('span', 'sec-y', `${rows.needs} need${rows.needs === 1 ? 's' : ''} you`) : null, doneOpen, (open) => { doneOpen = open; });
    draw(done, rows.done, { ...ctx, clashes: [], alive: null });
    return add(tbl, head, done);
  }
  const projectCell = (p) => cell('Project', el('span', 'ptag ' + L.plateOf(p), L.pname(p)));
  // mine: the sessions that name this running job. They share its row, each fact in its own column
  // with the session's name in front, so nothing of them is dropped and nothing reads as waiting.
  function jobRow(b, { shown, clashes, now, alive, inBaton, dead, known }, mine) {
    const start = Number.isFinite(b.started) ? b.started : b.planned;
    // A session of the model in this booking: its words, while the booking is open and it is too.
    const m = b.m, on = !!m && !m.over && b.status === 'running', says = on ? L.modelSays(m, alive.clock) : null;
    const actual = timeCell('Actual end', L.actualEnd(b));
    if (L.live(b.status)) add(actual, el('span', 'muted', 'Not yet'));
    else if (b.status === 'cancelled') add(actual, document.createTextNode(' '), el('small', null, 'cancelled'));
    const ended = m && m.how && b.status === 'done';
    const st = cell('Status', el('span', 'st s-' + b.status + (says && m.sure && m.status === 'idle' ? ' s-quiet' : ''), ended ? m.word : (says && says.word) || L.STATUS_WORD[b.status]));
    if (m) st.className = 'words';
    if (says && says.line) add(st, el('small', 'keeps', says.line));
    if (m && m.over && L.live(b.status)) add(st, el('small', null, `The ${m.kind.toLowerCase()} has ended, its booking has not`));
    if (b.status === 'failed') { st.className = 'words'; add(st, el('small', null, b.rc ? `Exit code ${b.rc}` : 'It ended with an error')); }
    if (m && m.how && b.status === 'cancelled') add(st, el('small', null, m.word));
    const waits = L.waitsOnGary(b) ? ['you'] : L.jobWaits(b, shown, callIt);
    if (waits.length) { st.className = 'words'; add(st, el('small', null, `Waits for ${waits.join(', ')}`)); }
    clashes.filter((c) => c.a === b || c.b === b).forEach((c) => {
      const other = c.a === b ? c.b : c.a;
      add(st, el('span', 'warn', `Overlaps ${callIt(other)}`));
    });
    const asks = mine.filter((s) => s.needs);
    let needs;
    if (asks.length) {
      needs = add(el('span', 'needs ask'), el('b', null, 'Yes'), el('small', null, asks.map((s) => s.session).join(', ')));
      if (b.needs === 'approve' && Number.isFinite(b.approved)) add(needs, el('small', null, `Approved ${L.dt(b.approved)}`));
    } else if (L.waitsOnGary(b)) {
      needs = add(el('span', 'needs ask'), el('b', null, b.needs === 'approve' ? 'Approve' : 'Start'));
    } else if (b.needs === 'approve' && Number.isFinite(b.approved)) {
      needs = add(el('span', 'needs'), document.createTextNode('No'), el('small', null, `Approved ${L.dt(b.approved)}`));
    } else {
      needs = el('span', 'needs muted', 'No');
    }
    const name = cell('Job', el('span', 'job', m ? m.kind : b.job));
    if (m) { name.className = 'words'; add(name, el('small', null, [m.from, b.job].filter(Boolean).join(', '))); }
    const begun = timeCell(b.started ? 'Started' : 'Start', start);
    const sign = alive ? alive.of(b) : {};
    // A chat's slot on the board is a formality, so its time gets no bar.
    const bar = inBaton && L.barOf({ ...sign, start: b.started, end: m && m.chat ? NaN : b.eta, clock: alive.clock, dead, known });
    if (bar) { name.className = 'words'; add(name, drawBar(bar, sign.progress, m ? m.kind.toLowerCase() : 'job', now)); }
    // A count that has its bar stands there, and not here a second time.
    const seen = alive ? aliveCell(bar && bar.kind === 'steps' ? { ...sign, progress: '' } : sign, alive.clock) : cell('Last seen alive');
    if (!alive && m && m.progress) add(name, el('small', null, m.progress));
    // Until when: what the session says, else the booking's own end. A chat has none, unless it is quiet.
    const open = on && m.chat && !Number.isFinite(says.until), until = says && Number.isFinite(says.until) ? says.until : b.eta;
    const due = timeCell('Expected end', open ? NaN : until), [freeIn, late] = L.freeIn({ ...b, eta: until }, now);
    const free = cell('Free in', open ? el('span', 'muted', 'Not fixed') : document.createTextNode(freeIn), late && el('small', null, late));
    if (late) free.className = 'words';
    if (open) add(due, el('span', 'muted', 'Not fixed'));
    if (mine.length) { name.className = 'words'; st.className = 'words wide'; }
    mine.forEach((s) => {
      const line = (td, words) => add(td, el('small', 'with', words));
      line(name, `${s.project === b.project ? '' : `${L.pname(s.project)}: `}${s.worker || 'Claude session'}, ${s.session}${s.step ? ` step ${s.step}` : ''}`);
      if (Number.isFinite(s.started)) line(begun, `${s.session} from ${L.hrs(s.started, now)}`);
      const since = Number.isFinite(s.since) ? ` since ${L.hrs(s.since, now)} (${L.dur(Math.max(0, alive.clock - s.since))})` : '';
      line(st, `${s.session} ${s.needs ? 'needs you' : s.state === 'running' ? 'working' : 'on this job'}${since}`);
      if (s.next) line(st, `${s.session}, open next: ${s.next}`);
      if (Number.isFinite(s.ts)) {
        const at = L.hrs(s.ts, now);
        line(seen, `${s.session} ` + (s.kind === 'fresh' ? `${L.agoText(alive.clock - s.ts)}, ${at}` : s.kind === 'lost' ? `no sign of life since ${at}` : s.kind ? `last seen ${at}` : `updated ${at}`));
      }
      if (s.progress) line(seen, `${s.session}: ${s.progress}`);
    });
    return add(el('tr'),
      projectCell(b.project),
      name,
      cell('Holds', document.createTextNode(b.holds.length ? b.holds.join(', ') : 'none listed')),
      timeCell('Booked at', b.claimTs),
      begun,
      due,
      actual,
      st,
      seen,
      free,
      cell('Needs you', needs));
  }
  const callIt = (b) => (b.m ? `the ${b.m.kind.toLowerCase()}` : b.job);
  // A session of the model with no booking on the board: one that waits for the rig or an ended one. The
  // rest of them are in the row of their booking (L.joinModels).
  function modelRow(s, { now, alive }) {
    const name = cell('Session', el('span', 'job', s.kind), el('small', null, [s.from, s.job || s.id].filter(Boolean).join(', ')));
    const st = cell('Status', el('span', 'st s-' + (s.how === 'error' ? 'failed' : s.over ? 'done' : 'booked'), s.how === 'error' ? L.STATUS_WORD.failed : s.word),
      el('small', null, s.how === 'error' ? 'It ended with an error' : s.over ? (s.how ? '' : 'How was not given') : s.status === 'waiting' ? 'Gave the rig to another job, goes on when it is free' : 'Not on the board yet'));
    name.className = st.className = 'words';
    if (s.over && s.progress) add(name, el('small', null, s.progress));
    const end = timeCell('Actual end', s.end);
    if (!s.over) add(end, el('span', 'muted', 'Not yet'));
    else if (!Number.isFinite(s.end)) add(end, el('span', 'muted', 'Not given'));
    return add(el('tr'),
      projectCell('localllm'), name, cell('Holds'), cell('Booked at'), timeCell('Started', s.start), timeCell('Expected end', s.until), end, st,
      alive && s.sign ? aliveCell({ kind: s.sign, ts: s.ts, progress: s.progress, silent: 'Not known now' }, alive.clock) : cell('Last seen alive'),
      cell('Free in'), cell('Needs you', el('span', 'needs muted', 'No')));
  }
  // A Claude session that runs on the rig with no window. It books nothing, so Holds, Booked at,
  // Expected end and Free in stay empty. Every string is drawn as text, never a link: "next" is
  // written by a session on the rig, not by this app. One that names its worker reads the worker
  // first, then the piece of work, and its status says who has the baton and since when.
  const SESSION_CHIP = { needs_gary: 'booked', queued: 'booked', waiting_job: 'booked', waiting_chat: 'booked', running: 'running', finished: 'done', failed: 'stale' };
  function sessionRow(s, { now, alive, inBaton, dead, known }, { was, held }) {
    const line = (td, words) => words && add(td, el('small', null, words));
    const name = cell('Session', el('span', 'job', s.worker || s.session));
    if (s.worker) add(name, el('span', 'work', s.session + (s.step ? `, step ${s.step}` : '')));
    add(name, el('span', 'kind', 'Claude session'));
    if (!s.worker) line(name, s.step && `Step ${s.step}`);
    // It books no time, so only a count gives it a bar, and the count then stands there.
    const bar = inBaton && L.barOf({ ...s, clock: alive.clock, dead, known });
    if (bar) add(name, drawBar(bar, s.progress, 'session', now));
    const progress = bar ? '' : s.progress;
    const hasEnd = Number.isFinite(s.ended);
    const end = timeCell('Actual end', s.over ? s.ended : NaN);
    if (!s.over) add(end, el('span', 'muted', 'Not yet'));
    else if (!hasEnd) add(end, el('span', 'muted', 'Not given'));
    const st = cell('Status', held ? el('span', 'st s-booked', 'Waiting for a job') : el('span', 'st s-' + SESSION_CHIP[s.state], s.word));
    const who = s.worker && s.state === 'waiting_chat' ? '' : s.worker && s.state === 'needs_gary' ? 'For you: ' : s.over ? 'Waited for ' : 'Waits for ';
    // A job it names that is over is no longer waited for, and a line that is working never reads
    // as waiting.
    if (was) line(st, `${s.waitsFor} ${was.status === 'cancelled' ? 'cancelled' : 'ended'}${Number.isFinite(L.actualEnd(was)) ? ` ${L.hrs(L.actualEnd(was), now)}` : ''}`);
    else line(st, s.waitsFor && (s.state === 'running' && !held ? 'With ' : who) + s.waitsFor);
    // An ended session's since is the time it ended, which has its own column.
    if (Number.isFinite(s.since) && !(s.over && hasEnd && Math.abs(s.ended - s.since) < L.MIN)) {
      line(st, `Since ${L.hrs(s.since, now)}` + (alive && !s.over ? ` (${L.dur(Math.max(0, alive.clock - s.since))})` : ''));
    }
    if (s.late) add(st, el('span', 'warn', `Not started by ${L.hrs(s.startBy, now)}`));
    else line(st, Number.isFinite(s.startBy) && `Starts by ${L.hrs(s.startBy, now)}`);
    line(st, s.next && `${s.state === 'failed' ? 'Note' : 'Open next'}: ${s.next}`);
    // An ended session's Last seen stays empty: its progress goes under its step, and its last
    // sign of life under its status when that is not the time it ended.
    if (!alive) line(name, s.progress);
    if (!alive && Number.isFinite(s.ts) && !(hasEnd && Math.abs(s.ended - s.ts) < L.MIN)) line(st, `Last seen ${L.dt(s.ts)}`);
    name.className = 'words'; st.className = 'words wide';
    // A state with no process to sign for it only says when it last changed.
    let seen = cell('Last seen alive');
    if (alive && s.kind) seen = aliveCell({ kind: s.kind, ts: s.ts, progress }, alive.clock);
    else if (alive) { seen.className = 'alive'; line(seen, Number.isFinite(s.ts) && `Updated ${L.dt(s.ts)}`); line(seen, progress); }
    return add(el('tr', 'ses'),
      projectCell(s.project), name, cell('Holds'), cell('Booked at'),
      timeCell('Started', s.started),
      cell('Expected end'), end, st, seen, cell('Free in'),
      cell('Needs you', s.needs ? add(el('span', 'needs ask'), el('b', null, 'Yes')) : el('span', 'needs muted', 'No')));
  }
  function drawRig() {
    const now = Date.now();
    const lines = rigData && Array.isArray(rigData.lines) ? rigData.lines : [];
    const v = L.rigView(lines, now);
    // Signals are judged at the moment they were read, by the server's clock, so neither a phone
    // clock that is off nor a phone that lost its connection makes a live job look dead.
    const { readAt, signals, ses, last, quiet, dead, known } = L.rigState(rigData, rigAt, now, cut.rig);
    // The local model's own sessions, each in the row of its booking.
    const m = L.llmView(modelData, modelAt, now, cut.llm), models = L.joinModels(v, m);
    const clock = readAt + (Number.isFinite(rigAt) ? now - rigAt : 0);
    const alive = { of: (b) => { const a = L.aliveWith(L.aliveOf(b, signals), b.m); return a.kind === 'quiet' && !dead ? { ...a, silent: 'Not known now' } : a; }, clock };
    const rows = L.rigRows(v, ses, readAt, (b) => alive.of(b).kind === 'lost', models);
    // Who is on the rig now: one job by name, or how many and each of them under it.
    const on = v.holders.map((b) => {
      const a = alive.of(b);
      return { b, lost: a.kind === 'lost', seen: a.kind === 'fresh' ? `, seen ${L.agoText(alive.clock - a.ts)}` : a.kind === 'lost' ? ', no sign of life' : '' };
    });
    // Sessions book nothing, so the rig is free beside them, and the small text names them.
    const at = (quiet ? [] : rows.alone).map((s) => (s.worker ? `${s.worker} is on ${s.session}` : `Claude session ${s.session} is running`));
    // A session of the model that runs with no booking has the card all the same, so the rig is not called free.
    const loose = models.loose.length > 0;
    const title = (b) => (b.m ? b.m.kind : b.job);
    const says = on.length === 1 && on[0].b.m && !on[0].b.m.over ? L.modelSays(on[0].b.m, clock) : null;
    const nowOn = !on.length ? [loose ? 'Not known' : 'Free', [loose ? 'The model runs with no booking' : v.shown.length ? 'Next: ' + title(v.shown[0]) : 'Nothing booked', ...at]]
      : on.length === 1 ? [title(on[0].b), [L.pname(on[0].b.project) + on[0].seen, says && [says.word, says.line].filter(Boolean).join('. ')].filter(Boolean)]
        : [`${on.length} jobs`, on.map((o) => `${title(o.b)}, ${L.pname(o.b.project)}${o.seen}`)];
    const free = loose && !on.length ? ['Not known', 'The model runs with no booking'] : L.rigFree(v, now);
    const needs = [...v.needs.map((b) => b.job), ...ses.needs.map((s) => s.session)];
    const ro = clear($('r-readouts'));
    add(ro,
      readout('Rig now', ...nowOn, on.some((o) => o.lost) ? 'r-stop' : dead || (loose && !on.length) ? 'r-off' : on.length ? 'r-ok' : ''),
      readout('Free from', ...free, lamp('', dead)),
      readout('Needs you', String(needs.length), needs.join(', ') || 'Nothing waiting', lamp(needs.length ? 'r-need' : '', dead)));
    // The tab count is the rows of Baton and Queued, and the failures that need Gary.
    const nSes = ses.open.length;
    setCount('count-rig', rows.baton.length + rows.queued.length + rows.needs, `${v.shown.length} live booking${v.shown.length === 1 ? '' : 's'}`
      + (nSes ? `, ${nSes} Claude session${nSes === 1 ? '' : 's'}` : '') + `, ${needs.length} waiting on you`, needs.length > 0);

    const fresh = clear($('r-fresh'));
    fresh.append(Number.isFinite(last) ? `Rig sent the board ${L.dt(last)} (${L.ago(now - last)} ago). ` : '');
    if (Number.isFinite(rigAt)) fresh.append(`Checked ${L.hstr(rigAt)} hrs.`);
    add(fresh, refreshButton());

    // D: and E: free space, sent by the rig with each push (null = not read or not sent yet).
    const w = (rigData && rigData.writer) || {};
    const disks = clear($('r-disks'));
    const sent = Number.isFinite(last) ? `Sent ${L.hstr(last)} hrs, ${L.dstr(last)}` : 'Not sent yet';
    [['D: free', w.free_d_gb], ['E: free', w.free_e_gb]].forEach(([label, gb]) => {
      const m = L.diskMark(gb);
      const old = m === 'none' || !!cut.rig || !Number.isFinite(last) || now - last > L.WRITER_QUIET;
      const box = readout(label, L.diskText(gb), L.DISK_WORD[m] || sent, [m === 'stop' ? 'r-stop' : m === 'warn' ? 'r-warn' : '', old ? 'r-off' : ''].filter(Boolean).join(' '));
      box.insertBefore(dial(gb, old), box.children[1]);
      add(disks, box);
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
    } else if (m.quiet) {
      add(note, add(el('div', 'note'), el('span', 'stamp', 'Note'),
        el('p', null, `The list of the model's own sessions last came ${L.dt(m.sent)}, and it should come every 5 minutes. The bookings still come, so who has the rig is right, but not what a chat or a task is doing now.`)));
    }
    if (loose) {
      add(note, add(el('div', 'note'), el('span', 'stamp', 'Note'),
        el('p', null, `${L.capital(L.countModels(models.loose))} of the model say${models.loose.length === 1 ? 's' : ''} it runs, but no job on the rig has started for it. That should not happen, since each books the rig first.`)));
    }

    // One small line for each worker with nothing in hand, or whose looks have stopped.
    const idle = L.workersView(rigData, readAt, ses).map((w) => {
      const last = L.hrs(w.ts, now);
      return { late: w.kind === 'stopped',
        words: w.kind === 'idle' ? `${w.worker} idle, last looked ${last}`
          : w.kind === 'quiet' ? `${w.worker} last looked ${last}. The rig has stopped sending, so the board can't tell if it is idle.`
            : `${w.worker} has not looked for work since ${last}${w.queued ? ', so its queued work may not start' : ''}.` };
    });

    const box = $('r-table');
    const focused = document.activeElement && document.activeElement.id === 'r-done-sum';
    clear(box);
    if (rigData) {
      const tbl = rigTable(rows, idle, { shown: v.shown, clashes: v.clashes, now, alive, quiet, dead, known, loose });
      add(box, tbl,
        el('p', 'fresh', 'Last seen alive means the job or session was open then, not that it is getting anywhere. Unknown means it sends no signal, not that it has stopped.'));
      const key = [tbl.querySelector('.b-steps') ? 'In a bar of steps, the framed one is the step last named, taken as still in work.' : '', tbl.querySelector('.b-time') ? 'A striped bar is booked time, not work done.' : ''].filter(Boolean).join(' ');
      if (key) add(box, el('p', 'fresh', key));
      const words = [L.openText(models, m.dead), m.unread ? `${m.unread} session file${m.unread === 1 ? '' : 's'} of the model could not be read, so a chat or a task may show as a bare job.` : ''].filter(Boolean).join(' ');
      if (words) box.insertBefore(el('p', 'fresh', words), tbl.nextSibling);
      if (focused && $('r-done-sum')) $('r-done-sum').focus();
    } else add(box, el('p', 'empty', 'Loading.'));
    drawRails(m);
  }

  // ---------- the model's rails, at the foot of the Rig tab ----------
  // Is this browser the rig's own? No page can tell by itself: his laptop is a Windows computer too. So
  // he says it once, with a button that only Windows browsers show, and it is kept in this browser only.
  // Nothing secret hangs on it.
  const RIG_MARK = 'statusboard-this-is-the-rig';
  const onRig = () => { try { return L.onWindows(navigator.userAgent) && window.localStorage.getItem(RIG_MARK) === 'yes'; } catch (e) { return false; } };
  function markRig(yes) {
    try { if (yes) window.localStorage.setItem(RIG_MARK, 'yes'); else window.localStorage.removeItem(RIG_MARK); } catch (e) { /* not kept: it asks again */ }
    if (modelData) delete modelData.rails;
    drawRig();
    const to = $(yes ? 'r-rig-no' : 'r-rig-yes');
    if (to) to.focus();
    const read = () => (busy ? setTimeout(read, 300) : load());
    if (yes) read();
  }
  function rigButton(id, words, yes) {
    const b = el('button', 'btn', words);
    b.type = 'button';
    b.id = id;
    b.addEventListener('click', () => markRig(yes));
    return b;
  }
  // The model's rails as Local LLM's page last wrote them, on the rig only. Shown only: the switches come
  // with Local LLM's UI-6. With no fresh word from the rig none reads on or off.
  function railsTable(m) {
    const known = m.state === 'known', tbl = el('table', known ? 'rails' : 'rails off'), body = el('tbody');
    m.rows.forEach((r) => {
      const word = r.on === null ? 'Not given' : r.on ? 'On' : 'Off';
      const st = cell('State', known ? el('span', 'st ' + (r.on === null ? 's-cancelled' : r.on ? 's-running' : 's-off'), word) : el('span', 'al a-quiet', 'Not known'));
      if (known && Number.isFinite(r.since)) add(st, el('small', null, `Since ${L.dt(r.since)}`));
      if (!known && r.on !== null) add(st, el('small', null, `Was ${word.toLowerCase()}`));
      const name = el('th', null, r.name);
      name.scope = 'row';
      add(body, add(el('tr'), name, st));
    });
    return add(tbl, add(el('thead'), add(el('tr'), el('th', null, 'Rail'), el('th', null, 'State'))), body);
  }
  function drawRails(v) {
    const box = clear($('r-rails'));
    if (!modelData || !L.onWindows(navigator.userAgent)) return;
    const line = (words, ...more) => add(box, add(el('p', 'fresh', words), ...more));
    if (!onRig()) { line('The rails show on the rig only. ', rigButton('r-rig-yes', 'This is the rig', true)); return; }
    add(box, el('h2', 'y-h', "The model's rails"));
    const last = () => line('This browser is marked as the rig. ', rigButton('r-rig-no', 'Not the rig', false));
    if (!('rails' in modelData)) { line(cut.llm ? 'Could not be read just now.' : 'Loading.'); last(); return; }
    const m = L.llmRails(modelData, v);
    if (m.state === 'never') { line("The rig sends no rails now, so the board can't tell which are on."); last(); return; }
    line(m.state === 'known'
      ? `${m.on} on, ${m.off} off${m.missing ? `, ${m.missing} not given` : ''}. Written on the rig ${L.dt(m.written)}.`
      : `Not known now. Last written on the rig ${L.dt(m.written)}, and Local LLM's page writes them every 5 minutes while it runs.`);
    add(box, railsTable(m));
    if (m.always && m.state === 'known') line(`Always on: ${m.always.replace(/^always on:? */i, '')}`);
    if (m.other) line(`The rig names ${m.other} more that this board doesn't know yet.`);
    last();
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
    // News from before today is no fresh reading either: its counters and screens are off.
    const dead = !!(v.stale || cut.news);
    list.classList.toggle('off', !!v.stale);
    if (!v.has) {
      setCount('count-news', 0, 'No news yet');
      add(ro, readout('News run', 'None', 'Nothing sent yet', 'r-off'), readout('Sites read', '0', '', 'r-off'), readout('Breach watch', '0', '', 'r-off'));
      if (Number.isFinite(newsAt)) fresh.append(`Checked ${L.hstr(newsAt)} hrs.`);
      add(fresh, refreshButton());
      add(list, el('p', 'empty', newsData ? 'No news on the board yet. It fills once the rig sends news.json.' : 'Loading.'));
      return;
    }
    add(ro,
      readout('News run', Number.isFinite(v.runMs) ? L.dstr(v.runMs) : '?', v.start && v.end ? `${v.start} to ${v.end} hrs` : '', dead ? 'r-off' : 'r-ok'),
      readout('Sites read', `${v.read} of ${v.total}`, `${v.headlines} headline${v.headlines === 1 ? '' : 's'}`, dead ? 'r-off' : v.read < v.total ? 'r-block' : ''),
      readout('Breach watch', String(v.breach.length), v.breach[0] ? v.breach[0].title : 'Nothing flagged', lamp(v.breach.length ? 'r-need' : '', dead)));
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
    const dead = !relayData || cut.relay;
    add(clear($('y-readouts')),
      readout('To read', String(v.waiting), v.inbox.length ? `In ${plural(v.inbox.length, 'chat')}` : 'Nothing waiting', lamp(v.waiting ? 'r-need' : '', dead)),
      readout('Connections', String(v.connections), plural(v.names, 'name') + (v.alone ? `, ${v.alone} with none` : ''), lamp('', dead)),
      readout('Last message', v.last ? L.agoText(clock - v.last.at) : 'None', v.last ? `${v.last.from} to ${v.last.to}` : 'None kept', lamp('', dead)));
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
  // Tab counts. Progress counts areas that need Gary. Rig counts the rows of its open table,
  // shown in the needs-you colour only when one of them waits on Gary.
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
  // The panel clock, date and time in Singapore. It runs by itself, also while signed out: it looks
  // like a clock, so it may never stand still. When the board was read is said on each tab.
  function stamp() {
    const now = Date.now();
    const [day, time] = $('stamp').children;
    day.textContent = L.dstr(now);
    time.textContent = `${L.hstr(now)} hrs`;
  }
  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args);
    if (error) throw error;
    return data;
  }
  const notAllowed = (e) => e && (e.code === '42501' || /not allowed/i.test(e.message || ''));

  async function load() {
    if (busy) return;
    busy = true;
    const before = arranged, drops = pressed;
    try {
      const [p, r, n, y, a, m] = await Promise.allSettled([rpc('board_progress'), rpc('board_rig'), rpc('board_news'), rpc('board_relay'), rpc('board_apps'), rpc('board_llm', { p_rails: onRig() })]);
      if ([p, r, n].some((x) => x.status === 'rejected' && notAllowed(x.reason))) { await refused(); return; }
      Object.assign(cut, { progress: p.status !== 'fulfilled', rig: r.status !== 'fulfilled', news: n.status !== 'fulfilled', relay: y.status !== 'fulfilled', apps: a.status !== 'fulfilled', llm: m.status !== 'fulfilled' });
      // A read that set out before Drop or Done was kept has the old cards in it, and the answer to the press was newer.
      if (drops !== pressed) cut.progress = false;
      else if (p.status === 'fulfilled') { progressRows = Array.isArray(p.value) ? p.value : []; progressAt = Date.now(); showErr('p-err', ''); }
      else showErr('p-err', `Could not reach the board.${Number.isFinite(progressAt) ? ` Showing what was read at ${L.hstr(progressAt)} hrs.` : ''}`);
      if (r.status === 'fulfilled') { rigData = r.value || {}; rigAt = Date.now(); showErr('r-err', ''); }
      else showErr('r-err', `Could not reach the board.${Number.isFinite(rigAt) ? ` Showing what was read at ${L.hstr(rigAt)} hrs.` : ''}`);
      if (n.status === 'fulfilled') { newsData = n.value || {}; newsAt = Date.now(); showErr('n-err', ''); }
      else showErr('n-err', `Could not reach the board.${Number.isFinite(newsAt) ? ` Showing what was read at ${L.hstr(newsAt)} hrs.` : ''}`);
      if (a.status === 'fulfilled') {
        const read = a.value || {};
        appsData = before === arranged ? read : { ...read, layout: appsData.layout };
        orderSaved = orderSaved && before !== arranged;
        appsAt = Date.now(); showErr('a-err', '');
      }
      else showErr('a-err', `Could not read the list of apps.${Number.isFinite(appsAt) ? ` Showing what was read at ${L.hstr(appsAt)} hrs.` : ''}`);
      if (m.status === 'fulfilled') { modelData = m.value || {}; modelAt = Date.now(); showErr('r-merr', ''); }
      else showErr('r-merr', `Could not read the model's own sessions.${Number.isFinite(modelAt) ? ` Showing what was read at ${L.hstr(modelAt)} hrs.` : ''}`);
      // The relay's tables belong to another app: a fault there shows on its own tab and never signs anyone out.
      if (y.status === 'fulfilled') { relayData = y.value || {}; relayAt = Date.now(); showErr('y-err', ''); }
      else showErr('y-err', `Could not read the relay.${Number.isFinite(relayAt) ? ` Showing what was read at ${L.hstr(relayAt)} hrs.` : ''}`);
      drawApps();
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
  // The app opens on Apps, since its icon is the way in to all the others (Gary, 29/12/26). The tab
  // in use is kept for this window only, so a reload stays on it and a fresh start does not.
  const TABS = ['apps', 'progress', 'rig', 'news', 'relay'];
  function pick(name, focus) {
    TABS.forEach((t) => {
      const on = t === name;
      const tab = $('tab-' + t);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
      if (on && focus) tab.focus();
    });
    try { sessionStorage.setItem('sb-tab', name); } catch (e) { /* private mode */ }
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
    stopArranging();
    hideUndo();
    press = null; trouble = null;
    orderSaved = false;
    Object.keys(cut).forEach((t) => { delete cut[t]; });
    appsData = null; appsAt = NaN; progressRows = null; rigData = null; modelData = null; newsData = null; relayData = null; progressAt = NaN; rigAt = NaN; modelAt = NaN; newsAt = NaN; relayAt = NaN;
    $('y-find').value = '';
    $('app').hidden = true;
    $('signout').hidden = true;
    $('signin').hidden = false;
    $('who').textContent = "Gary's apps, projects, the shared rig, its own model, the rig news and the relay";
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
    let tab = 'apps';
    try { const was = sessionStorage.getItem('sb-tab'), s = was === 'llm' ? 'rig' : was; if (TABS.includes(s)) tab = s; } catch (e) { /* private mode */ }
    pick(tab);
    drawApps();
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
  document.addEventListener('visibilitychange', () => { stamp(); if (document.visibilityState === 'visible' && !$('app').hidden) load(); });

  // ---------- installable: service worker and update prompt ----------
  $('version').textContent = 'v' + APP_VERSION;
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      const offer = (w) => { if (w && navigator.serviceWorker.controller) { $('update').hidden = false; $('reload').onclick = () => (reg.waiting || w).postMessage('skip-waiting'); } };
      const watch = (w) => { if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); }); };
      if (reg.waiting) offer(reg.waiting);
      watch(reg.installing);
      reg.addEventListener('updatefound', () => watch(reg.installing));
      // The browser itself looks for a new version only when the page loads, and an installed app can stay
      // open for days. So it also looks each time he comes back, and every hour while it stays in view
      // (Gary's yes, 02/01/27). It only offers: nothing reloads by itself. A look that fails says nothing,
      // and the next time he comes back it is tried again.
      let looked = Date.now();
      const look = (gap) => {
        if (document.visibilityState !== 'visible') return;
        offer(reg.waiting);
        const now = Date.now(), since = now - looked;
        if (since >= 0 && since < gap) return;
        looked = now;
        Promise.resolve(reg.update()).catch(() => { looked = -Infinity; });
      };
      document.addEventListener('visibilitychange', () => look(LOOK_GAP_MS));
      setInterval(() => look(LOOK_GAP_MS), LOOK_MS);
    }).catch(() => { /* app still works without offline */ });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
  }

  // ---------- start ----------
  stamp();
  setInterval(stamp, CLOCK_MS);
  sb.auth.getSession().then(({ data }) => (data && data.session ? signedInView() : signedOutView()))
    .catch(() => signedOutView());
  window.__statusboard = { APP_VERSION };
})();
