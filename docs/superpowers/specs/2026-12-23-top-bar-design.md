# Top bar, modul, dan animasi jendela: rancangan sementara

Status: disetujui 23 Desember 2026 dan sudah dibuat, lihat rencana [bagian 1](../plans/2026-12-23-top-bar-part-1.md) dan [bagian 2](../plans/2026-12-23-top-bar-part-2.md). Mockup interaktif: [2026-12-23-top-bar-mockup.html](2026-12-23-top-bar-mockup.html), buka di Chrome atau Chromium.

**Kenapa:** empat extension (Vitals, Media Controls, Status Tray, Logo Menu) menjadi satu, dengan gaya Liquid Glass ala macOS dan iOS, dan tetap nyaman untuk orang yang hanya mau sebagian.

## Sudah diputuskan

- Kode ditulis sendiri, tidak menyalin. Repo ini MIT, sedangkan keempatnya GPL-2 dan GPL-3.
- Fitur yang umum dipakai saja, kecuali Vitals yang lengkap.
- Satu gaya kaca untuk semuanya: kapsul di top bar yang membesar menjadi kartu.
- Logo dan media tetap tampil di lock screen.
- Kaca adalah inti, sisanya modul yang dipilih lewat paket.
- Kiri: logo, media, tray. Kanan: vitals dan sistem. Baterai tidak boleh terpotong.
- Animasi jendela Pop, dengan ikon dock yang melompat.
- Tombol *Keep awake* di Quick Settings.
- Semua item top bar ada di pil kaca seperti di mockup, digambar oleh satu lembar kaca supaya tetap ringan. Strip blur di belakang top bar menjadi pilihan.
- Tombol workspace GNOME disembunyikan selama ada bagian kita di top bar. *Just glass* tetap memakai tombol itu.
- Ubin vitals punya warna sendiri per kategori, tidak mengikuti warna aksen.

## Tujuan dan batas

- Hanya GNOME 51, seperti bagian lain dari tema ini.
- Tidak dibuat: menu aplikasi (File, Edit) di top bar, riwayat clipboard, cuaca, kumpulan logo distro, efek per ikon tray.
- Gagal kalau: top bar bergoyang setiap angka berubah, sesuatu muncul setelah update tanpa diminta, atau modul yang mati tetap memakai CPU.

## Pendekatan

1. **Modul di dalam Glass Surfaces (dipilih).** Satu setting, satu gaya, satu pemasangan. Setiap modul dijaga sendiri supaya errornya tidak menjalar.
2. Extension kedua khusus top bar. Lebih terisolasi, tapi pengguna tetap mengurus dua extension.
3. Satu extension per fitur. Kembali ke masalah awal.

## Modul

| Modul | Di top bar | Saat dibuka |
| --- | --- | --- |
| **Logo** | Ikon GNOME, distro, atau file sendiri | Tentang, System Settings, App grid, Recent files, Software, System monitor, Terminal, Extensions, Force quit, tombol daya |
| **Media** | Cover, judul, equalizer; previous, play, next saat pointer mendekat, atau selalu tampil lewat setting. Scroll mengatur volume | Seek, shuffle, repeat, pilihan player dan output, lirik |
| **Tray** | Ikon yang di-pin dan panah | Grid semua aplikasi. Klik kiri membuka, klik kanan menampilkan menu aplikasi, geser untuk mengurutkan |
| **Vitals** | Sensor yang di-pin, bawaannya CPU dan memori | Ubin per kategori; klik untuk semua sensornya, lalu pin |
| **Dock** | Sudah ada | Tidak berubah |

*Keep awake* adalah satu tombol di Quick Settings. Saat menyala, ikon cangkir tampil di kapsul sistem.

- **Kategori Vitals:** suhu, tegangan, kipas, memori, prosesor, sistem, jaringan, storage, baterai, GPU. Bisa diatur: satuan, interval, ketelitian, folder storage, slot baterai, dan ambang warna.
- **Jaringan luar:** IP publik dan lirik online mati sejak awal, karena bertanya ke server luar.
- **Media bawaan GNOME** disembunyikan selama modul media menyala.

### Aturan setiap modul

1. Yang mati tidak dimuat: tanpa timer, D-Bus, atau pembacaan sensor. Sensor hanya dibaca kalau di-pin atau kartunya terbuka.
2. Yang kosong tidak tampil: tanpa lagu, tanpa aplikasi tray, tanpa GPU atau kipas.
3. Error satu modul dicatat dan hanya mematikan modul itu.
4. Bawaannya mati untuk pengguna yang update. Dock tetap seperti sekarang.

### Bagian bersama

Kapsul, kartu, ubin, baris, dan tombol bulat. Warna, jarak, radius, pegas, High Contrast, Reduced Motion, keyboard, dan warna aksen diurus di sana, bukan di modul. Kaca memakai `GlassPane` dan lensa yang sudah ada, gerak memakai `Spring`.

## Top bar tidak pernah penuh

GNOME memberi tiap sisi setengah dari lebar yang tersisa di samping jam, lalu memotong kelebihannya. Karena itu:

- Kapsul sistem selalu utuh.
- Vitals menyusut bertahap: angka lengkap, lalu cincin untuk persen dan angka pendek untuk lainnya, lalu satu cincin untuk sensor yang paling tinggi.
- Media menyusut menjadi cover, lalu tray menjadi panah.
- Ikon extension lain ikut dihitung, walau tidak bisa dikecilkan.
- Lebar angka tetap, dan tahapnya hanya berubah saat ruangnya berubah.

## Animasi jendela

