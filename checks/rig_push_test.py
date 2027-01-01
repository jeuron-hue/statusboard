"""Tests for tools/rig_push.py (which lines it picks, how it reads the file, the free space it
adds), tools/rig_news.py (when it sends news.json), tools/rig_alive.py (which job signals, Claude
sessions and workers it sends and when) and tools/rig_line.py (the line it writes, keeps alive and
clears) and tools/rig_llm.py (which of the local model's sessions it sends, and that it can hold up
nothing else). No network: the send is replaced with a fake."""
import datetime as dt
import importlib.util
import io
import contextlib
import json
import os
import runpy
import shutil
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('rig_push', os.path.join(HERE, '..', 'tools', 'rig_push.py'))
rp = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(rp)
spec2 = importlib.util.spec_from_file_location('rig_news', os.path.join(HERE, '..', 'tools', 'rig_news.py'))
rn = importlib.util.module_from_spec(spec2)
spec2.loader.exec_module(rn)
spec3 = importlib.util.spec_from_file_location('rig_alive', os.path.join(HERE, '..', 'tools', 'rig_alive.py'))
ra = importlib.util.module_from_spec(spec3)
spec3.loader.exec_module(ra)
spec4 = importlib.util.spec_from_file_location('rig_line', os.path.join(HERE, '..', 'tools', 'rig_line.py'))
rl = importlib.util.module_from_spec(spec4)
spec4.loader.exec_module(rl)
sys.modules['rig_alive'] = ra  # rig_llm.py takes a few helpers from the file beside it
spec5 = importlib.util.spec_from_file_location('rig_llm', os.path.join(HERE, '..', 'tools', 'rig_llm.py'))
rm = importlib.util.module_from_spec(spec5)
spec5.loader.exec_module(rm)

NOW = dt.datetime(2026, 12, 15, 12, 0, tzinfo=dt.timezone.utc)


def iso(days):
    return (NOW + dt.timedelta(days=days)).isoformat()


class Pick(unittest.TestCase):
    def test_keeps_recent_and_open(self):
        lines = [
            {'project': 'a', 'job': 'old-done', 'event': 'claim', 'ts': iso(-20)},
            {'project': 'a', 'job': 'old-done', 'event': 'end', 'ts': iso(-19)},
            {'project': 'a', 'job': 'old-open', 'event': 'claim', 'ts': iso(-15)},
            {'project': 'b', 'job': 'new', 'event': 'claim', 'ts': iso(-1)},
            {'project': 'b', 'job': 'new', 'event': 'cancel', 'ts': iso(-0.5)},
        ]
        got = [(d['job'], d['event']) for d in rp.pick(lines, NOW)]
        self.assertEqual(got, [('old-open', 'claim'), ('new', 'claim'), ('new', 'cancel')])

    def test_caps_at_max_lines(self):
        lines = [{'project': 'p', 'job': f'j{i}', 'event': 'end', 'ts': iso(-1)} for i in range(2500)]
        got = rp.pick(lines, NOW)
        self.assertEqual(len(got), rp.MAX_LINES)
        self.assertEqual(got[-1]['job'], 'j2499')


