# Shorts Studio

Shorts Studio is a local video editor for YouTube Shorts, built around an AI agent. The agent (Claude Code, working in this repository) makes a first cut as a JSON project file. A person then edits that cut on a timeline in the browser and exports an MP4. The edits are recorded, and they shape later first cuts.

It is mostly plain JavaScript: a small Node server, browser pages made of ES modules, and a render pipeline on headless Chrome and ffmpeg. There are no npm dependencies and there is no build step.

The app itself never calls an AI service. The agent works on it from outside, through the project files, `cli.js` and the scripts in `tools/`.

## What is worth looking at

- **The preview and the export share their drawing code.** Titles, rank lists, captions, arrows and the channel mark are drawn by one function, `drawOverlays()` in `web/editor/overlays.js`. The editor calls it on a canvas. The export calls it in a hidden Chrome, so the words in the MP4 match the words in the editor.
- **Each tool does one job in the export.** Chrome draws the text layer and posts it as PNG frames. ffmpeg frames, joins and mixes everything, and encodes. See "How an export works" below.
- **The timeline rules are pure functions.** `web/editor/model.js` uses no DOM and no Node APIs. The page, the server and the tests all import the same file.
- **Swap lists rank sounds by words and score.** Click a sound on the timeline and the editor lists what could replace it. The order comes from the words in each sound's tags (rare words weigh more), then a hand-given score and past choices. See `web/editor/rank.js`.
- **Edits are recorded.** Swaps, cuts, levels, moves and deletes are appended to a log, and an undo takes its own entries back. The summary is plain counting (how often a sound was picked, replaced or kept, and at what level). See "What the edits change" below.
- **Videos are checked before posting.** One ffmpeg pass looks for black picture, silence, still pictures and loudness problems. Other checks look for other creators' watermarks and for words hidden under YouTube's buttons.

## Requirements

- macOS
- Node 22 or later
- Google Chrome in `/Applications`
- `ffmpeg` and `ffprobe` on the PATH (for example `brew install ffmpeg`), built with libx264. See-through reaction clips also need libvpx, and `tools/review_short.js` needs the `drawtext` filter.
- The Xcode command line tools (`xcode-select --install`). The watermark check reads words in frames with a small Swift program, which is compiled the first time it is needed. Without it, clips stay unchecked and the video check cannot finish. Editing and exporting still work.
- Optional: `python3` with numpy, only for the "Follow this person" button on arrows.

## Run it

```
node server/index.js
```

Then open http://127.0.0.1:4777/. `npm start` does the same. You can also double-click `Start Shorts Studio.command`, which runs the server in the background, and `Stop Shorts Studio.command`, which stops it.

A fresh copy needs no settings. To change the port, set `PORT`, and give `cli.js` and the tools the same `PORT`, because they talk to the server. Setting `"port"` in `config.json` covers both. The two double-click files always use port 4777. To change a tool path or a library folder, add a `config.json` next to `package.json` (git ignores it). The keys are listed in `server/lib/config.js`:

```json
{ "ffmpeg": "/opt/ffmpeg/bin/ffmpeg", "ffprobe": "/opt/ffmpeg/bin/ffprobe" }
```

## Quick try

You do not need any footage. Start the server, then run this in a second terminal, in the repository folder. It makes two test clips in the clip folder:

```
mkdir -p libraries/clips/media
ffmpeg -nostdin -f lavfi -i testsrc2=size=1080x1920:rate=30:duration=6 -f lavfi -i sine=frequency=440:duration=6 -pix_fmt yuv420p -c:a aac libraries/clips/media/test_one.mp4
ffmpeg -nostdin -f lavfi -i testsrc2=size=1080x1920:rate=30:duration=6 -f lavfi -i sine=frequency=660:duration=6 -pix_fmt yuv420p -c:a aac libraries/clips/media/test_two.mp4
```

After a few seconds both clips appear in the clip library at http://127.0.0.1:4777/library/. A new file has to stay the same size for two seconds before it counts, so a clip that is still being copied is left alone. If no clip appears, read what the server printed (`local/server.log` when you used the double-click file): it says so when ffmpeg is missing. Then start a project and make it a ranking:

```
node cli.js new first_try --name "First try" test_one test_two
node cli.js ranking first_try --title "Test clips, *ranked*"
```

The numbers 1, 2, 3, 6, 4 on the left are the default list, and they are out of order on purpose. The rows fill from the bottom up as the clips play, so two clips fill the rows 4 and 6. For a plain countdown, add `--count down` to the second command.

Open http://127.0.0.1:4777/editor/?p=first_try and change something. Space plays, dragging an edge trims, and Cmd Z undoes. Then export it and check the result:

```
node cli.js export first_try --check
node tools/check_video.js --project first_try
```

The video lands in `exports/`. With the two test tones the check reports nothing that must be fixed and one warning, that the sound is quiet.

You can do the same in the browser. In the clip library, press "Select clips", pick both clips and press "Make a reel". The last window expects an agent to build the first cut, so close it and open the reel from the Editor page. There, press "Make this a ranking", then "Export" and "Check it".

## Tests

```
node --test
```

`npm test` does the same. The tests use Node's own test runner and need no clips, sounds or running server. Tests that need ffmpeg are skipped, with the reason, when it is missing. The suite does not cover a full export, because that needs Chrome and a running server. The quick try above does.

## Folder layout

