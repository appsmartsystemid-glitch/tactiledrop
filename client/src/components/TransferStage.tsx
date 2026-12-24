import { useRef, useState } from 'react';
import {
  Archive,
  Download,
  File as FileIcon,
  FileText,
  Film,
  FolderCog,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Send,
  Trash2,
  UploadCloud
} from 'lucide-react';
import type { SharedFileItem, UploadProgressEvent } from '../lib/api';
import { formatBytes, formatSpeed, formatTime } from '../lib/format';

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
  pickingFolder?: boolean;
  onToggleAskBeforeReceive: () => Promise<void>;
  onPickFolder: () => Promise<void> | void;
  onOpenFolderModal: () => void;
  onOpenFolderExplorer: () => Promise<void>;
  onUploadFiles: (files: File[]) => Promise<void>;
  onDeleteFile: (id: string) => Promise<void>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  mediaInputRef: React.RefObject<HTMLInputElement | null>;
}

function FileCategoryIcon({ mimeType, name }: { mimeType: string; name: string }) {
  const lower = name.toLowerCase();
  if (mimeType.startsWith('image/')) return <ImageIcon size={18} aria-hidden="true" />;
  if (mimeType.startsWith('video/')) return <Film size={18} aria-hidden="true" />;
  if (mimeType.startsWith('audio/')) return <Music size={18} aria-hidden="true" />;
  if (/\.(zip|rar|7z|tar|gz)$/.test(lower)) return <Archive size={18} aria-hidden="true" />;
  if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt)$/.test(lower)) {
    return <FileText size={18} aria-hidden="true" />;
  }
  return <FileIcon size={18} aria-hidden="true" />;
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
  pickingFolder,
  onToggleAskBeforeReceive,
  onPickFolder,
  onOpenFolderModal,
  onOpenFolderExplorer,
  onUploadFiles,
  onDeleteFile,
  fileInputRef,
  mediaInputRef
}: TransferStageProps) {
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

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
    const url = `${baseUrl}${file.downloadUrl}`;
    if (!token) return url;
    return `${url}?token=${encodeURIComponent(token)}`;
  }

  return (
    <section className="panel" aria-labelledby="transfer-heading">
      <div className="panel-head">
        <div>
          <h2 id="transfer-heading" className="panel-title">
            <Send size={18} aria-hidden="true" />
            Kirim File & Media ke {targetName}
          </h2>
          <span className="panel-kicker">
            Tarik & lepas file apa saja, atau pilih langsung dari galeri/folder
          </span>
        </div>
      </div>

      <div
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <UploadCloud size={30} style={{ color: 'var(--accent-primary)' }} aria-hidden="true" />
        <div style={{ fontWeight: 700, marginTop: '8px' }}>
          {dragging ? 'Lepaskan file untuk langsung mengirim' : 'Siap Mengirim Tanpa Kompresi'}
        </div>
        <div className="panel-kicker">
          Foto asli, video HD, dokumen, APK, hingga arsip besar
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
            disabled={uploading}
            onClick={() => mediaInputRef.current?.click()}
          >
            <ImageIcon size={16} aria-hidden="true" />
            Pilih Foto & Video
          </button>
          <button
            type="button"
            className="btn"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <FileIcon size={16} aria-hidden="true" />
            Pilih File Lainnya
          </button>
        </div>
      </div>

      {waitingApproval && (
        <div className="transfer-progress-box" role="status" aria-live="polite">
          <div className="progress-header">
            <span>Menunggu Desktop memilih folder & menerima file...</span>
            <span className="mono">Bluetooth Mode</span>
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

      {isHost && downloadDir && (
        <div className="folder-bar">
          <div className="folder-path-wrap">
            <span className="panel-kicker">Lokasi Simpan File Masuk (HP → Desktop)</span>
            <div className="folder-path mono" title={downloadDir}>
              {downloadDir}
            </div>
          </div>
          <div className="folder-actions">
            <button
              type="button"
              className="btn btn-subtle"
              disabled={pickingFolder}
              onClick={onPickFolder}
            >
              <FolderOpen size={15} aria-hidden="true" />
              {pickingFolder ? 'Membuka...' : 'Pilih Folder'}
            </button>
            <button type="button" className="btn" onClick={onOpenFolderModal}>
              <FolderCog size={15} aria-hidden="true" />
              Preset / Path
            </button>
            <button
              type="button"
              className="btn"
              onClick={onOpenFolderExplorer}
              aria-label="Buka folder simpan di Windows Explorer"
            >
              Buka
            </button>
            <button
              type="button"
              className="btn"
              aria-pressed={Boolean(askBeforeReceive)}
              onClick={onToggleAskBeforeReceive}
            >
              {askBeforeReceive ? 'Tanya Lokasi: Aktif' : 'Auto Simpan'}
            </button>
          </div>
        </div>
      )}

      <div style={{ marginTop: '18px' }}>
        <div className="panel-head" style={{ marginBottom: '8px' }}>
          <h3 className="panel-title" style={{ fontSize: '0.88rem' }}>
            Riwayat & File Siap Unduh ({files.length})
          </h3>
        </div>

        {files.length === 0 ? (
          <p className="panel-kicker" style={{ margin: '8px 0 0' }}>
            Belum ada file di sesi ini. Kirim dari HP atau Desktop untuk melihatnya di sini.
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
                    <div style={{ minWidth: 0 }}>
                      <div className="file-title">{file.name}</div>
                      <div className="file-meta mono">
                        {formatBytes(file.size)} • {file.senderName}
                        {file.targetPeerName ? ` → ${file.targetPeerName}` : ''} •{' '}
                        {formatTime(file.createdAt)}
                      </div>
                    </div>
                  </div>

                  <div className="ledger-actions">
                    <a
                      href={buildDownloadHref(file)}
                      download={file.name}
                      className="btn btn-subtle"
                      style={{ minBlockSize: '34px', padding: '5px 10px', textDecoration: 'none' }}
                      aria-label={`Unduh ${file.name}`}
                    >
                      <Download size={15} aria-hidden="true" />
                      Unduh
                    </a>
                    <button
                      type="button"
                      className="btn btn-icon"
                      style={{ minBlockSize: '34px', minInlineSize: '34px' }}
                      onClick={() => onDeleteFile(file.id)}
                      aria-label={`Hapus ${file.name}`}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
