// Pattern miner tests on synthetic candles: a planted pattern must be found, pure noise must not.
import { Miner, Tokenizer, classify, matchLive, keyText, describeKey, patternVote } from '../shared/www/core/patterns.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };

function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
function make(n, seed, plant) {
  const r = rng(seed), ks = []; let p = 100, t = Date.UTC(2021, 0, 1);
  let force = 0, reds = 0;
  for (let i = 0; i < n; i++) {
    let move = (r() - 0.5) * 0.4;
    if (force > 0) { move = Math.abs(move) + 0.05; force--; }
    else if (plant && ks.length >= 3 && ks.slice(-3).every(k => k.c < k.o && k.o - k.c > 0.25) && r() < 0.8) force = 3;
    if (plant && force === 0 && reds === 0 && r() < 0.01) reds = 3;   // runs of 3 big red candles now and then
    if (reds > 0 && force === 0) { move = -0.35; reds--; }
    const o = p, c = p + move, h = Math.max(o, c) + r() * 0.05, l = Math.min(o, c) - r() * 0.05;
    const v = 100 + r() * 20;
    ks.push({ t, o, h, l, c, v, tb: v / 2 }); p = c; t += 60000;
  }
  return ks;
}
// classify
const k1 = classify({ o: 10, h: 11.2, l: 9.9, c: 11, v: 300, tb: 250 }, 1, 100);
ok(k1.ds === 2 && k1.pr === 1, 'medium green with buyers on high volume: ' + JSON.stringify(k1));
const k2 = classify({ o: 10, h: 10.1, l: 8, c: 9.9, v: 50, tb: 25 }, 1, 100);
ok(k2.ds === 0 && k2.wk === 2, 'doji with long bottom wick: ' + JSON.stringify(k2));
ok(describeKey('R3 R3 G1v+').includes('big red'), 'describe');

// planted pattern is found
const cutoff = Date.UTC(2021, 0, 1) + 300000 * 60000;
const m = new Miner(cutoff);
m.addSeries('TEST', make(400000, 7, true));
const lib = m.library('1m', { minN: 30, minZ: 3 });
const longs = lib.patterns.filter(p => p.side === 'long' && p.tokens.split(' ').slice(-3).every(t => t.startsWith('R')));
ok(longs.length > 0, 'planted red-run-then-up pattern found');
console.log('planted: found', lib.patterns.length, 'patterns; top:', lib.patterns.slice(0, 3).map(p => `${p.tokens} ${p.side} ${p.winRecent}% n=${p.casesRecent}`));

// noise yields (almost) nothing
const m2 = new Miner(cutoff);
m2.addSeries('NOISE', make(400000, 11, false));
const lib2 = m2.library('1m', { minN: 200 });
ok(lib2.patterns.length <= 3, 'noise gives few or no patterns: ' + lib2.patterns.length);

// live match
const ks = make(2000, 7, true);
const tz = new Tokenizer(); ks.forEach(k => tz.push(k));
const fake = { patterns: [] };
const live0 = matchLive(ks, fake); ok(live0.complete.length === 0, 'empty library');
const live = matchLive([...ks.slice(-200)], lib);
ok(Array.isArray(live.complete) && Array.isArray(live.forming), 'live match runs');
// force a match: put the top pattern's tokens at the end by searching the series
let hit = null;
for (let i = 200; i < ks.length && !hit; i++) { const r = matchLive(ks.slice(i - 200, i), lib); if (r.complete.length) hit = r; }
ok(hit && hit.complete[0].state === 'complete', 'a complete match occurs in a planted series');
if (hit) { const v = patternVote(hit, hit.complete[0].side); ok(v.agree && v.agree.side === hit.complete[0].side, 'vote'); }
const formingSeries = ks.slice(500, 800).map(k => ({ ...k })); formingSeries.at(-1).closed = false;
ok(Array.isArray(matchLive(formingSeries, lib).forming), 'forming match runs');
ok(keyText('shape', 0) === 'D D D D D', 'keyText');
console.log(`${pass}/${pass + fail} passed`); process.exit(fail ? 1 : 0);
