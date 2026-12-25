# HayyanDrop Workspace Rules

## Windows Portable Release Sync
Setiap kali ada perubahan pada kode `client/`, `server/`, `Start-HayyanDrop.bat`, atau `scripts/build-portable.mjs` (termasuk saat bekerja di git worktree):

1. Jalankan `npm run build:portable` agar bundel terbaru (`hayyandrop.cjs`, `HayyanDrop.bat`, dan aset pendukung) terbentuk.
2. Salin seluruh isi hasil build `release/HayyanDrop-Portable/` ke folder rilis aktif pengguna di:
   `D:\ABI\APP WEB\HayyanDrop\release\HayyanDrop-Portable`
   *(Catatan: Jika `node.exe` di folder tujuan sedang terkunci karena masih berjalan, laporkan atau salin minimal file aplikasi `hayyandrop.cjs`, `HayyanDrop.bat`, `Pasang di Desktop.bat`, `Copot Shortcut.bat`, `hayyandrop.ico`, dan `CARA-PAKAI.txt` terlebih dahulu.)*
3. Catatan: Folder `release/` masuk `.gitignore`, sehingga sinkronisasi ini tidak mengotori `git status`.
