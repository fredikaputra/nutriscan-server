# NutriScan Server

![Live Demo - Sedang Disiapkan](https://img.shields.io/badge/Live%20Demo-Sedang%20Disiapkan-eab308?style=for-the-badge)

*Layanan backend untuk mencari data produk makanan, menganalisis bahan dengan AI, dan menyimpan statistik komunitas secara anonim.*

## Fitur Utama

* **Pencarian Produk Open Food Facts:** Mengambil detail produk berdasarkan barcode atau kata kunci dari Open Food Facts API v2 dengan cache Redis selama 24 jam.
* **Analisis Bahan dengan Gemini AI:** Memeriksa komposisi dan Nutri-Score terhadap profil alergi serta aturan diet pengguna memakai Google Gemini.
* **Cache Hash SHA-256 & Batas Permintaan:** Kombinasi bahan dan profil diet yang sama langsung mengambil hasil dari cache Redis selama 24 jam tanpa `request` model AI lagi. Permintaan baru yang tidak ada di cache dibatasi maksimal 100 kali per 10 menit per IP.
* **Statistik Komunitas Anonim:** Menyimpan jumlah `scan`, status `SAFE / CAUTION / AVOID`, dan data lainnya ke PostgreSQL tanpa menyimpan data pribadi pengguna.

## Teknologi yang Digunakan

* **Server & API:** Node.js, Express, TypeScript, Zod
* **Database:** PostgreSQL dengan Prisma ORM
* **Cache & Rate Limiter:** Redis (`ioredis`)
* **API Eksternal:** Open Food Facts Public API, Google Gemini API (`@google/genai`)
* **Pengujian (*Testing*):** Vitest

## Database

* **`ScannedProduct`**: Menyimpan data ringkas produk.
* **`ScanEvent`**: Mencatat setiap kejadian `scan` secara anonim.

## Endpoint Utama

* `GET /api/health` — mengecek status server.
* `GET /api/products/barcode/:barcode` — mencari produk berdasarkan barcode.
* `GET /api/products/search?q=...` — mencari produk berdasarkan nama.
* `POST /api/scans/prepare` — menyiapkan data scan dan membuat `scanJobId`.
* `GET /api/scans/stream/:scanJobId` — mengirim progres dan hasil analisis via SSE.
* `GET /api/community/trending` — mengambil data statistik komunitas (di-cache 60 detik di Redis).
* `POST /api/transfer/export` — membuat kode transfer 6 digit selama 10 menit.
* `POST /api/transfer/import` — mengambil dan menghapus data transfer memakai kode 6 digit.