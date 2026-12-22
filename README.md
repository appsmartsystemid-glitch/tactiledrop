# TactileDrop — Local Offline Transfer Hub

Tools transfer cepat **100% offline** (tanpa internet, tanpa login, tanpa iklan) untuk mengirim **file, media (foto/video), dan teks copy-paste dari WhatsApp (WA)** antar **HP ↔ Desktop** dan **HP ↔ HP**.

## 1. Menjalankan Sekarang di Windows (Langsung Pakai via Wi-Fi / Hotspot)

1. Salin konfigurasi lingkungan (opsional):
   ```powershell
   copy .env.example .env
   ```
2. Build & jalankan server lokal:
   ```powershell
   npm run build
   npm start
   ```
   Atau mode pengembangan:
   ```powershell
   npm run dev
   ```
3. Buka URL Desktop yang muncul di terminal (default: `http://localhost:4747`).
4. Pastikan HP dan Desktop terhubung ke **Wi-Fi atau Hotspot HP yang sama** (kuota internet mati pun tetap jalan), lalu **scan QR Code** di layar Desktop menggunakan kamera HP.
5. Semua file masuk dari HP tersimpan otomatis di folder `./downloads` (atau sesuai `DOWNLOAD_DIR` di `.env`).

## 2. Build Android `.apk` Online (Tanpa Install Android SDK di Laptop)

Proyek ini sudah dilengkapi plugin native Java (`native/android/TactileLocalTransferPlugin.java`) dan workflow GitHub Actions (`.github/workflows/build-apk.yml`).

1. Upload/push folder proyek ini ke repository GitHub Anda (bisa *private*).
2. Buka tab **Actions** di GitHub → pilih workflow **Build TactileDrop Android APK** → klik **Run workflow** (otomatis jalan setiap `git push`).
3. Setelah selesai (~2–3 menit), unduh artifact **`tactiledrop-android-apk`** yang berisi file `app-debug.apk`.
4. Di APK tersebut, Anda bisa menyalakan **Receiver HP (Offline)** agar dua HP bisa saling mendeteksi lewat radar UDP & bertukar file/teks WA secara langsung **tanpa laptop dan tanpa internet**.

## 3. Keamanan

- **Jangan pernah commit file `.env`** ke Git (`.gitignore` sudah memblokirnya).
- Server tidak pernah mengirim data keluar ke internet.
- Pairing dilindungi PIN 6-digit + token sesi HMAC-SHA256.
- Nama file disanitasi otomatis terhadap *path traversal* dan karakter berbahaya, sementara teks WA dirender murni sebagai *plain text* (anti-XSS).
