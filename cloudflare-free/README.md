# cloudflare-free — render HyperFrames 100% di paket gratis

Layanan render video tanpa server berbayar: **Cloudflare Workers Free** (API) +
**R2 free tier** (penyimpanan) + **GitHub Actions** (mesin render, FFmpeg + Chrome).
Tidak memakai Workers Paid, Containers, Sandbox, maupun Browser Rendering.
Kode inti di `packages/` tidak diubah.

## Arsitektur

```
client ── POST /render (x-api-key) ──▶ Worker (Free)
                                        │ (bila body memuat `html`) PUT Contents API:
                                        │   compositions/<nama>/index.html  → commit di default branch
                                        │ repository_dispatch (event: render-video, + sha commit)
                                        ▼
                              GitHub Actions: render-video.yml
                              Node 22 + FFmpeg → `npx hyperframes render`
                                        │ wrangler r2 object put --remote
                                        ▼
                              R2 bucket `hyperframes-renders`
                                renders/<id>.mp4          (sukses)
                                renders/<id>.failed.json  (gagal / dibatalkan)
                                        ▲
client ◀── GET /video/:id, /status/:id ─┘ (lewat Worker)
        /status: 200 selesai · 410 gagal · 404 belum ada
```

## Isi folder

| Path                                     | Fungsi                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `worker/src/index.js`                    | Worker: halaman web `/`, `/api`, `/render`, `/asset`, `/asset-large/:composition/:filename`, `/status/:id`, `/video/:id` |
| `worker/src/compositions.js`             | Handler `DELETE /composition/:nama` (hapus komposisi dari repo dan aset besarnya di R2)                                  |
| `worker/wrangler.jsonc`                  | Binding R2 `VIDEOS`, var `GITHUB_REPO`                                                                                   |
| `compositions/contoh/`                   | Komposisi contoh 5 detik (1920×1080)                                                                                     |
| `../.github/workflows/render-video.yml`  | Workflow render (dipicu `repository_dispatch` / manual)                                                                  |
| `../.github/workflows/deploy-worker.yml` | Workflow deploy Worker (manual, `wrangler deploy`)                                                                       |

Komposisi baru bisa dibuat dua cara:

1. **Manual**: buat folder `compositions/<nama>/index.html` (format HyperFrames: root dengan
   `data-composition-id`, timeline GSAP `paused` yang didaftarkan di `window.__timelines`).
2. **Lewat Worker**: kirim isinya di field `html` (atau tempel di halaman web; tombol
   _Isi dari contoh_ memuat templat awal). Worker yang meng-commit file yang sama ke repo,
   lalu memicu render.

Asset kecil (maks 8 MiB) untuk sebuah komposisi diunggah lewat `POST /asset`; asset besar
(lebih dari 8 MiB sampai 90 MiB) lewat `PUT /asset-large/:composition/:filename` ke R2
(lihat bagian _Asset_). Keduanya dirujuk dengan path relatif `assets/<file>` di `index.html`.

Nama folder harus cocok `^[a-zA-Z0-9_-]{1,64}$`.

> Templat di tombol _Isi dari contoh_ adalah salinan `compositions/contoh/index.html` yang tertanam
> di `worker/src/index.js` (konstanta `COMPOSITION_TEMPLATE`, beda satu komentar tanpa backtick).
> Bila `contoh` diubah, perbarui konstanta itu juga.

## API

