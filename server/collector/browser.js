// The clip browser: the owner's installed Chrome, started as a separate window with its own profile folder, so his
// everyday Chrome and its logins are never touched.
//
// This is a plain launch and nothing more. No debugger is attached, no automation switch is passed, and nothing
// here can see or drive the window: in that window he browses as in any Chrome. The Save clip panel comes from the
// clip saver extension (extension/), which he adds to this profile once by hand.
//
// The window is started detached, so it stays open when Shorts Studio restarts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export class ClipBrowser {
  /**
   * @param opts.chrome      path of the Chrome program
   * @param opts.profileDir  this window's own profile folder
   */
  constructor({ chrome, profileDir }) {
    this.chrome = chrome;
    this.profileDir = profileDir;
    this.launchedAt = null; // when this server last started the window (null: not by this run of the server)
  }

  /**
   * The process id of the Chrome that has this profile open, or null.
   * Chrome keeps a lock in the profile folder while it runs: a link named SingletonLock that points at
   * "<computer name>-<process id>". A lock left behind by a crash names a process that is gone.
   */
  running() {
    let target;
    try {
      target = fs.readlinkSync(path.join(this.profileDir, 'SingletonLock'));
    } catch {
      return null;
    }
    const pid = Number(target.slice(target.lastIndexOf('-') + 1));
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      process.kill(pid, 0); // signal 0 only asks "are you there?"
      return pid;
    } catch (err) {
      return err.code === 'EPERM' ? pid : null;
    }
  }

  /**
   * Start the window with these pages. If it is already open, Chrome hands the pages to the open window as new
   * tabs and brings it to the front.
   */
  open(urls = []) {
    if (!fs.existsSync(this.chrome)) throw new Error(`Google Chrome was not found at ${this.chrome}`);
    fs.mkdirSync(this.profileDir, { recursive: true });
    const wasRunning = this.running() !== null;
    const child = spawn(this.chrome, [`--user-data-dir=${this.profileDir}`, '--no-first-run', '--no-default-browser-check', ...urls], { detached: true, stdio: 'ignore' });
    child.on('error', () => {}); // reported through status(): the window simply is not running
    child.unref();
    if (!wasRunning) this.launchedAt = Date.now();
    return { was_running: wasRunning };
  }

  status() {
    const pid = this.running();
    return { state: pid ? 'open' : 'closed', pid, launched_at: this.launchedAt ? new Date(this.launchedAt).toISOString() : null };
  }
}
