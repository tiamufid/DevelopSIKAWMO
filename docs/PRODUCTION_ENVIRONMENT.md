# Environment Variable Production SIKAWMO

Dokumen ini merinci konfigurasi yang wajib disiapkan pada hosting production. Jangan menyalin nilai credential dari chat, screenshot, atau riwayat deployment ke source code.

## Wajib

| Variable | Kegunaan | Ketentuan |
| --- | --- | --- |
| `DATABASE_URL` | Koneksi runtime Prisma | PostgreSQL/Supabase; gunakan SSL (`sslmode=require`) dan credential production yang baru |
| `DIRECT_URL` | Koneksi langsung untuk migration | Host/port direct sesuai panel Supabase; jangan menggunakan endpoint HTTP |
| `AUTH_SECRET` | Penandatanganan session JWT | Minimal 32 karakter acak; gunakan secret baru yang tidak pernah dibagikan |
| `AUTH_SESSION_HOURS` | Durasi session | Bilangan bulat 1–24; default 8 jam |
| `CRON_SECRET` | Autentikasi endpoint scheduler lifecycle | Minimal 32 karakter acak; nilainya harus sama di Vercel Production dan Supabase Vault |

`AUTH_SECRET` tidak memiliki fallback production. Jika variable belum diisi, login akan gagal dengan aman dan tidak menerbitkan cookie session.

## Membuat secret

Gunakan password manager atau generator kriptografis untuk membuat secret baru minimal 32 karakter. Jangan memakai password database sebagai `AUTH_SECRET`, dan jangan menyimpan nilai aslinya di `.env.example`, Git, log, atau dokumen proyek.

Simpan variable melalui fitur Environment Variables hosting, lalu lakukan redeploy agar nilai baru digunakan. Perubahan secret akan membatalkan seluruh session lama; pengguna harus login kembali.

## Durasi session dan shift operasional

Nilai default masih 8 jam dan tidak otomatis diperpanjang menjadi 12 jam. `AUTH_SESSION_HOURS` dapat diatur sesuai kebijakan operasional setelah persetujuan pemilik sistem. Permit yang sedang dikerjakan tidak boleh terpengaruh hanya karena session pengguna berakhir; pengguna dapat login kembali untuk melanjutkan pemantauan.

## Database dan migration

- Gunakan role database production dengan privilege minimum yang diperlukan aplikasi.
- Migration harus dijalankan melalui job deployment atau proses terkontrol, bukan dari browser.
- Backup dan verifikasi restore wajib dilakukan sebelum migration production.
- Jangan menjalankan seed destructive pada database production.
- Jangan mengubah production database tanpa persetujuan pemilik sistem.

## Checklist sebelum production deploy

1. `DATABASE_URL` dan `DIRECT_URL` sudah diisi dengan credential production yang baru.
2. `AUTH_SECRET` sudah berupa secret acak baru, minimal 32 karakter.
3. `AUTH_SESSION_HOURS` sesuai kebijakan dan masih dalam rentang 1–24.
4. `CRON_SECRET` tersedia di Vercel Production. Job Supabase Cron aktif setiap jam dan hasil HTTP dari endpoint production sudah diverifikasi.
5. `.env` tidak pernah di-commit; `.env.example` hanya berisi placeholder.
6. Build, migration test, dan regression test berhasil pada database development/test.
7. Cookie session hanya dikirim melalui HTTPS di production.
8. Session lama diuji dapat login ulang tanpa kehilangan data permit yang sudah tersimpan.

## Rotasi credential

Credential database production yang pernah dibagikan di chat harus dianggap terekspos. Rotasikan password database pada dashboard Supabase, perbarui `DATABASE_URL` dan `DIRECT_URL`, lalu redeploy. Buat juga `AUTH_SECRET` baru karena Phase 2B mulai mewajibkan variable tersebut.

Pemindaian 26 commit repository pada 29 November 2026 tidak menemukan pola database URL berpassword, Supabase key, AWS key, atau assignment secret di file yang dilacak Git. Hasil ini tidak membatalkan kebutuhan rotasi credential yang sebelumnya dibagikan di luar repository.

