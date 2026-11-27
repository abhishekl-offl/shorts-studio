// Runs only on Shorts Studio's own pages. It tells Shorts Studio that this browser has the clip saver, and marks
// the page so the home card can say so at once. No panel here.
(() => {
  'use strict';
  let version = '';
  try {
    version = chrome.runtime.getManifest().version;
  } catch {
    return; // the saver was reloaded while this page stayed open
  }
  document.documentElement.dataset.clipSaver = version;
  const say = () => {
    try {
      chrome.runtime.sendMessage({ msg: { type: 'hello', from: 'studio_page', version, webdriver: navigator.webdriver }, title: document.title }, () => void chrome.runtime.lastError);
    } catch {
      /* reloaded: the next page load says hello again */
    }
  };
  say();
  setInterval(() => {
    if (document.visibilityState === 'visible') say();
  }, 30000);
})();