| Endpoint                                  | Auth               | Keterangan                                                                                                                                                                                                                                                      |
| ----------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`                                   | —                  | Browser (header `Accept` memuat `text/html`) → halaman web. Selain itu (curl, skrip) → JSON info layanan, sama seperti sebelumnya.                                                                                                                              |
| `GET /api`                                | —                  | Selalu JSON info layanan.                                                                                                                                                                                                                                       |
| `POST /render`                            | header `x-api-key` | Body JSON opsional: `id`, `composition` (default `contoh`), `quality` (`draft`/`standard`/`high`), `html`, `sha` (SHA commit 40 hex). Bila `sha` dikirim tanpa `html`, workflow checkout SHA itu; bila tidak dikirim, perilaku lama tetap berlaku. Balas `202`. |
| `POST /asset`                             | header `x-api-key` | Body JSON: `composition`, `filename`, `data` (base64). Commit ke repo; maks 8 MiB. Asset boleh ditimpa. Balas `201`.                                                                                                                                            |
| `PUT /asset-large/:composition/:filename` | header `x-api-key` | Body biner mentah dengan `Content-Length`; simpan ke R2 `assets/<composition>/<filename>`. Ukuran >8 MiB sampai 90 MiB. Balas `201`.                                                                                                                            |
| `GET /status/:id`                         | —                  | `200 {status:"done"}` bila MP4 ada di R2; `410 {status:"failed", reason, run_url?}` bila workflow menandai render gagal/dibatalkan; selain itu `404 {status:"not_ready"}` (antre/render/id tak dikenal tidak dibedakan).                                        |
| `GET /video/:id`                          | —                  | Menyajikan MP4 (mendukung Range). `404` selama belum selesai.                                                                                                                                                                                                   |
| `GET /renders`                            | header `x-api-key` | Daftar render dari R2 (terbaru dulu) untuk sinkronisasi riwayat lintas perangkat. Query `limit` (default 30, maks 40). Balas `200 {renders, truncated}`.                                                                                                        |
| `DELETE /composition/:nama`               | header `x-api-key` | Hapus folder `cloudflare-free/compositions/<nama>/` di default branch (satu commit) dan aset besar di R2 `assets/<nama>/`. Komposisi `contoh` dilindungi. Balas `200`.                                                                                          |

Karena `/status` dan `/video` publik, pakai `id` yang sulit ditebak (biarkan UUID otomatis).

### Status gagal (`410`)

Bila job di Actions gagal atau dibatalkan, step terakhir workflow menulis `renders/<id>.failed.json`
ke R2 (`{status, reason: "failure"|"cancelled", run_url, failed_at}`). Worker membacanya:

- `GET /status/:id` → `410 {id, status:"failed", reason:"failed"|"cancelled", run_url}`. `run_url` hanya
  diteruskan bila berbentuk `https://github.com/<owner>/<repo>/actions/runs/<angka>`.
- Hasil MP4 selalu menang: bila `renders/<id>.mp4` ada, `/status` membalas `200` walau penanda lama masih ada.
- `POST /render` dengan `id` yang pernah gagal menghapus penanda lamanya lebih dulu, jadi `id` boleh dipakai ulang
  (kecuali komposisi `web-<id>`-nya sudah ada; lihat _Pemecahan masalah_).
- Skrip yang menunggu `200` dengan polling sebaiknya berhenti juga saat menerima `410`.
- Penanda **tidak** ditulis bila id tidak valid, secret Cloudflare belum diset, atau runner mati mendadak
  sebelum step penanda jalan; dalam kasus itu `/status` tetap `404` dan halaman web menyerah setelah 35 menit.
- Dispatch manual (_Run workflow_) tidak menghapus penanda lama; bila `id` yang sama pernah gagal, `/status`
  tetap `410` sampai MP4 baru ada. Pakai `id` baru untuk tes manual.

### Daftar render (`GET /renders`)

Mengembalikan render yang sudah selesai atau gagal, dibaca dari objek `renders/<id>.mp4`,
`renders/<id>.failed.json`, dan `renders/<id>.meta.json` di R2. Dipakai halaman web untuk menyinkronkan
riwayat antarperangkat.

- Wajib header `x-api-key` karena daftar ini membuka semua ID render (tidak seperti `/status` dan `/video`).
  Galat: `401 unauthorized`, `500 server_not_configured`, `405 method_not_allowed` (selain `GET`),
  `500 internal_error`.
