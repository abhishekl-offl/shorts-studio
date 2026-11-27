// The clip saver's background part. It is the only piece that talks to Shorts Studio: a page (and the panel inside
// it) cannot reach 127.0.0.1, so the panel hands every message here and gets the answer back.
// It sends nothing anywhere else, and it never touches a page.
importScripts('config.js');

const OFFLINE = 'Shorts Studio is not running. Start it, then press S again.';
let quietUntil = 0; // after a failed try, drop background traffic (captured page data) for a few seconds

async function ask(msg, page) {
  if (msg.type === 'capture' && Date.now() < quietUntil) return { skipped: true };
  let res;
  try {
    res = await fetch(`${SS_SERVER}/api/ext`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msg, page }),
    });
  } catch {
    quietUntil = Date.now() + 5000;
    return { error: OFFLINE, offline: true };
  }
  quietUntil = 0;
  const data = await res.json().catch(() => null);
  if (!res.ok) return { error: (data && data.error) || `Shorts Studio answered ${res.status}.` };
  return data || {};
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // only our own panel and hello scripts may ask
  if (sender.id !== chrome.runtime.id || !request || !request.msg || typeof request.msg.type !== 'string') return false;
  ask(request.msg, { url: sender.url || '', title: String(request.title || '').slice(0, 200) }).then(sendResponse);
  return true; // the answer comes later
});

// Tell Shorts Studio this browser has the clip saver: when Chrome starts, when the saver is added, and each time
// this background part wakes up.
const hello = () => ask({ type: 'hello', from: 'background', version: chrome.runtime.getManifest().version }, {});
chrome.runtime.onStartup.addListener(hello);
chrome.runtime.onInstalled.addListener(hello);
hello();