class Read(unittest.TestCase):
    def test_skips_bad_lines_and_unknown_keys(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'claims.jsonl')
            with open(p, 'w', encoding='utf-8') as f:
                f.write(json.dumps({'project': 'a', 'job': 'j', 'event': 'claim', 'ts': '2026-12-15T15:21:30+08:00', 'holds': ['gpu'], 'note': 'x'}) + '\n')
                f.write('not json\n\n')
                f.write(json.dumps({'project': 'a', 'job': 'j', 'event': 'oops', 'ts': '2026-12-15T15:21:30+08:00'}) + '\n')
                f.write(json.dumps({'project': 'a', 'job': 'j', 'event': 'end', 'ts': 'yesterday'}) + '\n')
            lines, bad = rp.read_claims(p)
        self.assertEqual(bad, 3)
        self.assertEqual(lines, [{'project': 'a', 'job': 'j', 'event': 'claim', 'ts': '2026-12-15T15:21:30+08:00', 'holds': ['gpu']}])

    def test_exit_code_goes_along(self):
        base = {'project': 'a', 'event': 'end', 'ts': dt.datetime.now(dt.timezone.utc).isoformat()}
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'claims.jsonl')
            with open(p, 'w', encoding='utf-8') as f:
                for job, rc in (('ok', {'rc': 0}), ('bad', {'rc': 1}), ('none', {'rc': None}), ('old', {})):
                    f.write(json.dumps(dict(base, job=job, **rc)) + '\n')
            lines, bad = rp.read_claims(p)
            self.assertEqual(bad, 0)
            self.assertEqual([(x['job'], x.get('rc', 'no rc')) for x in lines], [('ok', 0), ('bad', 1), ('none', 'no rc'), ('old', 'no rc')])
            with open(os.path.join(d, 'rig-token.txt'), 'w') as f:
                f.write('t' * 43)
            out, sys.stdout = sys.stdout, io.StringIO()
            try:
                self.assertEqual(rp.main(['--claims', p, '--home', d, '--force', '--dry-run']), 0)
                shown = json.loads(sys.stdout.getvalue())
            finally:
                sys.stdout = out
        self.assertEqual((shown['ends'], shown['ends_with_rc'], shown['failed']), (4, 2, ['a/bad rc 1']))

    def test_fingerprint_is_sha256_hex(self):
        self.assertEqual(rp.fingerprint('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

    def test_needs_a_token(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(rp.main(['--home', d, '--claims', os.path.join(d, 'none.jsonl')]), 2)


class FreeSpace(unittest.TestCase):
    def setUp(self):
        self.posts, self.codes = [], []
        real = rp.post

        def fake(fields, timeout):
            self.posts.append(fields)
            if self.codes:
                raise rp.urllib.error.HTTPError('u', self.codes.pop(0), 'x', {}, io.BytesIO(b''))
            return {'new': 0}
        rp.post = fake
        self.addCleanup(setattr, rp, 'post', real)

    def test_push_carries_both_drives(self):
        rp.send('t', [], 'm')
        self.assertEqual(set(self.posts[0]), {'p_token', 'p_lines', 'p_file_mtime', 'p_free_d_gb', 'p_free_e_gb'})

    def test_older_database_gets_the_same_push_without_them(self):
        self.codes = [404]
        rp.send('t', [], 'm')
        self.assertEqual(self.posts[1], {'p_token': 't', 'p_lines': [], 'p_file_mtime': 'm'})

    def test_other_refusals_are_not_sent_twice(self):
        self.codes = [401]
        with self.assertRaises(rp.urllib.error.HTTPError):
            rp.send('t', [], 'm')
        self.assertEqual(len(self.posts), 1)

    def test_free_gb_is_none_for_a_missing_drive(self):
        self.assertIsNone(rp.free_gb(os.path.join(HERE, 'no-such-drive')))
        self.assertGreater(rp.free_gb(HERE), 0)


class Alive(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = tmp.name
        self.dir = os.path.join(self.home, 'alive')
        os.mkdir(self.dir)
        with open(os.path.join(self.home, 'rig-token.txt'), 'w', encoding='utf-8') as f:
            f.write('t' * 43 + '\n')
        self.ses_dir = os.path.join(self.home, 'sessions')  # made only by the session tests
        self.wk_dir = os.path.join(self.home, 'workers')  # made only by the worker test
        self.sent, self.sent_sessions, self.sent_workers, self.fail = [], [], [], False
        real_send, real_sleep = ra.send, ra.time.sleep

        def fake(token, kind, items, timeout=10):
            if self.fail in (True, kind['word']):
                raise ra.urllib.error.URLError('offline')
            {'jobs': self.sent, 'sessions': self.sent_sessions, 'workers': self.sent_workers}[kind['word']].append(items)
            return {kind['word']: len(items)}
        ra.send = fake
        ra.time.sleep = lambda s: None
        self.addCleanup(setattr, ra, 'send', real_send)
        self.addCleanup(setattr, ra.time, 'sleep', real_sleep)

    def write(self, name, minutes_ago=1, **over):
        ts = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))) - dt.timedelta(minutes=minutes_ago)
        d = dict({'project': 'localllm', 'job': name, 'state': 'running', 'ts': ts.isoformat()}, **over)
        with open(os.path.join(self.dir, f'localllm-{name}.json'), 'w', encoding='utf-8') as f:
            json.dump(d, f)
        return d

    def run_once(self, *extra):
        return ra.run(['--home', self.home, '--alive', self.dir, '--sessions', self.ses_dir, '--workers', self.wk_dir, *extra])

    def age_state(self, minutes):
        p = os.path.join(self.home, 'alive-push-state.json')
        s = ra.load_state(p)
        s['sent_at'] = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes)).isoformat()
        ra.save_state(p, s)

    def log_lines(self):
        try:
            with open(os.path.join(self.home, 'rig-push.log'), encoding='utf-8') as f:
                return f.read().splitlines()
        except OSError:
            return []

    def test_no_folder_sends_and_logs_nothing(self):
        os.rmdir(self.dir)
        self.assertEqual(self.run_once(), 1)
        self.assertEqual((self.sent, self.log_lines()), ([], []))

    def test_sends_on_change_and_only_then(self):
        a = self.write('a', progress='1 of 4 months')
        self.run_once()
        self.run_once()
        self.assertEqual(self.sent, [[a]])
        self.write('a', minutes_ago=0)
        self.run_once()
        self.assertEqual(len(self.sent), 2)

    def test_steady_send_every_5_minutes_even_when_a_job_died(self):
        self.write('dead', minutes_ago=60)
        self.run_once()
        self.age_state(4)
        self.run_once()
        self.assertEqual(len(self.sent), 1)
        self.age_state(5)
        self.run_once()
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(self.sent[0], self.sent[1])  # same old time: the page sees it age
        self.age_state(-30)  # the clock was set back
        self.run_once()
        self.assertEqual(len(self.sent), 3)

    def test_removed_file_clears(self):
        self.write('a')
        self.run_once()
        os.remove(os.path.join(self.dir, 'localllm-a.json'))
        self.run_once()
        self.assertEqual(self.sent[-1], [])

    def test_half_written_file_keeps_its_last_signal(self):
        a = self.write('a', minutes_ago=6)
        self.run_once()
        with open(os.path.join(self.dir, 'localllm-a.json'), 'w', encoding='utf-8') as f:
            f.write('{"project": "loc')
        self.assertEqual(self.run_once('--force'), 0)
        self.assertEqual(self.sent[-1], [a])

    def test_only_agreed_fields_and_sane_values(self):
        now = dt.datetime.now(dt.timezone.utc)
        ok = {'project': 'p', 'job': 'j', 'state': 'waiting', 'ts': now.isoformat()}
        self.assertEqual(ra.clean_job(dict(ok, note='x', progress=' 1 of\n4 \u0007months '), now), dict(ok, progress='1 of 4 months'))
        self.assertEqual(len(ra.clean_job(dict(ok, progress='y' * 90), now)['progress']), 60)
        for bad in ({'state': 'done'}, {'ts': '2026-12-24T17:00:00'}, {'ts': None}, {'job': ''}, {'project': 7},
                    {'ts': (now + dt.timedelta(hours=1)).isoformat()}):
            self.assertIsNone(ra.clean_job(dict(ok, **bad), now), bad)
        self.assertIsNone(ra.clean_job([ok], now))

    def test_other_files_are_ignored_and_a_bom_is_fine(self):
        a = self.write('a')
        with open(os.path.join(self.dir, 'localllm-b.json.tmp'), 'w', encoding='utf-8') as f:
            f.write('{')
        with open(os.path.join(self.dir, 'localllm-a.json'), 'w', encoding='utf-8-sig') as f:
            json.dump(a, f)
        self.run_once()
        self.assertEqual(self.sent, [[a]])

    def test_at_most_50_jobs_newest_first(self):
        for i in range(60):
            self.write(f'j{i}', minutes_ago=i)
        self.run_once()
        self.assertEqual([s['job'] for s in self.sent[0]], [f'j{i}' for i in range(50)])

    def test_failed_send_is_tried_again_and_logged_once(self):
        self.write('a')
        self.fail = True
        self.assertEqual(self.run_once(), 5)
        self.assertEqual(self.run_once(), 5)
        self.assertEqual(len(self.log_lines()), 1)
        self.fail = False
        self.assertEqual(self.run_once(), 0)
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(len(self.log_lines()), 2)
        self.write('a', minutes_ago=0)
        self.run_once()
        self.assertEqual(len(self.log_lines()), 2)  # a routine refresh is not news

    def test_run_safely_never_raises(self):
        real = ra.run
        ra.run = lambda argv=None: 1 / 0
        try:
            self.assertEqual(ra.run_safely(), 9)
        finally:
            ra.run = real


