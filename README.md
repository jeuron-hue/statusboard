# statusboard

A small phone app that shows five things at a glance:

- **Apps**: a tile for each of Gary's apps, lists and pages, with one or two sentences on how it stands and a button that opens it. Arrange lets you drag the tiles into your own order and sections.
- **Progress**: how each of Gary's projects stands: one card each (needs you, blocked, on track, idle) with its open matters, each signed by the chat that wrote it. Done on a matter tells that chat that you did it, and Drop tells it to leave the matter out, the next time it writes.
- **Rig**: who has the shared rig now, when each job was last seen alive, what is booked next, and any booking that waits on Gary. Claude work on the rig shares the table, one line for each piece of work: who does it, who has the baton now and since when. So do the sessions of the rig's own language model: a chat or a task, and until when it has the rig, never what it is about. The table has three sections: Baton (what runs now), Queued and Finished. Opened on the rig, the tab also shows the model's rails, on or off.
- **News**: the morning headlines the rig news feeder read, site by site, with a breach watch list on top.
- **Relay**: which of Gary's chat projects, Duet channels and Code projects can message each other, when each connection was last used, and which chats have messages waiting to be read.

It is a single web page that can be added to the Home screen. It reads from a private Supabase database and shows nothing until you sign in with an account that is on the board's member list. No data is stored in the app's cache.

Open it at https://jeuron-hue.github.io/statusboard/ once GitHub Pages is switched on for this repo.

## How it works

- The page (index.html, css/, js/) has no build step. js/logic.js holds the rules for sorting and status; js/app.js draws the screen.
- The data sits in a schema called `board` in a Supabase project. The page can only read it through seven functions that check who is signed in, and can only write two things, your own order of the tiles and the matters you mark done or drop, through three more. The list of apps and their addresses is in the database too, so adding an app needs no new version. The Relay tab reads names, counts and times from a second schema, `relay`, and never the messages themselves. supabase/migrations/ holds the SQL.
- The rig sends its booking file every minute with tools/rig_push.py, using a token that can only add booking lines and news rows and replace the job signals, the session list, the workers' last looks and the model's sessions. tools/rig_alive.py, run by the same job, sends when each job was last seen alive, how each Claude session stands and when claude-rig last looked for work. tools/rig_line.py lets a session on the rig write its own line with one command. tools/rig_news.py, also run by it, sends the morning news file when it changes, and tools/rig_llm.py the model's sessions. The token stays on the rig; the database keeps only its fingerprint.
- The service worker (sw.js) keeps a copy of the page's own files so the app opens fast. It never stores board data and never touches other websites.

## Tests

```
npm install
npm test
```
