'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const { suggestClips } = require('./lib/clips');
const { renderClip } = require('./lib/render');

let win, cancelled = false, curProc = null;
const res = (...p) => app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, ...p);
const ffmpegPath = () => process.env.FFMPEG || res('bin', 'ffmpeg.exe');
const dataDir = () => app.getPath('userData');
const toolsDir = () => { const d = path.join(dataDir(), 'tools'); fs.mkdirSync(d, { recursive: true }); return d; };
const workDir = () => {
  const d = path.join(dataDir(), 'work'); fs.mkdirSync(path.join(d, 'fonts'), { recursive: true });
  const src = res('fonts');
  if (fs.existsSync(src)) for (const f of fs.readdirSync(src)) { const t = path.join(d, 'fonts', f); if (!fs.existsSync(t)) fs.copyFileSync(path.join(src, f), t); }
  return d;
};
const send = (ch, d) => { if (win && !win.isDestroyed()) win.webContents.send(ch, d); };

const WHISPER_GPU = 'https://github.com/ggml-org/whisper.cpp/releases/download/b4938/whisper-cublas-12.4.0-bin-x64.zip';
const WHISPER_CPU = 'https://github.com/ggml-org/whisper.cpp/releases/download/b4938/whisper-bin-x64.zip';
const MODELS = {
  medium: { file: 'ggml-medium.bin', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin', size: 1533763059 },
  'large-v3': { file: 'ggml-large-v3.bin', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin', size: 3095033483 },
};

function download(url, dest, label, minSize) {
  return new Promise((resolve, reject) => {
    const part = dest + '.part';
    const go = (u, redirects) => {
      if (redirects > 8) return reject(new Error('too many redirects'));
      const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      const req = https.get(u, { headers: have ? { Range: 'bytes=' + have + '-' } : {} }, r => {
        if ([301, 302, 303, 307, 308].includes(r.statusCode)) { r.resume(); return go(new URL(r.headers.location, u).toString(), redirects + 1); }
        if (r.statusCode === 416) { r.resume(); fs.renameSync(part, dest); return resolve(); }
        if (r.statusCode !== 200 && r.statusCode !== 206) { r.resume(); return reject(new Error('HTTP ' + r.statusCode + ' for ' + label)); }
        let start = 0;
        if (r.statusCode === 206) start = have; else if (have) fs.writeFileSync(part, '');
        const total = start + Number(r.headers['content-length'] || 0);
        const out = fs.createWriteStream(part, { flags: 'a' });
        let got = start, last = 0;
        r.on('data', c => {
          got += c.length;
          if (cancelled) { req.destroy(); out.end(); return; }
          const now = Date.now();
          if (now - last > 400) { last = now; send('progress', { stage: 'download', label, pct: total ? got / total : 0, got, total }); }
        });
        r.pipe(out);
        out.on('finish', () => {
          if (cancelled) return reject(new Error('cancelled'));
          const sz = fs.statSync(part).size;
          if (total && sz < total) return reject(new Error('download incomplete, run setup again to resume'));
          if (minSize && sz < minSize * 0.98) return reject(new Error('file too small, run setup again'));
          fs.renameSync(part, dest); resolve();
        });
        r.on('error', reject); out.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(60000, () => req.destroy(new Error('network timeout, run setup again to resume')));
    };
    go(url, 0);
  });
}
function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findFile(p, name); if (r) return r; } else if (e.name.toLowerCase() === name) return p;
  }
  return null;
}
async function ensureWhisper(kind) { // kind: 'gpu' | 'cpu'
  const dir = path.join(toolsDir(), 'whisper-' + kind);
  let exe = fs.existsSync(dir) && findFile(dir, 'whisper-cli.exe');
  if (exe) return exe;
  const zip = path.join(toolsDir(), 'whisper-' + kind + '.zip');
  if (!fs.existsSync(zip)) await download(kind === 'gpu' ? WHISPER_GPU : WHISPER_CPU, zip, 'whisper.cpp ' + kind.toUpperCase(), 5e6);
  send('progress', { stage: 'extract', label: 'فك الضغط' });
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync('tar', ['-xf', zip, '-C', dir], { windowsHide: true });
  if (r.status !== 0) spawnSync('powershell', ['-NoProfile', '-Command', 'Expand-Archive -Force -LiteralPath "' + zip + '" -DestinationPath "' + dir + '"'], { windowsHide: true });
  exe = findFile(dir, 'whisper-cli.exe');
  if (!exe) { fs.rmSync(zip, { force: true }); throw new Error('whisper-cli.exe not found after extract'); }
  return exe;
}
async function ensureModel(name) {
  const m = MODELS[name] || MODELS.medium;
  const dest = path.join(toolsDir(), m.file);
  if (fs.existsSync(dest) && fs.statSync(dest).size > m.size * 0.98) return dest;
  await download(m.url, dest, 'Whisper ' + name, m.size);
  return dest;
}

function run(cmd, args, onOut, onErr) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, cwd: path.dirname(cmd) });
    curProc = p; let err = '';
    p.stdout.on('data', d => onOut && onOut(d.toString()));
    p.stderr.on('data', d => { const s = d.toString(); err = (err + s).slice(-3000); onErr && onErr(s); });
    p.on('error', reject);
    p.on('close', c => { curProc = null; c === 0 ? resolve() : reject(new Error('exit ' + c + ': ' + err.slice(-800))); });
  });
}

