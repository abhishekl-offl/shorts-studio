// The "Clip library" card on the home page: how many clips there are, and the folder new ones are dropped into.
export async function mount(el) {
  const res = await fetch('/api/library/status');
  if (!res.ok) throw new Error(`The clip library did not answer (${res.status}).`);
  const st = await res.json();
  el.innerHTML = '<h2>Clip library</h2>';
  const count = document.createElement('p');
  count.className = 'muted';
  count.textContent = [
    st.clips ? `${st.clips} ${st.clips === 1 ? 'clip' : 'clips'}.` : 'No clips yet.',
    st.needs_details ? `${st.needs_details} ${st.needs_details === 1 ? 'needs' : 'need'} a category and a score.` : '',
    st.missing ? `${st.missing} ${st.missing === 1 ? 'has' : 'have'} no file in the folder any more.` : '',
  ].filter(Boolean).join(' ');
  const how = document.createElement('p');
  how.className = 'muted small';
  how.textContent = 'To add clips, drop video files into the clip folder:';
  const folder = document.createElement('code');
  folder.className = 'small';
  folder.style.overflowWrap = 'anywhere';
  folder.textContent = st.folder;
  const row = document.createElement('div');
  row.className = 'row wrap';
  row.style.marginTop = '10px';
  const lib = document.createElement('a');
  lib.className = 'btn primary';
  lib.href = '/library/';
  lib.textContent = 'Open the clip library';
  const open = document.createElement('button');
  open.className = 'btn';
  open.type = 'button';
  open.textContent = 'Open the clip folder';
  const note = document.createElement('span');
  note.className = 'muted small';
  open.addEventListener('click', async () => {
    const r = await fetch('/api/library/open-folder', { method: 'POST' }).catch(() => null);
    note.textContent = r?.ok ? '' : 'The folder did not open.';
  });
  row.append(lib, open, note);
  el.append(count, how, folder, row);
}
