// The clip saver's background part. It is the only piece that talks to Shorts Studio: a page (and the panel inside
// it) cannot reach 127.0.0.1, so the panel hands every message here and gets the answer back.
// It sends nothing anywhere else, and it never touches a page. Its toolbar button only asks the panel in the
// current tab to open or close.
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

// The toolbar button: open or close the Save clip panel in this tab (on any site).
chrome.action.onClicked.addListener((tab) => {
  if (tab && tab.id != null) chrome.tabs.sendMessage(tab.id, { type: 'toggle-panel' }, () => void chrome.runtime.lastError);
});

// A random id for this copy of the clip saver, kept in this Chrome profile only. It lets Shorts Studio tell your
// everyday Chrome from the separate clip browser window. Nothing else is stored.
const installId = new Promise((resolve) => {
  let done = false;
  const finish = (v) => {
    if (!done) {
      done = true;
      resolve(v);
    }
  };
  setTimeout(() => finish(null), 3000);
  try {
    const open = indexedDB.open('shorts-studio', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => finish(null);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', 'readwrite');
      const kv = tx.objectStore('kv');
      const get = kv.get('install');
      get.onerror = () => finish(null);
      get.onsuccess = () => {
        if (get.result) return finish(get.result);
        const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
        kv.put(id, 'install');
        tx.oncomplete = () => finish(id);
        tx.onerror = () => finish(id);
      };
    };
  } catch {
    finish(null);
  }
});

// Tell Shorts Studio this browser has the clip saver: when Chrome starts, when the saver is added, and each time
// this background part wakes up.
async function hello() {
  const brands = (navigator.userAgentData?.brands || []).map((b) => b.brand).filter((b) => !/not.?a.?brand/i.test(b)).join(', ');
  return ask({ type: 'hello', from: 'background', version: chrome.runtime.getManifest().version, install: await installId, browser: brands }, {});
}
chrome.runtime.onStartup.addListener(hello);
chrome.runtime.onInstalled.addListener(hello);
hello();