function parseWhisperJson(file) {
  const raw = fs.readFileSync(file);
  const txt = raw.toString('utf8').replace(/\uFFFD/g, '');
  const j = JSON.parse(txt);
  const words = [];
  for (const seg of j.transcription || []) {
    const t = (seg.text || '').trim();
    if (!t || /^[\[(].*[\])]$/.test(t) || /^[♪\s]+$/.test(t)) continue;
    words.push({ s: seg.offsets.from / 1000, e: Math.max(seg.offsets.to, seg.offsets.from + 80) / 1000, t });
  }
  // make sure timing is monotonic
  for (let i = 1; i < words.length; i++) if (words[i].s < words[i - 1].e - 0.01) { words[i - 1].e = Math.max(words[i - 1].s + 0.05, words[i].s); }
  return words;
}

ipcMain.handle('pickVideo', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mp3', 'wav'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('pickDir', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('openPath', (_e, p) => shell.openPath(p));
ipcMain.handle('cancel', () => { cancelled = true; if (curProc) try { curProc.kill(); } catch (e) {} return true; });
ipcMain.handle('suggest', (_e, words, opt) => suggestClips(words, opt));
const stateFile = () => path.join(dataDir(), 'state.json');
ipcMain.handle('loadState', () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (e) { return {}; } });
ipcMain.handle('saveState', (_e, s) => { fs.writeFileSync(stateFile(), JSON.stringify(s)); return true; });

ipcMain.handle('setup', async (_e, model) => {
  cancelled = false;
  try { await ensureWhisper('gpu'); await ensureModel(model); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('transcribe', async (_e, { input, model, lang, key }) => {
  cancelled = false;
  try {
    const wd = workDir();
    const wav = path.join(wd, 'audio.wav');
    send('progress', { stage: 'audio', label: 'استخراج الصوت' });
    await run(ffmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    const modelPath = await ensureModel(model);
    const outBase = path.join(wd, 'whisper_out');
    try { fs.rmSync(outBase + '.json', { force: true }); } catch (e) {}
    const args = ['-m', modelPath, '-f', wav, '-l', lang || 'ar', '-oj', '-ml', '1', '-sow', '-pp', '-of', outBase];
    const onP = s => { const m = /progress\s*=\s*(\d+)%/.exec(s); if (m) send('progress', { stage: 'transcribe', label: 'تفريغ الكلام', pct: Number(m[1]) / 100 }); };
    let used = 'gpu';
    try {
      const exe = await ensureWhisper('gpu');
      await run(exe, args, onP, onP);
      if (!fs.existsSync(outBase + '.json')) throw new Error('no output');
    } catch (e) {
      if (cancelled) throw e;
      used = 'cpu';
      send('progress', { stage: 'transcribe', label: 'الكارت مش شغال، بحاول بالمعالج (أبطأ)', pct: 0 });
      const exe = await ensureWhisper('cpu');
      await run(exe, args, onP, onP);
    }
    const words = parseWhisperJson(outBase + '.json');
    if (!words.length) throw new Error('لم يتم العثور على كلام في الملف');
    return { ok: true, words, used };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('exportClips', async (_e, { input, outDir, clips, style, preview }) => {
  cancelled = false;
  const wd = workDir();
  const base = path.basename(input, path.extname(input));
  const files = []; let useNvenc = true;
  try {
    for (let i = 0; i < clips.length; i++) {
      if (cancelled) throw new Error('cancelled');
      const c = clips[i];
      const outFile = preview ? path.join(wd, 'preview.mp4') : path.join(outDir, base + '_short_' + String(i + 1).padStart(2, '0') + '.mp4');
      send('progress', { stage: 'export', label: 'تصدير ' + (i + 1) + ' من ' + clips.length, idx: i, total: clips.length, pct: 0 });
      const enc = await renderClip({ ffmpeg: ffmpegPath(), input, outFile, clip: c, style, workDir: wd, useNvenc, onProgress: p => send('progress', { stage: 'export', label: 'تصدير ' + (i + 1) + ' من ' + clips.length, idx: i, total: clips.length, pct: p }) });
      if (enc === 'x264') useNvenc = false;
      files.push(outFile);
    }
    if (preview) shell.openPath(files[0]);
    return { ok: true, files };
  } catch (e) { return { ok: false, error: String(e.message || e), files }; }
});

app.whenReady().then(() => {
  win = new BrowserWindow({ width: 1200, height: 820, backgroundColor: '#14161a', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, webSecurity: false } });
  win.setMenuBarVisibility(false);
  win.loadFile('index.html');
});
app.on('window-all-closed', () => app.quit());
