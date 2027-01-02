# Changelog

Versions and changes for statusboard. Rule in CLAUDE.md, "Versions and changes". Times are Singapore time.

## v0.25.0, 02/01/27 2100 hrs, Progress tab
- One card for each project, with several matters on it. Each matter has its text, whose move it is, its date, the name of the chat that wrote it, and its own Done and Drop.
- Done or Drop takes off that matter only. The others on the card stay.
- A card stands in the list by its most pressing matter that is yours. Matters that need you are lit amber, the rest stay plain.
- Needs you, Blocked and the number on the tab count matters, not cards.
- The card for the apps shows on each matter which project it is about.
- A matter that its chat has not sent again for 2 days says how old it is. One you marked done folds under Show earlier after a week, also when its chat never reads it.
- On the Apps tab, a tile with a Progress card shows its first matter and how many more there are.
- Chats write with one new call that finds the card by the project's name, and its answer tells them what you pressed. Cards written the old way look as before.
- Database: migration 0021 (two new tables, two new columns, nothing removed). It is applied.

## v0.24.2, 02/01/27 1143 hrs, Rig tab
- A chat of the rig's own model keeps its first start time when its booked end is pushed back, so its time no longer begins again at each push. Free in, late and the end go by the newest booked end, as before. A job that never ended and is started again under the same name shows the new start.
- A row in Baton never says Waiting: in the moment when a task has the rig and its own line still says it waits, it reads Running.

## v0.24.1, 02/01/27 0009 hrs, new versions
- The app looks for a new version each time you come back to it, and every hour while it stays open in view. Until now it looked only when it was opened fresh.
- The rest is as before: the bar with Reload shows when a new version is ready, and nothing reloads by itself.
- Tests: one that failed on any day after 31/12/26 goes by today's date now.

## v0.24.0, 01/01/27 2257 hrs, Rig tab
- The LLM tab is gone. A chat, a task, a work order or an image of the rig's own model is a row of the Rig tab now, in the row of its own booking, so one place says who has the baton and until when.
- A chat that is used has the rig until some minutes after the last message, and says how many: you set that in Local LLM's page. Once a job waits behind it, it says when it hands over. A quiet one says since when it is quiet and when it lets go of the rig. A task shows its steps and when it is expected to end.
- Only what has started on the rig is in Baton. A task that gave the rig to another job stands in Queued, and an open chat without the rig is one small line under the table.
- Free from no longer takes a chat's booked hour for its end.
- A job past its expected end reads late, never over. Its bar says how long it has run, as in "Running 1 h 23 min, 23 min late", and Free in says "Not known" with how late it is.
- Last seen alive has its full name on the phone too, and goes by the job's signal or the session's, whichever is newer.
- The model's rails are at the foot of the Rig tab, on the rig only, with the same button.
- Rig: tools/rig_llm.py passes on the name a session booked under and a chat's quiet minutes. It can wait for UI-6 of Local LLM's page.
- Database: migration 0020 (two new columns, nothing removed). It is applied.

## v0.23.0, 01/01/27 2211 hrs, LLM tab
- The LLM tab is a quick look now. First comes whether the rig is free, by every booking of every project, and "Not known" when the rig is silent. It works already, without the session files.
- Each session shows its kind, where it came from, since when, until when if that is known, and how it ended. Tokens, speed, calls and files changed are gone: they are in Local LLM's own page.
- The limits are called Rails: on or off and since when, no numbers. They show only when statusboard is open on the rig, and the phone does not even fetch them.
- On a Windows computer one line at the end has a button, This is the rig. That browser remembers it, and Not the rig takes it back.
- Rig: tools/rig_llm.py takes the new time a session is expected to end, and drops the figures. The sender that is on the rig now still works, so this can wait.
- Database: migration 0019 (four empty columns go, one comes, and the page has to ask for the rails). It is applied.

