# Shorts Studio

Two tools for making Shorts, running on this Mac only:

1. **Clip collector.** Browse Instagram (or any site) as usual. When you see a clip you want, press **S**, pick a category, add tags, give a score, press **Enter**. The clip is downloaded and filed.
2. **Reel editor.** Claude builds the first cut of a reel. You change anything on a timeline, swap sounds, and export. What you change is remembered, so the next first cut is closer to your taste.

## Start
Double-click **Start Shorts Studio.command**. It runs quietly in the background (no window to keep open) and opens as a tab in your Chrome. After that, open http://127.0.0.1:4777/ in any Chrome window you like.

To stop it, double-click **Stop Shorts Studio.command** (or just restart the Mac).

## How to make a video
1. **Collect clips**: on a clip you like, press **S**, pick a category and a score, press **Enter**.
2. **Pick clips**: in the **Clip library** press **Select clips**, tick them in the order you want, then **Make a reel** (name, channel, format).
3. **Ask Claude** in the chat to build the first cut (the library gives you the exact words to copy). You can also just tell Claude the clip names.
4. **Edit**: open the reel in the **Editor**, change anything, then **Export**. Press **Check it** to look for problems before posting.

## Collect clips
There are two ways. Both use the clip saver, a small add-on for Chrome in the `extension` folder.

**In your own Chrome (no extra window).** Add the clip saver once: paste `chrome://extensions` into the address bar, turn on **Developer mode** (top right), press **Load unpacked**, choose the `extension` folder inside this folder. Then browse as you always do. On Instagram, TikTok, YouTube, X, Facebook and Reddit press **S** on a clip; on any other site press the clip saver button in the toolbar. Your main Instagram account is your outreach account, so a spare account is still the safest choice.

**In a separate clip browser window.** On the home page, open the ways to collect clips and press **Open clip browser**: a separate Chrome window with its own logins. Add the clip saver there the same way, then log in to Instagram yourself.

In the panel:
- **Category**: click one, or press its letter.
- **Score**: click 1 to 10, or press a digit (0 means 10).
- **Tags**: press `/`, type a word, press Enter. Past tags are suggested; Tab takes the suggestion.
- A post with several videos shows each one. Tick the ones you want.
- Press **Enter** or **Download**.

The clip lands in `clip_library/media` next to this folder, with its category, tags, score, the account name and the link.

How it stays safe for your account: nothing controls your Chrome. The clip saver only reads what Instagram already sent to the page you are looking at, then Shorts Studio downloads that one video file. It never clicks, scrolls, opens pages or asks Instagram for anything by itself.

After an update of the clip saver, press its reload arrow once on `chrome://extensions` (the home page tells you when). If you move or rename the `shorts-studio` folder, add it again (Chrome remembers the old place).

### The clip library
- **Open the clip folder** shows the videos in Finder. A video you drop into that folder appears in the library and asks for its details (**Add details**). A video you edit and save under the same name is updated in the library, keeping its details.
- Every clip shows a **watermark label**: "No watermark", "Watermark: <what was found>" or "Not checked". Shorts Studio checks every clip for another creator's name or logo. You can answer Yes or No yourself; your answer always wins.
- Every clip shows its **id** with a copy button, so you can paste clip names into the chat.
- Filter by category, tag, score or watermark, play a clip, change its details, or move it to the trash folder. **Paste a link** takes clips you find elsewhere.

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
- **Reactions** (meme clips and meme pictures from your reaction library): click one on the timeline. On the right you see why it was chosen, switches for **Over the clip** or **After the clip** (full screen) and **Sound on** or **Sound off**, its place and size (or drag it on the picture; the round handle resizes), its start and length, and the sound that goes with it. The list beside it ranks what could replace it, best match first, with a still, the length and badges (sound, green screen, picture). **Try** plays it in the reel and goes back; **Use** keeps the time, place and size. A picture brings a matching sound with it when one fits your tags; when none fits, the panel says so and you can pick one. To add one, open the **Reactions** tab of the library list.
- **Arrows**: **Add arrow**, drag its round handle onto the person, then **Follow this person**: the arrow moves with them. Drag the tip at any moment to correct it; the pink handle turns it.
- **Your channel mark**: each reel shows its channel's logo and name (Unreal Shorts or Oops Diary).
- **Ranking**: click nothing (or the empty timeline) to see the **Ranking** settings: the title at the top, **List that fills in** or **One big number**, and **Count down** or **Count up**. Click a clip to give it its label for the list. In any title or text, words in `*stars*` turn cyan and words in `_underscores_` turn pink, for example `Worst *kitchen fails*, ranked`.
- **Export**: the button at the top right, or tell Claude. The MP4 goes to `exports/`. **Check it** then looks for black picture, gaps with no sound, a picture that stands still too long, loudness, another creator's mark, and words under YouTube's buttons. **Review** shows Claude's judgment of how well the Short should hold viewers, with the fixes it would make first.

