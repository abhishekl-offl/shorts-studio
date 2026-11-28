// The "Find clips" card on the home page: how a video gets made, the two ways to collect clips (your own Chrome, or
// the separate clip browser window), whether the clip saver is on and where, what is downloading, and the way into
// the clip library.

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
}

async function call(url, method = 'GET', body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }).catch(() => {
    throw new Error('Shorts Studio is not running. Start it again.');
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `That did not work (${res.status}).`);
  return data;
}

const ago = (s) => (s < 90 ? `${s} seconds ago` : s < 5400 ? `${Math.round(s / 60)} minutes ago` : `${Math.round(s / 3600)} hours ago`);
const WHERE = { own: 'in your own Chrome', separate: 'in the clip browser window' };

export async function mount(el) {
  // The clip saver marks Shorts Studio's own pages, so this page knows when its browser has the clip saver.
  const saverHere = () => document.documentElement.dataset.clipSaver || null;

  const saverLine = h('p', { class: 'small' });
  const reloadLine = h('p', { class: 'small', hidden: true });
  const downloads = h('p', { class: 'muted small' });
  const count = h('span', { class: 'muted small' });
  const note = h('span', { class: 'muted small' });
  const folder = h('code', { class: 'small', style: 'overflow-wrap:anywhere' });
  const windowLine = h('p', { class: 'muted small', style: 'margin:6px 0 0' });
  let showSteps = null; // null: decide from status; true or false: he pressed the button

  async function press(btn, url) {
    btn.disabled = true;
    note.textContent = '';
    try {
      await call(url, 'POST');
    } catch (err) {
      note.textContent = err.message;
    }
    btn.disabled = false;
    refresh();
  }
  const copy = (text, done) => async () => {
    try {
      await navigator.clipboard.writeText(text());
      note.textContent = done;
    } catch {
      note.textContent = 'Could not copy. Select it and copy it by hand.';
    }
  };

  const openBtn = h('button', { class: 'btn', text: 'Open clip browser', onclick: () => press(openBtn, '/api/browser/open') });
  const stepsBtn = h('button', { class: 'btn ghost small', onclick: () => ((showSteps = steps.hidden), refresh()) });

  // how a video gets made, start to finish
  const how = h(
    'div',
    { class: 'card', style: 'margin-top:12px;background:var(--panel2)' },
    h('h3', { text: 'How to make a video' }),
    h(
      'ol',
      { class: 'small', style: 'padding-left:18px;margin:8px 0 0;line-height:1.6' },
      h('li', { text: 'Collect clips: on a clip you like, press S, pick a category and a score, press Enter.' }),
      h('li', {}, 'Open the ', h('a', { href: '/library/', text: 'Clip library' }), ', press "Select clips", tick them in the order you want, then "Make a reel".'),
      h('li', { text: 'Ask Claude in the chat to build the first cut. The library gives you the exact words to copy.' }),
      h('li', {}, 'Open the reel in the ', h('a', { href: '/editor/', text: 'Editor' }), ', change what you like, then Export.'),
    ),
  );

  // the one-time setup: add the clip saver to a Chrome
  const steps = h(
    'div',
    { class: 'card', style: 'margin-top:10px;background:var(--panel2)' },
    h('h3', { text: 'Two ways to collect clips' }),
    h('p', { class: 'small', style: 'margin:8px 0 4px' }, h('b', { text: '1. Your own Chrome, no extra window' }), ' (add the clip saver once):'),
    h(
      'ol',
      { class: 'small', style: 'padding-left:18px;margin:4px 0 0;line-height:1.6' },
      h(
        'li',
        {},
        'In your usual Chrome, open the Extensions page: paste this address into the address bar and press Return: ',
        h('code', { text: 'chrome://extensions' }),
        ' ',
        h('button', { class: 'btn small', text: 'Copy address', onclick: copy(() => 'chrome://extensions', 'Copied. Paste it into the address bar of Chrome.') }),
      ),
      h('li', { text: 'Turn on "Developer mode" (the switch at the top right).' }),
      h(
        'li',
        {},
        'Press "Load unpacked" and choose this folder (or drag the folder from Finder onto that page):',
        h('div', { style: 'margin:6px 0' }, folder),
        h(
          'div',
          { class: 'row wrap' },
          h('button', { class: 'btn small', text: 'Copy folder path', onclick: copy(() => folder.textContent, 'Copied. In the folder window press Cmd Shift G, paste, press Enter.') }),
          h('button', { class: 'btn small', text: 'Show folder in Finder', onclick: (e) => press(e.currentTarget, '/api/extension/reveal') }),
        ),
      ),
      h('li', { text: 'Browse as you always do. On Instagram, TikTok, YouTube, X, Facebook and Reddit press S on a clip. On any other site press the clip saver button in the toolbar (pin it from the puzzle piece menu).' }),
    ),
    h('p', { class: 'small muted', style: 'margin:6px 0 0', text: 'The clip saver only reads what the page already loaded. It does not click or scroll for you. Your main Instagram account is your outreach account, so a spare account is still the safest choice.' }),
    h('p', { class: 'small', style: 'margin:12px 0 4px' }, h('b', { text: '2. A separate clip browser window' }), ' with its own logins, apart from your everyday Chrome:'),
    h('div', { class: 'row wrap' }, openBtn),
    windowLine,
    h('p', { class: 'small muted', style: 'margin:6px 0 0', text: 'The first time, add the clip saver in that window too (same steps, on its own Extensions page), then log in to Instagram there yourself.' }),
  );

  el.replaceChildren(
    h('h2', { text: 'Find clips' }),
    h('p', { class: 'muted', text: 'Collect clips while you browse. On a clip you want, press S, pick a category and a score, press Enter. It downloads into your clip library.' }),
    h('div', { class: 'row wrap' }, h('a', { class: 'btn primary', href: '/library/', text: 'Open clip library' }), h('button', { class: 'btn', text: 'Open the clip folder', onclick: (e) => press(e.currentTarget, '/api/library/open-folder') }), count),
    saverLine,
    reloadLine,
    downloads,
    how,
    h('div', { class: 'row wrap', style: 'margin-top:10px' }, stepsBtn, note),
    steps,
  );

  let told; // what this page last told the server about its browser (undefined: nothing yet)
  async function refresh() {
    try {
      // tell the server which browser this page is in (once, and again if the clip saver shows up later)
      if (told !== saverHere()) {
        told = saverHere();
        await call('/api/browser/hello', 'POST', { webdriver: navigator.webdriver, clip_saver: told });
      }
      const [st, queue, lib] = await Promise.all([call('/api/browser/status'), call('/api/queue'), call('/api/library/status')]);
      const x = st.extension;
      const here = !!saverHere();
      folder.textContent = x.dir;
      windowLine.textContent = st.state === 'open' ? 'The clip browser window is open.' : 'The clip browser window is closed.';

      const on = here || x.connected;
      const where = WHERE[x.where] || '';
      saverLine.className = `small${on ? '' : ' muted'}`;
      saverLine.replaceChildren(
        ...[
          on
            ? h('span', {}, h('b', { style: 'color:var(--good)', text: `Clip saver: on${where ? ` ${where}` : ''}.` }), here ? ' This Chrome has it.' : x.seconds_ago != null ? ` Last heard from ${ago(x.seconds_ago)}.` : '')
            : x.added_before
              ? `Clip saver: added${x.in_own_chrome ? ' to your own Chrome' : ''}${x.in_own_chrome && x.in_window ? ' and' : ''}${x.in_window ? ' to the clip browser window' : ''}. It checks in when that Chrome is open.`
              : h('span', {}, h('b', { style: 'color:var(--warn)', text: 'Clip saver: not added yet.' }), ' Follow the steps below once.'),
          x.webdriver === true ? h('div', { style: 'color:var(--bad)', text: 'Warning: websites can tell that browser is automated. Stop and tell Claude.' }) : null,
        ].filter(Boolean),
      );
      reloadLine.hidden = !x.needs_reload;
      reloadLine.replaceChildren(
        h('b', { style: 'color:var(--warn)', text: 'The clip saver needs a reload. ' }),
        `The one in your browser is version ${x.version}, the folder has ${x.folder_version}. Open chrome://extensions and press the round arrow on "Shorts Studio clip saver" (in each Chrome where you added it), then reload your open tabs.`,
      );

      const wantSteps = showSteps ?? !x.added_before;
      steps.hidden = !wantSteps;
      stepsBtn.textContent = wantSteps ? 'Hide the ways to collect clips' : 'Show the ways to collect clips';

      const active = queue.jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').length;
      const failed = queue.jobs.filter((j) => j.state === 'failed');
      downloads.textContent = [active ? `Downloading ${active}.` : '', failed.length ? `${failed.length} failed. Last one: ${failed.at(-1).error}` : '', lib.needs_details ? `${lib.needs_details} ${lib.needs_details === 1 ? 'clip needs' : 'clips need'} details (in the Clip library).` : ''].filter(Boolean).join(' ');
      count.textContent = `${lib.clips} ${lib.clips === 1 ? 'clip' : 'clips'} saved`;
    } catch (err) {
      saverLine.textContent = err.message;
    }
  }
  await refresh();
  setInterval(refresh, 3000);
}
