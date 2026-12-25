(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const MIN_EDIT_ZOOM = 16;

  /* ---------- storage (IndexedDB, on this device) ---------- */
  const dbReady = new Promise((resolve, reject) => {
    const open = indexedDB.open('streets-seen', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('kv');
      open.result.createObjectStore('pins', { keyPath: 'id' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });

  async function db(store, mode, action) {
    const tx = (await dbReady).transaction(store, mode);
    const request = action(tx.objectStore(store));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(request && request.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  const saveSeen = () => db('kv', 'readwrite', (s) => s.put([...seen], 'seen'))
    .catch(() => toast('Could not save. Is the phone storage full?'));

  /* ---------- map ---------- */
  let view = { lat: 36.5985, lng: -4.5385, zoom: 15 };
  try { view = JSON.parse(localStorage.getItem('view')) || view; } catch (e) { /* keep default */ }

  const map = L.map('map', { zoomControl: false, preferCanvas: true }).setView([view.lat, view.lng], view.zoom);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 20, maxNativeZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  map.on('moveend', () => {
    const c = map.getCenter();
    localStorage.setItem('view', JSON.stringify({ lat: c.lat, lng: c.lng, zoom: map.getZoom() }));
  });

  map.createPane('seen').style.zIndex = 450;
  map.getPane('seen').style.opacity = 0.65;
  map.getPane('seen').style.pointerEvents = 'none';
  const seenLine = L.polyline([], {
    renderer: L.canvas({ pane: 'seen', padding: 0.3 }), color: '#e8590c', weight: 7, interactive: false,
  }).addTo(map);
  const weightForZoom = () => seenLine.setStyle({ weight: Math.max(3, Math.min(14, (map.getZoom() - 12) * 2)) });
  map.on('zoomend', weightForZoom);
  weightForZoom();

  /* ---------- state ---------- */
  let net = null;
  let seen = new Set();
  let mode = 'move';
  const undoStack = [];

  let redrawQueued = false;
  function redraw() {
    if (redrawQueued) return;
    redrawQueued = true;
    requestAnimationFrame(() => {
      redrawQueued = false;
      const lines = [];
      let length = 0;
      for (const key of seen) {
        const id = net.byKey.get(key);
        if (id === undefined) continue;
        const s = net.segments[id], a = net.nodes[s.a], b = net.nodes[s.b];
        lines.push([[a.lat, a.lon], [b.lat, b.lon]]);
        length += s.len;
      }
      seenLine.setLatLngs(lines);
      const percent = 100 * length / net.totalLength;
      $('stats').textContent = `${(length / 1000).toFixed(2)} of ${Math.round(net.totalLength / 1000)} km seen · ${percent.toFixed(1)}%`;
    });
  }

  let toastTimer;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
  }

  function setMode(next) {
    mode = next;
    document.body.dataset.mode = mode;
    for (const button of document.querySelectorAll('nav button')) {
      button.setAttribute('aria-pressed', button.dataset.mode === mode);
    }
    const drawing = mode === 'draw' || mode === 'erase';
    map.dragging[drawing ? 'disable' : 'enable']();
    map.doubleClickZoom[mode === 'move' ? 'enable' : 'disable']();
    if (drawing && map.getZoom() < MIN_EDIT_ZOOM) map.setZoom(MIN_EDIT_ZOOM);
    if (mode === 'draw') toast('Trace with one finger. Two fingers move and zoom.');
    if (mode === 'erase') toast('Rub over highlighting to remove it.');
    if (mode === 'pin') toast('Tap the spot for your note.');
  }
  for (const button of document.querySelectorAll('nav button')) {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  }

  /* ---------- tracing and erasing ---------- */
  const fingers = new Set();
  let current = null;

  function pointAndRadius(event) {
    const latlng = map.mouseEventToLatLng(event);
    const metresPerPixel = 156543.03 * Math.cos(latlng.lat * Math.PI / 180) / 2 ** map.getZoom();
    const pixels = event.pointerType === 'mouse' ? 12 : 22;
    return [latlng, Math.max(5, Math.min(40, pixels * metresPerPixel))];
  }

  function apply(event) {
    const [latlng, radius] = pointAndRadius(event);
    if (current.add) {
      for (const key of current.add(latlng.lat, latlng.lng, radius)) {
        if (!seen.has(key)) { seen.add(key); current.changed.push(key); }
      }
    } else {
      const [x, y] = net.toXY(latlng.lat, latlng.lng);
      const from = current.last || [x, y];
      const steps = Math.max(1, Math.ceil(Math.hypot(x - from[0], y - from[1]) / (radius / 2)));
      for (let i = 1; i <= steps; i++) {
        const px = from[0] + (x - from[0]) * i / steps, py = from[1] + (y - from[1]) * i / steps;
        for (const hit of net.near(px, py, radius)) {
          const key = net.segments[hit.seg].key;
          if (seen.delete(key)) current.changed.push(key);
        }
      }
      current.last = [x, y];
    }
    redraw();
  }

  function finishStroke(keep) {
    const done = current;
    current = null;
    if (!done || !done.changed.length) return;
    if (keep) {
      undoStack.push({ added: !!done.add, keys: done.changed });
      $('undoBtn').disabled = false;
      saveSeen();
    } else {
      for (const key of done.changed) done.add ? seen.delete(key) : seen.add(key);
      redraw();
    }
  }

  const surface = map.getContainer();
  surface.addEventListener('pointerdown', (event) => {
    fingers.add(event.pointerId);
    if (!net || (mode !== 'draw' && mode !== 'erase') || event.button > 0) return;
    if (event.target.closest('.leaflet-control, .leaflet-marker-icon')) return;
    if (fingers.size > 1) { finishStroke(false); return; }   // second finger: pan/zoom instead
    if (map.getZoom() < MIN_EDIT_ZOOM) { toast('Zoom in closer to highlight.'); return; }
    current = { id: event.pointerId, add: mode === 'draw' ? net.stroke() : null, changed: [] };
    apply(event);
  }, true);
  window.addEventListener('pointermove', (event) => {
    if (current && event.pointerId === current.id) apply(event);
  });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, (event) => {
      fingers.delete(event.pointerId);
      if (current && event.pointerId === current.id) {
        if (type === 'pointerup') apply(event);   // include where the finger lifted
        finishStroke(type === 'pointerup');
      }
    }, true);
  }

  $('undoBtn').addEventListener('click', () => {
    const step = undoStack.pop();
    if (!step) return;
    for (const key of step.keys) step.added ? seen.delete(key) : seen.add(key);
    $('undoBtn').disabled = !undoStack.length;
    redraw();
    saveSeen();
  });

  /* ---------- my location ---------- */
  const here = L.circleMarker([0, 0], { radius: 8, color: '#fff', weight: 3, fillColor: '#1971c2', fillOpacity: 1, interactive: false });
  let locating = false, centred = false;
  $('locateBtn').addEventListener('click', () => {
    locating = !locating;
    $('locateBtn').setAttribute('aria-pressed', locating);
    if (locating) { centred = false; map.locate({ watch: true, enableHighAccuracy: true }); }
    else { map.stopLocate(); here.remove(); }
  });
  map.on('locationfound', (e) => {
    here.setLatLng(e.latlng).addTo(map);
    if (!centred) { centred = true; map.setView(e.latlng, Math.max(map.getZoom(), 17)); }
  });
  map.on('locationerror', () => toast('Could not get your location. Check the permission.'));

  /* ---------- notes and photos ---------- */
  const FACE = { like: '💚', maybe: '💛', no: '💔', '': '📍' };
  const markers = new Map();
  let draft = null, photoUrls = [];

  function showPin(pin) {
    markers.get(pin.id)?.remove();
    const icon = L.divIcon({ className: 'pin', html: FACE[pin.rating] || FACE[''], iconSize: [34, 34], iconAnchor: [17, 30] });
    const marker = L.marker([pin.lat, pin.lng], { icon }).addTo(map).on('click', () => editPin(pin, false));
    markers.set(pin.id, marker);
  }

  function renderDraft() {
    for (const url of photoUrls.splice(0)) URL.revokeObjectURL(url);
    $('photos').replaceChildren(...draft.photos.map((blob, index) => {
      const url = URL.createObjectURL(blob);
      photoUrls.push(url);
      const figure = document.createElement('figure');
      const link = Object.assign(document.createElement('a'), { href: url, target: '_blank' });
      link.append(Object.assign(document.createElement('img'), { src: url, alt: `Photo ${index + 1}` }));
      const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: '✕', title: 'Remove photo' });
      remove.addEventListener('click', () => { draft.photos.splice(index, 1); renderDraft(); });
      figure.append(link, remove);
      return figure;
    }));
    for (const button of $('rating').children) {
      button.setAttribute('aria-pressed', button.dataset.rating === draft.rating);
    }
  }

  function editPin(pin, isNew) {
    draft = { ...pin, photos: [...pin.photos], isNew };
    $('noteText').value = draft.note;
    $('deletePin').hidden = isNew;
    renderDraft();
    $('pinDialog').showModal();
  }

  map.on('click', (e) => {
    if (mode !== 'pin') return;
    editPin({ id: crypto.randomUUID(), lat: e.latlng.lat, lng: e.latlng.lng, note: '', rating: '', photos: [], created: Date.now() }, true);
    setMode('move');
  });

  for (const button of $('rating').children) {
    button.addEventListener('click', () => {
      draft.rating = draft.rating === button.dataset.rating ? '' : button.dataset.rating;
      renderDraft();
    });
  }

  async function shrink(file) {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  }

  for (const id of ['cameraInput', 'galleryInput']) {
    $(id).addEventListener('change', async (event) => {
      const target = draft;
      for (const file of [...event.target.files]) {
        try { target.photos.push(await shrink(file)); } catch (e) { toast('Could not read that photo.'); }
      }
      event.target.value = '';
      if (draft === target) renderDraft();
    });
  }

  $('savePin').addEventListener('click', async () => {
    const { isNew, ...pin } = draft;
    pin.note = $('noteText').value.trim();
    try {
      await db('pins', 'readwrite', (s) => s.put(pin));
    } catch (e) {
      toast('Could not save. Is the phone storage full?');
      return;
    }
    showPin(pin);
    $('pinDialog').close();
  });

  $('deletePin').addEventListener('click', async () => {
    if (!confirm('Delete this note and its photos?')) return;
    await db('pins', 'readwrite', (s) => s.delete(draft.id));
    markers.get(draft.id)?.remove();
    markers.delete(draft.id);
    $('pinDialog').close();
  });

  /* ---------- backup ---------- */
  const toDataUrl = (blob) => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });

  $('backupBtn').addEventListener('click', () => $('backupDialog').showModal());

  $('exportBtn').addEventListener('click', async () => {
    const pins = await db('pins', 'readonly', (s) => s.getAll());
    for (const pin of pins) pin.photos = await Promise.all(pin.photos.map(toDataUrl));
    const name = `benalmadena-streets-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([JSON.stringify({ app: 'streets-seen', version: 1, seen: [...seen], pins })], name, { type: 'application/json' });
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    toast('Backup saved to your Downloads folder.');
    $('backupDialog').close();
  });

  $('importInput').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'streets-seen' || !Array.isArray(data.seen) || !Array.isArray(data.pins)) throw new Error('not a backup');
      const pins = [];
      for (const p of data.pins) {
        if (typeof p.id !== 'string' || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) throw new Error('bad note');
        const photos = [];
        for (const url of p.photos) {
          // Only inline images: a shared file must not make the app contact other sites.
          if (!String(url).startsWith('data:image/')) throw new Error('bad photo');
          photos.push(await (await fetch(url)).blob());
        }
        pins.push({ id: p.id, lat: p.lat, lng: p.lng, note: String(p.note || ''), rating: Object.hasOwn(FACE, p.rating) ? p.rating : '', photos, created: p.created });
      }
      for (const key of data.seen) if (typeof key === 'string') seen.add(key);
      await saveSeen();
      for (const pin of pins) { await db('pins', 'readwrite', (s) => s.put(pin)); showPin(pin); }
      redraw();
      $('backupDialog').close();
      toast('Backup added to your map.');
    } catch (e) {
      toast('That file is not a usable backup.');
    }
  });

  /* ---------- start ---------- */
  async function start() {
    const [response, stored, pins] = await Promise.all([
      fetch('streets.json'),
      db('kv', 'readonly', (s) => s.get('seen')),
      db('pins', 'readonly', (s) => s.getAll()),
    ]);
    if (!response.ok) throw new Error('streets.json ' + response.status);
    net = Streets.build((await response.json()).streets);
    seen = new Set(stored || []);
    pins.forEach(showPin);
    for (const button of document.querySelectorAll('nav button')) button.disabled = false;
    redraw();
  }

  setMode('move');
  start().catch((error) => {
    console.error(error);
    $('stats').textContent = 'Could not load. Check the connection and reload.';
  });
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
