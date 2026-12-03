# API dashboard StockAI

Dokumentasi interaktif API yang berjalan tersedia di `/api/docs` (Swagger UI),
`/api/redoc`, dan skema OpenAPI JSON di `/api/openapi.json`.

## Fundamental dan laporan emiten

### `GET /api/idx/fundamentals?symbol=BBCA`

Mengambil data Stock Screener resmi BEI untuk satu kode saham. Respons berisi
field terpetakan seperti kapitalisasi pasar, pendapatan, PER, PBV, NPM, ROA,
ROE, DER, klasifikasi sektor, keanggotaan indeks, perubahan harga, notasi,
status perdagangan, dan aksi korporasi. `raw_fundamentals` menyertakan seluruh
field yang diterima dari feed screener BEI. Data di-cache selama satu jam.

Nilai rasio mengikuti laporan terakhir yang disampaikan emiten; kapitalisasi
pasar dan perubahan harga dapat memakai acuan akhir bulan. Field yang tidak
disediakan feed dapat bernilai kosong. Respons juga memuat `source_url`,
`period_note`, dan `updated_at`.

### `GET /api/idx/financial-reports?symbol=BBCA`

Mengambil arsip laporan keuangan emiten dan tautan lampiran dari BEI.

### `GET /api/stocks/{symbol}/financials/quarterly`

Mengambil hingga 12 kuartal pendapatan, laba bersih, arus kas operasi, dan arus
kas bebas yang tersedia di Yahoo Finance. Field yang tidak tersedia bernilai
`null`; angka menggunakan satuan dari sumber. Cache enam jam.

## IHSG

### `GET /api/market/ihsg`

Mengambil ringkasan dan seri OHLCV historis IHSG yang dipakai halaman detail
indeks dan perhitungan indikator teknikal.

### `GET /api/market/ihsg/news?days=14`

Mengambil berita terkait pasar Indonesia untuk periode yang diminta.

## Screener seluruh saham BEI

### `GET /api/screener?index=ALL`

Mengembalikan seluruh saham yang tercatat pada direktori perusahaan BEI. Harga
dan indikator teknikal berasal dari Yahoo Finance, diproses dalam batch; emiten
yang belum memiliki histori harga di sumber tersebut tetap disertakan dengan
field harga/indikator kosong. Parameter `index` juga menerima `IDX30`, `LQ45`,
`JII70`, atau `COMBINED` untuk membatasi hasil ke konstituen indeks tersebut.
Respons mencakup nama, sektor, harga, perubahan harian, nilai transaksi rata-rata
20 hari, RSI 14, MA 20/50/200, tanggal harga, sumber, dan waktu pembaruan.

## Proyeksi moving average pada grafik

Grafik saham dan IHSG menampilkan MA 20, MA 50, dan MA 200 historis. Garis MA
dilanjutkan 20 hari kerja dengan ekstrapolasi kemiringan 20 titik terakhir,
semata sebagai referensi visual. Proyeksi ini bukan ramalan harga atau sinyal
transaksi.

Pada detail saham dan grafik Uji Strategi, tersedia Bollinger Bands (20, 2)
sebagai overlay harga serta panel RSI 14, MACD, dan volume yang mengikuti
rentang chart. Indikator dihitung dari seri penutupan historis yang sama dengan
MA.

### `GET /api/prices/{symbol}/daily?start=YYYY-MM-DD&end=YYYY-MM-DD`

Mengembalikan OHLCV harian untuk rentang tanggal yang diminta tanpa batas durasi
tetap. Grafik strategi memakai seri ini untuk MA 20/50/200, Bollinger Bands,
RSI, MACD, dan volume.

## Evaluasi forecast tersimpan

### `GET /api/backdate/forecasts?symbol=BBCA`

Mengembalikan snapshot forecast yang benar-benar disimpan pada tanggal analisis
historis. Halaman detail saham mencocokkan setiap horizon (`h`) dengan harga
aktual target, membandingkan error statistik terhadap baseline harga tetap,
serta mengukur arah benar dan cakupan rentang 80%. Kalibrasi diagnostik memakai
kuantil error relatif per horizon bila tersedia sedikitnya 20 hasil. Halaman
tidak mengubah forecast live dari metrik historis tersebut.
Secara default endpoint mengembalikan semua riwayat forecast; `limit` opsional
tersedia jika caller hanya membutuhkan sebagian hasil.

### `GET /api/backdate/forecast-quality`

Merangkum hasil backtest statistik **out-of-sample** dari analisis backdate
tersimpan tanpa batas jumlah, dikelompokkan menurut horizon. Setiap kelompok memuat jumlah run dan
sampel, MAPE model, MAPE baseline harga tetap yang diuji pada tanggal holdout
yang sama, persentase model dengan error lebih kecil, hit arah, dan cakupan
rentang. Forecast in-sample dikecualikan; hasil lama tanpa metrik baseline tetap
dihitung untuk model tetapi tidak ikut perbandingan model-versus-baseline.

### `GET /api/backdate/history`

Mengembalikan semua analisis tersimpan, terbaru lebih dulu. Parameter `symbol`
dan `limit` opsional untuk memfilter atau membatasi hasil. Form analisis
backdate menonaktifkan pendapat AI secara default; AI hanya dijalankan bila
`ai=true` diminta secara eksplisit.

Forecast statistik live dan backdate juga dapat memakai seri IHSG historis yang
di-join berdasarkan tanggal; seri sektor hanya digunakan bila caller menyediakan
seri indeks sektor historis bertanggal yang sesuai.