## v0.22.0, 01/01/27 2129 hrs, LLM tab
- The limits that the rig's own model works under stand under its sessions on the LLM tab: which are on, which are off and since when, and the value of each for a work order and for a chat.
- They are only shown. They are switched on the rig, in Local LLM's own page.
- As long as the rig sends none, the tab says so. When they stop coming, every limit reads "Not known", never on.
- Rig: tools/rig_llm.py also sends limits.json from the same folder.
- Database: migration 0018 (one table, the rig's door takes the limits too, and the page's read returns them). It is applied.
- Tests for the limits with made-up values.

## v0.21.0, 01/01/27 2122 hrs, LLM tab
- A new tab, LLM, between Rig and News: the sessions of the rig's own model. It shows what runs, what waits or stands idle, and what has ended and how. Ended ones are folded.
- Each session has its kind (chat, task, work order or image), model, device, start and end, progress, calls, files changed, tokens and speed. What a session is about never comes here.
- It stays switched off, and says why, until two things are on the rig: the new sender, and UI-6 of Local LLM's page, which writes the files.
- An open session, an idle one too, that has given no sign for 12 minutes reads "No sign of life". When the whole list stops coming, the tab goes dark and says "Not known" and calls no session dead for it.
- Files that could not be read are counted on the tab.
- The tabs are six now, a little narrower on a computer.
- Rig: a new sender, tools/rig_llm.py, which rig_push.py calls last, with a time limit, so it can't hold up the bookings, job signals, Claude sessions or news. Both files have to be copied to the rig.
- Database: migration 0017 (a table, the rig's door to it and the page's read). Nothing that is there changes. It is applied.
- The note on why a job's "4 of 4" once stood for 41 minutes now gives the real reason, a power cut on the rig.
- Tests for the tab in every state, the sender, and that a fault in one sender leaves the others alone.

## v0.20.0, 30/12/26 1734 hrs, Rig tab
- Each running job in the Baton has a progress bar under its name.
- A job that reports a count, such as "3 of 9 checks", shows its steps as blocks: done ones solid, the one it names framed as still in work, the rest empty. So "4 of 4" is not a full bar while the job still runs. Over 12 steps it is one length in place of blocks.
- A job with no count shows how much of its booked time it has used, as a thin striped scale with the words "Time, not work done". Past its slot, the bar says how far over it is.
- A running Claude session in the Baton has a bar only when it reports a count. Queued and Finished stay as they were.
- With no sign of life, or when the rig stops sending or the board can't be read, the bar goes grey, stops, and says up to when it was known.
- The count now stands with its bar and no longer under Last seen. A line under the table says how to read the bars that show.
- No change to the database or to the scripts on the rig.
- Tests for reading a count, both bars, where they stop, and a failed read.

## v0.19.0, 30/12/26 1728 hrs, Progress tab
- Each live card on the Progress tab has a Done button beside its way in. It tells whoever posts the card that you did it, so they put up the next matter. Drop still says that you don't want the notice.
- A done notice moves to a section of its own, Done, above Dropped, and no longer counts in Needs you, Blocked, Next date or the tab's number. Undo, Put back and Seen work as they do for Drop.
- Done notices that are over (seen, and the card has something new) fold under Show earlier.
- Done has a tick and Drop is now an outline at the far end, so the two are not easily mixed up. In a narrow card, Open channel has a line of its own above them.
- Done covers the big line of a card only, as Drop does. If the card changed since the page read it, or the board does not answer, nothing is marked and the card says so.
- A tile on the Apps tab that shows such a card says "Done".
- Mended for both buttons: a notice that was seen, put back, pressed again and undone before the next scan now still reaches whoever posts it as put back.
- Database: migration 0016 (the same table, with done told apart from dropped, and one press more for the page). It is applied. The drops made so far stay as they are.
- The note on migration 0015 now says that it is applied.
- Tests for marking done, undoing, putting back and a press that is not kept.

