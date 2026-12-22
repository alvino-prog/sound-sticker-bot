/**
 * C.C Bot — Zaileys (WhatsApp Web, klien tidak resmi)
 *
 * Model perintah (prefix boleh . ! atau #):
 *  - stc   : stiker biasa (video -> animasi tanpa suara, foto -> stiker statis)
 *  - sstc  : stiker bersuara (video + audio aslinya, maks ~6 detik)
 *  - stc1  : stiker biasa 1:1 (center-crop kotak dulu)
 *  - sstc1 : stiker bersuara 1:1
 *  - dl    : unduh video HD (maks 1080p) / foto Instagram dari link TikTok/X/Facebook/Instagram
 *            via yt-dlp, mis. ".dl https://vt.tiktok.com/..." (atau balas
 *            pesan berisi link dengan ".dl"). Batas: durasi maks 10 menit,
 *            ukuran maks 64 MB, 1 unduhan jalan bersamaan, cooldown 30 detik
 *            per pengirim. Hanya host di allowlist; link lain ditolak.
 *  - help  : kirim daftar perintah ini (pesan teks, tanpa media)
 *
 * Cara pakai:
 *  - Kirim foto/video dengan perintah sebagai caption,
 *    mis. kirim video dengan caption ".sstc1".
 *  - Atau balas foto/video dengan perintah, mis. balas video dengan ".stc".
 *  - Balas video dengan voice note / file audio -> stiker bersuara dari
 *    video itu dengan suara kirimanmu (1:1).
 *  - Video/foto tanpa perintah diabaikan (tidak ada auto-reply lagi).
 *
 * Login pertama kali (pilih salah satu):
 *  A) Pairing code (bawaan — nomor bot sudah diisi di bawah, jadi tinggal
 *     jalankan `node bot.mjs`). Kode 8 karakter muncul di terminal —
 *     masukkan di WhatsApp nomor bot: Perangkat Tertaut > Tautkan dengan
 *     nomor telepon. Kode berlaku 60 detik. Cocok kalau HP dan terminal
 *     ada di perangkat yang sama, jadi tidak bisa scan QR.
 *     Nomor lain: PHONE_NUMBER=6281234567890 node bot.mjs
 *     atau: node bot.mjs --pair 6281234567890
 *  B) QR: jalankan `node bot.mjs --qr`, lalu scan QR yang muncul
 *     di terminal dengan WhatsApp nomor kedua (Perangkat Tertaut).
 * Sesi login tersimpan di folder ./auth/ — JANGAN dibagikan ke siapa pun,
 * isinya kredensial penuh akun WhatsApp itu.
 */

import { Client, FileAuthStore } from 'zaileys'
import { spawn } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PACK = 'C.C Bot'
const AUTHOR = 'Rizky'

const stamp = () => new Date().toISOString()
const log = (...args) => console.log(`[${stamp()}]`, ...args)

// ffmpeg untuk crop 1:1 — urutan: env FFMPEG_PATH, binary bawaan
// @ffmpeg-installer/ffmpeg (hanya kalau filenya benar-benar ada),
// lalu `ffmpeg` di PATH. Binary yang dipakai dicatat di log saat start.
let ffmpegPath = process.env.FFMPEG_PATH || null
if (!ffmpegPath) {
  try {
    const bundled = await import('@ffmpeg-installer/ffmpeg')
    const p = bundled?.default?.path
    if (p) {
      await access(p)
      ffmpegPath = p
    }
  } catch {
    // binary bawaan tidak ada — pakai ffmpeg sistem di bawah
  }
}
if (!ffmpegPath) ffmpegPath = 'ffmpeg'
log('ffmpeg:', ffmpegPath)

const runFfmpeg = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', (d) => {
      stderr += d.toString()
    })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`ffmpeg exit ${code}: ${stderr.trim().slice(-600)}`)),
    )
  })

/**
 * Potong media ke 1:1 (center-crop).
 *
 * Kenapa crop lama "tidak jadi" padahal balasan bilang 1:1 — penyebab
 * utamanya: `crop=min(iw,ih):min(iw,ih)` tidak pernah bisa diparse ffmpeg.
 * Koma di dalam `min(iw,ih)` dibaca sebagai pemisah filter oleh parser
 * filtergraph ffmpeg ("No such filter: 'ih):min(iw'"), jadi crop selalu
 * gagal dan kode diam-diam memakai video asli. Terbukti 2026-12-01 dengan
 * tes langsung (video 1280x720 normal juga gagal).
 * Perbaikannya: nilai w dan h dikutip dengan '...' supaya koma di dalam
 * ekspresi dibaca harfiah, dan ukuran dipaksa genap (libx264 + yuv420p
 * menolak ukuran ganjil). stderr ffmpeg juga dicatat di log, dan hasilnya
 * dilaporkan jujur (cropped: true/false) supaya balasan tidak bohong.
 */
