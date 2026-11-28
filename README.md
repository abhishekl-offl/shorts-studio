# Shorts Studio

Two tools for making Shorts, running on this Mac only:

1. **Clip collector.** Browse Instagram (or any site) as usual. When you see a clip you want, press **S**, pick a category, add tags, give a score, press **Enter**. The clip is downloaded and filed.
2. **Reel editor.** Claude builds the first cut of a reel. You change anything on a timeline, swap sounds, and export. What you change is remembered, so the next first cut is closer to your taste.

## Start
Double-click **Start Shorts Studio.command**. A Terminal window opens (keep it open) and the home page opens in your browser: http://127.0.0.1:4777/

Close the Terminal window to stop.

## Collect clips
**First time only (about one minute):**
1. On the home page press **Open clip browser**. A separate Chrome window opens. It has its own logins and never touches your everyday Chrome.
2. In that window open Chrome's Extensions page: paste `chrome://extensions` into the address bar and press Return (the home page has a button that copies it). Turn on **Developer mode** (top right), press **Load unpacked**, and choose the `extension` folder inside this folder. The home page has buttons to copy the folder path and to show the folder in Finder.
3. The home page now says **Clip saver: on**. Press **Open clip browser** again and Instagram opens in that window. Log in yourself. A spare account is the safest choice.

**Every time after that:**
1. Press **Open clip browser** and browse as usual.
2. On a clip you like press **S** (or click the "Save clip" tab on the right edge).
3. In the panel:
   - **Category**: click one, or press its letter.
   - **Score**: click 1 to 10, or press a digit (0 means 10).
   - **Tags**: press `/`, type a word, press Enter. Past tags are suggested; Tab takes the suggestion.
   - A post with several videos shows each one. Tick the ones you want.
   - Press **Enter** or **Download**.
4. The clip lands in `clip_library/` next to this folder, with its category, tags, score, the account name and the link.

The **Clip library** page shows everything you saved. Filter by category, tag or score, play a clip, change its details, or move it to the trash folder. It also has a **Paste a link** box for clips you find elsewhere.

How it stays safe for your account: the clip browser is an ordinary Chrome window with one small add-on (the clip saver). Nothing controls that window. The clip saver only reads what Instagram already sent to the page you are looking at, then Shorts Studio downloads that one video file. It never clicks, scrolls, opens pages or asks Instagram for anything by itself.

If you ever move or rename the `shorts-studio` folder, repeat step 2 of the first-time setup (Chrome remembers the old place).

### Categories
Each clip gets one category: the first that fits, reading from the top. There are 19 (the limit is 20). To rename or change them, edit `data/categories.json` or ask Claude.

Baby & kid, Dog, Cat, Other animal, Cartoon & game, Couple, Family & friends, Sport, Prank & scare, Karma, Crash, Fall, Fail, Close call, Stunt & skill, Win, Destruction, Weird, Other.

## Edit a reel
Give Claude the clips and say what the video is. Claude builds the first cut and gives you a link. On that page:

- **Play**: Space. Left and right arrows step one frame.
- **Make something shorter or longer**: drag its left or right edge. This works for clips, held frames, text screens, text, voice lines, music and sound effects.
- **Move something**: drag it. Drag a clip past another clip to change the order.
- **Change words**: click the text (or a voice line, for the diary page words) and type on the right.
- **Loudness**: click a clip, a voice line, music or a sound, then Quieter, Louder or the slider.
- **Swap a sound**: click it. The list on the right shows what could replace it, best match first. ▶ plays a sound alone. **Try** plays it inside the reel. **Use** swaps it in.
- **Use only part of a sound**: drag the two edges on the sound's waveform on the right. Tick **Always use this cut for this sound** and that sound is cut the same way every time from then on.
- **Keep sounds with clips** (on by default): when a clip gets shorter, longer, moves or is deleted, its sounds and words go with it.
- **Undo**: Cmd Z. Everything saves by itself.
- **Export**: the button at the top right, or tell Claude. The MP4 goes to `exports/`.

### What it learns
Most of what you change is written to `data/taste/`: sound swaps, cuts, loudness changes, moves and deletes, clip trims, clip order and changes to words. Muting a sound and deleting clips, voice lines or text are not. Sounds you swap in for a kind of moment move up the list for that kind of moment, sounds you swap out move down, and Claude reads all of it before building the next first cut.

## Where things are
| Thing | Place |
|---|---|
| Saved clips | `../clip_library/` (`clips.json` is the list, `media/` the videos) |
| Sounds, your scores and tags | `../sfx_library/` (changed only in its own Sound Library page) |
| Saved cuts and judgments | `data/taste/` |
| Projects | `projects/` |
| Exported videos | `exports/` |

## For developers
Node 22 or later, no dependencies. `node server/index.js` starts it, `node --test` runs the tests, `node test/collector_live.js <mode>` runs the collector against a hidden test Chrome. See `CLAUDE.md` for the design and the project file format.

The Raleway font in web/editor/fonts is under the SIL Open Font License.
