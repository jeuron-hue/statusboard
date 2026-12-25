"""Tests for tools/rig_push.py (which lines it picks, how it reads the file, the free space it
adds), tools/rig_news.py (when it sends news.json) and tools/rig_alive.py (which job signals and
Claude sessions it sends and when). No network: the send is replaced with a fake."""
import datetime as dt
import importlib.util
import io
import json
import os
import runpy
import shutil
import sys
import tempfile
import unittest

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
        self.sent, self.sent_sessions, self.fail = [], [], False
        real_send, real_sleep = ra.send, ra.time.sleep

        def fake(token, kind, items, timeout=10):
            if self.fail in (True, kind['word']):
                raise ra.urllib.error.URLError('offline')
            (self.sent if kind is ra.JOBS else self.sent_sessions).append(items)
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
        return ra.run(['--home', self.home, '--alive', self.dir, '--sessions', self.ses_dir, *extra])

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

    def test_run_safely_tries_both(self):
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
        self.assertEqual(seen, ['jobs', 'sessions'])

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

    def test_one_that_waits_on_gary_is_never_crowded_out(self):
        for i in range(60):
            self.session(f'done{i}', state='finished')
        self.session('gary', minutes_ago=5000, state='needs_gary')
        self.run_once()
        self.assertEqual(len(self.sent_sessions[0]), 50)
        self.assertEqual(self.sent_sessions[0][0]['session'], 'gary')


class EndOfPush(unittest.TestCase):
    """Runs rig_push.py as the rig does, with stand-in rig_alive.py and rig_news.py beside it."""

    def push(self, alive_src):
        with tempfile.TemporaryDirectory() as d:
            shutil.copy(os.path.join(HERE, '..', 'tools', 'rig_push.py'), d)
            if alive_src is not None:
                with open(os.path.join(d, 'rig_alive.py'), 'w', encoding='utf-8') as f:
                    f.write(alive_src)
            with open(os.path.join(d, 'rig_news.py'), 'w', encoding='utf-8') as f:
                f.write('def run_safely():\n    open(' + repr(os.path.join(d, 'news-ran')) + ', "w").close()\n')
            argv, path = sys.argv, list(sys.path)
            for m in ('rig_alive', 'rig_news'):
                sys.modules.pop(m, None)
            sys.argv = ['rig_push.py', '--home', d, '--claims', os.path.join(d, 'none.jsonl')]
            sys.path.insert(0, d)
            try:
                with self.assertRaises(SystemExit) as e:
                    runpy.run_path(os.path.join(d, 'rig_push.py'), run_name='__main__')
            finally:
                sys.argv, sys.path[:] = argv, path
                for m in ('rig_alive', 'rig_news'):
                    sys.modules.pop(m, None)
            return e.exception.code, os.path.exists(os.path.join(d, 'news-ran'))

    def test_alive_missing_or_broken_changes_nothing_else(self):
        for src in (None, 'def run_safely():\n    raise RuntimeError("x")\n', 'this is not python', 'def run_safely():\n    return 0\n'):
            self.assertEqual(self.push(src), (2, True), src)  # 2 = no token here, the push's own answer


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
