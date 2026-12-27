import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Send,
  Share2,
  Trash2
} from 'lucide-react';
import type { TextClipItem } from '../lib/api';
import { copyTextSafely, formatTime } from '../lib/format';
import { shareTextToWhatsApp } from '../lib/nativeBridge';

interface WaClipboardCardProps {
  clips: TextClipItem[];
  targetName: string;
  sending: boolean;
  injectedDraft?: { key: number; text: string } | null;
  onSendText: (text: string) => Promise<void | boolean>;
  onDeleteClip: (id: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function WaClipboardCard({
  clips,
  targetName,
  sending,
  injectedDraft,
  onSendText,
  onDeleteClip,
  onNotify
}: WaClipboardCardProps) {
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (injectedDraft && injectedDraft.text) {
      setDraft(injectedDraft.text);
      textareaRef.current?.focus();
    }
  }, [injectedDraft]);

  async function handlePasteFromWa() {
    try {
      if (navigator.clipboard?.readText) {
        const clipboardValue = await navigator.clipboard.readText();
        if (clipboardValue.trim()) {
          setDraft(clipboardValue);
          onNotify('Teks dari clipboard ditempel.');
          return;
        }
      }
    } catch {
      // Browser on HTTP LAN may require manual paste into focused textarea
    }
    textareaRef.current?.focus();
    onNotify('Tekan Tempel / Ctrl+V pada kotak teks untuk menempel copy-an WA.');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned) return;
    await onSendText(cleaned);
    setDraft('');
  }

  async function handleCopyClip(clip: TextClipItem) {
    const ok = await copyTextSafely(clip.text);
    if (ok) {
      setCopiedId(clip.id);
      onNotify('Teks disalin.');
      setTimeout(() => setCopiedId((prev) => (prev === clip.id ? null : prev)), 1800);
    } else {
      onNotify('Gagal menyalin otomatis.');
    }
  }

  async function handleShareClipToWa(clip: TextClipItem) {
    try {
      const res = await shareTextToWhatsApp(clip.text);
      if (res.mode === 'web') {
        onNotify(
          res.truncated
            ? 'Teks terlalu panjang untuk tautan WA — teks lengkap disalin ke clipboard.'
            : 'Membuka WhatsApp...'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membagikan teks ke WhatsApp.');
    }
  }

  return (
    <div className="wa-stage">
      <form className="composer-card" onSubmit={handleSubmit}>
        <label htmlFor="wa-text-input" className="panel-kicker" style={{ display: 'block', marginBottom: '8px' }}>
          Kirim teks, link, atau catatan ke {targetName}
        </label>
        <textarea
          ref={textareaRef}
          id="wa-text-input"
          className="wa-textarea"
          placeholder="Tempel teks hasil copy dari WhatsApp di sini..."
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={100_000}
        />

        <div className="wa-actions">
          <button type="button" className="btn btn-subtle btn-sm" onClick={handlePasteFromWa}>
            <ClipboardPaste size={15} aria-hidden="true" />
            Tempel Clipboard
          </button>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={sending || !draft.trim()}
          >
            <Send size={15} aria-hidden="true" />
            {sending ? 'Mengirim...' : 'Kirim Teks'}
          </button>
        </div>
      </form>

      {clips.length > 0 ? (
        <ul className="clip-list" aria-label="Riwayat teks copy-paste">
          {clips.map((clip) => (
            <li key={clip.id} className="clip-card">
              <div className="clip-header">
                <span className="file-meta clip-sender-meta">
                  <strong>{clip.senderName}</strong> • {formatTime(clip.createdAt)}
                </span>
                <div className="ledger-actions">
                  <button
                    type="button"
                    className="btn btn-subtle btn-sm"
                    onClick={() => handleCopyClip(clip)}
                    aria-label={`Salin teks dari ${clip.senderName}`}
                  >
                    {copiedId === clip.id ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                    {copiedId === clip.id ? 'Tersalin' : 'Salin'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-subtle btn-sm"
                    onClick={() => handleShareClipToWa(clip)}
                    aria-label={`Kirim teks dari ${clip.senderName} ke WhatsApp`}
                  >
                    <Share2 size={14} aria-hidden="true" />
                    WA
                  </button>
                  <button
                    type="button"
                    className="btn btn-icon"
                    onClick={() => onDeleteClip(clip.id)}
                    aria-label="Hapus teks ini"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <pre className="clip-body">{clip.text}</pre>

              {clip.links.length > 0 && (
                <div className="link-chips">
                  {clip.links.map((url) => (
                    <a
                      key={url}
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link-chip"
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      {url}
                    </a>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="panel-kicker" style={{ margin: '14px 2px 0' }}>
          Belum ada teks yang dibagikan di sesi ini.
        </p>
      )}
    </div>
  );
}
