# Shorts Studio: notes for Claude

Local tools for the owner's Shorts channels (Oops Diary, Unreal Shorts TV). Two halves in one small server:

- **Collector**: he browses Instagram (or any site) in a dedicated Chrome window (its own profile, plus the small extension in `extension/`), presses S on a clip, picks a category, tags and a score, and it downloads into the clip library.
- **Editor**: Claude builds the first cut of a reel as a project file; he changes it on a timeline (clips, words, music, sound effects) and exports. His changes are recorded and shape the next first cut.

The owner does not read code. Show results (the page, screenshots, an MP4), use plain words, and no em or en dashes in anything he reads, including UI text.

## Run, test
- Start: `node server/index.js` (port 4777), or double-click `Start Shorts Studio.command`. Pages: `/` home, `/library/`, `/editor/?p=<project id>`.
- Tests: `node --test`. Collector against a hidden throwaway Chrome: `node test/collector_live.js <dry|save|multi|library|home>`. Node 22 or later. **No npm dependencies, no build step.** Keep it that way unless he agrees to a download.
- ffmpeg, ffprobe and yt-dlp are the copies in `../tools/` (see `server/lib/config.js`). Chrome is the installed app.

## Where things live
| What | Where | Notes |
|---|---|---|
| Code | this repo | `server/` (Node, ESM), `web/` (plain JS modules) |
| Clip library | `../clip_library/` | `clips.json` (the index: id, category, tags, score, source, media facts), `media/`, `thumbs/`, `trash/` |
| Folder sync | `server/collector/sync.js` | Files dropped into `clip_library/media` get a record with `needs_details`; edited files are re-measured; gone files are marked `missing`. `SS_NO_SYNC=1` turns it off in tests |
| Checks | `server/qc/` | `watermark.js` (OCR through `tools/ocr.swift`, built on first use into `local/bin/ocr`, plus logo shapes), `check.js` (measured video checks); `POST /api/qc/check {project}`, `GET` the last report; `node tools/check_video.js` |
| Sound library | `../sfx_library/` | **Read only.** His scores and `when` tags live there and are frozen. Never write to it |
| Reaction library | `../reaction_library/` | **Read only.** His reaction clips and meme images, scores and tags (`reactions.json`) |
| Layout and channel marks | `data/layout.json`, `data/channels.json`, `web/editor/brand/` | Where things go on the frame; each channel's logo and name |
| Taste data | `data/taste/` | `sound_cuts.json` (saved cuts), `judgments.jsonl` (every judgment, append only), `learned.json` (summary, rebuilt) |
| Categories | `data/categories.json` | At most 20. One per clip: the first that fits, top to bottom |
| Projects | `projects/<id>/` | `project.json` (working cut), `baseline.json` (first cut as handed over), `history/` (copy per export). Not committed |
| Exports | `exports/` | Not committed |
| Clip saver extension | `extension/` | Loaded by hand, once, into the clip browser's profile. Chrome remembers the folder path. Talks only to `127.0.0.1:4777` |
| Browser profile, caches | `local/` | Holds his site logins. Never commit, never read cookies from it |

Media inside a project is named by reference, never by full path: `yt:<path in the channel folder>`, `sfx:<file>`, `clip:<path in clip_library>`, `proj:<path in projects>` (`resolveSrc` in `server/lib/config.js`).

