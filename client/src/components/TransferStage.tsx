import { useRef, useState } from 'react';
import {
  Archive,
  Camera,
  Download,
  File as FileIcon,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Share2,
  Trash2,
  UploadCloud
} from 'lucide-react';
import type { SharedFileItem, UploadProgressEvent } from '../lib/api';
import { formatBytes, formatSpeed, formatTime } from '../lib/format';
import {
  downloadNativeFile,
  isCapacitorNative,
  shareFileToNativeWhatsApp,
  startNativeHost
} from '../lib/nativeBridge';

interface TransferStageProps {
  files: SharedFileItem[];
  targetName: string;
  uploadProgress: UploadProgressEvent | null;
  uploading: boolean;
  baseUrl: string;
  token: string | null;
  isHost: boolean;
  downloadDir?: string;
  askBeforeReceive?: boolean;
  waitingApproval?: boolean;
  onToggleAskBeforeReceive: () => Promise<void>;
  onPickFolder: () => void;
  onOpenFolderModal: () => void;
  onOpenFolderExplorer: () => Promise<void>;
  onUploadFiles: (files: File[]) => Promise<void | boolean>;
  onDeleteFile: (id: string) => Promise<void>;
  onOpenTimestampCamera?: () => void;
  onNotify?: (msg: string) => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  mediaInputRef: React.RefObject<HTMLInputElement | null>;
}

function FileCategoryIcon({ mimeType, name }: { mimeType: string; name: string }) {
  const lower = name.toLowerCase();
  if (mimeType.startsWith('image/')) return <ImageIcon size={17} aria-hidden="true" />;
  if (mimeType.startsWith('video/')) return <Film size={17} aria-hidden="true" />;
  if (mimeType.startsWith('audio/')) return <Music size={17} aria-hidden="true" />;
  if (/\.(zip|rar|7z|tar|gz)$/.test(lower)) return <Archive size={17} aria-hidden="true" />;
  if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt)$/.test(lower)) {
    return <FileText size={17} aria-hidden="true" />;
  }
  return <FileIcon size={17} aria-hidden="true" />;
}

