# Shorts Studio: guide for an AI assistant

A local video editor for YouTube Shorts. You write the first cut of a video as a project file. A person edits it on a timeline and exports an MP4. Their edits are recorded, and you read them before the next first cut. `README.md` has the overview, the requirements and the library file formats.

In comments and test names, "the owner", "he" or "his" means the person at the editor.

## Run and test

- Start: `node server/index.js`, or `PORT=4790 node server/index.js` for another port. Give `cli.js` and the tools the same `PORT`. Pages: `/`, `/library/`, `/editor/?p=<project id>`.
- Tests: `node --test`. Tests that need ffmpeg are skipped when it is missing, so run them with ffmpeg on the PATH.
- The tests do not cover a full export. After a change to the export or to drawing, run `node cli.js export <id> --check` (the server must be running) and look at the video.
- `node tools/shoot.js "/editor/?p=<id>" local/page.png` takes a picture of a page, to check a change to the interface.
- `SS_NO_SYNC=1` turns off the folder watching and the watermark checks of the clip library.

## Where things live

| What | Where |
|---|---|
| Server start, HTTP layer, settings, ffmpeg calls | `server/index.js`, `server/lib/` |
| Clip library: records, folder sync, watermark checks | `server/library/` |
| Projects, export, edit log, sounds, reactions | `server/editor/` |
| Checks on a finished video, watermark check | `server/qc/` |
| Pages | `web/library/`, `web/editor/`, `web/shared/` |
| Frame layout, channels, clip categories | `data/layout.json`, `data/channels.json`, `data/categories.json` |
| Edit log, its summary, saved sound cuts | `judgments.jsonl`, `learned.json` and `sound_cuts.json` in `data/taste/` |
| Media, work files, renders, caches | `libraries/`, `projects/`, `exports/`, `local/` (with `data/taste/`, all ignored by git) |

Media is named by reference, never by full path: `clip:<path in libraries/clips>`, `sfx:<file in libraries/sfx/sounds>`, `rx:<path in libraries/reactions>`, `proj:<path in projects>`. `resolveSrc` in `server/lib/config.js` turns a reference into a path and refuses one that leaves its folder.

## How the pieces fit

- `web/editor/model.js` (timeline rules), `rank.js` (swap lists) and `overlays.js` (drawing) are shared by the page, the server and the tests. Keep DOM and Node APIs out of `model.js` and `rank.js`.
- An edit goes through `beginEdit`, `draft` and `commit` in `web/editor/main.js`. That gives one undo step, one save, and the log entries for that edit. An undo takes its log entries back.
- With "Keep sounds with clips" on, sounds, words and voice follow the clip they sit on when it is trimmed, moved or removed (anchors in `model.js`).
- The layers are the same in the preview and the export: the picture, then reactions over it, then words, arrows, the rank list and the channel mark.
- Export (`server/editor/export.js`): `buildGraph` writes one ffmpeg graph for picture and sound. A hidden Chrome opens `web/editor/render.html`, draws the top layer with `drawOverlays()` and posts PNG frames, which the server pipes into ffmpeg.
- Checks (`server/qc/check.js`): black picture, still picture, silence, loudness, length, frame size, other creators' marks, and words or graphics under YouTube's buttons. `node tools/check_video.js --project <id>` runs them on the newest export.

## The frame

The frame is 1080 x 1920. YouTube covers the top 240 px, the bottom 400 px, and a column on the right from x 880 and y 720 down. Keep words, arrows and reaction boxes out of those zones. `data/layout.json` holds these zones, the clip area and the place of every text, with overrides for each format under `formats`.

## Project file

`projects/<id>/project.json`. All times are in seconds.

```
{ id, name, format, channel, width: 1080, height: 1920, fps: 30,
  ranking?: { title, style: "list"|"big", count: "down"|"up", numbers? },
  captions?: { style: "diary"|"bold", ... }, transition?: { style: "blur", frames? },
  tracks: [
    { id: "video", type: "video", muted?, items: [
        { id, type: "clip", src, in, out, start, gain_db?, label?, view?, fit?, rank_label?, label_at?, entry?, clip_id? },
        { id, type: "freeze", src, at, dur, start, view? },
        { id, type: "card", dur, start, text, style: "card", bg? } ] },
    { id: "reactions", type: "overlay", items: [reaction] },
    { id: "graphics", type: "graphics", items: [arrow] },
    { id: "text", type: "text", items: [ { id, type: "text", start, dur, text, style: "title"|"label"|"rank", size?, y? } ] },
    { id: "voice"|"music"|"sfx", type: "audio", role: <same as id>, items: [audio] } ] }

audio    = { id, type: "audio", src, sound?, start, in, out, gain_db, fade_in?, fade_out?, fit_video?, max_out?, anchor?, pair_of?, slot?, caption? }
reaction = { id, type: "reaction", reaction, kind: "clip"|"image", src, alpha?, still, mw, mh, media_dur?, media_has_audio?,
             start, in, dur, place: "over"|"after", box?: { x, y, w, h }, sound, gain_db, pair?, slot }
arrow    = { id, type: "arrow", start, dur, size?, keys: [{ t, x, y, angle }] }
slot     = { when: [tags], moment, alts: [{ sound | reaction, why }], picked_by }
```

