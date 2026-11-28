// The "Edit reels" card on the home page: the latest projects, newest first.
export async function mount(el) {
  const list = await (await fetch('/api/projects')).json();
  el.innerHTML = '<h2>Edit reels</h2>';
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = list.length ? 'Open a project to change clips, words, reactions, arrows, music and sound effects.' : 'No projects yet.';
  el.append(p);
  const how = document.createElement('p');
  how.className = 'muted small';
  how.append('New reel: in the ');
  const lib = document.createElement('a');
  lib.href = '/library/';
  lib.textContent = 'Clip library';
  how.append(lib, ' press "Select clips", tick them, then "Make a reel". Then ask Claude to build the first cut.');
  el.append(how);
  for (const proj of list.slice(0, 6)) {
    const a = document.createElement('a');
    a.href = `/editor/?p=${encodeURIComponent(proj.id)}`;
    a.className = 'btn';
    a.style.cssText = 'display:block;margin-top:8px;text-align:left';
    a.textContent = `${proj.name}  (${proj.seconds.toFixed(1)} s)`;
    el.append(a);
  }
  if (list.length > 6) {
    const more = document.createElement('a');
    more.href = '/editor/';
    more.textContent = 'All projects';
    more.style.cssText = 'display:inline-block;margin-top:10px';
    el.append(more);
  }
}