export function TransferStage({
  files,
  targetName,
  uploadProgress,
  uploading,
  baseUrl,
  token,
  isHost,
  downloadDir,
  askBeforeReceive,
  waitingApproval,
  onToggleAskBeforeReceive,
  onPickFolder,
  onOpenFolderModal,
  onOpenFolderExplorer,
  onUploadFiles,
  onDeleteFile,
  onOpenTimestampCamera,
  onNotify,
  fileInputRef,
  mediaInputRef
}: TransferStageProps) {
  const [dragging, setDragging] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const dragDepth = useRef(0);
  const isNative = isCapacitorNative();
  const isMobileWebShare =
    !isNative &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    /Android|iPhone|iPad/i.test(navigator.userAgent);

  function handleDragEnter(e: React.DragEvent) {
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
  }

  async function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) {
      await onUploadFiles(dropped);
    }
  }

  async function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (picked.length > 0) {
      await onUploadFiles(picked);
    }
  }

  function buildDownloadHref(file: SharedFileItem): string {
    if (file.downloadUrl.startsWith('blob:') || file.downloadUrl.startsWith('http')) {
      return file.downloadUrl;
    }
    const url = `${baseUrl}${file.downloadUrl}`;
    if (!token) return url;
    return `${url}?token=${encodeURIComponent(token)}`;
  }

  async function stageBlobOnNativeHost(blobUrl: string, file: SharedFileItem): Promise<string> {
    const status = await startNativeHost('HayyanDrop');
    const localPort = status?.port || 4747;
    const blob = await fetch(blobUrl).then((r) => r.blob());
    const form = new FormData();
    form.append('file', blob, file.name);
    const saveRes = await fetch(
      `http://127.0.0.1:${localPort}/api/upload?senderName=${encodeURIComponent(file.senderName)}`,
      { method: 'POST', body: form }
    );
    if (!saveRes.ok) {
      throw new Error('Gagal menyimpan file ke penyimpanan HP.');
    }
    const payload = (await saveRes.json()) as {
      uploaded?: Array<{ downloadUrl?: string }>;
    };
    const dlPath = payload.uploaded?.[0]?.downloadUrl;
    if (!dlPath) {
      throw new Error('Gagal menyiapkan tautan file lokal HP.');
    }
    return `http://127.0.0.1:${localPort}${dlPath}`;
  }

  async function handleNativeDownload(file: SharedFileItem) {
    if (downloadingId === file.id) return;
    setDownloadingId(file.id);
    try {
      const href = buildDownloadHref(file);
      if (href.startsWith('blob:')) {
        await stageBlobOnNativeHost(href, file);
        onNotify?.(`${file.name} tersimpan di Downloads/HayyanDrop`);
      } else {
        const res = await downloadNativeFile(href, file.name);
        onNotify?.(`${res.filename} tersimpan di ${res.location}`);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Gagal mengunduh file ke HP.');
    } finally {
      setDownloadingId((prev) => (prev === file.id ? null : prev));
    }
  }

  async function handleNativeShareToWa(file: SharedFileItem) {
    if (sharingId === file.id) return;
    setSharingId(file.id);
    try {
      const href = buildDownloadHref(file);
      const httpUrl = href.startsWith('blob:')
        ? await stageBlobOnNativeHost(href, file)
        : href;
      await shareFileToNativeWhatsApp({
        url: httpUrl,
        filename: file.name,
        mimeType: file.mimeType
      });
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Gagal membagikan file ke WhatsApp.');
    } finally {
      setSharingId((prev) => (prev === file.id ? null : prev));
    }
  }

  async function handleMobileWebShareFile(file: SharedFileItem) {
    if (sharingId === file.id) return;
    setSharingId(file.id);
    try {
      const href = buildDownloadHref(file);
      const blob = await fetch(href).then((r) => {
        if (!r.ok) throw new Error('Gagal menyiapkan file.');
        return r.blob();
      });
      const webFile = new File([blob], file.name, {
        type: file.mimeType || blob.type || 'application/octet-stream'
      });
      if (navigator.canShare && !navigator.canShare({ files: [webFile] })) {
        onNotify?.('Browser ini tidak mendukung berbagi file langsung — silakan tekan Unduh.');
        return;
      }
      await navigator.share({
        title: file.name,
        files: [webFile]
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      onNotify?.(err instanceof Error ? err.message : 'Gagal membagikan file.');
    } finally {
      setSharingId((prev) => (prev === file.id ? null : prev));
    }
  }

  return (
    <div className="transfer-stage">
      <div
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <UploadCloud size={26} style={{ color: 'var(--accent-primary)' }} aria-hidden="true" />
        <div className="dropzone-title">
          {dragging ? 'Lepaskan untuk mengirim' : `Kirim ke ${targetName}`}
        </div>
        <div className="panel-kicker">
          Foto asli, video, dokumen, atau file apa saja tanpa kompresi
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="visually-hidden"
          onChange={handleInputChange}
          aria-label="Pilih banyak file untuk dikirim"
        />
        <input
          ref={mediaInputRef}
          type="file"
          multiple
          accept="image/*,video/*"
          className="visually-hidden"
          onChange={handleInputChange}
          aria-label="Pilih foto dan video untuk dikirim"
        />

        <div className="dropzone-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={uploading || waitingApproval}
            onClick={() => mediaInputRef.current?.click()}
          >
            <ImageIcon size={16} aria-hidden="true" />
            Foto & Video
          </button>
          <button
            type="button"
            className="btn"
            disabled={uploading || waitingApproval}
            onClick={() => fileInputRef.current?.click()}
          >
            <FileIcon size={16} aria-hidden="true" />
            Pilih File
          </button>
          {onOpenTimestampCamera && (
            <button
              type="button"
              className="btn btn-subtle"
              disabled={uploading || waitingApproval}
              onClick={onOpenTimestampCamera}
            >
              <Camera size={16} aria-hidden="true" />
              Kamera Timestamp
            </button>
          )}
        </div>
      </div>

      {waitingApproval && (
        <div className="transfer-progress-box" role="status" aria-live="polite">
          <div className="progress-header">
            <span>Menunggu Desktop memilih folder & menerima...</span>
            <span className="mono">Menunggu</span>
          </div>
          <progress
            className="tactile-progress"
            aria-label="Menunggu persetujuan Desktop"
          />
        </div>
      )}

      {uploading && uploadProgress && (
        <div className="transfer-progress-box" role="status" aria-live="polite">
          <div className="progress-header">
            <span>Mengirim file...</span>
            <span className="mono">
              {uploadProgress.percent}% • {formatSpeed(uploadProgress.speedBps)}
            </span>
          </div>
          <progress
            className="tactile-progress"
            max={100}
            value={uploadProgress.percent}
            aria-label="Progres pengiriman file"
          />
        </div>
      )}

      {isHost && downloadDir ? (
        <div className="folder-bar">
          <div className="folder-path-wrap">
            <span className="panel-kicker">Simpan ke:</span>
            <div className="folder-path mono" title={downloadDir}>
              {downloadDir}
            </div>
          </div>
          <div className="folder-actions">
            <button type="button" className="btn btn-subtle btn-sm" onClick={onPickFolder}>
              <FolderOpen size={14} aria-hidden="true" />
              Ubah
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onOpenFolderModal}
              aria-label="Ketik path folder manual"
            >
              Path
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onOpenFolderExplorer}
              aria-label="Buka folder simpan di Windows Explorer"
            >
              Buka
            </button>
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={Boolean(askBeforeReceive)}
              onClick={onToggleAskBeforeReceive}
            >
              {askBeforeReceive ? 'Tanya Lokasi: On' : 'Auto Simpan'}
            </button>
          </div>
        </div>
      ) : isHost && isNative ? (
        <p className="panel-kicker" style={{ margin: '10px 2px 0' }}>
          File masuk otomatis tersimpan di <span className="mono">Downloads/HayyanDrop</span>.
        </p>
      ) : null}

      <div className="ledger-section">
        <div className="panel-head" style={{ marginBottom: '8px' }}>
          <h3 className="panel-title" style={{ fontSize: '0.86rem' }}>
            File Sesi Ini ({files.length})
          </h3>
        </div>

        {files.length === 0 ? (
          <p className="panel-kicker" style={{ margin: '4px 0 0' }}>
            Belum ada file yang dikirim.
          </p>
        ) : (
          <ul className="ledger-list">
            {files.map((file) => (
              <li key={file.id} className="ledger-item">
                <div className="ledger-row">
                  <div className="ledger-file-main">
                    <div className="file-badge">
                      <FileCategoryIcon mimeType={file.mimeType} name={file.name} />
                    </div>
                    <div className="file-text-col">
                      <div className="file-title">{file.name}</div>
                      <div className="file-meta mono">
                        {formatBytes(file.size)} • {file.senderName}
                        {file.targetPeerName ? ` → ${file.targetPeerName}` : ''} •{' '}
                        {formatTime(file.createdAt)}
                      </div>
                    </div>
                  </div>

                  <div className="ledger-actions">
                    {isNative ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-subtle btn-sm"
                          disabled={downloadingId === file.id}
                          onClick={() => handleNativeDownload(file)}
                          aria-label={`Unduh ${file.name}`}
                        >
                          <Download size={14} aria-hidden="true" />
                          {downloadingId === file.id ? 'Menyimpan...' : 'Unduh'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-subtle btn-sm"
                          disabled={sharingId === file.id}
                          onClick={() => handleNativeShareToWa(file)}
                          aria-label={`Bagikan ${file.name} ke WhatsApp`}
                        >
                          <Share2 size={14} aria-hidden="true" />
                          {sharingId === file.id ? 'Menyiapkan...' : 'WA'}
                        </button>
                      </>
                    ) : (
                      <>
                        <a
                          href={buildDownloadHref(file)}
                          download={file.name}
                          className="btn btn-subtle btn-sm"
                          style={{ textDecoration: 'none' }}
                          aria-label={`Unduh ${file.name}`}
                        >
                          <Download size={14} aria-hidden="true" />
                          Unduh
                        </a>
                        {isMobileWebShare && (
                          <button
                            type="button"
                            className="btn btn-subtle btn-sm"
                            disabled={sharingId === file.id}
                            onClick={() => handleMobileWebShareFile(file)}
                            aria-label={`Bagikan ${file.name}`}
                          >
                            <Share2 size={14} aria-hidden="true" />
                            {sharingId === file.id ? 'Menyiapkan...' : 'Bagikan'}
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-icon"
                      onClick={() => onDeleteFile(file.id)}
                      aria-label={`Hapus ${file.name}`}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