class Sessions(Alive):
    """The same rules for the second folder, plus what is special to sessions. Every job test
    above runs again here with a sessions folder present."""

    def setUp(self):
        super().setUp()
        os.mkdir(self.ses_dir)

    def session(self, name, minutes_ago=1, **over):
        ts = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))) - dt.timedelta(minutes=minutes_ago)
        d = dict({'project': 'localllm', 'session': name, 'state': 'running', 'ts': ts.isoformat()}, **over)
        with open(os.path.join(self.ses_dir, f'localllm-{name}.json'), 'w', encoding='utf-8') as f:
            json.dump(d, f)
        return d

    def log_lines(self):  # the job tests count only their own lines
        return [x for x in super().log_lines() if ' sessions: ' not in x]

    def test_no_folder_sends_and_logs_nothing(self):
        os.rmdir(self.ses_dir)
        super().test_no_folder_sends_and_logs_nothing()
        self.assertEqual(self.sent_sessions, [])

    def test_sessions_go_through_their_own_door(self):
        s = self.session('a', step='P2-S15', started='2026-12-24T17:00:00+08:00', progress='1 of 3', waits_for='vault', next='Read it')
        self.run_once()
        self.run_once()
        self.assertEqual((self.sent, self.sent_sessions), ([[]], [[s]]))
        os.remove(os.path.join(self.ses_dir, 'localllm-a.json'))
        self.run_once()
        self.assertEqual(self.sent_sessions[-1], [])
        self.assertEqual(ra.SESSIONS['rpc'], 'board_rig_sessions_push_token')

    def test_a_fault_in_one_set_does_not_hold_up_the_other(self):
        self.write('j')
        self.session('a')
        self.fail = 'jobs'
        self.assertEqual(self.run_once(), 5)
        self.assertEqual((len(self.sent), len(self.sent_sessions)), (0, 1))
        self.fail = 'sessions'
        self.assertEqual(self.run_once('--force'), 5)
        self.assertEqual((len(self.sent), len(self.sent_sessions)), (1, 1))

    def test_run_safely_tries_all(self):
        real, seen = ra.run, []

        def boom(argv=None, kinds=()):
            seen.extend(k['word'] for k in kinds)
            raise RuntimeError('x')
        real_home = ra.home_dir
        ra.run, ra.home_dir = boom, lambda: self.home
        try:
            self.assertEqual(ra.run_safely(), 9)
        finally:
            ra.run, ra.home_dir = real, real_home
        self.assertEqual(seen, ['jobs', 'sessions', 'workers'])

    def test_session_fields(self):
        now = dt.datetime.now(dt.timezone.utc)
        t = now.isoformat()
        ok = {'project': 'p', 'session': 's', 'state': 'finished', 'ts': t}
        for state in ('queued', 'running', 'waiting_job', 'waiting_chat', 'needs_gary', 'finished', 'failed'):
            self.assertEqual(ra.clean_session(dict(ok, state=state, note='x'), now), dict(ok, state=state))
        self.assertEqual(ra.clean_session(dict(ok, started=t, ended=t), now), dict(ok, started=t, ended=t))
        self.assertNotIn('ended', ra.clean_session(dict(ok, state='running', ended=t), now))
        # a bad started or ended drops that field, never the session
        self.assertEqual(ra.clean_session(dict(ok, started='yesterday', ended=(now + dt.timedelta(hours=1)).isoformat(), step=None, next=7), now), ok)
        cut = ra.clean_session(dict(ok, session='a' * 200, step='b' * 200, progress='c' * 200, waits_for='d' * 200, next='e\n' * 200), now)
        self.assertEqual([len(cut[k]) for k in ('session', 'step', 'progress', 'waits_for')], [60, 60, 60, 120])
        self.assertNotIn('\n', cut['next'])
        for bad in ({'state': 'waiting'}, {'session': ''}, {'ts': None}):
            self.assertIsNone(ra.clean_session(dict(ok, **bad), now), bad)

    def test_baton_fields(self):
        now = dt.datetime.now(dt.timezone.utc)
        t, later = now.isoformat(), (now + dt.timedelta(hours=1)).isoformat()
        ok = {'project': 'p', 'session': 's', 'state': 'queued', 'ts': t}
        full = dict(ok, worker='claude-rig', since=t, start_by=later, signs=False)
        self.assertEqual(ra.clean_session(full, now), full)
        # start_by is for a queued line only, and signs is sent only when it is really false
        self.assertEqual(ra.clean_session(dict(full, state='running', signs=True), now), dict(ok, state='running', worker='claude-rig', since=t))
        for v in (0, 'false', None):
            self.assertNotIn('signs', ra.clean_session(dict(ok, signs=v), now))
        # a bad value drops that field, never the line
        self.assertEqual(ra.clean_session(dict(ok, worker=7, since=later, start_by='1139'), now), ok)
        self.assertEqual(len(ra.clean_session(dict(ok, worker='w' * 90), now)['worker']), 40)

    def test_workers_go_through_their_own_door(self):
        os.mkdir(self.wk_dir)
        now = dt.datetime.now(dt.timezone.utc)
        w = {'project': 'localllm', 'worker': 'claude-rig', 'ts': now.isoformat(), 'next_look': (now + dt.timedelta(minutes=5)).isoformat()}
        with open(os.path.join(self.wk_dir, 'claude-rig.json'), 'w', encoding='utf-8') as f:
            json.dump(dict(w, state='idle'), f)
        self.run_once()
        self.run_once()
        self.assertEqual(self.sent_workers, [[w]])
        self.assertEqual(ra.WORKERS['rpc'], 'board_rig_workers_push_token')
        self.assertEqual(ra.clean_worker(dict(w, next_look='soon'), now), {k: w[k] for k in ('project', 'worker', 'ts')})
        for bad in ({'worker': ''}, {'ts': None}):
            self.assertIsNone(ra.clean_worker(dict(w, **bad), now))
        # a database without that door (HTTP 404) does not hold up the rest
        self.session('a')
        self.fail = 'workers'
        self.assertEqual(self.run_once('--force'), 5)
        self.assertEqual(self.sent_sessions[-1][0]['session'], 'a')

    def test_old_lines_are_cleared_through_rig_line_when_it_is_there(self):
        self.session('x', minutes_ago=3 * 1440, project='worldsim', state='finished')
        path = os.path.join(self.ses_dir, 'worldsim-x.json')
        os.rename(os.path.join(self.ses_dir, 'localllm-x.json'), path)
        real_home, had = ra.home_dir, sys.modules.pop('rig_line', None)
        ra.home_dir = lambda: self.home
        try:
            sys.modules['rig_line'] = None  # as when the file is not beside it
            ra.tidy_lines(self.ses_dir)
            self.assertTrue(os.path.exists(path))
            sys.modules['rig_line'] = rl
            ra.tidy_lines(self.ses_dir)
        finally:
            ra.home_dir = real_home
            sys.modules.pop('rig_line', None)
            if had:
                sys.modules['rig_line'] = had
        self.assertFalse(os.path.exists(path))

    def test_one_that_waits_on_gary_is_never_crowded_out(self):
        for i in range(60):
            self.session(f'done{i}', state='finished')
        self.session('gary', minutes_ago=5000, state='needs_gary')
        self.run_once()
        self.assertEqual(len(self.sent_sessions[0]), 50)
        self.assertEqual(self.sent_sessions[0][0]['session'], 'gary')