const cropToSquare = async (media, kind) => {
  const dir = await mkdtemp(join(tmpdir(), 'sticker-crop-'))
  const isVideo = kind === 'video'
  const input = join(dir, isVideo ? 'in.mp4' : 'in')
  const output = join(dir, isVideo ? 'out.mp4' : 'out.png')
  try {
    await writeFile(input, media)
    const args = [
      '-y',
      '-i',
      input,
      '-vf',
      "crop='floor(min(iw,ih)/2)*2':'floor(min(iw,ih)/2)*2'",
    ]
    if (isVideo) {
      args.push(
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '18',
        '-preset',
        'veryfast',
        '-c:a',
        'copy',
      )
    }
    args.push(output)
    await runFfmpeg(args)
    const out = await readFile(output)
    if (out.length === 0) throw new Error('ffmpeg menghasilkan file kosong')
    return { buffer: out, cropped: true }
  } catch (err) {
    log('Crop 1:1 gagal, pakai media asli:', err?.message ?? err)
    return { buffer: media, cropped: false }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// ---- Unduh video (.dl) via yt-dlp ----
// Bot ini publik (tanpa allowlist pengirim), jadi .dl dibatasi ketat:
// hanya host TikTok/X/Facebook/Instagram, durasi <= 10 menit, ukuran
// <= 64 MB, satu unduhan jalan bersamaan (antrean maks 3), cooldown
// 30 detik per pengirim, timeout keras, argumen spawn tanpa shell.
const YTDLP_PATH = process.env.YTDLP_PATH || 'yt-dlp'
const DL_MAX_DURATION_S = 600
const DL_MAX_BYTES = 64 * 1024 * 1024
const DL_COOLDOWN_MS = 30_000
const DL_QUEUE_MAX = 3
const DL_HOSTS = new Set([
  'tiktok.com', 'www.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'm.tiktok.com',
  'x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com',
  'facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch', 'fb.com', 'www.fb.com',
  'instagram.com', 'www.instagram.com',
])

/** Ambil URL pertama yang host-nya di allowlist; null kalau tidak ada. */
const extractDlUrl = (text) => {
  for (const raw of (text ?? '').match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
    try {
      const u = new URL(raw.replace(/[),.;]+$/, ''))
      if (u.username || u.password) continue
      if (DL_HOSTS.has(u.hostname.toLowerCase())) return u.toString()
    } catch {
      // bukan URL valid — lanjut
    }
  }
  return null
}

const runYtdlp = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn(YTDLP_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('yt-dlp timeout'))
    }, timeoutMs)
    child.stdout?.on('data', (d) => {
      if (stdout.length < 2_000_000) stdout += d.toString()
    })
    child.stderr?.on('data', (d) => {
      if (stderr.length < 20_000) stderr += d.toString()
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      code === 0
        ? resolve(stdout)
        : reject(new Error(`yt-dlp exit ${code}: ${stderr.trim().slice(-500)}`))
    })
  })

const ytdlpBaseArgs = () => [
  '--no-playlist',
  '--no-warnings',
  '--socket-timeout',
  '15',
  '--retries',
  '5',
  '--fragment-retries',
  '5',
  '--extractor-retries',
  '5',
  ...(ffmpegPath.startsWith('/') ? ['--ffmpeg-location', ffmpegPath] : []),
]

/**
 * Instagram: yt-dlp dari IP server sering 429, embed sering 302 login,
 * cobalt kadang mengembalikan thumbnail jpg untuk reel. Urutan hemat:
 * cobalt dulu (tanpa hit IP bot ke IG), lalu embed jalur yang benar,
 * lalu oEmbed (foto saja). ATURAN KERAS: link reel/tv tidak pernah
 * dikirim sebagai foto/thumbnail — kalau video tidak ketemu, error
 * jujur. Jenis post diambil dari redirect /share/ (/reel/ vs /p/).
 */
