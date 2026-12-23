const $ = s => document.querySelector(s);
const ROWS = [['1234567890', 1], ['qwertyuiop', 1], ['asdfghjkl', 3], ['zxcvbnm', 7]];
const PREFIX = 'mark:'; // One sync item per bookmark, because Chrome limits the size of each item.

let marks = [], library = [], editing = false, current = null, shown = null, dragged = null, undo = null;

const byId = id => marks.find(m => m.id === id);
const byKey = key => marks.find(m => m.key === key);
const byUrl = url => marks.find(m => m.url === url);
const create = () => ({ id: crypto.randomUUID(), created: Date.now() });
const host = m => new URL(m.url).hostname.replace(/^www\./, '');
function save(...items) {
  undo = null;
  return chrome.storage.sync.set(Object.fromEntries(items.map(m => [PREFIX + m.id, m])));
}

const capital = s => s[0].toUpperCase() + s.slice(1);
// "https://mail.google.com/" becomes "Google Mail". Used when a bookmark has no name.
function siteName(url) {
  const { hostname } = new URL(url), parts = hostname.replace(/^www\./, '').split('.');
  if (parts.length < 2 || /^[\d.]+$|^\[|xn--/.test(hostname)) return hostname;
  parts.pop();
  if (parts.length > 1 && /^(co|com|org|net|gov|ac|edu)$/.test(parts.at(-1))) parts.pop();
  const site = parts.pop(), sub = parts.pop();
  const name = capital(site);
  return sub && !/^(app|web|m|en|open|my)$/.test(sub) ? `${name} ${capital(sub)}` : name;
}

async function load() {
  const all = await chrome.storage.sync.get(null);
  marks = Object.keys(all).filter(k => k.startsWith(PREFIX)).map(k => all[k]).sort((a, b) => a.created - b.created);
  render();
}

async function loadLibrary() {
  if (!chrome.bookmarks) return $('#list').replaceChildren(el('p', { textContent: 'Chrome has not given Keys access to your bookmarks. Open chrome://extensions and click the reload icon on the Keys card.' }));
  const folders = [];
  const walk = (node, path) => {
    const items = (node.children ?? []).filter(c => /^https?:/.test(c.url)).map(c => ({ url: c.url, name: c.title.trim() || siteName(c.url) }));
    if (items.length) folders.push({ path, items });
    node.children?.filter(c => !c.url).forEach(c => walk(c, path ? `${path} / ${c.title}` : c.title));
  };
  walk((await chrome.bookmarks.getTree())[0], '');
  library = folders;
  renderLibrary();
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
// Marks see-through icons that are nearly white or nearly black, so CSS can put a contrasting tile behind them.
function markTone({ target: img }) {
  const size = 32, ctx = new OffscreenCanvas(size, size).getContext('2d');
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  let solid = 0, light = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    solid++;
    light += (data[i] * .299 + data[i + 1] * .587 + data[i + 2] * .114) / 255;
  }
  if (!solid || solid > size * size * .9) return;
  img.classList.toggle('pale', light / solid > .8);
  img.classList.toggle('dark', light / solid < .25);
}
function icon(m) {
  const src = new URL(chrome.runtime.getURL('/_favicon/'));
  src.search = new URLSearchParams({ pageUrl: m.url, size: 64 });
  return el('img', { src, alt: '', draggable: false, loading: 'lazy', onload: markTone });
}
function link(m, className, ...children) {
  const a = el('a', { className, href: m.url, target: '_blank', rel: 'noopener noreferrer', draggable: true }, ...children);
  a.dataset.id = m.id;
  return a;
}
function keycap(key) {
  const m = byKey(key), cap = el('kbd', { textContent: key.toUpperCase() });
  const node = m ? link(m, 'key mark', cap, icon(m), el('span', { className: 'label', textContent: m.name }))
                 : el('button', { className: 'key', ariaLabel: `Add a bookmark to ${key.toUpperCase()}` }, cap);
  node.dataset.key = key;
  return node;
}

function render() {
  // Once the board is in use, empty keys fade back and an empty number row is hidden until editing.
  const quiet = !editing && marks.length > 0;
  $('#board').classList.toggle('quiet', quiet);
  const rows = ROWS.filter(([keys]) => !quiet || keys !== ROWS[0][0] || [...keys].some(byKey));
  $('#board').replaceChildren(...rows.map(([keys, start]) => {
    const caps = [...keys].map(keycap);
    caps[0].style.gridColumnStart = start;
    return el('div', { className: 'row' }, ...caps);
  }));
  const loose = marks.filter(m => !m.key);
  $('#loose').hidden = !loose.length;
  $('#loose').replaceChildren('No key yet:', ...loose.map(m => link(m, 'mark', icon(m), m.name)));
  $('#edit').textContent = editing ? 'Done editing' : 'Edit';
  $('#edit').ariaPressed = editing;
  document.body.classList.toggle('editing', editing);
  $('#library').hidden = !editing;
  renderLibrary();
  shown = null;
  readout();
  adaptText();
}

const query = () => $('#search').value.trim().toLowerCase();
const matches = (item, path = '') => `${item.name} ${item.url} ${path}`.toLowerCase().includes(query());

// Gives free keys to the bookmarks listed in the panel. Keys already in use are never changed.
function planKeys() {
  const free = new Set([...ROWS.slice(1).map(r => r[0]).join(''), ...ROWS[0][0]].filter(k => !byKey(k)));
  const listed = library.flatMap(({ path, items }) => items.filter(i => i.url.length < 4000 && matches(i, path) && !byUrl(i.url)));
  const fresh = [...new Map(listed.map(i => [i.url, i])).values()].map(i => ({ ...create(), ...i }));
  // One bookmark per site first, so a site with many bookmarks does not fill the board.
  const seen = new Set(marks.map(m => siteName(m.url))), first = [], repeat = [];
  for (const m of fresh) { const site = siteName(m.url); (seen.has(site) ? repeat : first).push(m); seen.add(site) }
  const chosen = [...marks.filter(m => !m.key && matches(m)), ...first, ...repeat].slice(0, free.size);

  const letters = m => m.name.toLowerCase().match(/[a-z]/g) ?? [];
  const initials = m => m.name.toLowerCase().match(/(?<![a-z])[a-z]/g) ?? [];
  const keys = new Map();
  for (const options of [m => letters(m).slice(0, 1), initials, letters, () => [...ROWS[0][0], ...free]]) {
    for (const m of chosen) {
      const key = !keys.has(m) && options(m).find(k => free.has(k));
      if (key) { keys.set(m, key); free.delete(key) }
    }
  }
  return chosen.map(m => ({ ...m, key: keys.get(m) }));
}
async function autoAssign() {
  try {
    if (undo) {
      const { added, loose } = undo;
      await chrome.storage.sync.remove(added);
      await save(...loose);
      return renderLibrary();
    }
    const plan = planKeys(), saved = save(...plan);
    undo = { added: plan.filter(m => !byId(m.id)).map(m => PREFIX + m.id), loose: marks.filter(m => !m.key) };
    await saved;
  } catch (e) {
    undo = null;
    renderLibrary();
    $('#list').prepend(el('p', { textContent: `Chrome could not save this: ${e.message}` }));
  }
}

function renderLibrary() {
  if (!editing) return;
  const count = undo ? 0 : planKeys().length;
  $('#auto').textContent = undo ? 'Undo auto-assign' : count ? `Auto-assign ${count} ${count === 1 ? 'bookmark' : 'bookmarks'}` : 'Nothing to auto-assign';
  $('#auto').disabled = !undo && !count;
  const q = query(), top = $('#list').scrollTop;
  const nodes = library.flatMap(({ path, items }) => {
    const hits = items.filter(i => matches(i, path));
    return hits.length ? [el('h3', { textContent: path }), ...hits.map(libraryItem)] : [];
  });
  $('#list').replaceChildren(...(nodes.length ? nodes : [el('p', { textContent: q ? 'No bookmarks match.' : 'Chrome has no bookmarks yet.' })]));
  $('#list').scrollTop = top;
}
function libraryItem(item) {
  const key = byUrl(item.url)?.key;
  const node = el('button', { className: 'item', title: item.url, draggable: true }, icon(item), el('span', { textContent: item.name }));
  if (key) node.append(el('kbd', { textContent: key.toUpperCase() }));
  node.addEventListener('click', () => openDialog(byUrl(item.url) ?? null, '', item));
  node.addEventListener('dragstart', e => { e.dataTransfer.setData('text/uri-list', item.url); dragged = byUrl(item.url) ?? { ...create(), ...item, key: '' } });
  node.addEventListener('dragend', endDrag);
  return node;
}

function readout() {
  const [title, detail] = $('#read').children;
  title.textContent = shown ? shown.name : new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  detail.textContent = shown ? (editing ? 'Click to edit' : host(shown))
    : editing ? 'Click a key to change it, or drag it to another key'
    : !marks.length ? 'Click any key to give it a bookmark'
    : document.hasFocus() ? 'Press a key to open its bookmark' : 'Click the page, then press a key';
}

function openDialog(m, key = '', draft = null) {
  current = m;
  const f = $('#form').elements;
  $('#title').textContent = m ? 'Edit bookmark' : 'Add bookmark';
  f.url.value = (m ?? draft)?.url ?? '';
  f.name.value = (m ?? draft)?.name ?? '';
  f.key.value = m?.key ?? key;
  $('#del').hidden = !m;
  $('#err').hidden = true;
  $('#dlg').showModal();
  (draft ? f.key : f.url).focus();
}
function fail(message) {
  $('#err').textContent = message;
  $('#err').hidden = false;
}
async function commit(change) {
  try { await change; $('#dlg').close() } catch (e) { fail(`Chrome could not save this: ${e.message}`) }
}

$('#form').addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target.elements, raw = f.url.value.trim(), key = f.key.value.trim().toLowerCase();
  if (!raw) return fail('Enter an address.');
  let url;
  try { url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw) }
  catch { return fail('That address is not valid. Try something like example.com.') }
  if (!/^https?:$/.test(url.protocol)) return fail('Only http and https addresses work here.');
  if (key && !/^[a-z0-9]$/.test(key)) return fail('The key must be a letter or a number.');
  const taken = key && byKey(key);
  if (taken && taken.id !== current?.id) return fail(`${key.toUpperCase()} already opens ${taken.name}. Pick another key.`);
  const base = current ?? create();
  commit(save({ ...base, url: url.href, name: f.name.value.trim() || siteName(url.href), key }));
});
$('#del').addEventListener('click', () => { undo = null; commit(chrome.storage.sync.remove(PREFIX + current.id)) });
$('#cancel').addEventListener('click', () => $('#dlg').close());
$('#add').addEventListener('click', () => openDialog());
$('#edit').addEventListener('click', () => { editing = !editing; undo = null; render(); if (editing) loadLibrary() });
$('#search').addEventListener('input', renderLibrary);
$('#auto').addEventListener('click', autoAssign);