## v0.18.0, 29/12/26 2334 hrs, Progress tab
- Each live card on the Progress tab has a Drop button. It tells whoever posts the card to drop that notice, and they read it at their next scan.
- A dropped notice moves to a section of its own, Dropped, under the cards that need you and the ones on track. It is switched off there, and no longer counts in Needs you, Blocked, Next date or the tab's number.
- Undo shows for 20 seconds after a drop. Later on, Put back in the Dropped section does the same.
- The Dropped section says whether the notice has been seen yet, by whom and when. A notice stays there for 7 days, and longer while nobody has seen it or the card has nothing new.
- Drop covers the big line of a card. The small text goes along as a copy, so other matters in it are not lost.
- When the card gets a new line, it is live again. If a card changed since the page read it, or the board does not answer, nothing is dropped and the card says so.
- A tile on the Apps tab that shows a Progress card says "Dropped" instead of calling for you.
- Database: migration 0015 (a table for the drops, two presses for the page, and two calls for whoever writes the cards). It has to be applied before a drop can be saved. Nothing changes for how cards are written.
- Tests for dropping, undoing, putting back, a failed press and a read that comes in late.

## v0.17.1, 29/12/26 2314 hrs, control room look
- The sign-in panel no longer says "SB-00". Its heading is a black name plate beside a switch turned to off, since nobody is signed in there.
- The "SB" line above the title is gone. The date and time are now a panel clock on the right, over Sign out, in larger figures.
- The clock runs by itself, also while signed out. Before, the time only moved when the board was read. Each tab still says when it was read.
- Tests for the marks and the clock.

## v0.17.0, 29/12/26 2052 hrs, Apps tab
- You add sections yourself. While arranging, Add a section asks for a name, and the new section is there at once to drag tiles into, on the computer and the phone.
- A section you made can be renamed, and removed while it is empty. Any section can move up or down with its arrows.
- A name that is empty, too long or already in use is refused, and the page says why. A section with no tiles shows only while arranging.
- "Lists and pages" and "Apps" keep their names, since that is how a new app finds its place. Emptied, they don't show either.
- As before, nothing is kept until Done, and the order you saved stays as it is. No change to the database.
- The note on migration 0014 now says that it is applied.
- Tests for adding, naming, moving and removing sections.

## v0.16.0, 29/12/26 1944 hrs, Apps tab
- You arrange the tiles yourself. Arrange, beside Refresh, turns the Apps tab into a grid: drag a tile by its grip and it snaps into a place, while the others make room. Done keeps the order, Cancel forgets it.
- The order is kept with your sign-in, so the rig and the phone show the same one.
- On a computer you also say what sits in a row. A row can be short, a tile can start a new row, and each section has buttons for 4, 5 or 6 tiles in a row. On the phone the tiles follow the same order.
- Tiles can go from one section to the other. While arranging, a tile shows its name only and opens nothing. On the phone the grip moves a tile and a swipe anywhere else still scrolls. The arrow keys move a tile too.
- If the order can't be saved the page says so, and keeps it on the screen to try again. The page's own refresh waits until you are done.
- A new app still shows by itself, at the end of its section.
- Database: migration 0014 (a table for each member's order, and the page's first write, which can change the order and nothing else). It has to be applied before an order can be saved.
- Tests for the order, the grid, the arrow keys, saving, a failed save and a read that comes in late.

## v0.15.0, 29/12/26 1922 hrs, Apps tab
- The Apps tab takes less scrolling. On a computer the lists and pages sit in one row and the apps in two rows below them. A tablet gets two or three tiles in a row, a phone one.
- On a large window the tiles use the room at both sides of the page, so six in a row stay easy to read.
- A tile's name, lamp and Open button are on top, and its words have the full width below. The button is smaller, but a press anywhere on the tile still opens the app.
- On a computer the time of the last check and Refresh are at the end of the tabs' row and stay in view.
- What the tiles say, the lamps and the other tabs are the same as before.
- Tests for how many tiles go in a row.

