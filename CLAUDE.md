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
| Sound library | `../sfx_library/` | **Read only.** His scores and `when` tags live there and are frozen. Never write to it |
| Taste data | `data/taste/` | `sound_cuts.json` (saved cuts), `judgments.jsonl` (every judgment, append only), `learned.json` (summary, rebuilt) |
| Categories | `data/categories.json` | At most 20. One per clip: the first that fits, top to bottom |
| Projects | `projects/<id>/` | `project.json` (working cut), `baseline.json` (first cut as handed over), `history/` (copy per export). Not committed |
| Exports | `exports/` | Not committed |
| Clip saver extension | `extension/` | Loaded by hand, once, into the clip browser's profile. Chrome remembers the folder path. Talks only to `127.0.0.1:4777` |
| Browser profile, caches | `local/` | Holds his site logins. Never commit, never read cookies from it |

Media inside a project is named by reference, never by full path: `yt:<path in the channel folder>`, `sfx:<file>`, `clip:<path in clip_library>`, `proj:<path in projects>` (`resolveSrc` in `server/lib/config.js`).

## Building a first cut (what "make me a reel" means)
1. **Find the clips.** Read `../clip_library/clips.json` and filter by category, tags and score. When he refers to clips by description, this file is how you know which he means.
2. **Watch them** before deciding anything: contact sheets and the exact frame of each key moment (the channel's usual practice).
3. **Read his taste first:** `../sfx_library/sounds.json` (start with `how_to_pick`), `data/taste/learned.json`, `data/taste/sound_cuts.json`, and the last export summaries in `data/taste/judgments.jsonl`.
4. **Scaffold:** `node cli.js new <id> --name "Title" --format <ranking|oops_diary> <clip ids or media refs>`, then write the rest of `project.json` by hand (format below).
5. **Pick sounds by his rule:** read all of a sound's `when` tags together as one description of the moment; among sounds that fit, a higher `score` wins more often; never pick a sound with no `when` tags. Then apply what was learned: prefer sounds he swapped in for that kind of moment, avoid ones he swapped out or deleted, use `level_db` when a sound has one.
6. **Every sound gets a `slot`:** `when` (tags from the library's own vocabulary that describe this moment), `moment` (one plain sentence he will read), `alts` (3 to 5 runners-up in order, each with a short plain `why`), `picked_by: "claude"`. The editor shows `alts` first when he clicks the sound.
7. **Cuts:** a sound with a saved cut is always used with that cut. Otherwise start a sound effect at its `lead` (`warmLeads()` in `server/editor/sounds.js`), so its attack lands on the frame it is placed at.
8. `node cli.js baseline <id>` if you revised the cut after first opening it, so the baseline is what he was actually handed. Then give him `http://127.0.0.1:4777/editor/?p=<id>`.
9. **Export only on his word:** `node cli.js export <id>` (server running), or he presses Export. Afterwards read the `export` judgment: it lists what he kept, swapped, removed, added, muted, re-cut and moved (moved against the picture, not sounds that rode along with their clip). For a render that is only your own check, use `node cli.js export <id> --check`: it records nothing, so your tests are never mistaken for his choices.

## Project file
```
{ id, name, format, width: 1080, height: 1920, fps: 30, brief: {...},
  captions: { style: "diary" } | absent,
  tracks: [
    { id: "video", type: "video", muted?: true,        // muted = the clips' own sound is off
      items: [ { id, type: "clip",   src, in, out, start, gain_db?, label?, view? },
               { id, type: "freeze", src, at, dur, start, view? },
               { id, type: "card",   dur, start, text, style: "card" } ] },
    { id: "text",  type: "text",  items: [ { id, type: "text", start, dur, text, style: "title"|"label"|"rank", size?, y? } ] },
    { id: "voice", type: "audio", role: "voice", items: [ audio ] },
    { id: "music", type: "audio", role: "music", items: [ audio ] },
    { id: "sfx",   type: "audio", role: "sfx",   items: [ audio ] } ] }

audio = { id, type: "audio", src, sound?, start, in, out, gain_db, fade_in?, fade_out?, fit_video?, max_out?, anchor?, slot?, caption? }
```
- The video track is packed end to end: write each item's `start` as the end of the item before it (the first is 0). Nothing repacks a file written by hand; the editor recomputes `start` only when he changes the video track. Everything else is placed freely by `start`.
- Footage always plays at normal speed. To give the voice more time, hold a frame (`freeze`).
- `view: { from: [x, y, w, h], to: [x, y, w, h] }` is the part of the source frame shown, in source pixels, easing from one to the other (a push-in). Absent means fill the frame (crop to fit), or with `fit: "contain"` show the whole picture with black bars.
- `sound` is the file name in the sound library (then `src` is `sfx:<file>`). `fit_video: true` makes music run to the end of the video, never past `max_out` (set it to the saved cut's end when the track has one).
- A sound placed on a change of clip (a whoosh on the cut) gets `anchor: "cut"`: it then stays with that cut when the clip before it gets shorter or longer, and is not deleted with that clip. Without it a sound stays on the moment of the footage it starts in.
- A voice item's `caption: { group, words: [{ w, s, e }] }` (seconds into its file) feeds the diary page when `captions.style` is `diary`; a new `group` starts a new line.
- Text styles are in `web/editor/overlays.js` (`TEXT_STYLES`). Timeline rules are in `web/editor/model.js`, with tests.

## How the pieces fit
- Collector: `extension/panel.js` (the Save clip panel, in the extension's own script world) and `extension/capture.js` (reads copies of the answers Instagram's page gets to its own data requests) hand everything to `extension/background.js`, which posts to `POST /api/ext`. The server reads post data with `server/collector/instagram.js`, downloads the chosen file (`download.js`, plain fetch, no cookies; `ytdlp.js` for other sites) and writes `clip_library/clips.json` (`library.js`). `server/collector/browser.js` only starts Chrome with the profile folder and the start pages.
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
