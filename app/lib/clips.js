'use strict';
// words: [{s,e,t}] seconds. Returns clips [{s,e,i0,i1}] cut at natural pauses.
function suggestClips(words, opt) {
  opt = Object.assign({ min: 20, target: 45, max: 59 }, opt || {});
  const n = words.length;
  const out = [];
  if (!n) return out;
  let i = 0;
  while (i < n) {
    const start = words[i].s;
    if (words[n - 1].e - start <= opt.max) { out.push(mk(words, i, n - 1)); break; }
    let best = -1, bestScore = -1e9;
    for (let k = i; k < n - 1; k++) {
      const dur = words[k].e - start;
      if (dur > opt.max) break;
      if (dur < opt.min) continue;
      const gap = words[k + 1].s - words[k].e;
      const punct = /[.!?؟…।]$/.test(words[k].t) ? 0.6 : 0;
      const score = gap + punct - 0.02 * Math.abs(dur - opt.target);
      if (score > bestScore) { bestScore = score; best = k; }
    }
    if (best < 0) { // no word fits the min window: cut at max
      best = i;
      for (let k = i; k < n - 1 && words[k].e - start <= opt.max; k++) best = k;
    }
    out.push(mk(words, i, best));
    i = best + 1;
  }
  // merge a tiny tail into the previous clip if it still fits
  if (out.length > 1) {
    const last = out[out.length - 1], prev = out[out.length - 2];
    if (last.e - last.s < 8 && last.e - prev.s <= opt.max + 8) {
      prev.e = last.e; prev.i1 = last.i1; out.pop();
    }
  }
  // padding so word endings are never clipped
  for (let c = 0; c < out.length; c++) {
    const cl = out[c];
    const nextStart = c + 1 < out.length ? words[out[c + 1].i0].s : Infinity;
    const prevEnd = c > 0 ? words[out[c - 1].i1].e : 0;
    cl.s = Math.max(0, Math.max(prevEnd + 0.02, words[cl.i0].s - 0.2));
    cl.e = Math.min(words[cl.i1].e + 0.4, nextStart - 0.02);
    if (cl.e < words[cl.i1].e + 0.1) cl.e = words[cl.i1].e + 0.1;
  }
  return out;
}
function mk(words, i0, i1) { return { s: words[i0].s, e: words[i1].e, i0, i1 }; }
module.exports = { suggestClips };