- Query `limit`: bilangan bulat, default `30`, maks `40`. Nilai yang tidak valid memakai default.
- Balasan `200`: `{renders: [...], truncated}`, diurutkan dari yang terbaru. Tiap item memuat `id`, `status`
  (`done` atau `failed`), dan `uploaded` (waktu objek MP4 atau penanda gagal, format ISO).
  - `done`: juga `size` (byte). `composition` dan `quality` ikut bila `meta.json` ada dan isinya valid.
  - `failed`: juga `reason` (`failed` atau `cancelled`) dan `run_url` (hanya bila berbentuk tautan run GitHub).
    `composition` dan `quality` ikut bila tersedia pada penanda kegagalan.
- Render yang masih berjalan atau antre tidak muncul, karena belum ada objeknya di R2.
- `truncated: true` berarti listing R2 terpotong (maks 5 halaman × 1000 objek), jadi daftar bisa belum lengkap.
- Batas Workers Free: maks 5 operasi list dan 40 pembacaan JSON per request, itu sebabnya `limit` dibatasi 40.

### Komposisi lewat `html`

Bila body `POST /render` memuat `html` (string isi `index.html`):

- Worker meng-commit `cloudflare-free/compositions/<composition>/index.html` ke **default branch**
  lewat GitHub Contents API, lalu memicu render dengan `sha` commit itu (workflow checkout persis SHA tsb).
- `composition` opsional; kosong → `web-<id>` (id dipotong 60 karakter).
- File yang sudah ada **tidak pernah ditimpa**: balasan `409 {error:"composition_already_exists"}`.
- Batas isi: 256 KB (`MAX_HTML_BYTES` di Worker; dijaga kecil karena batas 10 ms CPU Workers Free).
  Lebih besar → `413 html_too_large`; kosong atau bukan string → `400 invalid_html`.
- Commit gagal → `502 {error:"commit_failed", github_status}`. Commit sukses tetapi dispatch gagal →
  `502 {error:"dispatch_failed", committed:true, composition}`; komposisi tetap ada di repo dan bisa
  dirender ulang tanpa `html`.
- Balasan sukses ikut memuat `committed:true` dan `commit_sha`.
- **Setiap render dengan `html` menambah satu commit di repo.** Tidak ada batas ukuran praktis di
  repo, tetapi riwayat git akan terus bertambah.

### Asset

`POST /asset` meng-commit satu file asset ke folder komposisi, sehingga bisa dirujuk dari `index.html`
dengan path relatif.

Body JSON:

| Field         | Aturan                                                                                        |
| ------------- | --------------------------------------------------------------------------------------------- |
| `composition` | Nama folder komposisi, `^[a-zA-Z0-9_-]{1,64}$`.                                               |
| `filename`    | `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$` (tanpa `/`; ekstensi apa pun yang lolos regex diterima). |
| `data`        | Isi file dalam base64 standar (base64url ditolak). Maks **8 MiB** setelah decode.             |

- Worker meng-commit ke `cloudflare-free/compositions/<composition>/assets/<filename>` di default branch.
- Asset **boleh ditimpa**: unggah ulang dengan `filename` yang sama menggantikan isinya (beda dengan
  `index.html` yang tidak pernah ditimpa).
- Balasan sukses `201`: `{ok, composition, filename, path, src, commit_sha, bytes}`. `src` berisi path
  relatif yang dipakai di komposisi, mis. `assets/logo.png`.
- Galat: `401 unauthorized`; `500 server_not_configured`; `413 body_too_large` atau `asset_too_large`
  (dengan `max_bytes`); `400 invalid_json`, `invalid_composition`, `invalid_filename`, `invalid_data`,
  `invalid_base64`; `502 {error:"commit_failed", github_status}`.
- Di komposisi: `<img src="assets/logo.png">`, `<video src="assets/avatar.mp4" ...>`, dan sebagainya.
  Workflow melakukan sparse-checkout `cloudflare-free/compositions`, jadi asset ikut ter-checkout.
- **Setiap unggahan lewat `POST /asset` menambah satu commit biner di repo.** Cocok untuk gambar,
  font, dan klip kecil; hindari file besar atau sering berganti karena riwayat git terus membengkak.