class Line(unittest.TestCase):
    """tools/rig_line.py: the line a World Sim thread or a hand-opened window writes."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = os.path.join(tmp.name, 'sessions')
        self.at = dt.datetime(2026, 12, 26, 11, 34, tzinfo=dt.timezone(dt.timedelta(hours=8)))
        for k in ('now', 'SIGN_EVERY'):
            self.addCleanup(setattr, rl, k, getattr(rl, k))
        rl.now = lambda: self.at

    def do(self, cmd, *args, session='rig-tidy', project='worldsim', want=0):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            rc = rl.main([cmd, '--folder', self.dir, '--project', project, '--session', session, *args])
        self.assertEqual(rc, want, out.getvalue())
        return out.getvalue()

    def line(self, name='worldsim-rig-tidy'):
        with open(os.path.join(self.dir, name + '.json'), encoding='utf-8') as f:
            return json.load(f)

    def later(self, minutes):
        self.at += dt.timedelta(minutes=minutes)
        return self.at.isoformat()

    def test_a_piece_of_work_from_queued_to_finished(self):
        t0 = self.at.isoformat()
        self.do('set', '--state', 'queued', '--start-by', '1139', '--step', '1')
        self.assertEqual(self.line(), {'project': 'worldsim', 'session': 'rig-tidy', 'worker': 'World Sim rig', 'step': '1', 'state': 'queued',
                                       'since': t0, 'start_by': '2026-12-26T11:39:00+08:00', 'ts': t0, 'signs': False})
        t1 = self.later(5)
        self.do('set', '--state', 'running', '--progress', '1 of 3')
        x = self.line()
        self.assertEqual((x['since'], x['started'], x['step'], x['progress'], x['signs']), (t1, t1, '1', '1 of 3', False))
        self.assertNotIn('start_by', x)
        t2 = self.later(5)
        self.do('set', '--state', 'running')  # no baton passed: since stays, ts moves
        self.assertEqual((self.line()['since'], self.line()['ts'], self.line()['progress']), (t1, t2, '1 of 3'))
        self.do('set', '--state', 'running', '--step', '2')
        self.assertNotIn('progress', self.line())  # it was about step 1
        t3 = self.later(5)
        self.do('set', '--state', 'waiting_chat', '--waits-for', 'Chat 39: read the result')
        x = self.line()
        self.assertEqual((x['since'], x['waits_for'], x['started']), (t3, 'Chat 39: read the result', t1))
        self.assertNotIn('signs', x)  # nothing is expected to sign for a chat
        t4 = self.later(5)
        self.do('set', '--state', 'finished', '--next', 'Chat 39')
        x = self.line()
        self.assertEqual((x['ended'], x['since'], x['started'], x['next']), (t4, t4, t1, 'Chat 39'))
        self.assertNotIn('waits_for', x)
        t5 = self.later(5)
        self.do('set', '--state', 'running')  # the same name again starts afresh
        x = self.line()
        self.assertEqual((x['started'], x['since']), (t5, t5))
        self.assertFalse({'ended', 'next'} & set(x))
        # what it writes is what the sender passes on
        self.assertEqual(ra.clean_session(x, self.at), x)
        self.assertEqual(os.listdir(self.dir), ['worldsim-rig-tidy.json'])

    def test_waiting_for_another_job_passes_the_baton(self):
        self.do('set', '--state', 'waiting_job', '--waits-for', 'worldsim/a')
        t0 = self.line()['since']
        self.later(5)
        self.do('set', '--state', 'waiting_job')
        self.assertEqual(self.line()['since'], t0)
        t1 = self.later(5)
        self.do('set', '--state', 'waiting_job', '--waits-for', 'worldsim/b')
        self.assertEqual(self.line()['since'], t1)

    def test_refusals_say_why_and_write_nothing(self):
        for state in ('waiting_job', 'waiting_chat', 'needs_gary'):
            self.assertIn('--waits-for', self.do('set', '--state', state, want=2))
        self.assertIn('not a time', self.do('set', '--state', 'queued', '--start-by', 'soon', want=2))
        self.assertFalse(os.path.exists(self.dir))
        # claude-rig's launcher keeps its own lines, with a worker or, as before 26/12/26, without
        os.makedirs(self.dir)
        for i, src in enumerate(('{"project": "localllm", "session": "UI-2", "worker": "claude-rig"}', '{"project": "localllm", "session": "UI-2"}', '{"proj')):
            p = os.path.join(self.dir, 'localllm-UI-2.json')
            with open(p, 'w', encoding='utf-8') as f:
                f.write(src)
            for cmd in (('set', '--state', 'running'), ('clear',)):
                self.do(*cmd, session='UI-2', project='localllm', want=2)
            with open(p, encoding='utf-8') as f:
                self.assertEqual(f.read(), src)
        self.do('set', '--state', 'running', session='UI-2 by hand', project='localllm')
        self.assertEqual(self.line('localllm-UI-2_by_hand')['worker'], 'claude-rig window')
        self.do('set', '--state', 'running', session='UI-2_by hand', project='localllm', want=2)  # same file name, other work

    def test_start_by(self):
        self.assertEqual(rl.clock('0010', self.at.replace(hour=23)).isoformat(), '2026-12-27T00:10:00+08:00')
        self.assertEqual(rl.clock('11:30', self.at).isoformat(), '2026-12-26T11:30:00+08:00')
        self.assertEqual(rl.clock('2026-12-28T01:00:00Z', self.at).isoformat(), '2026-12-28T01:00:00+00:00')

    def test_run_signs_the_line_and_passes_the_exit_code_on(self):
        rl.SIGN_EVERY = 0.05
        seen, real = [], rl.sign

        def spy(path, during):
            self.at += dt.timedelta(minutes=5)
            real(path, during)
            seen.append(self.line())
        rl.sign = spy
        self.addCleanup(setattr, rl, 'sign', real)
        t0 = self.at.isoformat()
        py = [sys.executable, '-I', '-c']
        self.do('set', '--state', 'running', '--progress', 'old result')
        self.do('run', '--step', 'pytest', '--', *py, 'import sys, time; time.sleep(0.5); sys.exit(3)', want=3)
        self.assertGreater(len(seen), 1)
        self.assertEqual((seen[0]['state'], seen[0]['since'], seen[0]['ts'] > t0, 'signs' in seen[0], 'progress' in seen[0]), ('running', t0, True, False, False))
        x = self.line()
        self.assertEqual((x['state'], x['since'], x['progress'], x['step'], x['signs']), ('running', t0, 'pytest ended, exit code 3', 'pytest', False))

        self.do('run', '--state', 'waiting_job', '--waits-for', 'worldsim/t', '--then', 'finished', '--', *py, 'pass')
        x = self.line()
        self.assertEqual((x['state'], x['progress']), ('finished', 'pytest ended, exit code 0'))
        self.assertNotIn('waits_for', x)
        self.assertIn('could not start', self.do('run', '--', os.path.join(self.dir, 'no-such-program'), want=2))
        self.assertEqual((self.line()['state'], self.line()['signs']), ('running', False))

    def test_a_line_changed_while_the_command_runs_is_left_as_it_is(self):
        rl.SIGN_EVERY = 0.05
        real = rl.sign

        def other(path, during):
            rl.write(path, dict(self.line(), state='needs_gary', waits_for='pick one'))
            real(path, during)
        rl.sign = other
        self.addCleanup(setattr, rl, 'sign', real)
        t0 = self.at.isoformat()
        self.do('run', '--', sys.executable, '-I', '-c', 'import time; time.sleep(0.2)')
        self.assertEqual((self.line()['state'], self.line()['ts']), ('needs_gary', t0))

    def test_no_place_for_the_line_does_not_stop_the_command(self):
        with open(self.dir, 'w', encoding='utf-8') as f:
            f.write('a file where the folder should be')
        self.do('run', '--', sys.executable, '-I', '-c', 'import sys; sys.exit(4)', want=4)
        self.do('set', '--state', 'running', want=2)

    def test_a_reader_never_sees_half_a_line(self):
        self.do('set', '--state', 'running')
        before, real = self.line(), rl.os.replace
        waits = [PermissionError(), PermissionError()]

        def busy(a, b):
            self.assertEqual(self.line(), before)
            if waits:
                raise waits.pop()
            real(a, b)
        with unittest.mock.patch.object(rl.os, 'replace', busy), unittest.mock.patch.object(rl.time, 'sleep'):
            self.do('set', '--state', 'finished')
        self.assertEqual(self.line()['state'], 'finished')
        with unittest.mock.patch.object(rl.os, 'replace', side_effect=PermissionError('in use')), unittest.mock.patch.object(rl.time, 'sleep'):
            self.do('set', '--state', 'running', want=2)
        self.assertEqual((self.line()['state'], os.listdir(self.dir)), ('finished', ['worldsim-rig-tidy.json']))

    def test_only_old_world_sim_lines_go(self):
        os.makedirs(self.dir)

        def put(name, days, state, project='worldsim', **over):
            with open(os.path.join(self.dir, f'{project}-{name}.json'), 'w', encoding='utf-8') as f:
                json.dump(dict({'project': project, 'session': name, 'state': state, 'ts': (self.at - dt.timedelta(days=days)).isoformat()}, **over), f)
        put('done-new', 0.9, 'finished')
        put('done-old', 1.1, 'finished')
        put('run-new', 1.9, 'running')
        put('run-old', 2.1, 'running')
        put('job-old', 2.1, 'waiting_job')
        put('fail-new', 7, 'failed')
        put('fail-old', 9, 'failed')
        put('chat-new', 7, 'waiting_chat')
        put('gary', 99, 'needs_gary')
        put('odd', 99, 'what')
        put('ll', 99, 'finished', project='localllm')
        for name, src in (('worldsim-broken', '{'), ('worldsim-liar', '{"project": "localllm", "state": "finished", "ts": "2026-01-01T00:00:00Z"}')):
            with open(os.path.join(self.dir, name + '.json'), 'w', encoding='utf-8') as f:
                f.write(src)
        self.assertEqual(rl.tidy(self.dir, self.at), ['worldsim-done-old', 'worldsim-fail-old', 'worldsim-job-old', 'worldsim-run-old'])
        self.assertEqual(rl.tidy(self.dir, self.at), [])
        self.assertEqual(len(os.listdir(self.dir)), 9)
        self.assertEqual(rl.tidy(os.path.join(self.dir, 'none')), [])

    def test_clear_and_show(self):
        self.do('set', '--state', 'needs_gary', '--waits-for', 'merge PR 30')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rl.main(['show', '--folder', self.dir])
        self.assertIn('World Sim rig | worldsim/rig-tidy | - | needs_gary | merge PR 30 | since 26/12/26 ', out.getvalue())
        self.do('clear')
        self.assertEqual(os.listdir(self.dir), [])
        self.do('clear', want=2)

    def test_the_command_goes_with_run_only(self):
        for argv in (['run', '--project', 'worldsim', '--session', 's'], ['set', '--project', 'worldsim', '--session', 's', '--state', 'running', '--', 'x']):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                rl.main(argv)


class EndOfPush(unittest.TestCase):
    """Runs rig_push.py as the rig does, with stand-in rig_alive.py, rig_news.py and rig_llm.py beside it."""
    MODULES = ('rig_alive', 'rig_news', 'rig_llm')

    def push(self, **sources):
        """The exit code, and which of the three ran, in order."""
        with tempfile.TemporaryDirectory() as d:
            shutil.copy(os.path.join(HERE, '..', 'tools', 'rig_push.py'), d)
            ran = os.path.join(d, 'ran')
            for m in self.MODULES:
                src = sources.get(m, 'def run_safely():\n    return 0\n')
                if src is not None:
                    src = src.replace('def run_safely():\n', f'def run_safely():\n    with open({ran!r}, "a") as f:\n        f.write("{m} ")\n')
                    with open(os.path.join(d, m + '.py'), 'w', encoding='utf-8') as f:
                        f.write(src)
            argv, path, had = sys.argv, list(sys.path), {m: sys.modules.pop(m, None) for m in self.MODULES}
            sys.argv = ['rig_push.py', '--home', d, '--claims', os.path.join(d, 'none.jsonl')]
            sys.path.insert(0, d)
            try:
                with self.assertRaises(SystemExit) as e:
                    runpy.run_path(os.path.join(d, 'rig_push.py'), run_name='__main__')
            finally:
                sys.argv, sys.path[:] = argv, path
                for m in self.MODULES:
                    sys.modules.pop(m, None)
                    if had[m]:
                        sys.modules[m] = had[m]
            try:
                with open(ran, encoding='utf-8') as f:
                    return e.exception.code, f.read().split()
            except OSError:
                return e.exception.code, []

    def test_one_missing_or_broken_changes_nothing_else(self):
        self.assertEqual(self.push(), (2, list(self.MODULES)))  # 2 = no token here, the push's own answer
        for m in self.MODULES:
            others = [x for x in self.MODULES if x != m]
            for src in (None, 'this is not python', 'import no_such_module\n'):
                self.assertEqual(self.push(**{m: src}), (2, others), (m, src))
            self.assertEqual(self.push(**{m: 'def run_safely():\n    raise RuntimeError("x")\n'}), (2, list(self.MODULES)), m)


class Model(unittest.TestCase):
    """tools/rig_llm.py: the local model's sessions."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home, self.dir = tmp.name, os.path.join(tmp.name, 'llm-sessions')
        os.mkdir(self.dir)
        with open(os.path.join(self.home, 'rig-token.txt'), 'w', encoding='utf-8') as f:
            f.write('t' * 43 + '\n')
        self.sent, self.limits, self.fail, self.naps = [], [], False, 0
        self.now = dt.datetime.now(dt.timezone.utc)

        def fake(token, items, unread, more, limits, timeout=10):
            if self.fail:
                raise rm.urllib.error.URLError('offline')
            self.sent.append((items, unread, more))
            self.limits.append(limits)
            return {'sessions': len(items)}

        def nap(s):
            self.naps += 1
        for where, name, new in ((rm, 'send', fake), (rm.time, 'sleep', nap)):
            self.addCleanup(setattr, where, name, getattr(where, name))
            setattr(where, name, new)

    def at(self, minutes):
        return (self.now + dt.timedelta(minutes=minutes)).isoformat()

    def session(self, **over):
        return dict({'id': 'chat-1', 'kind': 'chat', 'status': 'running', 'who': 'Gary', 'start': self.at(-60), 'last_seen': self.at(-1)}, **over)

    def write(self, name, d):
        with open(os.path.join(self.dir, name + '.json'), 'w', encoding='utf-8') as f:
            f.write(d if isinstance(d, str) else json.dumps(d))

    def run_once(self, *extra):
        return rm.run(['--home', self.home, '--folder', self.dir, *extra])

    def log_lines(self):
        try:
            with open(os.path.join(self.home, 'rig-push.log'), encoding='utf-8') as f:
                return f.read().splitlines()
        except OSError:
            return []

    def age_state(self, minutes):
        p = os.path.join(self.home, rm.STATE_FILE)
        ra.save_state(p, dict(ra.load_state(p), sent_at=self.at(-minutes)))

    def test_no_folder_sends_and_logs_nothing(self):
        os.rmdir(self.dir)
        self.assertEqual(self.run_once(), 1)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(self.run_once('--dry-run'), 1)
        self.assertIn('not there yet', out.getvalue())
        self.assertEqual((self.sent, self.log_lines()), ([], []))

    def test_the_booking_name_goes_along_only_if_it_is_one(self):
        self.assertEqual(rm.clean(self.session(job='ui-chat-000000-000000'), self.now)['job'], 'ui-chat-000000-000000')
        for bad in ('', 'two words', 'E:\\notes', 'a/b', '-x', 'x' * 61, 7, None, ['x']):
            self.assertNotIn('job', rm.clean(self.session(job=bad), self.now), bad)
        self.assertNotIn('job', rm.clean(self.session(), self.now))

    def test_the_quiet_minutes_go_along_for_an_open_chat_only(self):
        self.assertEqual(rm.clean(self.session(quiet_min=25), self.now)['quiet_min'], 25)
        for bad in (0, -1, 1441, 2.5, '10', True, None):
            self.assertNotIn('quiet_min', rm.clean(self.session(quiet_min=bad), self.now), bad)
        for over in ({'kind': 'task'}, {'status': 'ended'}):
            self.assertNotIn('quiet_min', rm.clean(self.session(quiet_min=10, **over), self.now))

    def test_an_empty_folder_is_sent_every_5_minutes(self):
        self.run_once()
        self.run_once()
        self.assertEqual(self.sent, [([], 0, 0)])
        self.age_state(5)
        self.run_once()
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(len(self.log_lines()), 1)  # a routine send is not news

    def test_sends_on_change_and_a_removed_file_clears(self):
        a = self.session()
        self.write('a', a)
        self.run_once()
        self.run_once()
        self.write('a', dict(a, last_seen=self.at(0)))
        self.run_once()
        os.remove(os.path.join(self.dir, 'a.json'))
        self.run_once()
        self.assertEqual([len(x[0]) for x in self.sent], [1, 1, 0])
        self.assertEqual(self.sent[0][0], [a])

    def test_every_agreed_field_and_word_goes_along(self):
        full = self.session(kind='task', status='ended', how='context full', end=self.at(-2), model='qwen4', device='Phone',
                            progress='3 of 9 steps')
        self.assertEqual(rm.clean(dict(full, prompt='secret', title='secret', file='secret', until=self.at(9), calls=12, files_changed=0, tokens=123456, tokens_per_s=31.5), self.now), full)
        for k, words in (('kind', rm.KINDS), ('how', rm.HOW), ('device', ('Rig', 'Phone', 'Laptop', 'Automatic'))):
            for w in words:
                self.assertEqual(rm.clean(dict(full, **{k: w}), self.now)[k], w)
        for w in ('queued', 'running', 'waiting', 'idle'):
            s = rm.clean(dict(full, status=w), self.now)
            self.assertEqual((s['status'], 'end' in s, 'how' in s), (w, False, False))
        for w in ('queued', 'running', 'waiting', 'idle'):  # the expected end, also one that has passed
            for until in (self.at(45), self.at(-5)):
                self.assertEqual(rm.clean(self.session(status=w, until=until), self.now)['until'], until)
        queued = self.session(status='queued', start=None)
        self.assertNotIn('start', rm.clean(queued, self.now))

    def test_a_file_that_lacks_a_must_is_not_sent(self):
        for bad in ({'id': ''}, {'id': 'Letter to the bank'}, {'id': '../x'}, {'id': 'a' * 61}, {'id': 7}, {'kind': 'job'}, {'kind': ['chat']}, {'status': 'done'},
                    {'who': None}, {'who': 'Someone'}, {'start': None}, {'start': '2027-01-01T10:00:00'}, {'start': self.at(60)}, {'last_seen': 'x'}, {'last_seen': self.at(60)}):
            self.assertIsNone(rm.clean(self.session(**bad), self.now), bad)
        for bad in ([], 'x', None, 3):
            self.assertIsNone(rm.clean(bad, self.now))

    def test_a_bad_value_elsewhere_drops_that_field_only(self):
        ok = self.session(status='ended')
        for bad in ({'how': 'finished'}, {'how': ['done']}, {'end': self.at(60)}, {'end': self.at(-90)}, {'device': 'Tablet'}, {'device': 5}, {'model': ''}, {'model': 'D:\\x\\y.gguf'}):
            self.assertEqual(rm.clean(dict(ok, **bad), self.now), ok, bad)
        for until in ('x', 5, '2027-01-01T10:00:00', self.at(-60), self.at(-90)):  # unreadable, or not after the start
            self.assertEqual(rm.clean(self.session(until=until), self.now), self.session(), until)

    def test_progress_never_names_a_file_or_a_folder(self):
        for p in ('reading report.docx', 'E:\\notes\\x', 'notes/bank 2 of 3', '/home', '3 of 9 in x.py', 'a ' * 40 + 'will.pdf'):
            self.assertNotIn('progress', rm.clean(self.session(progress=p), self.now), p)
        for p in ('3 of 9 steps', '3/9 steps', '12.5 of 40 min', 'step 4. Checking'):
            self.assertEqual(rm.clean(self.session(progress=p), self.now)['progress'], p)
        self.assertEqual(len(rm.clean(self.session(progress='y' * 90), self.now)['progress']), 60)

    def test_erics_sessions_are_left_out_and_not_counted(self):
        self.write('a', self.session())
        self.write('b', self.session(id='b', who='Eric'))
        self.write('c', self.session(id='c', device="Eric's phone"))
        self.write('d', {'who': 'eric'})
        self.run_once()
        self.assertEqual([([s['id'] for s in i], u, m) for i, u, m in self.sent], [(['chat-1'], 0, 0)])
        self.assertEqual(self.naps, 0)

    def limits_file(self, **over):  # made-up values, never the real ones: this repo is public
        return dict({'written': self.at(-1), 'always_on': 'Made-up line.', 'limits': [
            {'name': 'time', 'on': False, 'since': self.at(-90)}, {'name': 'loop_stop', 'on': True, 'since': self.at(-900)}]}, **over)

    def test_the_limits_go_along_and_are_no_session(self):
        d = self.limits_file()
        self.write('limits', d)
        self.run_once()
        self.run_once()
        self.assertEqual((self.sent, self.limits), ([([], 0, 0)], [d]))
        self.write('limits', dict(d, written=self.at(0)))  # written anew: the page has to hear of it
        self.run_once()
        os.remove(os.path.join(self.dir, 'limits.json'))
        self.run_once()
        self.assertEqual(len(self.sent), 3)
        self.assertIsNone(self.limits[-1])

    def test_unreadable_limits_keep_their_old_time_and_are_counted(self):
        d = self.limits_file(written=self.at(-6))
        for text in ('{"wri', '[]', '{"limits": []}', json.dumps(self.limits_file(written=self.at(60))), json.dumps(dict(d, limits={}))):
            self.write('limits', text)
            self.assertEqual(rm.read_limits(self.dir, None, self.now), (None, 1), text)
            self.assertEqual(rm.read_limits(self.dir, d, self.now), (d, 1), text)
        self.write('limits', d)
        self.run_once()
        self.write('limits', '{')
        self.run_once()
        self.assertEqual((self.sent[-1], self.limits[-1]), (([], 1, 0), d))

    def test_only_the_agreed_parts_of_the_limits_go_along(self):
        entry = {'name': 'tool_calls', 'on': True}
        got = lambda *entries, **over: rm.clean_limits(self.limits_file(limits=list(entries), **over), self.now)
        for bad in ({'on': 'yes'}, {'on': 1}, {'on': None}):  # no clear on or off: left out, never guessed
            self.assertEqual(got(dict(entry, **bad))['limits'], [], bad)
        full = dict(entry, since=self.at(-5))
        self.assertEqual(got(dict(full, path='C:\\x', note='secret', values={'chat': 3}, until='this task'))['limits'], [full])  # on or off, never a number
        self.assertEqual(got(dict(entry, since='x'))['limits'], [entry])
        d = got(entry, {'name': 'made_up', 'on': True}, 'x', {'name': ['time']})
        self.assertEqual((d['limits'], d['other']), ([entry], 3))
        self.assertNotIn('always_on', got(always_on='Only in C:\\somewhere'))
        self.assertEqual(len(got(always_on='y' * 300)['always_on']), 200)
        self.assertEqual(set(got(entry, prompt='secret')), {'written', 'limits', 'always_on'})

    def test_unreadable_files_are_counted_keep_their_last_state_and_cost_one_wait(self):
        a = self.session(last_seen=self.at(-6))
        self.write('a', a)
        self.run_once()
        self.write('a', '{"id": "ch')
        for i, text in enumerate(('[' * 8000, 'x' * 9000, '9' * 5000, '"\\ud800"', '{"id": NaN}')):
            self.write(f'z{i}', text)
        self.run_once()
        self.assertEqual(self.sent[-1], ([a], 6, 0))
        self.assertEqual(self.naps, 1)
        self.write('a', a)  # only the count changes: the page has to hear of it
        self.run_once()
        self.assertEqual(self.sent[-1], ([a], 5, 0))

    def test_links_and_other_files_are_not_read(self):
        outside = os.path.join(self.home, 'outside.json')
        with open(outside, 'w', encoding='utf-8') as f:
            json.dump(self.session(), f)
        os.symlink(outside, os.path.join(self.dir, 'link.json'))
        os.mkdir(os.path.join(self.dir, 'folder.json'))
        with open(os.path.join(self.dir, 'a.json.tmp'), 'w', encoding='utf-8') as f:
            f.write('{')
        self.run_once()
        self.assertEqual(self.sent, [([], 0, 0)])

    def test_open_ones_first_and_the_rest_is_counted(self):
        with unittest.mock.patch.multiple(rm, MAX_ROWS=3, MAX_FILES=6):
            self.write('old-idle', self.session(id='idle', status='idle', last_seen=self.at(-500), start=self.at(-600)))
            for i in range(5):
                self.write(f'e{i}', self.session(id=f'e{i}', status='ended', end=self.at(-10 - i)))
            self.run_once()
            items, unread, more = self.sent[-1]
            self.assertEqual(([s['id'] for s in items], unread, more), (['idle', 'e0', 'e1'], 0, 3))
            self.write('e5', self.session(id='e5', status='ended', end=self.at(-3)))
            self.run_once()
            self.assertEqual(self.sent[-1][2], 4)

    def test_a_failed_send_is_tried_again_and_logged_once(self):
        self.write('a', self.session())
        self.fail = True
        self.assertEqual((self.run_once(), self.run_once()), (5, 5))
        self.assertEqual(len(self.log_lines()), 1)
        self.fail = False
        self.assertEqual(self.run_once(), 0)
        self.assertEqual((len(self.sent), len(self.log_lines())), (1, 2))

    def test_run_safely_never_raises_and_never_waits_past_its_limit(self):
        stop = threading.Event()
        self.addCleanup(stop.set)
        with unittest.mock.patch.object(ra, 'home_dir', lambda: self.home):
            with unittest.mock.patch.object(rm, 'run', lambda argv=None: 1 / 0):
                self.assertEqual(rm.run_safely(), 9)
            with unittest.mock.patch.object(rm, 'run', lambda argv=None: stop.wait(30)):
                began = time.monotonic()
                self.assertEqual(rm.run_safely(limit=0.05), 8)
                self.assertLess(time.monotonic() - began, 5)
        self.assertIn('unexpected error', self.log_lines()[0])

    def test_what_goes_to_the_database(self):
        seen = {}

        class Answer(io.BytesIO):
            pass

        def opened(req, timeout):
            seen.update(url=req.full_url, body=json.loads(req.data))
            return Answer(b'{"sessions": 1}')
        real = type(self)._real_send
        with unittest.mock.patch.object(rm.urllib.request, 'urlopen', opened):
            self.assertEqual(real('k', [{'id': 'x'}], 2, 3, {'limits': []}), {'sessions': 1})
        self.assertTrue(seen['url'].endswith('/rest/v1/rpc/board_llm_push_token'))
        self.assertEqual(seen['body'], {'p_token': 'k', 'p_sessions': [{'id': 'x'}], 'p_unread': 2, 'p_more': 3, 'p_limits': {'limits': []}})