## Database development/test PGlite

PGlite hanya digunakan untuk pengembangan dan regression test lokal melalui `npm run dev:local`. Database ini tersimpan di `.local/sikawmo-dev` dan bukan database production.

Batasan yang sudah diverifikasi:

- Koneksi Prisma melalui socket PGlite harus menggunakan `connection_limit=1`; koneksi paralel dapat memicu konflik prepared statement.
- PGlite tidak membuktikan kompatibilitas penuh dengan Supabase, connection pooler, SSL, backup/restore production, atau perilaku konkruensi production.
- Regression API hanya boleh dijalankan terhadap `localhost`/`127.0.0.1`; script menolak base URL lain.
- Data uji yang dibuat suite sengaja tidak dihapus otomatis agar tidak ada operasi delete pada data existing. Gunakan database lokal terpisah bila diperlukan reset.

## Dependency security posture

Audit awal Phase 2B menemukan 15 vulnerability (1 Critical, 11 High, 3 Moderate). Remediasi tanpa `npm audit fix --force` dan tanpa upgrade major Prisma atau ExcelJS berhasil menurunkan audit menjadi 0 vulnerability.

Override transitive yang digunakan:

- `deepmerge-ts` 8.0.0 untuk menutup advisory stack exhaustion pada konfigurasi Prisma; Prisma tetap 6.19.3.
- `uuid` 11.1.1 untuk ExcelJS; ExcelJS tetap 4.4.0 dan pemanggilan `uuid.v4()` tidak menggunakan parameter buffer.
- `postcss` 8.5.34 dan `effect` 3.22.5 untuk advisory kompatibel lainnya.

Kompatibilitas override diverifikasi melalui Prisma Client generation, production build, regression API 134 pemeriksaan, dan export XLSX melalui UI browser. Upgrade major Prisma/ExcelJS tetap ditunda sampai ada assessment dan rencana migrasi terpisah.

## Scheduler Permit Lifecycle

Scheduler production menggunakan job Supabase Cron `sikawmo-production-permit-lifecycle` dengan jadwal `0 * * * *`. Job memanggil `GET /api/permit-lifecycle/run` pada domain production melalui ekstensi `http` di schema privat `sikawmo_scheduler`. Header otorisasi mengambil nilai `sikawmo_production_cron_secret` dari Supabase Vault saat job berjalan. Simpan nilai yang sama di Vercel Production. Setelah rotasi secret Vercel, redeploy agar nilai baru berlaku.

Definisi job tersedia di [permit-lifecycle-cron.sql](../database/permit-lifecycle-cron.sql). Pantau Supabase Cron → Jobs → Run history. Job berstatus `succeeded` hanya setelah endpoint mengembalikan HTTP 200 dan respons JSON mengonfirmasi eksekusi. Jika gagal, detail run memuat status HTTP atau error koneksi. Role aplikasi tidak memiliki akses ke schema `sikawmo_scheduler`.

Endpoint menolak request tanpa bearer secret yang valid. Daftar permit, dashboard, peta, dan export tetap menjalankan scheduler yang sama untuk memperbarui status saat data dibaca. Simpan secret di Vault dan pengaturan environment Vercel serta hindari memasukkannya ke URL, SQL job, dan log.

## Perintah verifikasi lokal

```bash
npm run test:phase2a
npm run test:phase3
npm run dev:local
```

Pada terminal lain, arahkan `PHASE2B_BASE_URL` ke `http://127.0.0.1:3000`, sedangkan `DATABASE_URL`, `DIRECT_URL`, dan `AUTH_SECRET` menggunakan nilai development/test lokal:

```bash
npm run test:phase2b
```

Jalankan juga `npm audit` dan `npm run build` sebelum menyatakan Phase 2B selesai. Hasil pengujian PGlite tidak boleh dilaporkan sebagai bukti kompatibilitas Supabase production.
