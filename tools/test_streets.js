/* Checks the snapping on a tiny made-up junction and on the real street data.
   Usage: node tools/test_streets.js */
const assert = require('assert');
const path = require('path');
const Streets = require(path.join(__dirname, '..', 'docs', 'streets.js'));

const LAT = 36.6, LON = -4.55;
const M_LAT = 1 / 111320, M_LON = M_LAT / Math.cos(LAT * Math.PI / 180);
const at = (east, north) => [LAT + north * M_LAT, LON + east * M_LON];

// Main Street runs east, Side Street leaves it northwards at 100 m, Parallel is 40 m south.
const net = Streets.build([
  { n: 'Main', c: [at(0, 0), at(100, 0), at(200, 0)] },
  { n: 'Side', c: [at(100, 0), at(100, 100)] },
  { n: 'Parallel', c: [at(0, -40), at(200, -40)] },
]);

function trace(points, radius = 12) {
  const add = net.stroke();
  const metres = { Main: 0, Side: 0, Parallel: 0 };
  for (const p of points) {
    for (const key of add(...at(...p), radius)) {
      const s = net.segments[net.byKey.get(key)];
      metres[s.name] += s.len;
    }
  }
  return metres;
}

let m = trace([[0, 5], [50, -6], [150, 7], [200, 3]]);
assert(m.Main > 190 && m.Side === 0 && m.Parallel === 0, 'wobbly trace stays on Main ' + JSON.stringify(m));

m = trace([[0, 0], [50, 0]]);
assert(m.Main > 44 && m.Main < 56, 'only the traced half is marked ' + JSON.stringify(m));

m = trace([[40, 2], [96, 2], [103, 20], [102, 60]]);
assert(m.Main > 50 && m.Side > 50 && m.Side < 66, 'turns the corner ' + JSON.stringify(m));

m = trace([[50, 0], [50, -20], [50, -40], [120, -40]]);
assert(m.Parallel > 60 && m.Main < 7, 'no highlight across the block ' + JSON.stringify(m));

assert.deepStrictEqual(trace([[50, 60], [60, 70]]), { Main: 0, Side: 0, Parallel: 0 }, 'buildings stay clean');

const data = require(path.join(__dirname, '..', 'docs', 'streets.json'));
const started = Date.now();
const town = Streets.build(data.streets);
console.log(`town: ${town.segments.length} pieces, ${(town.totalLength / 1000).toFixed(0)} km, built in ${Date.now() - started} ms`);
console.log('all snapping checks passed');