- Asset besar lewat R2 diunduh oleh workflow ke folder `assets/` sebelum proses render. Jika nama file
  yang sama ada di GitHub dan R2, file R2 akan menimpa salinan Git di workspace render.
- Key R2 bersifat mutable: bila file ditimpa setelah `POST /render` tetapi sebelum step unduh berjalan,
  render antrean dapat memakai versi baru. Jangan menimpa asset selama render terkait masih menunggu;
  snapshot versi R2 per render belum diterapkan.
- Untuk menghindari race checkout setelah unggah asset, kirim `commit_sha` dari balasan `POST /asset`
  sebagai field `sha` pada `POST /render`. Worker memvalidasi SHA 40 karakter hex dan meneruskannya
  ke `client_payload.sha`; bila field tidak dikirim, perilaku sebelumnya tetap sama.
- `PUT /asset-large/<composition>/<filename>` menyimpan body biner mentah (bukan JSON/base64) ke bucket
  R2 yang sama pada key `assets/<composition>/<filename>`. Endpoint hanya menerima file **lebih dari 8 MiB**
  dan maksimal **90 MiB**; `Content-Length` wajib. File besar tidak membuat commit GitHub.

### Hapus komposisi (`DELETE /composition/:nama`)

Menghapus satu komposisi dari repo dan dari R2.

Yang dihapus:

- Seluruh folder `cloudflare-free/compositions/<nama>/` di **default branch**, dalam **satu commit**
  (Git Data API: tree dengan `sha: null`, commit baru, lalu geser ref dengan `force: false`).
- Aset besar di R2 pada prefix `assets/<nama>/`.

Yang **tidak** dihapus:

- Video hasil render (`renders/<id>.mp4`) beserta penanda dan `meta.json`-nya.
- Snapshot aset per render (`render-assets/<id>/`), yang memang immutable.
- Riwayat render di halaman web. Entri lama yang masih menyebut komposisi ini akan gagal bila dirender
  ulang (mis. lewat _Pakai lagi_), karena foldernya sudah tidak ada.

Aturan dan balasan:

- Wajib header `x-api-key`. Komposisi `contoh` dilindungi karena dipakai sebagai templat/default.
- `<nama>` harus cocok `^[a-zA-Z0-9_-]{1,64}$`.
- Balasan `200`: `{ok, composition, deleted_files, commit_sha, r2_deleted, r2_complete}`.
  Bila penghapusan R2 gagal setelah commit terjadi, balasan tetap `200` dengan `r2_error: true`
  (sukses sebagian; commit tidak bisa dibatalkan dari Worker). `r2_complete: false` berarti
  listing R2 masih terpotong setelah 5 halaman; panggil lagi untuk melanjutkan.
- Bila folder sudah tidak ada di repo tetapi masih ada sisa aset di R2, sisa itu tetap dibersihkan
  (`deleted_files: 0`, `commit_sha: null`). Bila keduanya kosong: `404 composition_not_found`.
- Galat: `401 unauthorized`; `400 invalid_composition`; `403 composition_protected`;
  `404 composition_not_found`; `405 method_not_allowed` (selain `DELETE`, header `allow: DELETE`);
  `409 concurrent_commit` (ada commit lain masuk bersamaan; aman diulang);
  `413 composition_too_large` (lebih dari 200 file atau 6 folder);
  `422 unsupported_entry` (mis. submodule); `500 server_not_configured`;
  `502 {error:"delete_failed", step, github_status}`.
- Batas Workers Free: sekitar 10 subrequest per panggilan (maks 50).
- Penghapusan terjadi langsung di default branch tanpa PR. Riwayat git masih bisa memulihkan file
  komposisi, tetapi **aset R2 yang sudah terhapus tidak bisa dikembalikan**.

## Halaman web

Buka `https://hyperframes-render.<SUBDOMAIN-ANDA>.workers.dev/` di browser. Fungsinya:

- Form render: API key, sumber komposisi, kualitas, dan ID opsional → memanggil `POST /render`.
- Halaman **Media** sudah menyediakan input file `mFile`, area drag-and-drop `mDrop`, serta fungsi
  `mediaUpload(file)` untuk `POST /asset` (maks 8 MiB per file). Unggah asset besar menggunakan endpoint
  `PUT /asset-large/...` melalui klien HTTP; UI Media saat ini tidak mengunggah asset besar.
  Sumber komposisi: _yang sudah ada di repo_ (nama folder) atau _tulis komposisi baru_ (nama opsional +
  textarea `index.html`, di-commit Worker ke repo). Tombol _Isi dari contoh_ mengisi textarea dengan templat
  komposisi 5 detik (meminta konfirmasi bila textarea sudah berisi).
- Memantau `/status/:id` otomatis (4 dtk, melambat ke 8 dtk setelah 2 menit dan 15 dtk setelah 10 menit),
  lalu memutar video dan menyediakan tombol unduh serta salin tautan.
- Bila `/status` membalas `410`, halaman langsung menampilkan **Gagal** (atau **Dibatalkan**) dan tombol
  _Buka log di GitHub_. Tanpa penanda, halaman berhenti sendiri setelah 35 menit (workflow dibatasi 30 menit).
- Riwayat 30 render terakhir (status: diproses, selesai, gagal, tidak selesai) disimpan di `localStorage`
  perangkat itu. Halaman bisa dibuka langsung ke satu hasil lewat `/?id=<id>` (tanpa API key).
  Isi textarea komposisi tidak disimpan.
- Bila API key terisi, halaman juga menyinkronkan riwayat dari `GET /renders` (paling sering tiap 30 detik):
  render selesai atau gagal di R2 yang belum ada di perangkat ditambahkan, status item yang belum final
  diperbarui, dan field kosong (komposisi, kualitas) diisi. Data lokal tidak pernah ditimpa; render yang
  dihapus pengguna atau sebelum _Hapus semua_ tidak diimpor ulang. Render yang belum selesai tidak ada di
  R2, jadi hanya terlihat di perangkat yang memulainya.
- **Pakai lagi**: di Render Center, tombol _Pakai lagi_ (ikon di tiap baris riwayat dan tombol di panel
  detail) mengisi form Buat video dengan komposisi dan kualitas dari render itu. Mode otomatis
  _yang sudah ada di repo_ (komposisi hasil _tulis baru_ sudah ter-commit, jadi tetap bisa dipakai) dan
  ID output dikosongkan. Render tidak dimulai otomatis; atur dulu lalu tekan _Mulai render_. Tombol
  tidak muncul bila nama komposisi tidak diketahui (mis. riwayat dari tautan `/?id=<id>`). Beda dengan
  _Coba lagi_, yang langsung merender ulang render yang gagal.
- API key hanya dikirim sebagai header `x-api-key`. Opsi "ingat" memakai `sessionStorage` (hilang saat
  tab ditutup); tanpa opsi itu, key tidak disimpan sama sekali.
- Satu file tanpa dependensi eksternal. Script dan style inline dilindungi CSP dengan nonce acak per
  respons (`default-src 'none'`), plus `X-Frame-Options: DENY`, `nosniff`, dan `Referrer-Policy: no-referrer`.
  CSP ini juga memblokir atribut `style="..."`, jadi semua gaya memakai class di blok `<style>`.

Perilaku API untuk `curl`/skrip tidak berubah: `GET /` tanpa `Accept: text/html` tetap membalas JSON.

> Catatan: apakah halaman web sudah punya antarmuka unggah asset belum didokumentasikan di sini.
> Lihat `docs/UI.md` dan `worker/src/page.js`.

## Setup

1. Bucket: `npx wrangler r2 bucket create hyperframes-renders`
2. GitHub Secrets (Settings → Secrets and variables → Actions):
   `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID`.
   Izin token: _Account → Workers Scripts: Edit_ dan _Workers R2 Storage: Read + Edit_.
   Token hanya dimasukkan ke step workflow yang berinteraksi dengan R2 (unduh asset, unggah MP4,
   dan tulis penanda gagal); tidak pernah dimasukkan ke environment step render komposisi.