const downloadInstagramEmbed = async (url) => {
  const ua = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' }
  const fetchRetry = async (target, opts) => {
    let lastErr
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await fetch(target, opts)
      } catch (err) {
        lastErr = err
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
      }
    }
    throw lastErr
  }
  let m = url.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/)
  let kind = m ? (m[1] === 'p' ? 'p' : 'reel') : null
  let code = m?.[2]
  if (!code) {
    const res = await fetchRetry(url, { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'manual', signal: AbortSignal.timeout(20_000) })
    let loc = res.headers.get('location') ?? ''
    if (!loc && res.ok) loc = (await res.text()).match(/instagram\.com\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+/)?.[0] ?? ''
    m = loc.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/)
    kind = m ? (m[1] === 'p' ? 'p' : 'reel') : null
    code = m?.[2]
  }
  if (!code) throw new Error('Link Instagram tidak bisa dibaca. Pastikan linknya benar.')
  const isReel = kind === 'reel'
  const postUrl = `https://www.instagram.com/${kind}/${code}/`
  log(`dl IG ${kind}/${code}`)
  const unescapeUrl = (raw) =>
    raw.replace(/&amp;/g, '&').replace(/\\\\\//g, '/').replace(/\\\//g, '/')
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\+$/, '')
  const fetchCapped = async (mediaUrl, label) => {
    const res = await fetchRetry(mediaUrl, { headers: ua, signal: AbortSignal.timeout(120_000) })
    if (!res.ok) throw new Error(`CDN Instagram HTTP ${res.status}`)
    const declared = Number(res.headers.get('content-length') ?? 0)
    if (declared > DL_MAX_BYTES) throw new Error(`${label} lebih dari 64 MB, terlalu besar untuk dikirim.`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length === 0 || buffer.length > DL_MAX_BYTES) {
      throw new Error(`${label} lebih dari 64 MB, terlalu besar untuk dikirim.`)
    }
    return buffer
  }
  const isMp4 = (buf) => buf.length > 12 && buf.toString('ascii', 4, 8) === 'ftyp'
  const padPhoto = async (buf) => {
    const dir = await mkdtemp(join(tmpdir(), 'dl-img-'))
    try {
      await writeFile(join(dir, 'in'), buf)
      await runFfmpeg(['-y', '-i', join(dir, 'in'),
        '-vf', "pad='max(iw,ih)':'max(iw,ih)':'(ow-iw)/2':'(oh-ih)/2':color=black",
        '-q:v', '2', join(dir, 'out.jpg')])
      const out = await readFile(join(dir, 'out.jpg'))
      log(`dl foto IG pad OK (${out.length} byte)`)
      return out
    } catch (err) {
      log('dl pad foto gagal, kirim apa adanya:', err?.message ?? err)
      return buf
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  // 0) indown.io (downloader publik, tanpa login): IP bot kena 429 IG dan
  // cobalt cuma kasih thumbnail reel, indown mengembalikan URL CDN asli
  // (mp4 untuk reel, webp untuk foto). Form butuh _token + cookie sesi.
  // Cloudflare indown menolak TLS node/curl (403) tapi meloloskan python3,
  // jadi pengambilan URL-nya lewat helper python3 (spawn tanpa shell).
  try {
    const mediaUrls = await new Promise((resolve, reject) => {
      const py = [
        'import urllib.request,urllib.parse,re,http.cookiejar,html,json,sys',
        'post=sys.argv[1]',
        'cj=http.cookiejar.CookieJar();op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))',
        'hd={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"}',
        'r=op.open(urllib.request.Request("https://indown.io/en",headers=hd),timeout=30)',
        'page=r.read().decode("utf8","ignore");final=r.geturl()',
        'tok=re.search(r\'name="_token" value="([^"]+)"\',page).group(1)',
        'data=urllib.parse.urlencode({"_token":tok,"link":post,"referer":final,"locale":"en"}).encode()',
        'r=op.open(urllib.request.Request("https://indown.io/download",data=data,headers={**hd,"Referer":final,"Content-Type":"application/x-www-form-urlencoded"}),timeout=60)',
        't=r.read().decode("utf8","ignore")',
        'urls=[];seen=set()',
        'for x in re.findall(r\'href="([^"]+)"\',t):',
        ' u=html.unescape(x)',
        ' k=u.split("?")[0].rsplit("/",1)[-1]',
        ' if re.match(r"https://[^/]*cdninstagram\\.com/",u) and k not in seen:',
        '  seen.add(k);urls.append(u)',
        'print(json.dumps(urls))',
      ].join('\n')
      const child = spawn('python3', ['-c', py, postUrl], { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let errOut = ''
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('indown timeout')) }, 90_000)
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { errOut += d })
      child.on('error', (e) => { clearTimeout(timer); reject(e) })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) return reject(new Error(`indown python exit ${code}: ${errOut.trim().slice(-300)}`))
        try { resolve(JSON.parse(out.trim().split('\n').pop())) } catch { reject(new Error('indown output tidak valid')) }
      })
    })
    log(`dl indown IG -> ${mediaUrls.length} media`)
    if (mediaUrls.length) {
      const buffers = []
      let videoBuf = null
      for (const u of mediaUrls.slice(0, 10)) {
        const buf = await fetchCapped(u, 'Medianya')
        if (isMp4(buf)) { videoBuf = buf; buffers.push(buf) } else buffers.push(await padPhoto(buf))
      }
      if (isReel && videoBuf) return { kind: 'video', buffer: videoBuf, title: 'Instagram video' }
      if (!isReel && buffers.length && !videoBuf) {
        return { kind: 'image', buffers, buffer: buffers[0], title: 'Instagram' }
      }
      if (!isReel && videoBuf) return { kind: 'video', buffer: videoBuf, title: 'Instagram video' }
    }
  } catch (err) {
    log('dl indown IG gagal:', err?.message ?? err)
    if (/64 MB/.test(err?.message ?? '')) throw err
  }
  // 1) Cobalt (instance komunitas): reel hanya diterima kalau mp4 asli.
  for (const inst of ['https://rue-cobalt.xenon.zone', 'https://api.cobalt.liubquanti.click', 'https://cobaltapi.cjs.nz']) {
    try {
      const res = await fetchRetry(`${inst}/`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', ...ua },
        body: JSON.stringify({ url: postUrl }),
        signal: AbortSignal.timeout(45_000),
      })
      const json = await res.json().catch(() => null)
      log(`dl cobalt IG ${inst} -> ${json?.status ?? res.status} ${json?.filename ?? ''}`)
      if ((json?.status === 'redirect' || json?.status === 'tunnel') && json.url) {
        const buf = await fetchCapped(json.url, 'Medianya')
        if (isMp4(buf)) return { kind: 'video', buffer: buf, title: 'Instagram video' }
        if (!isReel) return { kind: 'image', buffers: [await padPhoto(buf)], buffer: buf, title: 'Instagram' }
        log('dl cobalt IG reel tapi bukan mp4 (thumbnail) — ditolak')
      }
      if (json?.status === 'picker' && Array.isArray(json.picker) && json.picker.length) {
        const buffers = []
        let videoBuf = null
        for (const item of json.picker.slice(0, 10)) {
          if (!item?.url) continue
          const buf = await fetchCapped(item.url, 'Medianya')
          if (isMp4(buf)) { videoBuf = buf; buffers.push(buf) } else buffers.push(await padPhoto(buf))
        }
        if (isReel && videoBuf) return { kind: 'video', buffer: videoBuf, title: 'Instagram video' }
        if (!isReel && buffers.length) return { kind: 'image', buffers, buffer: buffers[0], title: 'Instagram' }
      }
    } catch (err) {
      log(`dl cobalt IG ${inst} gagal:`, err?.message ?? err)
    }
  }
  // 2) Embed jalur benar saja, maks 6x. Reel: wajib ada video_url.
  const embedUas = ['Twitterbot/1.0', ua['user-agent'], 'facebookexternalhit/1.1']
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const page = await fetchRetry(`https://www.instagram.com/${kind}/${code}/embed/captioned/`, {
        headers: { 'user-agent': embedUas[attempt % embedUas.length] },
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      })
      const text = page.status === 200 ? await page.text() : ''
      const rawVideo = text.match(/video_url\\":\\"([^"]+)"/)?.[1]
      log(`dl embed IG ${attempt + 1}/6 (${kind}) -> HTTP ${page.status}${rawVideo ? ' video_url' : ''}`)
      if (rawVideo) {
        const buf = await fetchCapped(unescapeUrl(rawVideo), 'Video HD-nya')
        if (isMp4(buf)) return { kind: 'video', buffer: buf, title: 'Instagram video' }
      }
      if (isReel && text && /is_video\\":true/.test(text)) break // embed reel ini memang tanpa video_url
      if (!isReel && text) {
        const imageUrls = []
        const seen = new Set()
        for (const mm of text.matchAll(/class="EmbeddedMediaImage"[^>]*\bsrc="([^"]+)"/g)) {
          const u = unescapeUrl(mm[1])
          if (!seen.has(u.split('?')[0])) { seen.add(u.split('?')[0]); imageUrls.push(u) }
        }
        if (imageUrls.length) {
          const buffers = []
          for (const u of imageUrls.slice(0, 10)) buffers.push(await padPhoto(await fetchCapped(u, 'Fotonya')))
          return { kind: 'image', buffers, buffer: buffers[0], title: 'Instagram' }
        }
      }
    } catch (err) {
      log(`dl embed IG ${attempt + 1}/6 gagal:`, err?.message ?? err)
    }
    if (attempt < 5) await new Promise((r) => setTimeout(r, 5000))
  }
  // 3) oEmbed: foto utuh (rasio asli) — hanya untuk post /p/, bukan reel.
  if (!isReel) {
    try {
      const res = await fetchRetry(
        `https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(postUrl)}`,
        { headers: ua, signal: AbortSignal.timeout(30_000) },
      )
      const json = res.ok ? await res.json().catch(() => null) : null
      log(`dl oembed IG -> HTTP ${res.status}${json?.thumbnail_url ? ' thumbnail' : ''}`)
      if (json?.thumbnail_url) {
        const buf = await fetchCapped(json.thumbnail_url, 'Fotonya')
        return { kind: 'image', buffers: [await padPhoto(buf)], buffer: buf, title: String(json.title ?? 'Instagram').slice(0, 120) }
      }
    } catch (err) {
      log('dl oembed IG gagal:', err?.message ?? err)
    }
  }
  throw new Error(
    isReel
      ? 'Video Instagram lagi dibatasi server bot, belum bisa diunduh. Coba lagi beberapa menit lagi ya.'
      : 'Instagram lagi membatasi server bot, belum bisa diunduh. Coba lagi beberapa menit lagi ya.',
  )
}

