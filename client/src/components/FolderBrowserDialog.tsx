import { useEffect, useState } from 'react';
import { ArrowUp, Check, Folder, FolderPlus, HardDrive } from 'lucide-react';
import {
  browseHostDirs,
  createHostFolder,
  type BrowseDirsResponse,
  type FolderPreset
} from '../lib/api';

interface FolderBrowserDialogProps {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  baseUrl: string;
  hostToken?: string | null;
  initialDir: string;
  presets: FolderPreset[];
  onSelectFolder: (chosenPath: string) => Promise<void> | void;
  onFallbackNativePicker?: () => Promise<void>;
}

export function FolderBrowserDialog({
  dialogRef,
  baseUrl,
  hostToken,
  initialDir,
  presets,
  onSelectFolder,
  onFallbackNativePicker
}: FolderBrowserDialogProps) {
  const [listing, setListing] = useState<BrowseDirsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [error, setError] = useState('');

  async function navigate(targetPath?: string) {
    setLoading(true);
    setError('');
    try {
      const res = await browseHostDirs(baseUrl, targetPath, hostToken);
      setListing(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuka folder.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleToggle = () => {
      if (dialog.open) {
        setShowNewFolder(false);
        setNewFolderName('');
        navigate(initialDir || undefined);
      } else {
        dialog.returnValue = '';
      }
    };

    // Trigger load when showModal() opens this dialog via MutationObserver
    const observer = new MutationObserver(() => {
      if (dialog.open) handleToggle();
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  }, [baseUrl, dialogRef, initialDir]);

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!listing || !newFolderName.trim()) return;
    setError('');
    try {
      const { createdPath } = await createHostFolder(
        baseUrl,
        listing.currentPath,
        newFolderName.trim(),
        hostToken
      );
      setNewFolderName('');
      setShowNewFolder(false);
      await navigate(createdPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat folder.');
    }
  }

  async function handleConfirm() {
    if (!listing) return;
    setError('');
    try {
      await onSelectFolder(listing.currentPath);
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Folder tidak dapat digunakan.');
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="tactile-dialog tactile-dialog-wide"
      aria-labelledby="instant-folder-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
      }}
    >
      <h2 id="instant-folder-title" className="dialog-title">
        Pilih Folder Tujuan di Desktop
      </h2>

      {presets.length > 0 && (
        <div className="drive-chip-row" aria-label="Folder cepat">
          {presets.map((preset) => (
            <button
              key={preset.path}
              type="button"
              className="btn btn-chip"
              onClick={() => navigate(preset.path)}
            >
              {preset.label.replace(' / HayyanDrop', '')}
            </button>
          ))}
        </div>
      )}

      {listing && listing.drives.length > 1 && (
        <div className="drive-chip-row" aria-label="Daftar drive">
          {listing.drives.map((drive) => (
            <button
              key={drive}
              type="button"
              className="btn btn-chip mono"
              onClick={() => navigate(drive)}
            >
              <HardDrive size={13} aria-hidden="true" />
              {drive}
            </button>
          ))}
        </div>
      )}

      <div className="browser-toolbar">
        <button
          type="button"
          className="btn btn-icon"
          disabled={!listing?.parentPath || loading}
          onClick={() => listing?.parentPath && navigate(listing.parentPath)}
          aria-label="Naik satu folder"
        >
          <ArrowUp size={16} aria-hidden="true" />
        </button>
        <div className="browser-current-path mono" title={listing?.currentPath}>
          {listing?.currentPath ?? 'Memuat...'}
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => setShowNewFolder((v) => !v)}
          aria-label="Buat folder baru"
        >
          <FolderPlus size={16} aria-hidden="true" />
        </button>
      </div>

      {showNewFolder && (
        <form className="new-folder-row" onSubmit={handleCreateFolder}>
          <input
            type="text"
            className="dialog-input"
            style={{ margin: 0 }}
            placeholder="Nama folder baru..."
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            autoFocus
            maxLength={80}
          />
          <button type="submit" className="btn btn-primary">
            Buat
          </button>
        </form>
      )}

      <div className="dir-list-box" role="region" aria-label="Daftar subfolder">
        {loading && !listing ? (
          <div className="panel-kicker" style={{ padding: '12px' }}>
            Membaca folder...
          </div>
        ) : listing && listing.folders.length === 0 ? (
          <div className="panel-kicker" style={{ padding: '12px' }}>
            Tidak ada subfolder di dalam folder ini.
          </div>
        ) : (
          <ul className="dir-list">
            {(listing?.folders ?? []).map((folder) => (
              <li key={folder.path}>
                <button
                  type="button"
                  className="dir-row-btn"
                  onClick={() => navigate(folder.path)}
                >
                  <Folder size={16} style={{ color: 'var(--accent-primary)', flex: 'none' }} aria-hidden="true" />
                  <span className="dir-row-name">{folder.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && (
        <p style={{ color: 'var(--danger)', fontSize: '0.82rem', margin: '8px 0 0' }}>{error}</p>
      )}

      <div className="dialog-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        {onFallbackNativePicker ? (
          <button
            type="button"
            className="btn"
            style={{ fontSize: '0.78rem' }}
            onClick={async () => {
              dialogRef.current?.close();
              await onFallbackNativePicker();
            }}
          >
            Dialog Explorer Windows
          </button>
        ) : (
          <span />
        )}
        <div style={{ display: 'flex', gap: '8px' }}>
          <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
            Batal
          </button>
          <button
            type="button"
            className="btn btn-primary"
            autoFocus
            disabled={!listing}
            onClick={handleConfirm}
          >
            <Check size={16} aria-hidden="true" />
            Pilih Folder Ini
          </button>
        </div>
      </div>
    </dialog>
  );
}
