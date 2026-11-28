// The download queue. A job fetches one clip's file, measures it, makes a thumbnail and writes the library record.
// The file comes from the link the owner's own browser was given (a plain fetch, no cookies), or from yt-dlp.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ffmpeg, probe } from '../lib/ff.js';
import { downloadWithYtdlp, onInstagram } from './ytdlp.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

async function fetchToFile(url, dest, referer) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer, Accept: '*/*' }, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`The file link answered ${res.status}. It may have expired: open the post again and save it once more.`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
  if (fs.statSync(dest).size < 2000) throw new Error('The file came back empty.');
}

export class DownloadQueue extends EventEmitter {
  constructor({ cfg, library, concurrency = 2 }) {
    super();
    this.cfg = cfg;
    this.library = library;
    this.concurrency = concurrency;
    this.jobs = []; // newest last; trimmed to the latest 60
    this.active = 0;
    this.nextId = 1;
  }

  /**
   * @param job.id       clip id (also the file name)
   * @param job.kind     'video' | 'image'
   * @param job.url      direct file link, if the browser gave one
   * @param job.pageUrl  the post or page link (used by yt-dlp, and as the Referer)
   * @param job.item, job.of   which item of a multi-item post
   * @param job.record   the library record to write, without `media`, `file` and `thumb`
   */
  add(job) {
    // the same clip asked for twice while it is still on its way: one download is enough
    const same = this.jobs.find((j) => j.id === job.id && (j.state === 'waiting' || j.state === 'downloading'));
    if (same) return this.#public(same);
    const entry = { job: this.nextId++, id: job.id, title: job.title || job.id, state: 'waiting', error: null, added_at: new Date().toISOString(), spec: job };
    this.jobs.push(entry);
    if (this.jobs.length > 60) this.jobs.splice(0, this.jobs.length - 60);
    this.#pump();
    return this.#public(entry);
  }

  list() {
    return this.jobs.map((j) => this.#public(j));
  }

  /** Ids of clips still on their way (the folder sync leaves their files alone). */
  activeIds() {
    return this.jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').map((j) => j.id);
  }

  #public(j) {
    return { job: j.job, id: j.id, title: j.title, state: j.state, error: j.error, added_at: j.added_at };
  }

  #pump() {
    while (this.active < this.concurrency) {
      const next = this.jobs.find((j) => j.state === 'waiting');
      if (!next) return;
      next.state = 'downloading';
      this.active++;
      this.emit('change', this.#public(next));
      this.#run(next.spec)
        .then(
          () => {
            next.state = 'done';
          },
          (err) => {
            next.state = 'failed';
            next.error = err.message || 'The download failed.';
          },
        )
        .finally(() => {
          delete next.spec;
          this.active--;
          this.emit('change', this.#public(next));
          this.#pump();
        });
    }
  }

  async #run(job) {
    const { cfg, library } = this;
    library.ensureDirs();
    const ext = job.kind === 'image' ? 'jpg' : 'mp4';
    const rel = `media/${job.id}.${ext}`;
    const file = path.join(cfg.clipLibrary, rel);
    const thumbRel = `thumbs/${job.id}.jpg`;
    const thumb = path.join(cfg.clipLibrary, thumbRel);

    if (!fs.existsSync(file)) {
      // Download beside the final name, then move into place: a file that is already there is never overwritten.
      const tmp = path.join(cfg.clipLibrary, 'media', `${job.id}.part.${ext}`);
      fs.rmSync(tmp, { force: true });
      try {
        let fetched = false;
        if (job.url) {
          try {
            await fetchToFile(job.url, tmp, job.site === 'instagram' ? 'https://www.instagram.com/' : job.pageUrl || job.url);
            fetched = true;
          } catch (err) {
            if (job.kind !== 'video' || !job.pageUrl || onInstagram(job.pageUrl)) throw err; // no second way to get it
          }
        }
        if (!fetched) {
          if (job.kind !== 'video' || !job.pageUrl) throw new Error('There is no file link for this item.');
          await downloadWithYtdlp(cfg, job.pageUrl, tmp, { item: job.item, of: job.of });
        }
        if (!fs.existsSync(file)) fs.renameSync(tmp, file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }

    let info = null;
    try {
      info = await probe(file);
    } catch {
      /* not something ffprobe can read: moved out of the way below, so the next try downloads it again */
    }
    if (!info || (job.kind === 'video' && !info.hasVideo)) {
      fs.renameSync(file, path.join(cfg.clipLibrary, 'trash', `${Date.now()}_${info ? 'not_a_video' : 'unreadable'}_${path.basename(file)}`));
      throw new Error(info ? 'The file that came back is not a video.' : 'The file that came back could not be read. Save it once more.');
    }
    if (!fs.existsSync(thumb)) {
      const at = job.kind === 'video' ? Math.min(1, (info.duration || 0) / 2) : 0;
      await ffmpeg([...(job.kind === 'video' ? ['-ss', String(at)] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', thumb]).catch(() => {});
    }
    library.put({
      ...job.record,
      id: job.id,
      file: rel,
      thumb: fs.existsSync(thumb) ? thumbRel : null,
      media: { duration: info.duration || null, width: info.width, height: info.height, fps: info.fps ? Math.round(info.fps * 100) / 100 : null, has_audio: info.hasAudio, bytes: info.bytes },
      file_mtime_ms: fs.statSync(file).mtimeMs,
      watermark: { status: 'unchecked', items: [], by: 'auto' },
    });
    this.emit('saved', job.id); // the watermark check picks it up
  }
}
