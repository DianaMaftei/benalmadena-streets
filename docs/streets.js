/* Street network: snapping a finger trace onto real streets. No map or DOM code here. */
(function (root) {
  'use strict';

  const PIECE = 6;        // metres: the finest amount of street that can be highlighted
  const CELL = 30;        // metres: spatial index cell
  const LAT0 = 36.6;      // local flat projection, accurate enough for one town
  const MY = 111320;
  const MX = MY * Math.cos(LAT0 * Math.PI / 180);

  const toXY = (lat, lon) => [lon * MX, lat * MY];
  const pointKey = (lat, lon) => lat.toFixed(6) + ',' + lon.toFixed(6);

  function build(streets) {
    const nodes = [], segments = [], nodeIds = new Map(), byKey = new Map(), grid = new Map();

    function node(lat, lon) {
      const key = pointKey(lat, lon);
      let id = nodeIds.get(key);
      if (id === undefined) {
        const [x, y] = toXY(lat, lon);
        id = nodes.push({ lat, lon, x, y, key, segs: [] }) - 1;
        nodeIds.set(key, id);
      }
      return id;
    }

    function segment(a, b, name) {
      if (a === b) return;
      const A = nodes[a], B = nodes[b];
      const key = A.key < B.key ? A.key + ';' + B.key : B.key + ';' + A.key;
      if (byKey.has(key)) return;
      const id = segments.push({ a, b, name, key, len: Math.hypot(B.x - A.x, B.y - A.y) }) - 1;
      byKey.set(key, id);
      A.segs.push(id);
      B.segs.push(id);
      for (let cx = Math.floor(Math.min(A.x, B.x) / CELL); cx <= Math.floor(Math.max(A.x, B.x) / CELL); cx++) {
        for (let cy = Math.floor(Math.min(A.y, B.y) / CELL); cy <= Math.floor(Math.max(A.y, B.y) / CELL); cy++) {
          const cell = cx + ':' + cy;
          if (!grid.has(cell)) grid.set(cell, []);
          grid.get(cell).push(id);
        }
      }
    }

    for (const street of streets) {
      for (let i = 1; i < street.c.length; i++) {
        const [lat1, lon1] = street.c[i - 1], [lat2, lon2] = street.c[i];
        const [x1, y1] = toXY(lat1, lon1), [x2, y2] = toXY(lat2, lon2);
        const pieces = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / PIECE));
        let previous = node(lat1, lon1);
        for (let p = 1; p <= pieces; p++) {
          const next = node(lat1 + (lat2 - lat1) * p / pieces, lon1 + (lon2 - lon1) * p / pieces);
          segment(previous, next, street.n);
          previous = next;
        }
      }
    }

    /* All street pieces within `radius` metres of a point, with the closest spot on each. */
    function near(x, y, radius) {
      const seen = new Set(), found = [];
      for (let cx = Math.floor((x - radius) / CELL); cx <= Math.floor((x + radius) / CELL); cx++) {
        for (let cy = Math.floor((y - radius) / CELL); cy <= Math.floor((y + radius) / CELL); cy++) {
          for (const id of grid.get(cx + ':' + cy) || []) {
            if (seen.has(id)) continue;
            seen.add(id);
            const s = segments[id], A = nodes[s.a], B = nodes[s.b];
            const dx = B.x - A.x, dy = B.y - A.y;
            const t = Math.max(0, Math.min(1, ((x - A.x) * dx + (y - A.y) * dy) / (dx * dx + dy * dy || 1)));
            const dist = Math.hypot(x - A.x - t * dx, y - A.y - t * dy);
            if (dist <= radius) found.push({ seg: id, t, dist });
          }
        }
      }
      return found;
    }

    /* Shortest distances along the streets, from a spot on one piece, up to `limit` metres. */
    function explore(from, limit) {
      const s = segments[from.seg];
      const dist = new Map(), via = new Map(), queue = [];
      const offer = (n, d, seg) => {
        if (d <= limit && !(dist.get(n) <= d)) {
          dist.set(n, d);
          via.set(n, seg);
          queue.push([d, n]);
        }
      };
      offer(s.a, from.t * s.len, -1);
      offer(s.b, (1 - from.t) * s.len, -1);
      while (queue.length) {
        let best = 0;
        for (let i = 1; i < queue.length; i++) if (queue[i][0] < queue[best][0]) best = i;
        const [d, n] = queue[best];
        queue[best] = queue[queue.length - 1];
        queue.pop();
        if (d > dist.get(n)) continue;
        for (const id of nodes[n].segs) {
          const next = segments[id];
          offer(next.a === n ? next.b : next.a, d + next.len, id);
        }
      }
      return { dist, via };
    }

    /* One finger stroke. Each new finger position returns the piece keys newly covered. */
    function stroke() {
      let at = null, finger = null;
      const spans = new Map(), done = new Set(), fresh = [];

      function cover(id, t1, t2) {
        const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
        const span = spans.get(id);
        const merged = span ? [Math.min(span[0], lo), Math.max(span[1], hi)] : [lo, hi];
        spans.set(id, merged);
        // Half a piece must be traced, so brushing past a junction marks no side street.
        if (merged[1] - merged[0] >= 0.5 && !done.has(id)) {
          done.add(id);
          fresh.push(segments[id].key);
        }
      }

      function step(x, y, radius) {
        const candidates = near(x, y, radius);
        if (!candidates.length) return;
        const closest = () => candidates.reduce((a, b) => (b.dist < a.dist ? b : a));
        if (!at) {
          at = closest();
          finger = [x, y];
          return;
        }
        const moved = Math.hypot(x - finger[0], y - finger[1]);
        const limit = 2 * moved + 2 * radius + PIECE;
        const reach = explore(at, limit);
        let best = null;
        for (const c of candidates) {
          const s = segments[c.seg];
          let length, end = null;
          if (c.seg === at.seg) {
            length = Math.abs(c.t - at.t) * s.len;
          } else {
            const viaA = (reach.dist.get(s.a) ?? Infinity) + c.t * s.len;
            const viaB = (reach.dist.get(s.b) ?? Infinity) + (1 - c.t) * s.len;
            length = Math.min(viaA, viaB);
            end = viaA <= viaB ? 'a' : 'b';
          }
          if (length > limit) continue;
          // Prefer streets close to the finger that need no detour to get to.
          const cost = c.dist + 0.5 * Math.max(0, length - moved);
          if (!best || cost < best.cost) best = { c, end, cost };
        }
        if (!best) {
          // Jumped to an unconnected street: start afresh there, never draw across the gap.
          at = closest();
          finger = [x, y];
          return;
        }
        const { c, end } = best;
        if (end === null) {
          cover(c.seg, at.t, c.t);
        } else {
          const target = segments[c.seg];
          cover(c.seg, end === 'a' ? 0 : 1, c.t);
          let n = end === 'a' ? target.a : target.b;
          while (reach.via.get(n) !== -1) {
            const id = reach.via.get(n), s = segments[id];
            cover(id, 0, 1);
            n = s.a === n ? s.b : s.a;
          }
          cover(at.seg, at.t, n === segments[at.seg].a ? 0 : 1);
        }
        at = c;
        finger = [x, y];
      }

      let last = null;
      return function add(lat, lon, radius) {
        const [x, y] = toXY(lat, lon);
        const from = last || [x, y];
        const steps = Math.max(1, Math.ceil(Math.hypot(x - from[0], y - from[1]) / Math.max(3, radius / 3)));
        for (let i = 1; i <= steps; i++) {
          step(from[0] + (x - from[0]) * i / steps, from[1] + (y - from[1]) * i / steps, radius);
        }
        last = [x, y];
        return fresh.splice(0);
      };
    }

    return {
      nodes, segments, byKey, near, stroke, toXY,
      totalLength: segments.reduce((sum, s) => sum + s.len, 0),
    };
  }

  const api = { build };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Streets = api;
})(this);
