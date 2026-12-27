import { Laptop, Radio, RefreshCw, Smartphone, Wifi } from 'lucide-react';
import type { RadarPeer, WebPeer } from '../lib/api';
import { normalizeLanIp, resolveVisibleOfflinePeers } from '../lib/format';

export interface SelectedTarget {
  kind: 'hub' | 'web-peer' | 'native-peer';
  id: string;
  name: string;
  url?: string;
}

interface RadarPanelProps {
  hostName: string;
  currentClientId: string;
  isHost: boolean;
  isNativeApp: boolean;
  nativeRunning: boolean;
  radarPeers: RadarPeer[];
  webPeers: WebPeer[];
  selfLanIp?: string | null;
  selectedTarget: SelectedTarget;
  onSelectTarget: (target: SelectedTarget) => void;
  onRefresh: () => void;
  onToggleNativeHost: () => void;
  onReturnToSelfHost?: () => void;
}

function PlatformIcon({ platform }: { platform: string }) {
  if (platform === 'android' || platform === 'ios') {
    return <Smartphone size={16} aria-hidden="true" />;
  }
  return <Laptop size={16} aria-hidden="true" />;
}

export function RadarPanel({
  hostName,
  currentClientId,
  isHost,
  isNativeApp,
  nativeRunning,
  radarPeers,
  webPeers,
  selfLanIp,
  selectedTarget,
  onSelectTarget,
  onRefresh,
  onToggleNativeHost,
  onReturnToSelfHost
}: RadarPanelProps) {
  const { webPeers: otherWebPeers, radarPeers: visibleRadarPeers } = resolveVisibleOfflinePeers({
    webPeers,
    radarPeers,
    currentClientId,
    selfLanIp
  });
  const totalNearby = visibleRadarPeers.length + otherWebPeers.length;

  return (
    <div aria-labelledby="radar-heading">
      <div className="panel-head">
        <div className="panel-head-text">
          <h2 id="radar-heading" className="panel-title">
            <Radio size={16} aria-hidden="true" />
            Tujuan Kirim
          </h2>
          <span className="panel-kicker">
            {totalNearby > 0
              ? `${totalNearby} perangkat lain di jaringan`
              : 'Siap di jaringan lokal'}
          </span>
        </div>

        <div className="panel-head-actions">
          {isNativeApp && !isHost && onReturnToSelfHost && (
            <button
              type="button"
              className="btn btn-subtle btn-sm"
              onClick={onReturnToSelfHost}
            >
              <Smartphone size={14} aria-hidden="true" />
              <span>HP Ini</span>
            </button>
          )}
          {isNativeApp && (
            <button
              type="button"
              className={`btn btn-sm ${nativeRunning ? 'btn-subtle' : 'btn-primary'}`}
              onClick={onToggleNativeHost}
              aria-pressed={nativeRunning}
            >
              <Wifi size={14} aria-hidden="true" />
              <span>{nativeRunning ? 'Receiver On' : 'Receiver Off'}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-icon"
            onClick={onRefresh}
            aria-label="Segarkan daftar perangkat"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <ul className="peer-list" aria-label="Daftar target transfer">
        <li>
          <button
            type="button"
            className="peer-item"
            aria-pressed={selectedTarget.kind === 'hub'}
            onClick={() =>
              onSelectTarget({
                kind: 'hub',
                id: 'hub',
                name: isHost ? 'Semua Perangkat' : hostName
              })
            }
          >
            <div className="peer-meta">
              <div className="peer-avatar">
                {isHost && isNativeApp ? (
                  <Smartphone size={16} aria-hidden="true" />
                ) : (
                  <Laptop size={16} aria-hidden="true" />
                )}
              </div>
              <div className="peer-text">
                <div className="peer-name">
                  {isHost ? 'Semua Perangkat' : hostName}
                </div>
                <div className="peer-sub">
                  {isHost ? 'Bagikan ke semua yang terhubung' : 'Kirim ke perangkat Hub ini'}
                </div>
              </div>
            </div>
            <span className="status-pill live">
              <span className="status-dot" aria-hidden="true" />
              Utama
            </span>
          </button>
        </li>

        {otherWebPeers.map((peer) => (
          <li key={`web-${peer.id}`}>
            <button
              type="button"
              className="peer-item"
              aria-pressed={selectedTarget.kind === 'web-peer' && selectedTarget.id === peer.id}
              onClick={() =>
                onSelectTarget({
                  kind: 'web-peer',
                  id: peer.id,
                  name: peer.name
                })
              }
            >
              <div className="peer-meta">
                <div className="peer-avatar">
                  <PlatformIcon platform={peer.platform} />
                </div>
                <div className="peer-text">
                  <div className="peer-name">{peer.name}</div>
                  <div className="peer-sub mono">{normalizeLanIp(peer.ip)}</div>
                </div>
              </div>
              <span className="status-pill live">Terhubung</span>
            </button>
          </li>
        ))}

        {visibleRadarPeers.map((peer) => (
          <li key={`native-${peer.deviceId}`}>
            <button
              type="button"
              className="peer-item"
              aria-pressed={
                selectedTarget.kind === 'native-peer' && selectedTarget.id === peer.deviceId
              }
              onClick={() =>
                onSelectTarget({
                  kind: 'native-peer',
                  id: peer.deviceId,
                  name: peer.name,
                  url: peer.url
                })
              }
            >
              <div className="peer-meta">
                <div className="peer-avatar">
                  <PlatformIcon platform={peer.platform} />
                </div>
                <div className="peer-text">
                  <div className="peer-name">{peer.name}</div>
                  <div className="peer-sub mono">
                    {peer.address}:{peer.port}
                  </div>
                </div>
              </div>
              <span className="status-pill live">Direct</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