- The video track has no gaps. When you write a file by hand, set each `start` to the end of the item before it. The editor repacks the track only when it is changed there.
- Footage plays at normal speed. To hold a moment, split the clip and put a `freeze` between the parts. Give the second part `entry: false`, so it does not count as a new ranking entry.
- `view: { from: [x, y, w, h], to: [x, y, w, h] }` is the part of the source shown, in source pixels, eased from one to the other. Without it a clip fills the clip area, except that a much wider clip is shown whole over a blurred copy (`fitMode`). `fit: "contain"` or `"cover"` forces one.
- A reaction with `place: "after"` is an item on the video track and fills the clip area. With `place: "over"` it sits on the reactions track in its `box`.
- `ranking.numbers` is the list from the top row down, and the rows fill from the bottom up in play order. Without it, a countdown starts one above the number of clips and never reaches 1.
- In any text, `*words*` take the accent colour and `_words_` the second accent.
- `fit_video: true` makes music run to the end of the video, never past `max_out`. `anchor: "cut"` keeps a sound on a cut instead of on the footage.
- A voice item's `caption: { group, words: [{ w, s, e }] }` holds its words, with times in seconds of the audio file.

## How swap lists rank

`rankSwaps` in `web/editor/rank.js` orders what could replace a sound or a reaction. Its constants are in `SWAP`.

1. Music is compared only with music, sound effects only with sound effects, and reactions only with reactions their `place` allows.
2. The picker's own runners-up (`slot.alts`) come first.
3. Tags are read as words with their endings trimmed. A rare word weighs more than a common one. The tags of the moment count in full, and the current item's own tags count half.
4. Among items that fit, the word match decides first. The points (the hand-given score and what past choices add, scaled from 0 to 1) count 0.3 as much.
5. The rest follow by points. Untagged sounds come last.

Automatic picks (`pickReactions`, `pickPairSound`, `rankAlternatives`) use the stricter `fitsMoment`: two shared tags, or the only tag an item has.

## Making a first cut

1. Find clips in `libraries/clips/clips.json` and look at their frames before you decide anything.
2. Read `learned.json`, `sound_cuts.json` and the latest `export` entries of `judgments.jsonl` in `data/taste/`, when they exist. Prefer sounds that were swapped in for that kind of moment, and avoid ones that were replaced or removed. Use their `level_db`.
3. Write the project. Either run `node cli.js new <id> --name "Title" <clip ids>` and edit the file, or write `projects/<id>/plan.json` and run `node tools/build_from_plan.js projects/<id>/plan.json`. The head of that script documents the plan. It needs a sound library with a track tagged "Default background music" (or `music.file` in the plan) and `whoosh-wind.mp3` (or `transition: false`).
4. Give every sound and reaction a `slot`. `moment` is one plain sentence that the person reads, and `alts` are your runners-up. Never pick an item without tags.
5. Run `node cli.js baseline <id>`, so that later edits are compared with what you handed over.
6. Render with `--check`, run the checks and look at the frames (`node tools/review_short.js <id>`). `--check` records nothing, so your own test is never counted as the person's choice. Export without it only when they ask.

## Rules

- The server listens on 127.0.0.1 only and refuses requests from other origins. Keep both checks (`server/lib/http.js`).
- Deleting a clip moves it to the library's `trash/` folder. Nothing in a library is hard-deleted.
- The sound and reaction libraries are read only for the app.
- No npm dependencies and no build step.
- The preview and the export must keep sharing the drawing code. Do not draw words or graphics in only one of them.
- The app never hides another creator's watermark. It shows such a clip whole and warns. Do not add a tool that blurs, crops away or covers a mark, and do not put words or a reaction over one.
- A person's own answer about a watermark is never replaced by a check.
- Run the tests before you call a change done, and add one for a rule you change.
