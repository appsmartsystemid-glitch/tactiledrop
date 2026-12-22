import { Laptop, Radio, RefreshCw, Smartphone, Wifi } from 'lucide-react';
import type { RadarPeer, WebPeer } from '../lib/api';

export interface SelectedTarget {
  kind: 'hub' | 'web-peer' | 'native-peer';
  id: string;
  name: string;
  url?: string;
}

interface RadarPanelProps {
  myDeviceName: string;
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
}

function PlatformIcon({ platform }: { platform: string }) {
  if (platform === 'android' || platform === 'ios') {
    return <Smartphone size={17} aria-hidden="true" />;
  }
  return <Laptop size={17} aria-hidden="true" />;
}

export function RadarPanel({
  myDeviceName,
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
  onOpenConnectDialog
}: RadarPanelProps) {
  const totalNearby = radarPeers.length + webPeers.length;

  return (
    <section className="panel" aria-labelledby="radar-heading">
      <div className="panel-head">
        <div>
          <h2 id="radar-heading" className="panel-title">
            <Radio size={18} aria-hidden="true" />
            Radar Perangkat Sekitar
          </h2>
          <span className="panel-kicker">
            {totalNearby > 0
              ? `${totalNearby} perangkat aktif di Wi-Fi / Hotspot`
              : 'Menunggu perangkat di jaringan lokal yang sama'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-icon"
          onClick={onRefresh}
          aria-label="Segarkan radar perangkat"
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="radar-stage">
        <div className="radar-rings" aria-hidden="true">
          <div className="radar-ring r1" />
          <div className="radar-ring r2" />
          <div className="radar-ring r3" />
          <div className="radar-pulse" />
          <div className="radar-core">
            <span className="radar-core-name">{myDeviceName}</span>
            <span className="radar-core-sub mono">
              {isHost ? 'HOST AKTIF' : 'TERHUBUNG KE HUB'}
            </span>
          </div>
        </div>
      </div>

      {isNativeApp && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            marginBottom: '12px'
          }}
        >
          <button type="button" className="btn btn-primary" onClick={onToggleNativeHost}>
            <Wifi size={16} aria-hidden="true" />
            {nativeRunning ? 'Matikan Receiver HP' : 'Aktifkan Receiver HP (Offline)'}
          </button>
          <button type="button" className="btn" onClick={onOpenConnectDialog}>
            Hubungkan ke IP Lain
          </button>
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
                name: isHost ? 'Semua Perangkat (Hub Bersama)' : hostName
              })
            }
          >
            <div className="peer-meta">
              <div className="peer-avatar">
                <Laptop size={17} aria-hidden="true" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="peer-name">
                  {isHost ? 'Semua Perangkat & Desktop Ini' : `${hostName} (Desktop Hub)`}
                </div>
                <div className="peer-sub">
                  {isHost
                    ? 'File tampil untuk semua HP yang tersambung'
                    : 'Kirim langsung ke folder Desktop'}
                </div>
              </div>
            </div>
            <span className="pill-badge live">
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
                  <div className="peer-sub mono">Web Peer • {peer.ip.replace('::ffff:', '')}</div>
                </div>
              </div>
              <span className="pill-badge">HP/Browser</span>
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
                    UDP Radar • {peer.address}:{peer.port}
                  </div>
                </div>
              </div>
              <span className="pill-badge live">Direct</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
