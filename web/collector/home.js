// The "Find clips" card on the home page: open the clip browser, see what is downloading, jump to the library.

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

async function get(url, method = 'GET') {
  const res = await fetch(url, { method });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `That did not work (${res.status}).`);
  return data;
}

export async function mount(el) {
  const status = h('p', { class: 'muted small' });
  const downloads = h('p', { class: 'muted small' });
  const count = h('span', { class: 'muted' });
  const openBtn = h('button', {
    class: 'btn primary',
    text: 'Open clip browser',
    onclick: async () => {
      openBtn.disabled = true;
      status.textContent = 'Opening.';
      try {
        await get('/api/browser/open', 'POST');
      } catch (err) {
        status.textContent = err.message;
      }
      openBtn.disabled = false;
      refresh();
    },
  });

  el.replaceChildren(
    h('h2', { text: 'Find clips' }),
    h('p', { class: 'muted', text: 'Browse Instagram or any site in a separate Chrome window. When you see a clip you want, press S, pick a category and a score, press Enter. It downloads in the background.' }),
    h('div', { class: 'row wrap' }, openBtn, h('a', { class: 'btn', href: '/library/', text: 'Open clip library' }), count),
    status,
    downloads,
  );

  async function refresh() {
    try {
      const [browser, queue, clips] = await Promise.all([get('/api/browser/status'), get('/api/queue'), get('/api/clips')]);
      const pages = browser.pages.filter((p) => !/^(chrome|about):/.test(p.url)).length;
      status.textContent =
        browser.state === 'open'
          ? `The clip browser is open (${pages} ${pages === 1 ? 'tab' : 'tabs'}).`
          : browser.state === 'starting'
            ? 'The clip browser is starting.'
            : browser.error || 'The clip browser is closed. The first time, log in to Instagram in that window yourself.';
      openBtn.textContent = browser.state === 'open' ? 'Show clip browser' : 'Open clip browser';
      const active = queue.jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').length;
      const failed = queue.jobs.filter((j) => j.state === 'failed');
      downloads.textContent = [active ? `Downloading ${active}.` : '', failed.length ? `${failed.length} failed. Last one: ${failed.at(-1).error}` : ''].filter(Boolean).join(' ');
      count.textContent = `${clips.clips.length} ${clips.clips.length === 1 ? 'clip' : 'clips'} saved`;
    } catch (err) {
      status.textContent = err.message;
    }
  }
  await refresh();
  setInterval(refresh, 3000);
}