| Path | What it holds |
|---|---|
| `server/index.js` | Starts the server and registers the three parts below |
| `server/library/` | The clip library: records, folder sync, watermark checks on new clips |
| `server/editor/` | Projects, export, the edit log, sounds, reactions, waveforms, arrow tracking |
| `server/qc/` | The checks on a finished video, the watermark check, the text reader |
| `server/lib/` | Settings, the HTTP layer, running ffmpeg, JSON files on disk |
| `web/library/`, `web/editor/`, `web/shared/` | The pages and the stylesheet they share. `model.js`, `rank.js` and `overlays.js` are also used by the server |
| `data/` | Clip categories, frame layout, channel names and logos. `data/taste/` (the edit log) is not committed |
| `cli.js` | Commands for the agent: new project, ranking, baseline, export, AI-made labels |
| `tools/` | Build a first cut from a plan, check a video, make frame sheets, take a picture of a page |
| `test/` | Tests |
| `libraries/`, `projects/`, `exports/`, `local/` | Your media, work files, renders and caches. Created when needed, never committed |

## How an export works

1. The server turns the project into one ffmpeg filter graph (`buildGraph` in `server/editor/export.js`). Each item on the video track is cropped or fitted to the clip area, and the items are joined frame by frame. Reactions over the picture come next. Every sound is trimmed, levelled, placed and mixed.
2. The server starts a hidden Chrome on `web/editor/render.html`. That page draws the text layer for every frame with `drawOverlays()`. It posts each picture back as a transparent PNG. A run of identical frames is sent once, with a count.
3. The server pipes those pictures into ffmpeg, which lays them over the video and writes H.264 and AAC.

The clips themselves are placed by CSS in the preview and by ffmpeg in the export. Both take their crops from the same functions in `model.js`.

A normal export also compares the final cut with the first cut and writes the difference to the edit log. `--check` makes a test render that records nothing.

## What the edits change

The log is `data/taste/judgments.jsonl`. `data/taste/learned.json` is a summary that is rebuilt from it, and `data/taste/sound_cuts.json` holds the parts of sounds the person chose to keep.

- **Used by the code:** swap lists move sounds up or down by past choices, a sound starts at the level it usually ends up at, and a sound with a saved cut is always used with that cut.
- **Used by the agent:** `CLAUDE.md` tells it to read the summary and the last export differences before it makes a first cut.

## The project file

A project is `projects/<id>/project.json`. It holds a frame size, a frame rate and a list of tracks: video, reactions, arrows, text, voice, music and sound effects. The video track has no gaps. Items on the other tracks have a free `start` time in seconds. A shortened example:

```json
{
  "id": "first_try", "name": "First try", "format": "ranking", "channel": "unreal",
  "width": 1080, "height": 1920, "fps": 30,
  "ranking": { "title": "Test clips, *ranked*", "style": "list", "numbers": [1, 2, 3, 6, 4] },
  "tracks": [
    { "id": "video", "type": "video", "items": [
      { "id": "v1", "type": "clip", "src": "clip:media/test_one.mp4", "in": 0, "out": 6, "start": 0 }
    ] }
  ]
}
```

Media is named by a short prefix and never by a full path: `clip:` (clip library), `sfx:` (sounds), `rx:` (reactions) and `proj:` (files inside `projects/`). `baseline.json` beside the project is the first cut as it was handed over. The full format is in `CLAUDE.md`.

## The library folders

**Clips: `libraries/clips/`.** Drop video files into `media/`. The app writes `clips.json` (one record per file: category, tags, score, note, media facts, watermark result) and the pictures in `thumbs/`. Deleting a clip moves its files to `trash/`.

**Sounds: `libraries/sfx/`.** Optional. The app only reads this folder. Put the audio files in `sounds/` and describe them in `sounds.json`:

```json
{
  "sounds": [
    { "file": "thud.wav", "name": "Thud", "kind": "sfx", "score": 80, "when": ["Crash", "Impact"], "seconds": 0.5 },
    { "file": "soft_loop.wav", "name": "Soft loop", "kind": "music", "score": 60, "when": ["Default background music"], "seconds": 20 }
  ]
}
```

`when` is a list of free-text tags for the moments the sound is for. `score` is a number, and higher means better. The examples use 0 to 100, and the points that past choices add are sized for that. Entries without a file in `sounds/` are left out. Optional fields are `what`, `place`, `peak_db`, `risk` and `verdict`.

**Reactions: `libraries/reactions/`.** Optional and read only, too. These are short clips and pictures to cut to, described in `reactions.json`, with file paths relative to that folder:

```json
{
  "items": [
    { "id": "surprised", "kind": "image", "name": "Surprised", "file": "media/surprised.png", "when": ["Crash", "Shock"], "score": 75, "place": "both", "width": 640, "height": 360 }
  ]
}
```

`kind` is `clip` or `image`, and a clip also needs `seconds`. `place` is `over` (in a box over the picture), `after` (full screen after the clip) or `both`. For clips, `audio` is `keep`, `mute` or `either`. `alpha_file` names a see-through VP9 WebM copy of a green-screen clip. Items without tags, or with `removed: true`, are left out.

## Known limits

- **macOS only.** The watermark check uses Apple's Vision framework, the captions use a font that comes with macOS, and the settings expect Chrome at its Mac path.
- **One person, one editor tab.** There are no accounts and there is no merging. The last save of a project wins.
- **No login.** The server listens on 127.0.0.1 only and refuses requests from other websites, but any program on the same Mac can reach it.
- **Local files only.** The app does not download clips and does not upload videos.
- **Two channels are built in.** `unreal` and `oops` are fixed in the code, with their names and logos in `data/channels.json`. The frame layouts in `data/layout.json` are made for their videos.
- **Footage plays at normal speed.** A clip can be trimmed, framed and held on a frame, but not slowed down or sped up.
- **The watermark check can miss marks.** It samples frames and reads words, so it also reports "maybe", and a person has the last word.

## Notes

Much of the code was written with Claude Code, and the commits say so.

The Raleway and Source Serif fonts in `web/editor/fonts` are under the SIL Open Font License.
