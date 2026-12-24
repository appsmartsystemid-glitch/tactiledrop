import { Laptop, Radio, RefreshCw, ScanLine, Smartphone, Wifi } from 'lucide-react';
import type { RadarPeer, WebPeer } from '../lib/api';

export interface SelectedTarget {
  kind: 'hub' | 'web-peer' | 'native-peer';
  id: string;
  name: string;
  url?: string;
}

interface RadarPanelProps {
  hostName: string;
  isHost: boolean;
  isNativeApp: boolean;
  nativeRunning: boolean;
  radarPeers: RadarPeer[];
  webPeers: WebPeer[];
  selectedTarget: SelectedTarget;
  onSelectTarget: (target: SelectedTarget) => void;
  onRefresh: () => void;
  onToggleNativeHost: () => void;
  onOpenConnectDialog: () => void;
  onOpenQrScanner?: () => void;
}

function PlatformIcon({ platform }: { platform: string }) {
  if (platform === 'android' || platform === 'ios') {
    return <Smartphone size={16} aria-hidden="true" />;
  }
  return <Laptop size={16} aria-hidden="true" />;
}

export function RadarPanel({
  hostName,
  isHost,
  isNativeApp,
  nativeRunning,
  radarPeers,
  webPeers,
  selectedTarget,
  onSelectTarget,
  onRefresh,
  onToggleNativeHost,
  onOpenConnectDialog,
  onOpenQrScanner
}: RadarPanelProps) {
  const totalNearby = radarPeers.length + webPeers.length;

  return (
    <div aria-labelledby="radar-heading">
      <div className="panel-head">
        <div>
          <h2 id="radar-heading" className="panel-title">
            <Radio size={16} aria-hidden="true" />
            Tujuan Kirim
          </h2>
          <span className="panel-kicker">
            {totalNearby > 0
              ? `${totalNearby} perangkat lain di jaringan`
              : 'Siap di Wi-Fi / Hotspot lokal'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onRefresh}
          aria-label="Segarkan daftar perangkat"
        >
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>

      {(isNativeApp || !isHost) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
          {onOpenQrScanner && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenQrScanner}>
              <ScanLine size={15} aria-hidden="true" />
              Scan QR Kamera
            </button>
          )}
          {isNativeApp && (
            <>
              <button type="button" className="btn btn-subtle btn-sm" onClick={onToggleNativeHost}>
                <Wifi size={15} aria-hidden="true" />
                {nativeRunning ? 'Matikan Receiver HP' : 'Aktifkan Receiver HP'}
              </button>
              <button type="button" className="btn btn-sm" onClick={onOpenConnectDialog}>
                Hubungkan IP
              </button>
            </>
          )}
        </div>
      )}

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
                <Laptop size={16} aria-hidden="true" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="peer-name">
                  {isHost ? 'Semua Perangkat (Hub)' : hostName}
                </div>
                <div className="peer-sub">
                  {isHost ? 'Dibagikan ke semua yang tersambung' : 'Kirim ke Desktop ini'}
                </div>
              </div>
            </div>
            <span className="status-pill live">
              <span className="status-dot" aria-hidden="true" />
              Utama
            </span>
          </button>
        </li>

        {webPeers.map((peer) => (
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
                <div style={{ minWidth: 0 }}>
                  <div className="peer-name">{peer.name}</div>
                  <div className="peer-sub mono">{peer.ip.replace('::ffff:', '')}</div>
                </div>
              </div>
              <span className="status-pill">HP</span>
            </button>
          </li>
        ))}

        {radarPeers.map((peer) => (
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
                <div style={{ minWidth: 0 }}>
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