## v0.14.2, 29/12/26 1838 hrs, Apps tab
- A tile with no test waiting reads "Ready". It read "Tested", which claimed a test that nobody had told the board of.
- A line that only says what a tile opens shows no writer or date under it, and no longer goes dark after 30 days. Lines about a version or a waiting test work as before.
- The notes for Claude say what a tile may say and open: only what its own button opens. The notes on migrations 0012 and 0013 now say that both are applied.
- Tests for both.

## v0.14.1, 29/12/26 1021 hrs, project plates
- Every project that books the rig has its own name plate on the Rig tab, in its own colour: Local LLM and World Sim as before, and now also Nursery, AI Chat, Weather, Retouch, Filter, Travelboard, I Can Tell, Reflux, Chemistry Notes, Home Cooking, and Gadgets and IT.
- A project that is not on that list gets a plate too, with its key made readable and a colour that stays the same. Only a line that names no project keeps the dashed one.
- On the Baton screen the plates differ in finish, since that screen has one colour.
- The same names show in the lines under a job, in Rig now and in the Apps tab's line on the rig's card.
- Tests for the names, the spellings, unlisted projects and how well each plate reads, by day, in dark and on the Baton screen.

## v0.14.0, 29/12/26 0946 hrs, Apps tab
- A tile can have a second address for the rig: a Windows computer opens that one, the phone the usual one. When it only works on the rig, the button says so in small text.
- New kind of line for a tile: who has the rig's card now and until about when, or that it is free and what is next. It goes dark when the rig is silent, by the same rule as the Rig tab.
- The Rig tab looks and reads as before; its rule for a silent rig is now shared with the Apps tab.
- Database: migration 0013 (the second address, the new kind of line, and https addresses that name a port). It has to be applied before a tile can use either.
- Tests for the address check, which address opens where, and the line's words.