Model._real_send = staticmethod(rm.send)


NEWS = {'run_date': '2026-12-20', 'run_date_display': '20/12/26', 'start_sgt': '0707', 'end_sgt': '0721',
        'sites_read': 9, 'sites_total': 9, 'sites': [{'name': 'CNA', 'status': 'OK', 'note': '', 'headlines': []}], 'breach_watch': []}


class News(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        self.path = os.path.join(self.home, 'news.json')
        with open(os.path.join(self.home, 'rig-token.txt'), 'w', encoding='utf-8') as f:
            f.write('t' * 43 + '\n')
        self.sent = []
        self.fail = False
        real = rn.send

        def fake(token, news, mtime_iso, timeout=20):
            if self.fail:
                raise rn.urllib.error.URLError('offline')
            self.sent.append(news['run_date'])
            return {'run_date': news['run_date'], 'rows': 1}
        rn.send = fake
        self.addCleanup(setattr, rn, 'send', real)
        self.addCleanup(self.tmp.cleanup)

    def write(self, news):
        with open(self.path, 'w', encoding='utf-8') as f:
            json.dump(news, f)

    def run_once(self, *extra):
        return rn.run(['--home', self.home, '--news', self.path, *extra])

    def test_first_run_sends_even_an_old_file(self):
        self.write(NEWS)
        self.assertEqual(self.run_once(), 0)
        self.assertEqual(self.sent, ['2026-12-20'])

    def test_unchanged_file_is_not_sent_again(self):
        self.write(NEWS)
        self.run_once()
        self.run_once()
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.run_once('--force'), 0)
        self.assertEqual(len(self.sent), 2)

    def test_changed_file_is_sent(self):
        self.write(NEWS)
        self.run_once()
        self.write(dict(NEWS, run_date='2026-12-21'))
        self.run_once()
        self.assertEqual(self.sent, ['2026-12-20', '2026-12-21'])

    def test_state_from_another_version_counts_as_changed(self):
        self.write(NEWS)
        with open(self.path, 'rb') as f:
            sha = rn.digest(f.read())
        self.assertTrue(rn.needs_send(None, sha))
        self.assertTrue(rn.needs_send({'sha256': sha}, sha))
        self.assertFalse(rn.needs_send({'v': rn.STATE_VERSION, 'sha256': sha}, sha))

    def test_failed_send_is_tried_again(self):
        self.write(NEWS)
        self.fail = True
        self.assertEqual(self.run_once(), 5)
        self.fail = False
        self.assertEqual(self.run_once(), 0)
        self.assertEqual(self.sent, ['2026-12-20'])

    def test_missing_or_bad_file_sends_nothing(self):
        self.assertEqual(self.run_once(), 1)
        with open(self.path, 'w', encoding='utf-8') as f:
            f.write('{"run_date": "2026-12-2')  # half written
        self.assertEqual(self.run_once(), 3)
        self.write({'sites': []})
        self.assertEqual(self.run_once(), 3)
        self.assertEqual(self.sent, [])

    def test_run_safely_never_raises(self):
        real = rn.run
        rn.run = lambda argv=None: 1 / 0
        try:
            self.assertEqual(rn.run_safely(), 9)
        finally:
            rn.run = real


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0]])