const main = $('main');
main.addEventListener('click', e => {
  const mark = e.target.closest('.mark'), key = e.target.closest('button.key');
  if (mark && editing) { e.preventDefault(); openDialog(byId(mark.dataset.id)) }
  else if (key) openDialog(null, key.dataset.key);
});
main.addEventListener('contextmenu', e => {
  const mark = e.target.closest('.mark');
  if (mark) { e.preventDefault(); openDialog(byId(mark.dataset.id)) }
});
// CSS skips animation for anything started from the keyboard.
addEventListener('keydown', () => { document.body.dataset.input = 'keyboard' }, true);
addEventListener('pointerdown', () => { document.body.dataset.input = 'pointer' }, true);
document.addEventListener('keydown', e => {
  if ($('#dlg').open || e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.target.matches('input')) return;
  const a = byKey(e.key.toLowerCase()) && $(`a[data-key="${e.key.toLowerCase()}"]`);
  if (!a) return;
  e.preventDefault(); // Otherwise the letter is typed into the dialog in edit mode.
  a.classList.add('down');
  setTimeout(() => a.classList.remove('down'), 140);
  a.click();
});

const show = e => { shown = byId(e.target.closest('.mark')?.dataset.id) ?? null; readout() };
main.addEventListener('mouseover', show);
main.addEventListener('mouseleave', show);
main.addEventListener('focusin', show);
main.addEventListener('focusout', () => { shown = null; readout() });
addEventListener('focus', readout);
addEventListener('blur', readout);
setInterval(readout, 5000);

