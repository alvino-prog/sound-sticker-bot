# C.C Bot (WhatsApp)

C.C Bot — bot WhatsApp sederhana berbasis [Zaileys](https://github.com/zeative/zaileys)
(pembungkus Baileys / WhatsApp Web, tidak resmi).

**Cara pakai (model perintah, prefix boleh `.` `!` atau `#`):**

| Perintah | Hasil |
| --- | --- |
| `.stc` | Stiker biasa (video → animasi tanpa suara, foto → stiker statis) |
| `.sstc` | Stiker bersuara (video + audio aslinya, maks ~6 detik) |
| `.stc1` | Stiker biasa 1:1 (center-crop kotak dulu) |
| `.sstc1` | Stiker bersuara 1:1 |
| `.dl <link>` | Unduh video HD TikTok/X/Facebook/Instagram + foto Instagram (auto-detect) via yt-dlp (maks 1080p, 10 menit, 64 MB; balas pesan berisi link dengan `.dl` juga bisa) |
| `.help` | Daftar perintah ini (kirim sebagai pesan teks, tanpa media) |

1. Kirim **foto/video dengan perintah sebagai caption**, mis. kirim video
   dengan caption `.sstc1`.
2. Atau **balas foto/video dengan perintah**, mis. balas video dengan `.stc`.
3. **Balas (reply) sebuah video dengan voice note / file audio** → bot membuat
   stiker bersuara dari video itu dengan suara kirimanmu (1:1).
4. Foto/video tanpa perintah diabaikan (tidak ada auto-reply lagi).

## Syarat

- Node.js **20 atau lebih baru** (`node -v` untuk cek)
- npm
- `yt-dlp` di PATH untuk perintah `.dl` (atau set env `YTDLP_PATH`); butuh python3
- Internet saat instalasi (untuk mengunduh ffmpeg bawaan)
- Nomor WhatsApp kedua untuk bot (jangan nomor utama — lihat bagian Risiko)

## Langkah di VPS

```bash
# 1. Masuk ke folder bot (sesuaikan path)
cd ~/sound-sticker-bot

# 2. Instal dependensi (sekali saja)
npm install

# 3. Jalankan sekali di foreground untuk login pertama kali.
#    Nomor bot sudah diisi di bot.mjs (6281944216166), jadi tinggal:
node bot.mjs
#    Kode pairing 8 karakter muncul di terminal. Di WhatsApp nomor bot, buka:
#    Perangkat Tertaut > Tautkan dengan nomor telepon, lalu masukkan kode.
#    Kode berlaku 60 detik; kalau kedaluwarsa, restart bot untuk kode baru
#    (maks 3 kode per jalan).
#
#    Nomor lain: PHONE_NUMBER=6281234567890 node bot.mjs
#    atau: node bot.mjs --pair 6281234567890
#    QR (bukan pairing): node bot.mjs --qr
```

Setelah muncul log `Terhubung sebagai ...`, tekan **Ctrl+C** untuk berhenti.

```bash
# 4. Jalankan lewat PM2 supaya tetap hidup dan restart otomatis
pm2 start ecosystem.config.cjs
pm2 save

# 5. (Sekali saja) supaya bot hidup lagi setelah VPS restart,
#    jalankan perintah yang ditampilkan oleh:
pm2 startup
```

Perintah berguna:

```bash
pm2 status                    # lihat status bot
pm2 logs sound-sticker-bot    # lihat log bot
pm2 restart sound-sticker-bot # restart bot
pm2 stop sound-sticker-bot    # berhenti sementara
pm2 delete sound-sticker-bot  # hapus dari PM2
```

## Login ulang

Sesi tersimpan di folder `./auth/`. Selama folder itu ada, bot langsung
terhubung tanpa login ulang. Kalau sesi rusak / mau ganti nomor:

```bash
pm2 stop sound-sticker-bot
rm -rf ./auth
node bot.mjs   # pairing code lagi dengan nomor bawaan, atau --qr untuk QR
# setelah terhubung, Ctrl+C lalu pm2 start
```

## Troubleshooting

**Bot loop reconnect + log bilang sesi invalid/corrupt** → sesi rusak. Stop PM2,
hapus `./auth` dan `./.zaileys` (keduanya — folder `.zaileys` tersembunyi, tidak
kelihatan di `ls` biasa), lalu `node bot.mjs` lagi untuk pairing code baru.

**Bot loop reconnect TANPA pesan sesi invalid DAN tanpa kode pairing, padahal
tidak ada folder `auth` / `.zaileys`** → ini BUKAN masalah sesi, tapi masalah
jaringan: VPS tidak bisa mempertahankan koneksi WebSocket ke server WhatsApp.
Cek di VPS:

```bash
curl -sI https://web.whatsapp.com | head -5
curl -s -o /dev/null -w "%{http_code}\n" https://www.whatsapp.com
getent hosts web.whatsapp.com
```

Kalau curl gagal / DNS tidak resolve → masalah jaringan/DNS di VPS (cek firewall
atau provider). Kalau curl OK tapi bot tetap tidak bisa nyambung → kemungkinan
IP datacenter VPS diblokir WhatsApp (umum untuk IP VPS); coba dari jaringan lain
atau tunggu dan coba lagi nanti. Bot ini sempat jalan normal 27 Nov 2026 di VPS
yang sama, jadi sesuatu berubah di sisi jaringan/IP sejak saat itu.

**Terkonfirmasi 1 Des 2026:** install bersih sebagai user `ubuntu` (folder baru,
tanpa sesi lama) gagal dengan cara yang persis sama — jadi bukan masalah file,
user, atau sesi, tapi IP VPS yang ditolak saat registrasi. Satu-satunya jalan:
pairing sekali dari jaringan lain (mis. laptop), lalu copy folder `auth` ke VPS
(`scp -P 16111 -r ./auth root@103.186.30.54:/root/sound-sticker-bot/`).

## Catatan

- **Catatan status:** bot jalan di VPS sejak 27 Nov 2026, sempat down 1 Des
  (blokir registrasi sementara, pulih lagi hari itu juga). Filter crop 1:1
  sudah dites langsung dan terbukti jalan (video 16:9, video portrait
  berdimensi ganjil, dan gambar).
- Suara stiker dipotong maks **6 detik**. Video tanpa audio akan gagal
  (bot membalas pesan gagalnya).
- Video **otomatis dipotong ke 1:1 (center-crop)** sebelum dijadikan stiker,
  jadi video 16:9 atau 9:16 mengisi penuh stiker tanpa bar transparan.
  Crop memakai ffmpeg (binary bawaan ikut ter-install lewat npm; kalau mau
  pakai ffmpeg lain, set env `FFMPEG_PATH`). Kalau crop gagal, bot tetap
  mengirim stiker dari video asli (apa adanya).
- Stiker bersuara hanya bunyi di aplikasi WhatsApp penerima yang sudah
  mendukung fitur sound sticker (masih bertahap/beta). Di aplikasi yang
  belum mendukung, stikernya muncul tapi bisu.
- Kalau `npm install` gagal mengunduh ffmpeg bawaan, pasang ffmpeg sistem
  sebagai cadangan: `sudo apt update && sudo apt install -y ffmpeg`.

## Keamanan — baca dulu

- Folder `./auth/` berisi **kredensial penuh akun WhatsApp bot** (setara
  password). Jangan dibagikan, jangan diunggah ke GitHub, jangan di-screenshot.
  File `.gitignore` sudah mengecualikan `auth/`, `node_modules/`, dan `logs/`.
- Bot ini membalas **semua video** yang masuk ke nomornya. Kalau tidak mau
  sembarang orang bisa memakai bot, batasi manual (misalnya hanya di grup
  tertentu) — saat ini tidak ada pembatasan pengirim.
- Ini klien WhatsApp **tidak resmi**. WhatsApp bisa membatasi / memblokir
  nomor yang memakai klien seperti ini. Itu sebabnya disarankan memakai
  nomor kedua, bukan nomor utama.

## File

| File | Isi |
| --- | --- |
| `bot.mjs` | Kode bot (satu file, minimal) |
| `package.json` | Dependensi (`zaileys` ^4.21.0) |
| `ecosystem.config.cjs` | Konfigurasi PM2 |
| `.gitignore` | Mengecualikan `auth/`, `node_modules/`, `logs/` |
| `zaileys-src/` | Salinan repo Zaileys, hanya untuk review kode (bukan dipakai bot) |
