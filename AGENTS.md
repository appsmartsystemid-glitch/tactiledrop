# HayyanDrop Workspace Rules

## Graphify Architecture Discipline
Setiap kali menjalankan tugas atau memodifikasi kode di repositori ini:

1. **Pahami Arsitektur Sebelum Edit:** Jika `graphify-out/graph.json` tersedia, gunakan `graphify query`, `graphify explain`, `graphify path`, atau `graphify affected` terlebih dahulu untuk memetakan pemanggil (*callers*), dependensi lintas-komunitas, dan batas modul agar perubahan tetap fokus dan tidak merusak arsitektur yang ada. (Jika `graphify-out/` belum ada, jalankan inisialisasi `graphify` sesuai skill Windows-nya.)
2. **Perbarui Graf Setelah Edit:** Setiap kali selesai mengedit kode, jalankan `graphify update .` agar `graphify-out/` (`graph.json`, `graph.html`, `GRAPH_REPORT.md`, dan `HayyanDrop-callflow.html`) selalu sinkron dengan kondisi terbaru.
3. **Jangan Commit `graphify-out/`:** Folder `graphify-out/` sudah masuk `.gitignore` agar path lokal dan cache tidak mengotori `git status`.

## Windows Portable Release Sync
Setiap kali ada perubahan pada kode `client/`, `server/`, `Start-HayyanDrop.bat`, atau `scripts/build-portable.mjs` (termasuk saat bekerja di git worktree):

1. Jalankan `npm run build:portable` agar bundel terbaru (`hayyandrop.cjs`, `HayyanDrop.bat`, dan aset pendukung) terbentuk.
2. Salin seluruh isi hasil build `release/HayyanDrop-Portable/` ke folder rilis aktif pengguna di:
   `D:\ABI\APP WEB\HayyanDrop\release\HayyanDrop-Portable`
   *(Catatan: Jika `node.exe` di folder tujuan sedang terkunci karena masih berjalan, laporkan atau salin minimal file aplikasi `hayyandrop.cjs`, `HayyanDrop.bat`, `Pasang di Desktop.bat`, `Copot Shortcut.bat`, `hayyandrop.ico`, dan `CARA-PAKAI.txt` terlebih dahulu.)*
3. Catatan: Folder `release/` masuk `.gitignore`, sehingga sinkronisasi ini tidak mengotori `git status`.