## v0.13.0, 29/12/26 0925 hrs, Apps tab
- New Apps tab, first in the row: a tile for each of your apps, lists and pages, with one or two sentences on how it stands and an Open button. A press anywhere on the tile opens the app.
- Market list shows how many things are left to buy, the newest three and what is in the basket. AI chat, Travelboard and Daily news also read their own figures. Job hunt, RP course, Chemistry notes, weather, Local LLM and World Sim show the next line of their Progress card.
- Apps that keep everything on the phone show the test that waits for you, written by the app's own project, with who wrote it, for which version and when. An app with nothing to open yet has an empty slot in place of the button.
- A status that could not be read, or is old, is a dark window. One app's fault never darkens another.
- The app now opens on Apps. A reload stays on the tab you were on.
- Database: migration 0012 (the list of apps, board.app_line to write a line, board.app_lines to check them, and the page's read). It has to be applied before this version shows any tiles.
- Tests for the tiles, their words, what goes dark and which tab opens.

## v0.12.0, 29/12/26 0906 hrs, control room look
- New look on every tab and the sign-in screen: a 1980s control room with painted steel panels, name plates, push-button tabs that light up when pressed, counter windows and lamps. It follows the phone's light or dark setting as before. What each tab shows, and its words, are the same.
- Lamp colours mean the same everywhere: green works, ivory waits, amber wants your eye, red is trouble, an unlit lamp is over or idle.
- Baton is a green screen, and each news topic is a small one.
- A dial over the free space of D: and E:, 0 to 500 GB, with the 40 GB and 100 GB marks in red and amber.
- Projects that need you, chats with something to read and the breach watch are alarm tiles, lit amber all over.
- Anything with no fresh reading looks switched off: counters, dials, Baton when the rig is silent, news from before today, and an On track lamp not updated for over 2 days.
- New icon, one lit button on a green steel panel, under new file names. The sizes Windows uses for the taskbar, Start menu and browser tab are each drawn for that size.
- rig_line.py's help text and the notes for Claude name the folder the rig now runs its senders from. No rig script works differently.
- Tests for the dials, for parts that look switched off and for the Windows icon sizes.

## v0.11.3, 26/12/26 2027 hrs
- Rig tab: a running job and the Claude session that works on it are one row in Baton, not two. The session's name and step are under the job's name, and its start, time at work, last sign of life, progress and whether it needs you are in the same columns, each with its name in front.
- Nothing in Baton reads as waiting. A session whose job is only booked is in Queued under that job.
- When a job has ended and a session still names it, the session has its own row again and says when the job ended.
- The Rig tab's number counts rows, so a job and its session count as one.

## v0.11.2, 26/12/26 1516 hrs
- Rig tab: Baton holds only what is running now. Failed work that needs you is on top of Finished, and the folded heading says so, such as "81, 17 failed, 2 need you".
- Sessions that wait for you, for a chat or for a job are in Queued with their status as before, and so are bookings whose time passed with no start.
- The line that says claude-rig is idle, or that its looks have stopped, is in Queued.
- The Needs you box names everything that needs you, not only the first.

## v0.11.1, 26/12/26 1500 hrs
- Rig tab: when the rig has stopped sending for over 12 minutes, Baton no longer counts work as running. It says "not known" and what was open when the rig last sent, and Rig now no longer names a session as working.

## v0.11.0, 26/12/26 1445 hrs
- Rig tab: the table has three sections, Baton, Queued and Finished. Baton and Queued are always open. Finished is folded, and opens and closes on a press.
- Baton holds what is running now, then what else has started: lines that need you, bookings past their end and lines with a chat. Its heading counts what is running, such as "2 jobs running" or "1 job and 1 session running". A job or session with no sign of life is counted apart.
- A session that waits for a job sits under that job and is not counted again.
- With nothing running, Baton says so. The line that says claude-rig is idle, or that its looks have stopped, has moved there.
- Queued holds what has not started, in the order it will start, with what each one waits for. A booking now names the jobs it waits for.
- Finished has the same rows as before, failed ones included, in the same one table. It stays open or folded as you left it when the board reads again.
- Rig now: when the rig is free but a Claude session is working, the small text names it.
- Tests for the three sections, the count, the queue order and what a booking waits for.

## v0.10.0, 26/12/26 1231 hrs
- Rig tab: every piece of work on the rig can have its own line that names who does it, for Local LLM and World Sim alike. The line reads the worker first (claude-rig, claude-rig window or World Sim rig), then the piece of work and its step, then who has the baton and since when: Queued, Working, Waiting for a job, With a chat (which one, and what is asked), Waiting for you, or Finished.
- A queued line says by when it starts. If that time passes with no start, it says so in red.
- A line that nothing keeps signing shows when it was last updated, and never reads "No sign of life".
- When claude-rig has nothing queued or running, a small line above the table says it is idle and when it last looked for work. If its looks have stopped, the line says that instead.
- Lines sent the older way look as they did, in the same one table.
- Bookings can hold "heavy", for a job that keeps a core busy or needs a lot of memory. "heavy-ok" on a GPU booking lets heavy work run beside it. "Overlaps" now shows only for two bookings that really can't run together.
- With two jobs on the rig at once, Rig now says how many and names each one. Before, it named only one.
- Free from says "Not known" while a job on the rig is past its expected end. Before, it said the rig was free.
- Database record: supabase/migrations 0011 (the new fields, and when each worker last looked). The page works before and after it.
- Rig: tools/rig_alive.py sends the new fields and the workers' last looks, and clears old World Sim lines. New tools/rig_line.py writes a line with one command, and can keep it alive while a long command runs. rig_push.py is unchanged.
- Tests for each kind of line, the idle line, the clash rules, two jobs at once, the sender and the new helper.

## v0.9.4, 25/12/26 1601 hrs
- Rig tab: a Claude session that failed stays in the open table, reads Failed and says Yes under Needs you, until it runs again or Local LLM's side clears it. It counts in the Needs you box and in the Rig tab's colour and number. After that it folds under Show finished with the older failures.
- A failed session's small text starts with "Note" instead of "Open next", since it says what happened. Finished sessions keep "Open next".
- Failed jobs stay as they were: under Show finished, with nothing asked of you.
- Database record: supabase/migrations 0010 (public.board_rig marks the failures that are still open; no stored data changes). Until it is applied, failed sessions fold away as before.

## v0.9.3, 25/12/26 1459 hrs
- Rig tab: a Claude session that failed keeps its own row under Show finished, also after it starts again under the same name. Two failures of one session are two rows. Each stays 8 days, as finished jobs do.
- A rig job that ended with an error now reads Failed, in red, with its exit code under it. Before, every ended job read Done. A job whose exit code the rig didn't give still reads Done.
- The number of failed ones on the Show finished line counts jobs as well as sessions.
- The rig sender passes on each job's exit code, and its --dry-run lists how many ended jobs have one. The older sender keeps working.
- Database record: supabase/migrations 0009 (exit code on end lines, failed session attempts), applied 25/12/26.

## v0.9.2, 25/12/26 1445 hrs
- Rig tab: jobs and Claude sessions are in one table, and the separate Claude sessions table is gone. A session's row is tinted and tagged "Claude session".
- Everything the two tables showed is still there. A session's step sits under its name, what it waits for and what to open next under its status, and its progress under Last seen alive, as for jobs. An ended session's progress sits under its step.
- Sessions that have ended, failed ones too, fold away with finished jobs under Show finished, newest end first. The line counts both and says how many sessions failed.
- In the open table a session that needs you comes first, and one that waits for a job sits right under that job.
- The number on the Rig tab is now the rows of the open table: live bookings and open sessions. Rig now, Free from and the overlap check are still about bookings only.
- One line under the table explains Last seen alive for both.
- Tests that every field of both kinds of row shows, open and finished.

## v0.9.1, 25/12/26 1353 hrs
- Rig tab: Claude sessions are now a table in the same format as the rig jobs, in place of the cards. Open sessions come first, ended ones below them. On a phone it stacks into labelled rows, as the jobs table does.
- Columns: Project, Session, Step (with progress under it), Start, Actual end, Status, Last seen alive, Waits for, Open next and Needs you. Nothing the cards showed is dropped.
- A session that needs you has the status "Waiting for you" and a Yes under Needs you. One with no sign of life keeps its last status, with the red mark under Last seen alive, as jobs do.
- Relay tab: the line at the bottom now says when messages go. The relay clears one 7 days after it is read, or when it expires, normally after 14 days, if nobody reads it.

## v0.9.0, 24/12/26 1925 hrs
- New Relay tab: every chat project, Duet channel and Code project on the relay, each with everyone it can message and how long ago that connection was last used. A Find box narrows it to one name. Names with no connection are listed too, in a dashed box.
- The chats with messages waiting come first, under Say "check relay" in, with how many wait, who sent them and since when. The tab carries the same count, and none when nothing waits.
- "None kept" means the relay holds no message to date the connection by, since it clears old ones. It does not mean the connection was never used.
- It is read live from the relay itself, so a connection added or removed there shows without a new version. The page never gets message text or topics, and marks nothing as read.
- On a phone each tab is now as wide as its own words need, so four fit side by side.
- Database record: supabase/migrations 0008 (public.board_relay, read only, members only), applied 24/12/26.
- Tests for the Relay tab and for a relay read that fails. CLAUDE.md now says which Duet channel maintains the app.

## v0.8.0, 24/12/26 1759 hrs
- Rig tab has a new Claude sessions list below the bookings, for sessions claude-rig starts by itself with no window. Each card shows the session, its step, its state, when it started and when it was last seen. It also shows how far it is, which job it waits for and what to open next, when the session gives them.
- An ended session says Finished or Failed with the time it ended, under an Ended heading below the open ones. It stays until the rig removes it.
- A session that needs you comes first and adds to the Needs you card and to the number and colour on the Rig tab.
- A queued, running or job-waiting session not seen for over 12 minutes shows "No sign of life". When the rig itself stops sending, sessions show "Rig not sending" and no live one is called dead. A session that waits on you or on a chat is never called dead.
- Sessions are not bookings: Rig now, Free from and the overlap check ignore them. With no sessions the list takes no space.
- Database record: supabase/migrations 0007 (board.rig_sessions and board.rig_writer.sessions_at; public.board_rig_sessions_push_token for the rig; public.board_rig returns both), applied 24/12/26.
- Rig: tools/rig_alive.py now sends the session files as a second set beside the job signals. A fault in one set does not hold up the other or the booking push.
- Tests for each session state on the page and for the session sender.

## v0.7.0, 24/12/26 1724 hrs
- Rig tab has a new Last seen alive column for live bookings, so a job that runs without a window can no longer crash unnoticed. It shows how long ago the job was last seen, with its progress when it gives one, such as "1 of 4 months". Queued jobs show it too, marked "in the queue".
- A job not seen for over 12 minutes shows "No sign of life" with the time it was last seen. A job that sends no signal shows "Unknown", because some jobs run without one. When the rig itself stops sending, jobs show "Rig not sending" and a note says so, and no job is called dead for it.
- The Rig now card says when the job on the rig was last seen, and turns red when there is no sign of life.
- Until the rig sends its first signals, every live booking shows "Unknown".
- The rig table stacks into labelled rows on any screen narrower than 1080 px (was 900 px), as eleven columns do not fit there.
- Database record: supabase/migrations 0006 (board.rig_alive and board.rig_writer.alive_at; public.board_rig_alive_push_token for the rig; public.board_rig returns both), applied 24/12/26.
- Rig: new tools/rig_alive.py sends the job signals when they change and every 5 minutes anyway. rig_push.py calls it at the end of each run; a fault in it never stops the booking push. The repo's rig_push.py also gains the D: and E: free space code the rig's copy has had since 18/12/26.
- Tests for the signal states on the page, the alive sender and the free space push.

## v0.6.0, 24/12/26 1704 hrs
- Rig tab has a new Actual end column beside Expected end, in the live table and under Show finished. A finished job shows both, so it is easy to see how far off the booking was. A live job says "Not yet". A cancelled job shows when it was cancelled, marked cancelled.
- Expected end now stays as booked after a job finishes. Before, it was replaced by the time the job ended. A cancelled job's Start also stays as planned; it used to turn into the time of the cancel.
- The rig table stacks into labelled rows on any screen narrower than 900 px (was 640 px), as ten columns do not fit there.
- Tests for the new column, including end and cancel lines that repeat their own time as the expected end, as the rig writes them.

## v0.5.3, 23/12/26 2118 hrs
- The icon files have new names with the colour in them (icons/icon-green-192.png and so on), so apps installed before v0.5.2 can pick up the green icon. Chrome looks for a new icon only when its address in the manifest changes, and v0.5.2 kept the old names. The pictures and the app's identity are unchanged.
- On a computer: tap Reload when the app offers it, then open the 3-dot menu and accept Review app update.

## v0.5.2, 21/12/26 1705 hrs
- New icon so the app stands out on the taskbar and Home screen: a forest green tile with a 2 x 2 board of cards, one amber and three cream. It used to be a navy tile with list lines, which looked like the Claude rig and Market list icons beside it. All sizes are redrawn, maskable included. The app's identity (/statusboard/) is unchanged.

## v0.5.1, 21/12/26 1458 hrs
- The installed app has its own identity, /statusboard/. Before, it shared the site's root address with Market list, so Chrome took the two for one app and swapped the name and icon. Anyone who installed it before this version installs it again once.
- The static check fails if the app's identity is ever anything else.

## v0.5.0, 20/12/26 1112 hrs
- News tab groups headlines by topic instead of by site: Singapore, AI and tech, Geopolitics, Chemistry, Weather and hazards, in that order. Each topic is one card with its headline count; headlines run newest first and show which site they came from. A topic with nothing shows "Nothing today."
- Topic for each headline: the feeder's own topic when news.json gives one; otherwise the app picks one from key words in the title and summary, then the site's usual beat (CNA, Straits Times and Business Times Singapore, The Verge AI and tech, C&EN Chemistry, other world sites Geopolitics). A line under the topics says how many were sorted by the app.
- Each site's status chip and note moved under a Sources fold below the topics. It opens by itself when a site is not OK.
- Banner has a Daily Journaling link to that claude.ai project.
- Tests for the topic rules, the topic cards, the Sources fold and the banner link.

## v0.4.0, 19/12/26 2236 hrs
- New News tab: the rig news feeder's morning run (news.json). BREACH WATCH sits on top when it has items, then one card per site in the feeder's order with a status chip (OK green, PARTIAL amber, BOT CHECK, CONSENT WALL, PERMISSION PROMPT, TIMEOUT or ERROR red) and its headlines; titles link to their articles when the link is a plain https address. Shows the run time and how many sites were read, and an Out of date note when the newest run is from before today. The tab count is the number of breach watch items.
- Database record: supabase/migrations 0005 (board.news, one row per run_date; public.board_news_push_token for the rig and public.board_news for the page, members only), applied 19/12/26.
- Rig: new tools/rig_news.py sends news.json when its contents change, and always on its first run. rig_push.py calls it at the end of each run, so it keeps the 1-minute cadence; a news fault never stops the booking push.
- Tests for the News tab, the news rules and the news sender.

## v0.3.0, 18/12/26 2053 hrs
- Rig tab shows free space on the rig's D: and E: drives, in GB with one decimal, under the three readouts. 100 GB or less shows in the watch colour (Low, 100 GB mark), 40 GB or less in the fail colour (Very low, 40 GB mark). A drive the rig did not read shows "not read"; otherwise the card says when the rig sent the figures.
- Database record: supabase/migrations 0003 (rig_writer free_d_gb and free_e_gb, board_rig_push_token takes them) and 0004 (board_rig returns them), both applied 18/12/26.
- Tests for the free-space marks and for the two cards on the page.

## v0.2.0, 15/12/26 2201 hrs
- Rig tab count now shows live bookings (running, booked or stale). It used to count only bookings waiting on Gary, so a running job showed as 0. It is in the needs-you colour when one waits on him, teal otherwise.
- Wide screens (900 px and up) use the width: page up to 1320 px, Progress cards in 2 columns, 3 on very wide screens, each card's button at its foot. Phones unchanged.
- Hovering a tab count says what it counts.

## v0.1.0, 15/12/26 2136 hrs
- First version: Progress and Rig tabs, read from the board schema in Supabase after signing in with the aichat sign-in.
- Progress: areas sorted needs you, blocked, on track, idle; idle folded away; updates older than 2 days marked; Open channel button for claude.ai links only.
- Rig: live bookings sorted by start with project, job, holds, booked at, start, expected end, status, free in and needs you; overlapping bookings on a shared hold flagged; finished ones behind Show finished; a note when the rig has not sent the board for over 2 hours.
- Installable on the phone (manifest, icons, service worker with a Reload prompt for new versions).
- Database: schema board with progress, rig, rig_writer and members tables, locked to members through board_me, board_progress and board_rig; the 9 Progress board rows moved across.
- Rig writer: tools/rig_push.py sends the rig booking file every minute with a token that can only add booking lines; the database keeps only the token's fingerprint.
- Checks: static check, logic tests, a page test with a fake board and tests for the rig sender.

## Brief, 15/12/26 2043 hrs
- Asked for in the localllm-worldsim channel: one phone app with two tabs, Progress and Rig, data in the travelboard Supabase project under a new schema, readable only by Gary's aichat sign-in, the old artifacts left as they are.