3. **Aktifkan Actions di fork**: GitHub menonaktifkan workflow di fork secara default.
   Buka tab _Actions_ → _I understand my workflows, go ahead and enable them_.
4. Deploy Worker: Actions → _Deploy worker_ → _Run workflow_
   (alternatif lokal: `cd cloudflare-free/worker && npx wrangler deploy`).
5. Secret runtime Worker (nilai diketik di prompt, jangan ditulis ke file):
   `npx wrangler secret put GITHUB_TOKEN` dan `npx wrangler secret put API_KEY`
   - `GITHUB_TOKEN`: PAT _fine-grained_, hanya untuk repo fork ini, izin **Contents: Read and write**
     (dibutuhkan endpoint `repository_dispatch` **dan** commit komposisi/asset lewat Contents API).
   - `API_KEY`: string acak buatan sendiri, mis. `openssl rand -hex 32`.
6. Tes cepat tanpa Worker: Actions → _Render video_ → _Run workflow_ (`id=tes1`).

## Pemakaian

```bash
WORKER=https://hyperframes-render.<SUBDOMAIN-ANDA>.workers.dev

# 1. minta render (API_KEY = nilai secret API_KEY, simpan di variabel lingkungan)
curl -sS -X POST "$WORKER/render" \
  -H "x-api-key: $API_KEY" -H "content-type: application/json" \
  -d '{"composition":"contoh","quality":"draft"}'

# 1b. atau kirim komposisi baru dari file lokal (jq membuat JSON dan meng-escape isinya)
jq -n --rawfile html komposisi.html '{html:$html, composition:"video-baru", quality:"draft"}' |
  curl -sS -X POST "$WORKER/render" \
    -H "x-api-key: $API_KEY" -H "content-type: application/json" -d @-

# 1c. unggah asset kecil (maks 8 MiB) melalui POST /asset
base64 -w0 logo.png > logo.b64   # macOS: base64 -i logo.png | tr -d '\n' > logo.b64
jq -n --rawfile data logo.b64 '{composition:"video-baru", filename:"logo.png", data:$data}' |
  curl -sS -X POST "$WORKER/asset" \
    -H "x-api-key: $API_KEY" -H "content-type: application/json" -d @-
# 1d. unggah asset besar (>8 MiB sampai 90 MiB) sebagai biner mentah
curl -sS -X PUT "$WORKER/asset-large/video-baru/video.mp4" \
  -H "x-api-key: $API_KEY" -H "content-type: video/mp4" --data-binary @video.mp4
# di index.html: <img src="assets/logo.png"> atau <video src="assets/video.mp4">

# 2. cek status (ulangi sampai 200 "done"; berhenti juga bila 410 "failed")
curl -sS -w '\nHTTP %{http_code}\n' "$WORKER/status/<id>"

# 3. unduh hasil
curl -sS -o hasil.mp4 "$WORKER/video/<id>"

# 4. daftar render yang sudah selesai atau gagal (terbaru dulu; limit opsional, maks 40)
curl -sS "$WORKER/renders?limit=10" -H "x-api-key: $API_KEY"

# 5. hapus komposisi dari repo dan R2 (tidak bisa dibatalkan untuk aset R2)
curl -sS -X DELETE "$WORKER/composition/video-baru" -H "x-api-key: $API_KEY"
```

Atau cukup buka `$WORKER/` di browser (lihat _Halaman web_).

## Batas gratis (perkiraan, cek halaman harga resmi)