| | Pop (dipilih) |
| --- | --- |
| **Klik di dock** | Ikon melompat sampai jendela muncul |
| **Buka** | Dari 92% dengan pegas dan memudar masuk, sekitar 0,25 detik, sedikit dari arah dock |
| **Tutup** | Ke 95% dan memudar, 0,15 detik, tanpa pantulan |
| **Dialog** | Sama, lebih kecil dan singkat |

- Pilihan lain yang ada di mockup: tumbuh dari ikon (terasa telat untuk aplikasi yang lambat terbuka, dan saat ditutup mirip minimize) dan bawaan GNOME.
- Magic lamp tetap untuk minimize. Pantulan yang sekarang ada setelah jendela terbuka digantikan, supaya tidak dua kali.
- Reduced Motion hanya memudar. Satu saklar mengembalikan animasi GNOME. Burn My Windows didahulukan kalau aktif.

## Lock screen

- Logo hanya gambar, tanpa menu. Menu dengan Terminal tidak boleh bisa dibuka sebelum password.
- Kartu media pindah ke bawah jam: play, previous, next, seek, output. Tanpa lirik.
- Extension jadi harus tetap hidup saat layar terkunci (`unlock-dialog`), sedangkan sekarang GNOME mematikannya. Kaca, dock, vitals, dan tray harus kita hentikan sendiri saat terkunci, karena kaca bisa memperlihatkan jendela di belakangnya.
- Ini mengubah alur "solid tanpa extension" di `apps.js`, jadi perlu tes khusus untuk kunci, buka kunci, dan extension yang dimatikan saat terkunci.

## Wizard dan setting

- Satu halaman baru, "How much do you want?": *Just glass*, *Essentials* (dock, media, tray), *Everything* (ditambah logo, vitals), dan *Let me pick* dengan saklar satu per satu.
- Pengguna yang update melihat *Keep what I have*.
- Extension lama yang aktif: pilihannya disalin sekali, lalu dimatikan, tidak dihapus. *Remove* menyalakannya lagi lewat cara simpan yang sudah ada di `settings.py`. AppIndicator juga dimatikan kalau tray kita dipakai, karena hanya satu yang bisa menangani ikon itu.
- Setting dibagi menjadi halaman *Glass*, *Dock*, dan *Top bar*. Subhalaman modul hanya terbuka kalau modulnya menyala.

## Urutan kerja

1. **Kapsul percobaan di GNOME asli.** Ukur waktu per frame saat kapsul menjadi kartu dan saat jendela terbuka. Targetnya refresh rate layar. Kalau meleset, efeknya disederhanakan sebelum lanjut.
   - **Hasil (Radeon 760M, 1920x1200 60 Hz, tanpa layar fisik):** tercapai. Jatah per frame 16,7 ms, diukur pada skala 100% dan 125%.

     | | CPU, median | GPU per frame |
     | --- | --- | --- |
     | Kapsul, ukuran aktor berubah | 2,7 ms | 1,5 sampai 2,3 ms |
     | Kapsul, ukuran tetap dan lensa menggambar bentuknya | 1,8 sampai 1,9 ms | 1,8 sampai 2,3 ms |
     | Jendela, bawaan GNOME | 1,9 sampai 2,3 ms | 3,0 sampai 3,2 ms |
     | Jendela, Pop (sampai 1400x820) | 1,7 sampai 2,3 ms | 3,0 sampai 4,3 ms |

   - Dipakai: ukuran tetap dengan `GlassPane.setShape()`, karena paling ringan di CPU dan layout tidak dihitung ulang.
   - Sesekali satu frame tertahan 25 sampai 60 ms, kira-kira sekali per 10 detik selama layar terus bergerak, dan jauh lebih jarang tanpa extension ini. Waktunya cocok dengan pembersihan memori JavaScript di GNOME Shell (12 sampai 29 ms), jadi itu dugaan terkuat, tapi belum terbukti. Bukan dari kapsul: kaca yang sudah ada juga mengalaminya.
2. Bagian bersama dan pemuatan modul. Aturan menyusut pindah ke langkah 5, karena logo tidak bisa menyusut.
3. Animasi jendela dan lompatan ikon dock.
4. Logo dan *Keep awake*.
5. Aturan menyusut dan media, lalu lock screen.
6. Tray. Paling berisiko, karena tiap aplikasi berperilaku beda.
7. Vitals.
8. Halaman setting, wizard, dan penyalinan setting lama.
9. README, gambar, dan versi baru.

**Status 23 Desember 2026:** langkah 1 sampai 8 selesai dan lulus tes di GNOME Shell tanpa layar. Langkah 9 tinggal gambar baru. Belum dicoba: desktop sungguhan, lock screen lewat GDM, player dan aplikasi tray sungguhan, GPU Intel dan NVIDIA.

Yang diputuskan saat membuat:

- Menu aplikasi tray tampil di dalam kartu, dengan tombol kembali. Ikon yang meminta perhatian tampil di top bar walau tidak di-pin.
- Tray tidak aktif di lock screen. Setelah dibuka, ikon dicari lagi dari alamat terakhirnya.
- Pilihan yang disalin dari extension lama: gambar logo, lirik online, urutan dan jumlah ikon tray, sensor yang di-pin dan satuan suhu. Sensor chip di Vitals tidak punya padanan nama, jadi tidak ikut.

Setiap langkah selesai dengan tesnya sendiri di `tests/`, dan bisa dipakai tanpa langkah berikutnya. Extension lama baru dihapus setelah penggantinya dipakai beberapa hari.
