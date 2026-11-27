'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const W = 1080, H = 1920;
function assTime(t) {
  if (t < 0) t = 0;
  const cs = Math.round(t * 100);
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + String(c).padStart(2, '0');
}
function bgr(hex) { // '#rrggbb' -> '&H00BBGGRR&'
  const h = (hex || '#ffffff').replace('#', '');
  return '&H00' + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2) + '&';
}
function esc(t) { return String(t).replace(/[{}\\]/g, '').replace(/\r?\n/g, ' '); }
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// words: [{s,e,t}] relative to clip start (seconds). style: see index.html defaults.
function buildAss(words, st) {
  const bold = st.bold ? -1 : 0;
  const bordStyle = st.box ? 3 : 1;
  const back = st.box ? '&H88000000' : '&H80000000';
  const outline = st.box ? Math.max(st.outline, 14) : st.outline;
  let a = '[Script Info]\nScriptType: v4.00+\nPlayResX: ' + W + '\nPlayResY: ' + H + '\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n';
  a += '[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\n';
  a += 'Style: Cap,' + st.font + ',' + st.size + ',' + bgr(st.color) + ',' + bgr(st.color) + ',' + (st.box ? '&H66000000' : bgr(st.outlineColor)) + ',' + back + ',' + bold + ',0,0,0,100,100,0,0,' + bordStyle + ',' + outline + ',' + st.shadow + ',5,60,60,0,1\n\n';
  a += '[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n';
  const Y = st.y;
  const ev = (s, e, txt) => { a += 'Dialogue: 0,' + assTime(s) + ',' + assTime(e) + ',Cap,,0,0,0,,' + txt + '\n'; };
  const pop = '{\\fscx70\\fscy70\\t(0,120,\\fscx100\\fscy100)}';
  const ws = words.filter(w => w.t && w.t.trim());
  if (st.mode === 'word') {
    ws.forEach((w, i) => {
      const end = i + 1 < ws.length && ws[i + 1].s - w.e < 0.35 ? ws[i + 1].s : w.e + 0.15;
      ev(w.s, Math.max(end, w.s + 0.12), '{\\pos(' + W / 2 + ',' + Y + ')}' + pop + esc(w.t));
    });
  } else if (st.mode === 'phrase') {
    const groups = group(ws, 4, 0.5);
    groups.forEach(g => {
      g.forEach((w, k) => {
        const s = w.s;
        const e = k + 1 < g.length ? g[k + 1].s : w.e + 0.15;
        const txt = g.map((x, j) => j === k ? '{\\c' + bgr(st.hlColor) + '}' + esc(x.t) + '{\\c' + bgr(st.color) + '}' : esc(x.t)).join(' ');
        ev(s, Math.max(e, s + 0.1), '{\\pos(' + W / 2 + ',' + Y + ')}' + txt);
      });
    });
  } else { // stacked: words pile up under each other at random offsets, then clear
    const groups = group(ws, 3, 0.7);
    const r = rng(7);
    const lh = Math.round(st.size * 1.15);
    groups.forEach(g => {
      const gEnd = g[g.length - 1].e + 0.2;
      const top = Y - ((g.length - 1) * lh) / 2;
      g.forEach((w, k) => {
        const x = Math.round(W / 2 + (r() * 2 - 1) * 150);
        const tilt = k === 1 ? Math.round((r() * 2 - 1) * 6) : 0;
        ev(w.s, gEnd, '{\\an5\\pos(' + x + ',' + Math.round(top + k * lh) + ')\\frz' + tilt + '}' + pop + esc(w.t));
      });
    });
  }
  return a;
}
function group(ws, maxN, maxGap) {
  const out = []; let cur = [];
  ws.forEach((w, i) => {
    if (cur.length && (cur.length >= maxN || w.s - cur[cur.length - 1].e > maxGap || /[.!?؟,،]$/.test(cur[cur.length - 1].t))) { out.push(cur); cur = []; }
    cur.push(w);
  });
  if (cur.length) out.push(cur);
  return out;
}

function vf(st) {
  const fit = st.layout === 'crop'
    ? '[0:v]scale=' + W + ':' + H + ':force_original_aspect_ratio=increase,crop=' + W + ':' + H + ',setsar=1[v0];[v0]'
    : '[0:v]split=2[a][b];[a]scale=' + W + ':' + H + ':force_original_aspect_ratio=increase,crop=' + W + ':' + H + ',boxblur=25:3,eq=brightness=-0.08[bg];[b]scale=' + W + ':' + H + ':force_original_aspect_ratio=decrease,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,';
  return fit + 'ass=c.ass:fontsdir=fonts,format=yuv420p[v]';
}

function runFfmpeg(ffmpeg, args, cwd, durSec, onProgress) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { cwd, windowsHide: true });
    let err = '';
    p.stdout.on('data', d => {
      const m = /out_time_ms=(\d+)/.exec(d.toString().split('\n').filter(l => l.startsWith('out_time_ms')).pop() || '');
      if (m && onProgress && durSec > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / durSec));
    });
    p.stderr.on('data', d => { err = (err + d.toString()).slice(-4000); });
    p.on('error', reject);
    p.on('close', c => c === 0 ? resolve() : reject(new Error('ffmpeg exit ' + c + ': ' + err.slice(-1200))));
  });
}

// clip: {s,e,words:[{s,e,t}] absolute}. Writes outFile.
async function renderClip({ ffmpeg, input, outFile, clip, style, workDir, useNvenc, onProgress }) {
  const rel = clip.words.map(w => ({ s: w.s - clip.s, e: w.e - clip.s, t: w.t }));
  fs.writeFileSync(path.join(workDir, 'c.ass'), '\ufeff' + buildAss(rel, style), 'utf8');
  const dur = clip.e - clip.s;
  const base = ['-y', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', '-ss', clip.s.toFixed(3), '-t', dur.toFixed(3), '-i', input, '-filter_complex', vf(style), '-map', '[v]', '-map', '0:a:0?'];
  const tail = ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile];
  const nv = ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0'];
  const x264 = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
  if (useNvenc) {
    try { await runFfmpeg(ffmpeg, base.concat(nv, tail), workDir, dur, onProgress); return 'nvenc'; } catch (e) { /* fall back to CPU */ }
  }
  await runFfmpeg(ffmpeg, base.concat(x264, tail), workDir, dur, onProgress);
  return 'x264';
}
module.exports = { buildAss, renderClip, assTime };
