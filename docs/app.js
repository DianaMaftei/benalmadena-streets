(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const MIN_EDIT_ZOOM = 16;

  /* ---------- storage (IndexedDB, on this device) ---------- */
  function openStore(name) {
    const ready = new Promise((resolve, reject) => {
      const open = indexedDB.open(name, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('kv');
        open.result.createObjectStore('pins', { keyPath: 'id' });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    return async (store, mode, action) => {
      const tx = (await ready).transaction(store, mode);
      const request = action(tx.objectStore(store));
      return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve(request && request.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    };
  }
  const db = openStore(Sync.database);
  const viewer = Sync.share?.role === 'view';
  let sync = null;            // set when this device is linked to a shared map
  let syncNote = '';

  const saveSeen = () => db('kv', 'readwrite', (s) => s.put([...seen], 'seen'))   // [piece, colour] pairs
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
  const COLOURS = { '#e8590c': 'Orange', '#e03131': 'Red', '#d6336c': 'Pink', '#7048e8': 'Purple', '#1971c2': 'Blue', '#2b8a3e': 'Green' };
  const DEFAULT_COLOUR = '#e8590c';
  const renderer = L.canvas({ pane: 'seen', padding: 0.3 });
  const isColour = (value) => /^#[0-9a-f]{6}$/.test(value);
  const lines = new Map();   // one line layer per colour in use
  const weight = () => Math.max(3, Math.min(14, (map.getZoom() - 12) * 2));
  const lineFor = (color) => {
    if (!lines.has(color)) lines.set(color, L.polyline([], { renderer, color, weight: weight(), interactive: false }).addTo(map));
    return lines.get(color);
  };
  const weightForZoom = () => { for (const line of lines.values()) line.setStyle({ weight: weight() }); };
  map.on('zoomend', weightForZoom);
  weightForZoom();

  /* ---------- state ---------- */
  let net = null;
  let seen = new Map();   // street piece -> colour
  let colour = localStorage.getItem('colour');
  if (!isColour(colour)) colour = DEFAULT_COLOUR;
  let mode = 'move';
  const undoStack = [];

  let redrawQueued = false;
  function redraw() {
    if (redrawQueued) return;
    redrawQueued = true;
    requestAnimationFrame(() => {
      redrawQueued = false;
      const paths = new Map([...lines.keys()].map((color) => [color, []]));   // colours no longer used get emptied
      let length = 0;
      for (const [key, color] of seen) {
        const id = net.byKey.get(key);
        if (id === undefined) continue;
        const s = net.segments[id], a = net.nodes[s.a], b = net.nodes[s.b];
        if (!paths.has(color)) paths.set(color, []);
        paths.get(color).push([[a.lat, a.lon], [b.lat, b.lon]]);
        length += s.len;
      }
      for (const [color, path] of paths) lineFor(color).setLatLngs(path);
      const percent = 100 * length / net.totalLength;
      $('stats').textContent = `${(length / 1000).toFixed(2)} of ${Math.round(net.totalLength / 1000)} km seen · ${percent.toFixed(1)}%${syncNote}`;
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

  /* ---------- colour choice ---------- */
  function pickColour(next) {
    colour = next;
    localStorage.setItem('colour', colour);
    const custom = !Object.hasOwn(COLOURS, colour);
    for (const button of $('colours').children) {
      button.setAttribute('aria-pressed', button.dataset.colour ? button.dataset.colour === colour : custom);
    }
    $('wheelBtn').style.setProperty('--swatch', custom ? colour : '#fff');
  }
  for (const [value, name] of Object.entries(COLOURS)) {
    const button = Object.assign(document.createElement('button'), { type: 'button', title: name });
    button.setAttribute('aria-label', name);
    button.dataset.colour = value;
    button.style.setProperty('--swatch', value);
    button.addEventListener('click', () => pickColour(value));
    $('colours').insertBefore(button, $('wheelBtn'));
  }
  pickColour(colour);

  /* Colour wheel: angle is the hue, distance from the middle is the strength, slider is the brightness. */
  let hue = 0, strength = 1;
  const toHex = (h, s, v) => '#' + [5, 3, 1].map((n) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, '0');
  }).join('');

  function showChoice() {
    const value = $('brightness').value / 100;
    const angle = hue * Math.PI / 180;
    $('wheelDot').style.left = `${50 + 50 * strength * Math.sin(angle)}%`;
    $('wheelDot').style.top = `${50 - 50 * strength * Math.cos(angle)}%`;
    $('wheelShade').style.opacity = 1 - value;
    $('preview').style.background = toHex(hue, strength, value);
  }
  function fromWheel(event) {
    const box = $('wheel').getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2, y = event.clientY - box.top - box.height / 2;
    hue = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
    strength = Math.min(1, Math.hypot(x, y) / (box.width / 2));
    showChoice();
  }
  $('wheel').addEventListener('pointerdown', (event) => { $('wheel').setPointerCapture(event.pointerId); fromWheel(event); });
  $('wheel').addEventListener('pointermove', (event) => { if ($('wheel').hasPointerCapture(event.pointerId)) fromWheel(event); });
  $('brightness').addEventListener('input', showChoice);

  $('wheelBtn').addEventListener('click', () => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), spread = max - Math.min(r, g, b);
    const sector = !spread ? 0 : max === r ? (g - b) / spread : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
    hue = (sector * 60 + 360) % 360;
    strength = max ? spread / max : 0;
    $('brightness').value = Math.round(max * 100);
    showChoice();
    $('colourDialog').showModal();
  });
  $('useColour').addEventListener('click', () => {
    pickColour(toHex(hue, strength, $('brightness').value / 100));
    $('colourDialog').close();
  });

  /* Changes remember what each piece was before, so they can be undone. */
  function paint(changes, key, next) {
    const before = seen.get(key);
    if (before === next) return;
    if (!changes.has(key)) changes.set(key, before);
    if (next) seen.set(key, next); else seen.delete(key);
  }
  function revert(changes) {
    for (const [key, before] of changes) before ? seen.set(key, before) : seen.delete(key);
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
        paint(current.changed, key, colour);
      }
    } else {
      const [x, y] = net.toXY(latlng.lat, latlng.lng);
      const from = current.last || [x, y];
      const steps = Math.max(1, Math.ceil(Math.hypot(x - from[0], y - from[1]) / (radius / 2)));
      for (let i = 1; i <= steps; i++) {
        const px = from[0] + (x - from[0]) * i / steps, py = from[1] + (y - from[1]) * i / steps;
        for (const hit of net.near(px, py, radius)) {
          paint(current.changed, net.segments[hit.seg].key, null);
        }
      }
      current.last = [x, y];
    }
    redraw();
  }

  function finishStroke(keep) {
    const done = current;
    current = null;
    if (!done || !done.changed.size) return;
    if (keep) {
      undoStack.push(done.changed);
      $('undoBtn').disabled = false;
      saveSeen();
      sync?.pieces([...done.changed.keys()]);
    } else {
      revert(done.changed);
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
    current = { id: event.pointerId, add: mode === 'draw' ? net.stroke() : null, changed: new Map() };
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
    const changes = undoStack.pop();
    if (!changes) return;
    revert(changes);
    $('undoBtn').disabled = !undoStack.length;
    redraw();
    saveSeen();
    sync?.pieces([...changes.keys()]);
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
    const icon = L.divIcon({ className: 'pin', html: Object.hasOwn(FACE, pin.rating) ? FACE[pin.rating] : FACE[''], iconSize: [34, 34], iconAnchor: [17, 30] });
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
      remove.addEventListener('click', () => { draft.photos.splice(index, 1); draft.photoIds.splice(index, 1); renderDraft(); });
      figure.append(link);
      if (!viewer) figure.append(remove);
      return figure;
    }));
    for (const button of $('rating').children) {
      button.setAttribute('aria-pressed', button.dataset.rating === draft.rating);
      button.disabled = viewer;
    }
  }

  function editPin(pin, isNew) {
    draft = { ...pin, photos: [...pin.photos], photoIds: [...pin.photoIds], isNew };
    $('noteText').readOnly = viewer;
    $('noteText').value = draft.note;
    $('deletePin').hidden = isNew;
    renderDraft();
    $('pinDialog').showModal();
  }

  map.on('click', (e) => {
    if (mode !== 'pin') return;
    editPin({ id: crypto.randomUUID(), lat: e.latlng.lat, lng: e.latlng.lng, note: '', rating: '', photos: [], photoIds: [], created: Date.now() }, true);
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

  let adding = Promise.resolve();   // photos still being resized; Save waits for them
  for (const id of ['cameraInput', 'galleryInput']) {
    $(id).addEventListener('change', (event) => {
      const target = draft, files = [...event.target.files];
      event.target.value = '';
      adding = adding.then(async () => {
        for (const file of files) {
          try {
            target.photos.push(await shrink(file));
            target.photoIds.push(crypto.randomUUID());
          } catch (e) { toast('Could not read that photo.'); }
        }
        if (draft === target) renderDraft();
      });
    });
  }

  $('savePin').addEventListener('click', async () => {
    const target = draft;
    await adding;
    if (draft !== target || !$('pinDialog').open) return;   // closed meanwhile
    const { isNew, ...pin } = target;
    pin.note = $('noteText').value.trim();
    try {
      await db('pins', 'readwrite', (s) => s.put(pin));
    } catch (e) {
      toast('Could not save. Is the phone storage full?');
      return;
    }
    showPin(pin);
    sync?.pin(pin.id);
    $('pinDialog').close();
  });

  $('deletePin').addEventListener('click', async () => {
    if (!confirm('Delete this note and its photos?')) return;
    await db('pins', 'readwrite', (s) => s.delete(draft.id));
    markers.get(draft.id)?.remove();
    markers.delete(draft.id);
    sync?.pin(draft.id);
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
    const file = new File([JSON.stringify({ app: 'streets-seen', version: 2, seen: [...seen], pins })], name, { type: 'application/json' });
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
        const id = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(p.id) ? p.id : crypto.randomUUID();
        pins.push({ id, lat: p.lat, lng: p.lng, note: String(p.note || ''), rating: Object.hasOwn(FACE, p.rating) ? p.rating : '', photos, photoIds: photos.map(() => crypto.randomUUID()), created: p.created });
      }
      const added = [];
      for (const entry of data.seen) {
        const [key, color] = Array.isArray(entry) ? entry : [entry, DEFAULT_COLOUR];   // older backups had no colours
        if (typeof key === 'string' && key.length < 60) { seen.set(key, isColour(color) ? color : DEFAULT_COLOUR); added.push(key); }
      }
      await saveSeen();
      for (const pin of pins) { await db('pins', 'readwrite', (s) => s.put(pin)); showPin(pin); sync?.pin(pin.id); }
      sync?.pieces(added);
      redraw();
      $('backupDialog').close();
      toast('Backup added to your map.');
    } catch (e) {
      toast('That file is not a usable backup.');
    }
  });

  /* ---------- shared map ---------- */
  const asEntries = (stored) => (stored || []).map((entry) => (Array.isArray(entry) ? entry : [entry, DEFAULT_COLOUR]));
  const withPhotoIds = (pin) => ({ ...pin, photoIds: pin.photoIds || pin.photos.map(() => crypto.randomUUID()) });

  const local = {
    load: (name) => db('kv', 'readonly', (s) => s.get(name)),
    store: (name, value) => db('kv', 'readwrite', (s) => s.put(value, name)),
    colourOf: (key) => seen.get(key) ?? null,
    setPiece: (key, value) => { if (value && isColour(value)) seen.set(key, value); else seen.delete(key); },
    savePieces: () => { redraw(); return saveSeen(); },
    pin: (id) => db('pins', 'readonly', (s) => s.get(id)),
    async putPin(pin) { await db('pins', 'readwrite', (s) => s.put(pin)); showPin(pin); },
    async removePin(id) {
      await db('pins', 'readwrite', (s) => s.delete(id));
      markers.get(id)?.remove();
      markers.delete(id);
    },
    toDataUrl,
    busy: () => !!current,
  };

  /* What was highlighted on this device before it was linked goes up to the shared map. */
  async function bringAlong() {
    const own = openStore('streets-seen');
    const entries = asEntries(await own('kv', 'readonly', (s) => s.get('seen')));
    for (const [key, value] of entries) local.setPiece(key, value);
    await local.savePieces();
    sync.pieces(entries.map(([key]) => key));
    for (const pin of await own('pins', 'readonly', (s) => s.getAll())) {
      await local.putPin(withPhotoIds(pin));
      sync.pin(pin.id);
    }
  }

  async function connect() {
    const notes = { synced: ' · shared ✓', waiting: ' · sending…', offline: ' · offline' };
    sync = await Sync.start(local, (status) => { syncNote = notes[status]; redraw(); });
    if (sync.isNew) {
      if (!viewer) await bringAlong();
      await sync.joined();
    }
    await sync.run();
    $('shareRow').hidden = !sync.canShare;
  }

  async function shareLink(role) {
    const url = sync.link(role);
    try {
      if (navigator.share) await navigator.share({ title: 'Our Benalmádena streets', url });
      else { await navigator.clipboard.writeText(url); toast('Link copied.'); }
    } catch (e) {
      if (e.name !== 'AbortError') toast('Could not share the link.');
    }
  }
  $('shareView').addEventListener('click', () => shareLink('view'));
  $('shareEdit').addEventListener('click', () => shareLink('edit'));

  /* ---------- start ---------- */
  async function start() {
    const [response, stored, pins] = await Promise.all([
      fetch('streets.json'),
      db('kv', 'readonly', (s) => s.get('seen')),
      db('pins', 'readonly', (s) => s.getAll()),
    ]);
    if (!response.ok) throw new Error('streets.json ' + response.status);
    net = Streets.build((await response.json()).streets);
    // Highlights saved before colours existed are plain keys, and older notes have no photo ids.
    seen = new Map(asEntries(stored));
    for (const pin of pins.map(withPhotoIds)) {
      await db('pins', 'readwrite', (s) => s.put(pin));
      showPin(pin);
    }
    for (const button of document.querySelectorAll('nav button')) button.disabled = false;
    redraw();
    if (Sync.share) await connect();
  }

  if (viewer) document.body.classList.add('viewer');
  if (Sync.share) {
    $('shareInfo').textContent = 'This map is shared and saved online. Anyone with the edit link can change it; the view link only lets people look.';
  }
  setMode('move');
  start().catch((error) => {
    console.error(error);
    $('stats').textContent = 'Could not load. Check the connection and reload.';
  });
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
