/* Shared map: keeps this device and the online copy (Supabase) in step.
   The secret code comes from the link (#edit=... or #view=...) and is remembered on the device.
   Without one, the app stays a private, on-this-device map. */
(function (root) {
  'use strict';

  const URL_BASE = 'https://mpstssioqqhlanuaydff.supabase.co';
  const KEY = 'sb_publishable_P_qUdXAxCIe5QtXx7pkWDw_-cOy0Eu4';   // public by design

  const fromLink = /^#(edit|view)=([0-9a-f]{32})$/.exec(location.hash);
  if (fromLink) localStorage.setItem('share', JSON.stringify({ role: fromLink[1], token: fromLink[2] }));
  let share = null;
  try { share = JSON.parse(localStorage.getItem('share')); } catch (e) { /* no shared map */ }
  addEventListener('hashchange', () => { if (/^#(edit|view)=/.test(location.hash)) location.reload(); });

  async function rpc(name, args) {
    const response = await fetch(`${URL_BASE}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: share.token, ...args }),
    });
    if (!response.ok) throw new Error(`${name} ${response.status} ${await response.text()}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  /* `local` is how the app reads and writes its own data; see app.js. */
  async function start(local, onStatus) {
    const state = (await local.load('sync')) || { rev: 0, pieces: [], pins: [], photos: [], viewToken: '' };
    const pieces = new Set(state.pieces), pins = new Set(state.pins), uploaded = new Set(state.photos);
    const touched = new Map();   // changed while a push was on its way: keep it queued
    let running = false, again = false, timer = null;

    const persist = () => local.store('sync', { ...state, pieces: [...pieces], pins: [...pins], photos: [...uploaded] });
    const soon = () => { clearTimeout(timer); timer = setTimeout(run, 800); };

    function changed(set, keys) {
      if (share.role !== 'edit') return;
      for (const key of keys) { set.add(key); touched.set(key, (touched.get(key) || 0) + 1); }
      persist();
      onStatus('waiting');
      soon();
    }
    const serials = (keys) => keys.map((key) => [key, touched.get(key)]);
    const sent = (set, serial) => { for (const [key, n] of serial) if (touched.get(key) === n) set.delete(key); };

    async function push() {
      while (pieces.size) {
        const batch = serials([...pieces].slice(0, 2000));
        await rpc('sm_push_pieces', { changes: batch.map(([key]) => [key, local.colourOf(key)]) });
        sent(pieces, batch);
        await persist();
      }
      for (const id of [...pins]) {
        const serial = serials([id]);
        const pin = await local.pin(id);
        if (pin) {
          for (let i = 0; i < pin.photos.length; i++) {
            const photo = pin.photoIds[i];
            if (uploaded.has(photo)) continue;
            await rpc('sm_put_photo', { photo, pin: id, data: await local.toDataUrl(pin.photos[i]) });
            uploaded.add(photo);
          }
          const { photos, ...body } = pin;
          await rpc('sm_push_pin', { pin: id, body, gone: false });
        } else {
          await rpc('sm_push_pin', { pin: id, body: {}, gone: true });
        }
        sent(pins, serial);
        await persist();
      }
    }

    async function pull() {
      const news = await rpc('sm_pull', { since: state.rev });
      if (!news) throw new Error('unknown link');
      if (news.role === 'edit') state.viewToken = news.view_token;
      for (const [key, colour] of news.pieces) if (!pieces.has(key)) local.setPiece(key, colour);
      for (const remote of news.pins) {
        if (pins.has(remote.id)) continue;   // our newer version is still waiting to go up
        if (remote.deleted) { await local.removePin(remote.id); continue; }
        const old = await local.pin(remote.id);
        const photos = [];
        for (const photo of remote.photoIds) {
          const at = old ? old.photoIds.indexOf(photo) : -1;
          if (at >= 0) { photos.push(old.photos[at]); continue; }
          const data = await rpc('sm_get_photo', { photo });
          if (!String(data).startsWith('data:image/jpeg;base64,')) throw new Error('photo missing');
          photos.push(await (await fetch(data)).blob());
          uploaded.add(photo);
        }
        const { deleted, ...pin } = remote;
        await local.putPin({ ...pin, photos });
      }
      if (news.pieces.length) await local.savePieces();
      state.rev = news.rev;
      await persist();
    }

    async function run() {
      if (running) { again = true; return; }
      if (local.busy()) { soon(); return; }   // never change the map under a moving finger
      running = true;
      try {
        if (share.role === 'edit') await push();
        await pull();
        onStatus(pieces.size || pins.size ? 'waiting' : 'synced');
      } catch (error) {
        console.warn(error);
        onStatus('offline');
      }
      running = false;
      if (again) { again = false; soon(); }
    }

    addEventListener('online', run);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
    setInterval(() => { if (!document.hidden) run(); }, 15000);

    return {
      run,
      pieces: (keys) => changed(pieces, keys),
      pin: (id) => changed(pins, [id]),
      /* First time on an editing device: send up what was highlighted before sharing. */
      get isNew() { return !state.joined; },
      joined() { state.joined = true; return persist(); },
      link: (role) => `${location.origin}${location.pathname}#${role}=${role === 'edit' ? share.token : state.viewToken}`,
      get canShare() { return share.role === 'edit' && !!state.viewToken; },
    };
  }

  root.Sync = {
    share,
    start,
    /* Separate on-device storage per shared map, so it never mixes with a private one. */
    database: share ? `streets-shared-${share.token.slice(0, 12)}` : 'streets-seen',
  };
})(this);