- **Workers Free**: 100.000 request/hari, 10 ms CPU per invocation. Satu render = 1 request `/render` + beberapa polling.
- **R2 free tier**: 10 GB-bulan penyimpanan, 1 juta operasi Class A (tulis) dan 10 juta Class B (baca) per bulan, egress gratis. Satu render ≈ 1 tulis; `/video` ≈ 1 baca per panggilan; `/status` ≈ 1–2 baca per panggilan (cek MP4, lalu cek penanda gagal selama belum selesai).
- **GitHub Actions**: repo publik memakai runner standar tanpa kuota menit (menurut dokumentasi GitHub); repo privat dibatasi kuota menit akun. Job dibatasi `timeout-minutes: 30`.
- **GitHub API**: tiap render dengan `html` = 1 commit + 1 dispatch; tiap unggahan asset = 1 commit (+ 1 baca untuk mencari sha file lama); masih jauh di bawah batas rate API.
- Batas teknis workflow: MP4 maksimal 300 MiB (guard di workflow); durasi/resolusi besar = render lebih lama di runner 4 vCPU.
- Isi komposisi lewat `html`: maks 256 KB per permintaan.
- Asset lewat `POST /asset`: maks 8 MiB per file (`MAX_ASSET_BYTES`), karena base64 perlu didekode dan di-commit ke GitHub.
- Asset lewat `PUT /asset-large/:composition/:filename`: lebih dari 8 MiB sampai 90 MiB (`MAX_LARGE_ASSET_BYTES`).
  Batas 90 MiB adalah batas aplikasi konservatif di bawah request body 100 MB pada zona Cloudflare Free;
  R2 menerima `ReadableStream` dengan panjang diketahui, sehingga Worker tidak perlu membuffer file.
  Batas CPU 10 ms tetap berlaku untuk kode yang dijalankan; streaming tidak menjamin setiap invocation bebas
  dari CPU limit. Fitur ini belum diuji tanpa Worker yang di-deploy.
- R2 tidak menghapus otomatis: hapus `renders/*.mp4` dan `renders/*.failed.json` lama bila mendekati 10 GB (atau pasang lifecycle rule di dashboard; penanda gagal hanya beberapa ratus byte).

## Keamanan

- Tidak ada token/API key di repo. Rahasia hanya di Worker secrets dan GitHub Secrets.
- Input `id`/`composition`/`quality` divalidasi di Worker **dan** di workflow; di workflow input dilewatkan lewat `env:`, tidak diinterpolasi ke shell.
- Bandingkan `x-api-key` dengan `crypto.subtle.timingSafeEqual`.
- Versi CLI (`hyperframes`, `wrangler`) dan SHA action dipin di workflow; naikkan secara sadar.
- Fork publik: siapa pun bisa membaca workflow, tetapi tanpa `GITHUB_TOKEN` Worker tidak ada yang bisa memicu dispatch.
- Halaman web: CSP berbasis nonce, data dari server hanya dimasukkan ke DOM lewat `textContent`, ID dari server maupun `localStorage` divalidasi ulang dengan regex yang sama sebelum dipakai.
- Penanda gagal: hanya field yang dikenal yang diteruskan Worker ke klien, dan `run_url` divalidasi dengan regex bentuk tautan run GitHub (Worker **dan** halaman web) sebelum dijadikan tautan; tautan dibuka dengan `rel="noopener noreferrer"`.
- Komposisi lewat `html`: path commit selalu `cloudflare-free/compositions/<nama>/index.html` dengan `<nama>` lolos regex (tidak bisa keluar folder atau menyentuh `.github/`), dan file lama tidak ditimpa.
- Asset lewat `/asset`: path commit selalu `cloudflare-free/compositions/<nama>/assets/<file>` dengan `<nama>` dan `<file>` lolos regex (`<file>` tanpa `/`, jadi tidak bisa keluar folder atau menyentuh `.github/`). Tidak ada pembatasan ekstensi atau pemeriksaan isi file; asset yang sudah ada ditimpa.
- **Isi komposisi dijalankan sebagai kode** (HTML/JS) di Chrome pada runner GitHub Actions. Secret Cloudflare hanya dipasang di step _Upload ke R2_ dan step penanda gagal (keduanya setelah render), tidak di step render. Pelindung utamanya tetap `x-api-key`: siapa pun yang memegangnya bisa menjalankan kode di runner dan menambah commit di repo, jadi jaga kerahasiaannya.
- Hapus komposisi: hanya yang memegang `x-api-key` yang bisa memanggil `DELETE /composition/:nama`, dan
  `GITHUB_TOKEN` (Contents write) cukup untuk menghapus lewat Git Data API. Path yang dihapus selalu di
  bawah `cloudflare-free/compositions/<nama>/` (nama lolos regex; Worker menolak entri di luar folder itu),
  jadi tidak bisa menyentuh `.github/` atau komposisi lain. `contoh` tidak bisa dihapus.

