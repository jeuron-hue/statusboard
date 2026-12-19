# statusboard: rules for Claude sessions

statusboard is Gary Chan's phone app for three things at a glance: how his projects stand (Progress tab), who has the shared rig (Rig tab) and the rig news feeder's morning headlines (News tab, added 19/12/26). It is a small installable web app on GitHub Pages, in the same family as retouch and filter: one page, a manifest, icons and a service worker, no build step. Gary owns it. It was asked for in the localllm-worldsim channel on 15/12/26 and replaces reading two claude.ai artifacts (the Progress board and the Rig booking board), which stay as they are.

## How it fits together
- index.html, css/app.css, js/app.js: the page. js/logic.js holds every rule that turns rows into what the screen shows (sorting, stale, rig status, overlaps) with no DOM or network, so it is tested in Node.
- Data lives in Gary's travelboard Supabase project (ref nnnnonspfljdkrxstslw), in its own schema `board`. statusboard is a guest there, like aichat (schema `ac`). supabase/migrations/ is the record of what was applied; apply a new file through the Supabase connector and add it here in the same PR.
- Tables: board.progress (one row per area, same fields as the Progress board artifact), board.rig (claims.jsonl lines from the rig, kept 8 days, open bookings kept until they end), board.rig_writer (one row: when the rig last sent, plus D: and E: free space), board.news (one row per run_date of the rig news feeder's news.json, kept 30 days), board.members (who may read).
- The schema is locked: no grants to anon or authenticated on any table. The page reads only through public.board_me(), public.board_progress(), public.board_rig() and public.board_news(), which check the signed-in user is on board.members and refuse everyone else. Writes go through board.progress_put(jsonb) (Claude's routines, through the Supabase connector) public.board_rig_push(jsonb, timestamptz) (service role only), and the rig's token doors public.board_rig_push_token and public.board_news_push_token(token, jsonb, timestamptz). Claude's own routines read news through the connector as the database owner: `select data from board.news where run_date = (now() at time zone 'Asia/Singapore')::date;`.
- Sign-in reuses aichat's: Gary types his name (gary) and his aichat password; the page signs in as garyaichat@travelboard.local. The session is kept in this phone's localStorage under sb-statusboard-auth so the installed app stays signed in; Sign out clears it.

## Hard rules
- No secret in the repo, ever: no service-role key, no secret key, no token, no password. The only key in the page is the project's publishable key, which grants nothing without a signed-in member. checks/static.cjs fails on secret-shaped strings.
- The page talks to this site and the one Supabase project only (CSP in index.html). The Open button opens only https://claude.ai/ links. News headline links open only https addresses with no user name or password in them (L.safeLink); anything else shows as plain text. Data is drawn as text, never as HTML.
- Rig writer (Gary's pick 15/12/26): tools/rig_push.py runs on the rig every minute (Task Scheduler, Gary's account), reads E:\rig-board\claims.jsonl without changing it, and calls public.board_rig_push_token with a one-purpose token. The token lives only in %LOCALAPPDATA%\statusboard\rig-token.txt on the rig; the database keeps its SHA-256 fingerprint in board.rig_tokens (added with board.rig_token_add). The token can only add rig lines and news rows; delete its row to shut it out. News (19/12/26): tools/rig_news.py sits beside rig_push.py on the rig; the last lines of rig_push.py call rig_news.run_safely(), which reads E:\rig-board\news.json (written by the rig news feeder, a scheduled task this repo never changes) and sends it when its contents differ from the last good send. The first run always sends. No news fault can stop the booking push. Nothing on the rig is changed from a statusboard session: Gary runs the steps, and rigboard.py stays Local LLM's (D197, D204).
- Display: dates dd/mm/yy, times 24-hour with hrs, Singapore time, no em dashes. Look: the Signal scheme from the Progress board on the Lab Book Core 1 structure (lab-book-design skill).

## Tests
- `npm install` once, then `npm test`: checks/static.cjs (CSP, addresses, files, pins, versions, CHANGELOG, secrets, icons), checks/logic.test.cjs (rules), checks/ui.test.cjs (the page in jsdom with a fake board: sign-in, both tabs, a non-member refused) and checks/rig_push_test.py (the rig sender's line picking and when the news sender sends).
- Everything green before any commit.
- Phone check after each merge: open jeuron-hue.github.io/statusboard on the phone, sign in, add to Home screen.

## Versions and changes
The same rule runs in every app repo (retouch, filter, travelboard, icantell, statusboard), agreed with Gary 30/10/26. The full method is in the version-release skill.
- Numbers run x.y.z. Patch (z): a fix or retuning, nothing new to learn. Minor (y): something new Gary can do, a finished phase, or a visible redesign; the patch goes back to 0. Major (x): 1.0.0 only when Gary declares the app finished after real use; after that x moves only when something old stops working (saved data, a file format). Until then the app stays on 0.x.
- One version per release. A release is any change to the app that reaches main. Docs-only and test-only work carries no bump and is listed in the next version's entry. A work-in-progress checkpoint does not bump the version; the bump goes in the commit that completes the release.
- The bump changes APP_VERSION in js/app.js, the version line in index.html (`<span id="version">vX.Y.Z</span>`), CACHE_VERSION in sw.js and the version in package.json together, in the release commit, and the commit subject ends with (vX.Y.Z).
- CHANGELOG.md gets the version's entry in the same commit, at the top (newest first): a heading `## vX.Y.Z, dd/mm/yy HHMM hrs`, optionally followed by `, <phase>`, giving the date and time the release commit is made, in Singapore time; then one or more `- ` lines saying what changed, in plain words. Reasons and phone results stay in this file. A released entry is changed only to correct a fact.
- checks/static.cjs fails if a heading lacks the version, date or time, the newest entry is not the current version, versions or times are out of order, or an entry has no change line.
- Each release is built on its own branch and merged by Gary through a pull request; GitHub deletes the branch when the pull request is merged. Releases are tagged vX.Y.Z on their commit in main from the rig, in a batch when Gary asks (version-release skill, section 2). A build session stops at the merge: it does not tag, delete branches, or mention either (a cloud session cannot push tags or delete branches).

## Working with Gary
- Gary is a process chemist learning to code. Explain each layer in plain words as you build it: what it does and why, not just the code.
- Dates dd/mm/yy, 24-hour times, SI units, no em dashes in docs or UI text.
- README is public and plain.
- Plans and this file are updated in place; no addenda.
