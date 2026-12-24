# HayyanDrop — Local Offline Transfer Hub

Tools transfer cepat **100% offline** (tanpa internet, tanpa login, tanpa iklan) untuk mengirim **file, media (foto/video), dan teks copy-paste dari WhatsApp (WA)** antar **HP ↔ Desktop** dan **HP ↔ HP**.

## 1. Menjalankan di Windows & HP (Tanpa Install Node.js di PC Kantor)

1. **Paket Portable (Direkomendasikan untuk Windows 11 & PC Kantor):**
   Ekstrak `release/HayyanDrop-Portable.zip`, lalu klik ganda **`HayyanDrop.bat`**.
   * Membawa `node.exe` resmi (lolos Windows 11 Smart App Control) dan `hayyandrop.cjs`.
   * File yang masuk dari HP otomatis tersimpan di folder pilihan Anda (atau folder `downloads` di sebelah `HayyanDrop.bat`), lengkap dengan dialog konfirmasi & pemilih folder instan ala Bluetooth.
2. **Single Portable `.exe` (`release/HayyanDrop.exe`):**
   Untuk PC Windows tanpa kebijakan blokir unsigned `.exe` (`npm run build:exe`).
3. **Mode Developer (`Start-HayyanDrop.bat` / `npm start`):**
   Salin `.env.example` ke `.env` (opsional), lalu jalankan `npm run build` dan `npm start`.
4. Pastikan HP dan Desktop terhubung ke **Wi-Fi atau Hotspot HP yang sama** (atau kabel USB *Penambatan USB* jika tanpa Wi-Fi), lalu **scan QR Code** dari HP.

## 2. Build Android `.apk` Online (Tanpa Install Android SDK di Laptop)

Workflow GitHub Actions (`.github/workflows/build-apk.yml`) otomatis membangun **`HayyanDrop.apk`** (dan **`HayyanDrop-release.apk`** jika 4 GitHub Secrets keystore sudah diisi) setiap kali `git push`.

## 3. Keamanan

- **Jangan pernah commit file `.env`** ke Git (`.gitignore` sudah memblokirnya).
- Seluruh transfer lokal berjalan di jaringan Anda sendiri tanpa internet.
- Pairing dilindungi PIN 6-digit + token sesi HMAC-SHA256, sanitasi nama file anti-*path traversal*, teks WA dirender sebagai *plain text* (anti-XSS), serta pemilih folder lokal dibatasi khusus untuk host Desktop (`127.0.0.1` / `::1`).
