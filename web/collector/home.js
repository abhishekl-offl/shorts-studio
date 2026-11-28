// The "Find clips" card on the home page: open the clip browser, see whether the clip saver in it is on, walk
// through adding it the first time, see what is downloading, jump to the library.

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

export async function mount(el) {
  // The clip saver marks Shorts Studio's own pages, so this page knows when it is open inside the clip browser.
  const saverHere = () => document.documentElement.dataset.clipSaver || null;

  const browserLine = h('p', { class: 'muted small' });
  const saverLine = h('p', { class: 'small' });
  const downloads = h('p', { class: 'muted small' });
  const count = h('span', { class: 'muted' });
  const note = h('span', { class: 'muted small' });
  const folder = h('code', { class: 'small', style: 'overflow-wrap:anywhere' });
  let showSteps = null; // null: decide from status; true or false: he pressed the button

  const openBtn = h('button', {
    class: 'btn primary',
    text: 'Open clip browser',
    onclick: () => press(openBtn, '/api/browser/open'),
  });
  const stepsBtn = h('button', { class: 'btn ghost small', onclick: () => ((showSteps = !steps.hidden ? false : true), refresh()) });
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

  const steps = h(
    'div',
    { class: 'card', style: 'margin-top:10px;background:var(--panel2)' },
    h('h3', { text: 'Set up once: add the clip saver' }),
    h(
      'ol',
      { class: 'small', style: 'padding-left:18px;margin:8px 0 0;line-height:1.6' },
      h('li', { text: 'Press "Open clip browser" above. A separate Chrome window opens, showing this page.' }),
      h(
        'li',
        {},
        'In that window, open Chrome\'s Extensions page: click the address bar, paste this address and press Return: ',
        h('code', { text: 'chrome://extensions' }),
        ' ',
        h('button', {
          class: 'btn small',
          text: 'Copy address',
          onclick: async () => {
            try {
              await navigator.clipboard.writeText('chrome://extensions');
              note.textContent = 'Copied. Paste it into the address bar of the clip browser.';
            } catch {
              note.textContent = 'Could not copy. Type chrome://extensions by hand.';
            }
          },
        }),
        ' (The menu bar also has it: Window, then Extensions.)',
      ),
      h('li', { text: 'On that page, turn on "Developer mode". The switch is at the top right.' }),
      h(
        'li',
        {},
        'Press "Load unpacked" and choose this folder. Or drag the folder from Finder onto that page.',
        h('div', { style: 'margin:6px 0' }, folder),
        h(
          'div',
          { class: 'row wrap' },
          h('button', {
            class: 'btn small',
            text: 'Copy folder path',
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(folder.textContent);
                note.textContent = 'Copied. In the folder window press Cmd Shift G, paste, press Enter.';
              } catch {
                note.textContent = 'Could not copy. Select the path and copy it by hand.';
              }
            },
          }),
          h('button', { class: 'btn small', text: 'Show folder in Finder', onclick: (e) => press(e.currentTarget, '/api/extension/reveal') }),
        ),
      ),
      h('li', { text: 'This card then says "Clip saver: on". Press "Open clip browser" again: Instagram opens in that window. Log in there yourself.' }),
    ),
  );

  el.replaceChildren(
    h('h2', { text: 'Find clips' }),
    h('p', { class: 'muted', text: 'Browse Instagram or any site in a separate Chrome window. When you see a clip you want, press S, pick a category and a score, press Enter. It downloads in the background.' }),
    h('div', { class: 'row wrap' }, openBtn, h('a', { class: 'btn', href: '/library/', text: 'Open clip library' }), count),
    browserLine,
    saverLine,
    h('div', { class: 'row wrap' }, stepsBtn, note),
    steps,
    downloads,
  );

  let told; // what this page last told the server about its browser (undefined: nothing yet)
  async function refresh() {
    try {
      // tell the server which browser this page is in (once, and again if the clip saver shows up later)
      if (told !== saverHere()) {
        told = saverHere();
        await call('/api/browser/hello', 'POST', { webdriver: navigator.webdriver, clip_saver: told });
      }
      const [st, queue, clips] = await Promise.all([call('/api/browser/status'), call('/api/queue'), call('/api/clips')]);
      const x = st.extension;
      const here = !!saverHere();
      folder.textContent = x.dir;
      browserLine.textContent = here ? 'You are in the clip browser.' : st.state === 'open' ? 'The clip browser is open.' : 'The clip browser is closed.';

      const on = here || x.connected || x.seen_this_session;
      saverLine.className = `small${on ? '' : ' muted'}`;
      saverLine.replaceChildren(
        ...[
          on
            ? h('span', {}, h('b', { style: 'color:var(--good)', text: 'Clip saver: on.' }), !here && !x.connected && x.seconds_ago != null ? ` Last heard from ${ago(x.seconds_ago)}.` : '')
            : x.added_before
              ? st.state === 'open'
                ? 'Clip saver: not heard from yet. Open any page in the clip browser.'
                : 'Clip saver: added. It turns on when the clip browser is open.'
              : h('span', {}, h('b', { style: 'color:var(--warn)', text: 'Clip saver: not added yet.' }), ' Follow the steps below once.'),
          x.webdriver === true ? h('div', { style: 'color:var(--bad)', text: 'Warning: websites can tell that window is automated. Stop and tell Claude.' }) : null,
        ].filter(Boolean),
      );

      const wantSteps = showSteps ?? (!x.added_before && !here);
      steps.hidden = !wantSteps;
      stepsBtn.textContent = wantSteps ? 'Hide setup steps' : 'Show setup steps';
      openBtn.textContent = here ? 'Open Instagram here' : 'Open clip browser';

      const active = queue.jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').length;
      const failed = queue.jobs.filter((j) => j.state === 'failed');
      downloads.textContent = [active ? `Downloading ${active}.` : '', failed.length ? `${failed.length} failed. Last one: ${failed.at(-1).error}` : ''].filter(Boolean).join(' ');
      count.textContent = `${clips.clips.length} ${clips.clips.length === 1 ? 'clip' : 'clips'} saved`;
    } catch (err) {
      browserLine.textContent = err.message;
    }
  }
  await refresh();
  setInterval(refresh, 3000);
}