## His decisions (29 Nov 2026)
- **Voices by channel** (his correction, 29 Nov): **Oops Diary** narration is **Ash** (`VU16byTywsWv5JpI8rbc`, `research/reaction_channel_2026-11-26/NARRATION_STYLE.md`); **Unreal Shorts TV** intro lines are **Onyx** (`G9rWykhzVZsoq0jQE1RP`). Never swap them. (An early Diary brainstorm, concepts.md, names Onyx: superseded.)
- **Reactions:** the usual kind is the full-screen cutaway right after the impact (place "after", split the clip and come back for the aftermath, as the hits do), about 2 per Short, at most 1 per clip. A box over the clip only when the clip must keep playing.
- **Rank labels:** shown at the clip's start (`label_at` about 0.1), written as a teaser that gives nothing away ("bro thought...", "+999 aura"). Our own line still comes after the payoff.
- **Mark:** logo plus channel name, never over a face: in a ranking it sits in the band; in a diary reel move it (`watermark_pos`) to a corner with no face, and check the frames.
- **No voice** on Unreal Shorts TV (his accent, no mic, 12 Shorts a day): our written line per entry is the commentary.
- **Rankings count down from one number more than there are clips and never reach it** (4 clips: 5, 4, 3, 2): viewers wait for number 1. `ranking.tease: false` turns it off.
- **Every ranking opens with a blurred clip of the Short** (`plan.intro`) under one voice line ("Ranking the craziest ...") and the riser; the first clip starts as the riser's sound ends (the builder measures where it really ends). The voice is **Onyx** (ElevenLabs "Onyx - Clean Conversational Voiceover", `G9rWykhzVZsoq0jQE1RP`, eleven_v4, about 64 credits a take, trimmed and sped up 1.1x): his pick on 29 Nov, replacing Ash (Ash stays the Oops Diary voice). Pick an intro moment that is bright when blurred: the 4D theatre at 3.0 s looked black (brightness 21 of 255). Aim for about 32 s or longer.
- **Our mark** sits near the bottom of the clip, translucent (60%), just above YouTube's title area.
- **Title** 68 px (Aura's measured size). The 9 shortlisted channels are approved for a later study; his own channel count stays small for now.
- **Transitions** (29 Nov, later): his air whoosh (Cinematic Air Whoosh 2, `yt:assets/sfx/sdanezis-cinematic-air-whoosh-2-597160.mp3`, loudest at 1.21 s) on every cut between entries, its peak on the cut, at -12 dB. The metallic riser only under the blurred intro, **never between entries**. The builder does both.
- **Freeze only where the moment needs it.** He took the freeze and push-in off three clips that work without one (croc fishing boat, 4D train, 4D movie night). Hold the peak when the action is too quick to read or the hold builds suspense (a bite about to land); otherwise let the clip play.
- **The first frame is the blurred intro, never black.** The export starts on it; the editor's Play waits until the clip under the playhead has its picture.
- **Danger he did not name:** pick by tags (Menace, Scary Surprise, Scary...), and vary across a Short: he swapped "This is the end" off a clip where the bite had not landed yet. Our "oh shit", a danger sting and "This is the end" each have their own moment.
- **Thumbnail:** he names the frame; give him that exact frame as a 1080 x 1920 image (with the title and list) plus its time in the Short for the YouTube app's frame picker.
- **Name:** the channel is **Unreal Shorts** (Unreal Shorts TV, @UnrealShortsTV). He dictates with Wispr Flow, so "Unreal Shots" in a message is a slip; check names against this file.

## The rules from the million-view hits
`research/shorts_layout_2026-11-28/TOP_VIDEOS_LESSONS.md` section 6 holds 47 first-cut rules from the hits of Aura Shorts, ShiverGecko, Xavero Ranks and LevRanks (outliers only), each with its numbers and where it goes in a plan file. Apply them to every first cut from 30 Nov 2026 (his word; the crocodile and 4D Shorts of 29 Nov keep their cut). His own decisions above win where they differ: about 32 s or longer (the hits run 20 to 30 s), the blurred intro with a voice line (LevRanks' hits do the same), the extra number never reached, and the sounds he names. The ones to remember:
- The opener moves on frame 0 and surprises by 2.6 s; #1 is the biggest payoff; later entries a little shorter; hard cuts; something new every 3 to 4 s.
- Freezes on the peak, 0.4 to 1.2 s with a push-in of 1.3 to 2.2 times (zoom 0.77 to 0.45), one long freeze of 1.7 to 2.4 s with one sting per Short.
- 2 to 6 short voice bites from the library by their tags: overconfidence 1 to 2 s before the fail ("I got this"), a launch bite, a "no" bite after the hit; a hit sound on every impact; music to the last frame.
- End on the #1 payoff and cut 0.5 to 0.7 s after the last beat: no outro, no subscribe card.
- Never: wrong numbers on purpose, fake rules for likes, another creator's handle on screen, AI clips passed off as real (tick YouTube's synthetic box), slow motion.

## Building a first cut (what "make me a reel" means)
1. **Find the clips.** Read `../clip_library/clips.json` and filter by category, tags and score. When he refers to clips by description, this file is how you know which he means.
2. **Watch them** before deciding anything: contact sheets and the exact frame of each key moment (the channel's usual practice).
3. **Read his taste first:** `../sfx_library/sounds.json` (start with `how_to_pick`), `data/taste/learned.json`, `data/taste/sound_cuts.json`, and the last export summaries in `data/taste/judgments.jsonl`.
4. **Scaffold:** for a ranking, write `projects/<id>/plan.json` (the clips in order, in and out, freeze, sounds, label, line, cutaway, arrow; see the head of `tools/build_from_plan.js`, worked example `projects/crocodile_moments_ranked/plan.json`) and run `node tools/build_from_plan.js projects/<id>/plan.json`: it applies the rules below and writes the baseline. Otherwise `node cli.js new <id> --name "Title" --format <ranking|oops_diary> <clip ids or media refs>`, then write the rest of `project.json` by hand (format below).
5. **Pick sounds by his rule:** read all of a sound's `when` tags together as one description of the moment; among sounds that fit, a higher `score` wins more often; never pick a sound with no `when` tags. Then apply what was learned: prefer sounds he swapped in for that kind of moment, avoid ones he swapped out or deleted, use `level_db` when a sound has one.
5a. **His defaults** (owner, 28 and 29 Nov 2026): music starts from **QKTHR**, the track tagged "default background music" (the go-to default on most competitor Shorts he studied; it has the top music score), unless the video clearly needs another mood. Between ranking entries the transition is **his air whoosh** (Cinematic Air Whoosh 2, in the channel's assets, not the library: `yt:assets/sfx/sdanezis-cinematic-air-whoosh-2-597160.mp3`, loudest at 1.21 s), placed so its peak lands on the cut. The **metallic riser** (`popular-riser-metallic-sound-effect.mp3`, 2.8 s) is only for the blurred intro, ending as the first clip starts: never between entries. The quick whoosh (`whoosh-wind.mp3`) is for fast swaps inside an entry.
6. **Every sound gets a `slot`:** `when` (tags from the library's own vocabulary that describe this moment), `moment` (one plain sentence he will read), `alts` (3 to 5 runners-up in order, each with a short plain `why`), `picked_by: "claude"`. The editor shows `alts` first when he clicks the sound.
7. **Cuts:** a sound with a saved cut is always used with that cut. Otherwise start a sound effect at its `lead` (`warmLeads()` in `server/editor/sounds.js`), so its attack lands on the frame it is placed at.
7a. **Reactions, lightly** (owner, 28 Nov 2026: the ranking and the narration carry the video; reactions are seasoning). Read `../reaction_library/README.md`. Use `pickReactions` in `web/editor/rank.js` on the items from `loadReactions()` in `server/editor/reactions.js` (it leaves out removed and untagged ones), with tags from the reaction library's own vocabulary that describe the moment (it reads all of an item's tags together and never matches on a single tag; `place` must allow the slot; then score). At most one reaction per fail clip, not on every clip, and a full-screen AFTER punchline about once per video. Timing and length from the hits we studied (`research/shorts_layout_2026-11-28/REPORT.md` section g, million-view Shorts only): a reaction starts 0.1 to 0.2 s after the impact frame, never before the payoff; pictures 0.4 to 0.8 s, clips 0.6 to 1.1 s, never over 2.2 s; hard cuts; the full-screen one fills the clip area with the title, list and mark still on top. A freeze with a push-in on a face (1.3 to 2.7 times, 0.5 to 1.1 s) is a reaction of our own and often enough. OVER: the see-through `alpha` copy for green-screen clips, started at its `lead` (some start empty; `warmReactionLeads()` in `server/editor/reactions.js`), in a corner box from `data/layout.json`. Its own sound follows his `audio` setting (keep, mute, either). A picture, or a clip with its sound off, gets a paired sound effect when one fits by the same rule (`pickPairSound`: two shared tags, or a sound whose only tag is in the moment; item with `pair_of`, the reaction's `pair`). When none fits it stays silent and the panel says so: never force a one-tag match. Give every reaction a `slot` like sounds: `when`, `moment`, `alts` (`{reaction, why}`), `picked_by`. Worked example: `tools/build_reaction_demo.js`.
7b. **Arrows**: an item on the Arrows track with `keys` (tip position and angle per moment, in frame pixels). Bring it in 0.3 to 0.5 s before the moment, the tip 30 to 60 px off the person (at the body, never on the face or the spot of the fall), from the side with the most empty space, gone 0.3 to 0.5 s after (about 1 s on screen), then follow them: `trackArrow` in `server/editor/track.js` (or the editor's Follow this person; it maps through the clip area). Keep it clear of the rank list and the title band. Check the result on a frame sheet; drag the tip to correct. Its look (red block with a black edge, lands from 1.4 times its size in 0.3 s, no pulse) is `data/layout.json` "arrow". No hit we studied has an arrow that follows a person: it is our signature.
7c. **Channel mark**: `project.channel` ("unreal" or "oops") draws that channel's logo and name (data/channels.json) where `data/layout.json` says (its format's "watermark" first: a ranking puts it centred under the title in the band, a diary reel top left). `watermark: false` turns it off.
7d. **Ranking** (format "ranking", Unreal Shorts TV): `project.ranking = { title, style: "list" | "big", count: "down" | "up" }` (the format's `rank_style` is the default). Each clip item is one entry (`entry: false` leaves one out) with its list label in `rank_label`, shown `label_at` seconds into the clip: put it just after the payoff (a label shown at the clip's start gives the ending away). Add one short line of our own after each payoff (a text item, style "label"): the labels alone only describe what is on screen, and our own words are what makes the video ours. In any text, `*words*` take the accent colour (cyan) and `_words_` the second accent (pink). The title is at most 2 lines (it shrinks to fit). The list (3 to 5 entries, rows 125 px apart) stays on top during a full-screen reaction, as in the hits, and steps aside only for a text screen. Labels: at most 440 px wide. Our own line sits at y 1430 (format "ranking" label), 0.1 to 0.3 s after the payoff, at least 1.5 s. Worked example: `tools/build_ranking_demo.js`.
7e. **Another creator's mark**: a clip whose watermark check found or may have found a mark is shown whole (`fit: "contain"`), so the clip area never crops a mark away. Never cover one with a reaction box, the arrow or our text.
8. When the first cut is written, always run `node cli.js baseline <id>` (he may already have opened the bare clips, and that first open wrote a baseline), so the baseline is what he was actually handed. Then give him `http://127.0.0.1:4777/editor/?p=<id>`.
8a. **Check it**: after a test render (`node cli.js export <id> --check`), run the measured checks (`POST /api/qc/check`, or the Check button after an export), then `node tools/review_short.js <id>` (frame sheets and measured facts in `projects/<id>/review/`), look at them, and judge retention with the rubric in `research/shorts_layout_2026-11-28/retention_rubric.md`: hook in the first second, payoff, pacing, clarity, originality (ranking, narration, reactions, arrows). Write `projects/<id>/review/review.json` in the rubric's reviewer shape; his **Review** button shows it. Tell him what you would fix and what you expect, plainly.
8b. **Lessons from four review rounds of the kitchen ranking demo** (28 to 29 Nov 2026; scores 46, 63, 53 with a fail, 71 GOOD; `tools/build_ranking_demo.js` is the result):
   - Never start silent: the music from its measured start (a fade-in left v3 at -57 dB for 0.7 s, a hard fail) plus a sound about the action in the first 0.5 s.
   - Cut each entry to its moment: the action within about 1 s of the entry's start, 1 to 2 s of aftermath, the slow build-up cut.
   - Our line comes after the payoff (0.1 to 0.3 s), never before it. List labels show at the clip's start but only as a teaser (his decision, 29 Nov): a label that describes the outcome gives the ending away.
   - Every entry gets our own editing beyond the label: a hit sound where things land, a short hold (0.35 s) on the key frame with a push-in when the clip fills the area (ease back out after it), and one line of ours that only fits that clip (about what really happens: "Even the handle gave up", not a stock formula).
   - Our words never sit on the subject or a face: check the frames (the line, the list over a punchline). Under a short list the line sits just below it (y 1157 for 3 rows); move it to y 1430 when the action is there.
   - Mute a clip's own sound when it carries a song; keep talk and screams. The arrow ends as the moment happens, never long before it.
   - The clip must come from the filmer (credit and permission), never from a repost page.
8c. **Ready to upload:** each Short gets a folder in `exports/ready/<n>_<name>/` with the video, `thumbnail.jpg` and `.png` (1080 x 1920) and `details.md` (every YouTube Studio box filled in: title, description with the credit line and hashtags, AI use, audience, category, tags, visibility), plus `exports/ready/UPLOAD_PLAN.md` (order and times, ET and IST). The patterns come from `research/shorts_upload_2026-11-29/` (hits_metadata.md, platform_facts.md). On upload day he hands over the Studio tab; show him every field and wait for his yes before typing; run the real export first once he says the cut is final.
9. **Export only on his word:** `node cli.js export <id>` (server running), or he presses Export. Afterwards read the `export` judgment: it lists what he kept, swapped, removed, added, muted, re-cut and moved (moved against the picture, not sounds that rode along with their clip). `gone_with_clip` (and `reactions.gone_with_clip`) is what left with a clip or reaction he deleted: not his judgment of those sounds or reactions. For a render that is only your own check, use `node cli.js export <id> --check`: it records nothing, so your tests are never mistaken for his choices.

## Project file
```
{ id, name, format, channel, width: 1080, height: 1920, fps: 30, brief: {...}, ranking?: { title, style, count },
  captions: { style: "diary" } | absent,
  tracks: [
    { id: "video", type: "video", muted?: true,        // muted = the clips' own sound is off
      items: [ { id, type: "clip",   src, in, out, start, gain_db?, label?, view?, fit?, rank_label?, label_at?, entry?, clip_id? },
               { id, type: "freeze", src, at, dur, start, view? },
               { id, type: "card",   dur, start, text, style: "card" } ] },
    { id: "text",  type: "text",  items: [ { id, type: "text", start, dur, text, style: "title"|"label"|"rank", size?, y? } ] },
    { id: "voice", type: "audio", role: "voice", items: [ audio ] },
    { id: "music", type: "audio", role: "music", items: [ audio ] },
    { id: "sfx",   type: "audio", role: "sfx",   items: [ audio ] } ] }

audio = { id, type: "audio", src, sound?, start, in, out, gain_db, fade_in?, fade_out?, fit_video?, max_out?, anchor?, pair_of?, slot?, caption? }
reaction = { id, type: "reaction", reaction, kind: "clip"|"image", src, alpha?, still, mw, mh, media_dur?, media_has_audio?,
             start, in, dur, place: "over"|"after", box?: {x,y,w,h}, sound, gain_db, pair?, slot }
             (place "over": on the track of type "overlay"; place "after": an item in the video track, shown full screen)
arrow = { id, type: "arrow", start, dur, size?, keys: [{ t, x, y, angle }] }   (on the track of type "graphics")
```
- The video track is packed end to end: write each item's `start` as the end of the item before it (the first is 0). Nothing repacks a file written by hand; the editor recomputes `start` only when he changes the video track. Everything else is placed freely by `start`.
- Footage always plays at normal speed. To give the voice more time, hold a frame (`freeze`).
- Every video-track item fills the **clip area** (`data/layout.json`: below the title band in a ranking, the whole frame otherwise); the band's colour fills the rest. `view: { from: [x, y, w, h], to: [x, y, w, h] }` is the part of the source frame shown, in source pixels, easing from one to the other (a push-in). Absent means fill the clip area (crop to fit), except a clip much wider than the area, which is shown whole over a blurred copy of itself (`fitMode` in model.js); `fit: "contain"` or `"cover"` forces one. A text screen (`card`) fills the clip area with its colour (`bg`) and its words are drawn on top.
- `sound` is the file name in the sound library (then `src` is `sfx:<file>`). `fit_video: true` makes music run to the end of the video, never past `max_out` (set it to the saved cut's end when the track has one).
- A sound placed on a change of clip (a whoosh on the cut) gets `anchor: "cut"`: it then stays with that cut when the clip before it gets shorter or longer, and is not deleted with that clip. Without it a sound stays on the moment of the footage it starts in.
- A voice item's `caption: { group, words: [{ w, s, e }] }` (seconds into its file) feeds the diary page when `captions.style` is `diary`; a new `group` starts a new line.
- Text styles are in `web/editor/overlays.js` (`TEXT_STYLES`). Timeline rules are in `web/editor/model.js`, with tests.

## How the pieces fit
- Collector: `extension/panel.js` (the Save clip panel, in the extension's own script world) and `extension/capture.js` (reads copies of the answers Instagram's page gets to its own data requests) hand everything to `extension/background.js`, which posts to `POST /api/ext`. The server reads post data with `server/collector/instagram.js`, downloads the chosen file (`download.js`, plain fetch, no cookies; `ytdlp.js` for other sites) and writes `clip_library/clips.json` (`library.js`). `server/collector/browser.js` only starts Chrome with the profile folder and the start pages.
- Reactions: `server/editor/reactions.js` reads `../reaction_library/reactions.json` (read only; media as `rx:` references). The player shows them as video and image elements (`syncReactions` in `web/editor/preview.js`); the export overlays them with ffmpeg (`libvpx-vp9` decoder for the see-through WebM, a white frame round boxed ones, a blurred copy behind a full-screen one).
- Arrows, text, the rank list and the channel mark are drawn by `drawOverlays` (`web/editor/overlays.js`), so they look the same in the editor and the export. `data/layout.json` holds the frame layout (safe zones, text band, clip area and band colour per format, title, rank list, label, arrow, mark, reaction box), with `formats` overriding it per format (`layoutFor` in model.js); `/api/layout` serves it with `data/channels.json`. `ownTextBoxes()` in overlays.js says where our own words are at a moment, for the checks.
- Layers, the same in the player and the export: the picture (clip area, then the band), reactions over it (a full-screen one is part of the picture), then words, arrows, the rank list and the mark. The export is frame exact (time base 1/fps after the clips are joined).
- `web/editor/model.js`, `rank.js` and `overlays.js` are shared by the page and the server. The preview and the export draw text with the same `drawOverlays()`, so the export matches the preview: during an export a hidden Chrome opens `web/editor/render.html` and posts the text layer frame by frame to ffmpeg (`server/editor/export.js`).
- Edits go through `beginEdit / draft / commit` in `web/editor/main.js`: one undo step, one save, and the judgments for that edit. An undo takes its judgments back.
- "Keep sounds with clips" (`editVideo`, anchors in `model.js`): when a clip is trimmed, moved or removed, the sounds, words and voice on it follow.

## Rules that must hold
- **The collector is passive on Instagram.** It reads what the page already received and downloads the file he chose. It never clicks, scrolls, navigates or calls Instagram by itself, and never uses cookies for downloads. His accounts must not be flagged for automation. Never log in for him.
- **No debugger on his clip browser, ever.** Chrome started with a remote debugging pipe or port marks itself as automated (`navigator.webdriver` is true; measured on Chrome 158), and switches that hide the mark are not acceptable. His window is started with the profile folder and start pages only. A debugger is allowed in tests, on throwaway headless profiles (`tools/cdp.js`). A unit test guards this.
- **No blurring, cropping or covering another creator's watermark or credit.** The editor has no such tool on purpose. Clips are published only with the filmer's permission and credit; he handles permission himself.
- The server listens on 127.0.0.1 only and refuses other origins. Keep both checks.
- Deleting a clip moves it to `clip_library/trash/`. Nothing is hard-deleted.
- Ask before any download or spend, as everywhere in this channel folder.