const clearOver = () => $('.over')?.classList.remove('over');
function endDrag() { dragged = null; clearOver() }
main.addEventListener('dragstart', e => { dragged = byId(e.target.closest('.mark')?.dataset.id) ?? null });
main.addEventListener('dragover', e => {
  clearOver();
  const key = dragged && e.target.closest('.key');
  if (key) { e.preventDefault(); key.classList.add('over') }
});
main.addEventListener('drop', e => {
  const key = dragged && e.target.closest('.key')?.dataset.key;
  if (!key || key === dragged.key) return;
  e.preventDefault();
  const other = byKey(key);
  save({ ...dragged, key }, ...(other ? [{ ...other, key: dragged.key }] : []));
});
main.addEventListener('dragend', endDrag);

const MAX_SIDE = 2560; // Keeps the saved image well inside Chrome's 10 MB local storage limit.
const SAMPLE = 64;
let paper = null; // A tiny copy of the wallpaper, used to measure how bright it is behind each part of the page.
async function sampleWallpaper(src) {
  const img = el('img', { src }), ctx = new OffscreenCanvas(SAMPLE, SAMPLE).getContext('2d', { willReadFrequently: true });
  await img.decode();
  ctx.fillStyle = '#1b2221'; // The page color, which shows through see-through images.
  ctx.fillRect(0, 0, SAMPLE, SAMPLE);
  ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
  return { ctx, width: img.naturalWidth, height: img.naturalHeight };
}
function adaptText() {
  const w = document.documentElement.clientWidth, h = innerHeight;
  for (const node of document.querySelectorAll('#read,.actions,.key,#loose')) {
    const box = node.getBoundingClientRect();
    if (!paper || !box.width) { node.classList.remove('on-light'); continue }
    // The same placement as background-size: cover with a centered image.
    const scale = Math.max(w / paper.width, h / paper.height), pw = paper.width * scale, ph = paper.height * scale;
    const at = (px, page, size) => Math.min(SAMPLE - 1, Math.max(0, Math.floor((px + (size - page) / 2) / size * SAMPLE)));
    const x = at(box.left, w, pw), y = at(box.top, h, ph);
    const { data } = paper.ctx.getImageData(x, y, at(box.right, w, pw) - x + 1, at(box.bottom, h, ph) - y + 1);
    let light = 0;
    for (let i = 0; i < data.length; i += 4) light += (data[i] * .299 + data[i + 1] * .587 + data[i + 2] * .114) / 255;
    node.classList.toggle('on-light', light / (data.length / 4) > .5);
  }
}
async function loadWallpaper() {
  const { wallpaper } = await chrome.storage.local.get('wallpaper');
  paper = wallpaper ? await sampleWallpaper(wallpaper) : null;
  document.documentElement.classList.toggle('wallpaper', !!wallpaper);
  document.body.style.backgroundImage = wallpaper ? `url(${wallpaper})` : '';
  $('#paper').textContent = wallpaper ? 'Change wallpaper' : 'Add wallpaper';
  $('#unpaper').hidden = !wallpaper;
  adaptText();
}
$('#paper').addEventListener('click', () => $('#file').click());
$('#unpaper').addEventListener('click', () => chrome.storage.local.remove('wallpaper'));
$('#file').addEventListener('change', async ({ target }) => {
  const [file] = target.files;
  target.value = ''; // Lets the same file be chosen again.
  if (!file) return;
  try {
    const image = await createImageBitmap(file), scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = el('canvas', { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) });
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    await chrome.storage.local.set({ wallpaper: canvas.toDataURL('image/webp', .85) });
  } catch (e) { alert(`Chrome could not use this image: ${e.message}`) }
});
chrome.storage.local.onChanged.addListener(loadWallpaper);
addEventListener('resize', adaptText);
loadWallpaper();

for (const event of ['onCreated', 'onRemoved', 'onChanged', 'onMoved']) chrome.bookmarks?.[event].addListener(() => { if (editing) loadLibrary() });
chrome.storage.sync.onChanged.addListener(load);
load();