## Pemecahan masalah

- Dispatch `502`/`github_status: 404`: token salah atau tidak punya akses ke repo; `403`: izin Contents belum _write_.
- `502 commit_failed` dengan `github_status` 404/403/401: sebab sama seperti dispatch (token/izin Contents). `409`: ada commit lain bersamaan, ulangi.
- `409 composition_already_exists`: nama komposisi sudah ada di repo; kosongkan nama (otomatis `web-<id>`) atau pilih nama lain. Ini juga terjadi bila mengulang `id` yang sama dengan `html` setelah render gagal (komposisi `web-<id>` sudah ter-commit): ulangi dengan `id` baru, atau jalankan ulang tanpa `html` memakai `composition: "web-<id>"`.
- `/asset` membalas `413 asset_too_large`: file lebih dari 8 MiB; kecilkan atau kompres, atau host di URL eksternal dan rujuk dari HTML.
- `/asset` membalas `400 invalid_base64`: pakai base64 standar (bukan base64url) dan jangan sisipkan awalan `data:...;base64,`.
- Render berhasil tetapi asset tidak terbaca: periksa path di HTML (`assets/<file>`, huruf besar-kecil sama) dan pastikan unggahan sudah selesai sebelum render dipicu.
- `/status` `410` (gagal): buka `run_url` / log workflow _Render video_; step _Render komposisi_ biasanya memuat hasil `hyperframes lint` atau error render.
- `/status` tetap `404` lama padahal workflow sudah merah: penanda gagal tidak tertulis. Periksa step _Tulis penanda gagal ke R2_ di log (secret Cloudflare belum diset atau izin R2 kurang).
- Workflow tidak jalan: Actions belum diaktifkan di fork, atau workflow belum ada di default branch.
- Checkout gagal pada render komposisi baru: workflow lama (tanpa `ref` dari `client_payload.sha`) masih di `main`; merge PR yang memuat perubahan workflow.
- Deploy gagal `Authentication error`: izin _Workers Scripts: Edit_ belum ada di `CLOUDFLARE_API_TOKEN`.
- Render gagal: lihat step _hyperframes doctor_ dan _Render komposisi_ di log; jalankan `npx hyperframes lint` lokal pada komposisinya.
- Upload R2 gagal: periksa dua GitHub Secrets Cloudflare dan nama bucket.
- Halaman web tidak muncul dan hanya JSON: Worker lama belum di-deploy ulang, atau klien tidak mengirim `Accept: text/html`.
- `DELETE /composition/:nama` membalas `409 concurrent_commit`: ada commit lain masuk ke default branch
  saat penghapusan berjalan; ulangi panggilan.
- `DELETE /composition/:nama` membalas `502 delete_failed`: lihat `step` dan `github_status`. `repo`/`ref`/`commit`
  404 atau 403 berarti token atau izin Contents salah; `update_ref` 403 bisa berarti branch dilindungi.
- `DELETE /composition/:nama` membalas `200` dengan `r2_error: true` atau `r2_complete: false`: komposisi di repo
  sudah terhapus, tetapi sisa aset R2 belum bersih. Panggil lagi (folder sudah tiada, jadi hanya R2 yang dibersihkan).
- `DELETE /composition/:nama` membalas `413 composition_too_large`: folder punya lebih dari 200 file atau 6 folder;
  hapus sebagian lewat git secara manual.