### How a Short is laid out
The frame is 1080 x 1920. YouTube covers the top 240 px (its icons and the phone's camera), the bottom 400 px (title, channel and description) and a column on the right from 880 px across and 720 px down (like, comment and share). Nothing of ours goes there, and text stays 96 px in from the left edge (tall iPhones cut the edges).

- **Ranking reels (Unreal Shorts TV)**: a dark band at the top (0 to 430 px) holds the title (Raleway Bold, white, one or two lines, smaller if it is long) and, under it, the channel mark. The clip fills everything below the band. The numbers run down the left (1 at the top, in yellow, cyan and pink for 1, 2 and 3), each label appears when its clip starts, so the list fills from the bottom, and past labels dim. During a full-screen punchline the list steps aside.
- **Diary reels (Oops Diary)**: the clip fills the whole frame; the mark sits top left, the diary page near the bottom.
- **Clips much wider than the space** (more than about a tenth would be cut off at the sides) are shown whole over a blurred copy of themselves, never with black bars. A clip where the watermark check found, or may have found, another creator's mark is always shown whole, so nothing of the mark is cut off. **Fill the frame** or **Show the whole picture** on a clip changes it.
- **The arrow** is a red block arrow with a black edge. It fades in, pulses gently and points at the person; **Follow this person** moves it with them.
- **Reactions** over a clip sit in a corner box clear of the buttons; after a clip they fill the clip area over a blurred copy.
- **Our own mark** sits where it is always visible but never over the action or under YouTube's buttons.

### What it learns
Most of what you change is written to `data/taste/`: sound and reaction swaps, cuts, loudness changes, moves and deletes, over or after, sound on or off, clip trims, clip order and changes to words. Muted sounds, and the sounds and reactions that leave with a clip you delete, are noted when you export but do not move anything up or down the lists. Deleting voice lines or text is not recorded. Sounds you swap in for a kind of moment move up the list for that kind of moment, sounds you swap out move down, and Claude reads all of it before building the next first cut.

## Where things are
| Thing | Place |
|---|---|
| Saved clips | `../clip_library/` (`clips.json` is the list, `media/` the videos) |
| Sounds, your scores and tags | `../sfx_library/` (changed only in its own Sound Library page) |
| Reactions, your scores and tags | `../reaction_library/` (changed only in its own page) |
| Layout and channel marks | `data/layout.json`, `data/channels.json` |
| Saved cuts and judgments | `data/taste/` |
| Projects | `projects/` |
| Exported videos | `exports/` |

## For developers
Node 22 or later, no dependencies. `node server/index.js` starts it, `node --test` runs the tests, `node test/collector_live.js <mode>` runs the collector against a hidden test Chrome, `node tools/check_video.js <video.mp4> | --project <id>` checks a finished video. See `CLAUDE.md` for the design and the project file format.

The Raleway and Source Serif fonts in web/editor/fonts are under the SIL Open Font License.