/**
 * Fallback TikTok: video region-locked (status 10231, mis. video ID
 * dari IP server US) ditolak yt-dlp. API publik tikwm mengambil dari
 * region lain dan mengembalikan URL mp4 HD langsung. Tetap cap 64 MB.
 */
const downloadTiktokFallback = async (url) => {
  const ua = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  const api = `https://www.tikwm.com/api/?hd=1&url=${encodeURIComponent(url)}`
  const res = await fetch(api, { headers: ua, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`tikwm HTTP ${res.status}`)
  const json = await res.json().catch(() => null)
  const data = json?.data
  const play = data?.hdplay || data?.play
  if (!play) throw new Error(`tikwm: ${json?.msg ?? 'tidak ada video'}`)
  const duration = Number(data?.duration ?? 0)
  if (duration > DL_MAX_DURATION_S) {
    throw new Error(`Video kepanjangan (${Math.ceil(duration / 60)} menit). Maks 10 menit.`)
  }
  const vidUrl = play.startsWith('http') ? play : `https://www.tikwm.com${play}`
  const vid = await fetch(vidUrl, { headers: ua, signal: AbortSignal.timeout(120_000) })
  if (!vid.ok) throw new Error(`CDN TikTok HTTP ${vid.status}`)
  const declared = Number(vid.headers.get('content-length') ?? 0)
  if (declared > DL_MAX_BYTES) {
    throw new Error('Video HD-nya lebih dari 64 MB, terlalu besar untuk dikirim.')
  }
  const buffer = Buffer.from(await vid.arrayBuffer())
  if (buffer.length === 0 || buffer.length > DL_MAX_BYTES) {
    throw new Error('Video HD-nya lebih dari 64 MB, terlalu besar untuk dikirim.')
  }
  return { kind: 'video', buffer, title: String(data?.title ?? 'TikTok video').slice(0, 120) }
}

/**
 * Unduh satu video HD (maks 1080p, mp4) ke folder sementara.
 * Mengembalikan { buffer, title } atau melempar Error dengan pesan
 * yang aman ditampilkan ke pengguna (detail teknis hanya ke log).
 */
const downloadVideo = async (url) => {
  // Probe dulu: tolak live / durasi kepanjangan sebelum unduh apa pun.
  let info
  try {
    const out = await runYtdlp(
      [...ytdlpBaseArgs(), '-J', '--skip-download', '--', url],
      45_000,
    )
    info = JSON.parse(out)
  } catch (err) {
    log('dl probe gagal:', err?.message ?? err)
    if (/(^|\.)instagram\.com$/i.test(new URL(url).hostname)) {
      try {
        return await downloadInstagramEmbed(url)
      } catch (igErr) {
        log('dl fallback Instagram gagal:', igErr?.message ?? igErr)
        throw igErr
      }
    }
    if (/(^|\.)tiktok\.com$/i.test(new URL(url).hostname)) {
      try {
        return await downloadTiktokFallback(url)
      } catch (ttErr) {
        log('dl fallback TikTok gagal:', ttErr?.message ?? ttErr)
        if (/64 MB|kepanjangan/.test(ttErr?.message ?? '')) throw ttErr
      }
      if (/10231/.test(err?.message ?? '')) {
        throw new Error('Video TikTok ini terkunci region server bot, belum bisa diunduh. Coba video lain ya.')
      }
    }
    throw new Error('Link tidak bisa dibaca. Pastikan videonya publik dan linknya benar.')
  }
  if (info?.is_live) throw new Error('Video live tidak bisa diunduh.')
  // Post foto Instagram: yt-dlp kadang probe sukses tapi isinya gambar,
  // bukan video — ambil lewat embed supaya terkirim sebagai foto.
  if (
    /(^|\.)instagram\.com$/i.test(new URL(url).hostname) &&
    (/^(jpe?g|png|webp)$/i.test(info?.ext ?? '') || info?.vcodec === 'none')
  ) {
    return downloadInstagramEmbed(url)
  }
  const duration = Number(info?.duration ?? 0)
  if (duration > DL_MAX_DURATION_S) {
    throw new Error(`Video kepanjangan (${Math.ceil(duration / 60)} menit). Maks 10 menit.`)
  }
  const title = String(info?.title ?? 'Video').slice(0, 120)

  const dir = await mkdtemp(join(tmpdir(), 'dl-'))
  try {
    await runYtdlp(
      [
        ...ytdlpBaseArgs(),
        '-f',
        'bv*[height<=1080]+ba/b[height<=1080]/b',
        '--merge-output-format',
        'mp4',
        '--max-filesize',
        '64M',
        '--concurrent-fragments',
        '4',
        '-o',
        join(dir, 'video.%(ext)s'),
        '--',
        url,
      ],
      180_000,
    ).catch((err) => {
      log('dl unduh gagal:', err?.message ?? err)
      throw new Error(
        /max-filesize|larger than/i.test(err?.message ?? '')
          ? 'Video HD-nya lebih dari 64 MB, terlalu besar untuk dikirim.'
          : 'Gagal mengunduh video. Coba lagi nanti.',
      )
    })
    const files = (await readdir(dir)).filter((f) => f.startsWith('video.'))
    if (files.length === 0) throw new Error('Gagal mengunduh video. Coba lagi nanti.')
    const filePath = join(dir, files[0])
    const { size } = await stat(filePath)
    if (size === 0 || size > DL_MAX_BYTES) {
      throw new Error('Video HD-nya lebih dari 64 MB, terlalu besar untuk dikirim.')
    }
    return { kind: 'video', buffer: await readFile(filePath), title }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// Antrean .dl: satu jalan, maks DL_QUEUE_MAX menunggu/jalan.
let dlQueued = 0
let dlChain = Promise.resolve()
const dlCooldownUntil = new Map()
const runDlQueued = (fn) => {
  if (dlQueued >= DL_QUEUE_MAX) {
    return Promise.reject(new Error('Bot lagi sibuk mengunduh. Coba lagi sebentar.'))
  }
  dlQueued += 1
  const run = dlChain.then(fn, fn)
  dlChain = run.catch(() => undefined)
  return run.finally(() => {
    dlQueued -= 1
  })
}

// Nomor bot untuk login pairing-code: dari argumen --pair atau env PHONE_NUMBER,
// kalau tidak diisi, pakai nomor bawaan di bawah ini.
// Format: kode negara + nomor, angka saja, tanpa '+' (mis. 6281234567890).
const DEFAULT_PHONE_NUMBER = '6281944216166' // nomor kedua Rizky (nomor bot)
const pairArg = process.argv.indexOf('--pair')
const rawNumber =
  (pairArg >= 0 ? process.argv[pairArg + 1] : undefined) ??
  process.env.PHONE_NUMBER ??
  DEFAULT_PHONE_NUMBER
const phoneNumber = rawNumber.replace(/\D/g, '')
const useQr = process.argv.includes('--qr')
const usePairing = !useQr && phoneNumber.length >= 8 && phoneNumber.length <= 15
if (!useQr && rawNumber && !usePairing) {
  console.error('Nomor tidak valid. Pakai format angka saja dengan kode negara, mis. 6281234567890.')
  process.exit(1)
}

const client = new Client({
  sessionId: 'sound-sticker-bot',
  auth: new FileAuthStore({ basePath: './auth' }),
  ...(usePairing ? { authType: 'pairing', phoneNumber } : {}),
})

client.on('qr', () => {
  log('QR tampil di terminal. Scan dengan WhatsApp nomor kedua: Perangkat Tertaut > Tautkan perangkat.')
})
client.on('pairing-code', ({ code, expiresAt }) => {
  const secondsLeft = Math.max(0, Math.round((expiresAt - Date.now()) / 1000))
  console.log('')
  console.log('========================================')
  console.log(`  KODE PAIRING: ${code}`)
  console.log('========================================')
  log(
    `Masukkan kode di atas di WhatsApp nomor bot: Perangkat Tertaut > Tautkan dengan nomor telepon. Berlaku ~${secondsLeft} detik. Kalau kedaluwarsa, restart bot untuk kode baru (maks 3 kode per jalan).`,
  )
})
client.on('connect', ({ me }) => log('Terhubung sebagai', me.id))
client.on('disconnect', ({ reason, willReconnect }) => {
  log(
    'Terputus:',
    reason,
    willReconnect ? '(mencoba sambung lagi otomatis)' : '(tidak sambung otomatis)',
  )
})
client.on('error', ({ error }) => log('Error:', error?.message ?? error))

// Pengaman terakhir: satu handler gagal tidak boleh mematikan bot.
process.on('unhandledRejection', (reason) => {
  log('Unhandled rejection (bot tetap jalan):', reason?.message ?? reason)
})

/** Chat tujuan balasan: grup, atau pengirim di chat pribadi. */
const targetOf = (msg) => msg.roomId ?? msg.senderId

/** Unduh media dari sebuah pesan (langsung, atau lewat kunci pesan). */
const downloadMedia = async (msg) => {
  try {
    if (msg.media && typeof msg.media.buffer === 'function') {
      return await msg.media.buffer()
    }
  } catch {
    // lanjut ke cara kedua
  }
  const res = await client.downloadMedia(msg.message().key).catch(() => null)
  return res?.buffer ?? null
}

// ---- Model perintah ----

const PREFIXES = ['.', '!', '#']
const COMMANDS = {
  stc: { sound: false, square: false, label: 'Stiker biasa' },
  sstc: { sound: true, square: false, label: 'Stiker bersuara' },
  stc1: { sound: false, square: true, label: 'Stiker biasa' },
  sstc1: { sound: true, square: true, label: 'Stiker bersuara' },
}

const HELP_TEXT = [
  '🤖 *C.C Bot*',
  'Prefix perintah: .  !  #',
  '',
  '🖼️ *Stiker*',
  '• .stc — stiker biasa',
  '• .sstc — stiker bersuara',
  '• .stc1 — stiker biasa 1:1',
  '• .sstc1 — stiker bersuara 1:1',
  '',
  '⬇️ *Download Video HD / Foto*',
  '• .dl <link> — TikTok / X / Facebook / Instagram (video & foto IG)',
  '  Maks 1080p, 10 menit, 64 MB',
  '',
  'ℹ️ *Lainnya*',
  '• .help — daftar perintah ini',
  '',
  '📌 *Cara pakai*',
  '• Kirim foto/video dengan perintah sebagai caption, atau balas foto/video dengan perintah.',
  '• Contoh: .dl https://vt.tiktok.com/xxxx',
  '• Atau balas pesan berisi link dengan .dl',
  '• Balas video dengan voice note → stiker bersuara pakai suara kirimanmu (1:1).',
].join('\n')

/** Ambil perintah dari kata pertama teks (caption atau pesan teks). */
const parseCommand = (text) => {
  const first = (text ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  if (first.length < 2 || !PREFIXES.includes(first[0])) return null
  const name = first.slice(1)
  if (name === 'help') return { name, help: true }
  if (name === 'dl') return { name, dl: true }
  const cmd = COMMANDS[name]
  return cmd ? { name, ...cmd } : null
}

/**
 * Cari media target untuk sebuah perintah: media di pesan itu sendiri
 * (caption berisi perintah), atau media di pesan yang dibalas.
 */
const resolveTargetMedia = async (msg) => {
  if (msg.chatType === 'video' || msg.chatType === 'image') {
    const buffer = await downloadMedia(msg)
    if (buffer) return { buffer, kind: msg.chatType }
  }
  const quoted = await msg.replied().catch(() => null)
  if (quoted && (quoted.chatType === 'video' || quoted.chatType === 'image')) {
    const buffer = await downloadMedia(quoted)
    if (buffer) return { buffer, kind: quoted.chatType }
  }
  return null
}

/**
 * Kirim stiker sesuai perintah.
 * soundSource: true = audio asli video, Buffer = audio kiriman (VN),
 * false/undefined = tanpa suara.
 */
const sendSticker = async (msg, media, kind, cmd, soundSource) => {
  const target = targetOf(msg)
  let buffer = media
  // "1:1" hanya ditulis di balasan kalau crop benar-benar jalan — kalau
  // crop gagal, label tetap "Stiker biasa/bersuara" + catatan gagalnya.
  let label = cmd.label
  let cropNote = ''
  if (cmd.square) {
    const res = await cropToSquare(media, kind)
    buffer = res.buffer
    if (res.cropped) label += ' 1:1'
    else cropNote = ' (crop 1:1 gagal, dikirim tanpa crop — cek log VPS)'
  }
  const opts = { animated: kind === 'video', pack: PACK, author: AUTHOR }
  if (cmd.sound) opts.sound = soundSource
  await client.send(target).reply(msg.message()).sticker(buffer, opts)
  const soundNote = cmd.sound ? ' 🔊 Ketuk ikon suara di stiker untuk mendengarkan.' : ''
  await client
    .send(target)
    .reply(msg.message())
    .text(`${label} terkirim${cropNote}.${soundNote}`)
}

/** Perintah stiker: satu handler 'message' untuk caption + balasan. */
client.on('message', async (msg) => {
  if (msg.isOld || msg.isFromMe) return
  if (msg.chatType !== 'text' && msg.chatType !== 'video' && msg.chatType !== 'image') return
  const cmd = parseCommand(msg.text ?? msg.media?.caption ?? '')
  if (!cmd) return // bukan perintah — diabaikan (tidak ada auto-reply lagi)
  log('Perintah', cmd.name, 'dari', msg.senderId)
  if (cmd.help) {
    await client.send(targetOf(msg)).reply(msg.message()).text(HELP_TEXT)
    return
  }
  if (cmd.dl) {
    const target = targetOf(msg)
    try {
      // Link di pesan ini, atau di pesan yang dibalas.
      let url = extractDlUrl(msg.text ?? msg.media?.caption ?? '')
      if (!url) {
        const quoted = await msg.replied().catch(() => null)
        url = extractDlUrl(quoted?.text ?? quoted?.media?.caption ?? '')
      }
      if (!url) {
        await client
          .send(target)
          .reply(msg.message())
          .text('Kirim link TikTok/X/Facebook/Instagram-nya ya. Contoh: .dl https://vt.tiktok.com/xxxx')
        return
      }
      const now = Date.now()
      if ((dlCooldownUntil.get(msg.senderId) ?? 0) > now) {
        await client
          .send(target)
          .reply(msg.message())
          .text('Tunggu sebentar ya, satu unduhan per 30 detik.')
        return
      }
      dlCooldownUntil.set(msg.senderId, now + DL_COOLDOWN_MS)
      await client.send(target).reply(msg.message()).text('Mengunduh... ⏳')
      const result = await runDlQueued(() => downloadVideo(url))
      if (result.kind === 'image') {
        const buffers = result.buffers ?? [result.buffer]
        for (let i = 0; i < buffers.length; i += 1) {
          await client
            .send(target)
            .reply(msg.message())
            .image(buffers[i], i === 0 ? { caption: result.title } : {})
        }
        log('dl foto terkirim ke', target, `(${buffers.length} foto)`)
      } else {
        await client.send(target).reply(msg.message()).video(result.buffer, { caption: result.title })
        log('dl terkirim ke', target, `(${result.buffer.length} byte)`)
      }
    } catch (err) {
      log('dl gagal:', err?.message ?? err)
      // .text() bukan Promise — jangan .catch() langsung (crash).
      try {
        await client
          .send(target)
          .reply(msg.message())
          .text(err?.message ?? 'Gagal mengunduh video. Coba lagi nanti.')
      } catch {
        // abaikan: pesan error gagal terkirim
      }
    }
    return
  }
  try {
    const target = await resolveTargetMedia(msg)
    if (!target) {
      await client.send(targetOf(msg)).reply(msg.message()).text(HELP_TEXT)
      return
    }
    if (cmd.sound && target.kind === 'image') {
      await client
        .send(targetOf(msg))
        .reply(msg.message())
        .text('Stiker suara butuh video yang ada suaranya — foto tidak punya audio. Pakai .stc untuk stiker biasa.')
      return
    }
    await sendSticker(msg, target.buffer, target.kind, cmd, true)
    log('Stiker terkirim ke', targetOf(msg), `(${cmd.name})`)
  } catch (err) {
    log('Gagal membuat stiker:', err?.message ?? err)
    const noAudio = /no usable audio|has no audio/i.test(err?.message ?? '')
    try {
      await client
        .send(targetOf(msg))
        .reply(msg.message())
        .text(
          noAudio
            ? 'Videomu tidak ada suaranya, jadi stiker suara tidak bisa dibuat. Pakai .stc untuk stiker biasa.'
            : 'Gagal membuat stiker. Coba kirim ulang.',
        )
    } catch {
      // abaikan
    }
  }
})

/** Balas video dengan VN/audio -> stiker dari video itu + suara kiriman (1:1). */
client.on('audio', async (msg) => {
  if (msg.isOld || msg.isFromMe) return
  const quoted = await msg.replied().catch(() => null)
  if (!quoted || quoted.chatType !== 'video') return // VN biasa (bukan balasan ke video) diabaikan
  log('Audio balasan video diterima dari', msg.senderId)
  try {
    const [video, audio] = await Promise.all([downloadMedia(quoted), downloadMedia(msg)])
    if (!video || !audio) {
      await client.send(targetOf(msg)).text('Gagal mengunduh video atau audionya. Coba kirim ulang.')
      return
    }
    await sendSticker(
      msg,
      video,
      'video',
      { sound: true, square: true, label: 'Stiker bersuara' },
      audio,
    )
    log('Stiker bersuara (suara custom) terkirim ke', targetOf(msg))
  } catch (err) {
    log('Gagal membuat stiker bersuara:', err?.message ?? err)
    try {
      await client
        .send(targetOf(msg))
        .text('Gagal membuat stiker bersuara. Pastikan videonya ada gambarnya dan audionya bisa dipakai.')
    } catch {
      // abaikan
    }
  }
})

log('C.C Bot mulai...')
