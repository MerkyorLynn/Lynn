import { useState, useEffect, useCallback, useRef } from 'react';
import { useStore } from '../../stores';
import { useI18n } from '../../hooks/use-i18n';
import { getWebSocket } from '../../services/websocket';
import styles from './InputArea.module.css';

const AUTO_COMPACT_THRESHOLD = 92;
const WARNING_THRESHOLD = 70;
const LOCAL_QWEN35_PROVIDER_ID = 'local-qwen35-9b-q4km-imatrix';
const LOCAL_QWEN35_MODEL_ID = 'qwen38-27b-coder390-q3-lynnstyle';

export function ContextRing() {
  const { t, locale } = useI18n();
  const zh = locale?.startsWith('zh');
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const status = useStore(s => s.liveCompact);
  const agentYuan = useStore(s => s.agentYuan);
  const isStreaming = useStore(s => s.isStreaming);
  const [tokens, setTokens] = useState<number | null>(null);
  const [contextWindow, setContextWindow] = useState<number | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [hovered, setHovered] = useState(false);
  const autoCompactFired = useRef(false);

  const storeContextTokens = useStore(s => s.contextTokens);
  const storeContextWindow = useStore(s => s.contextWindow);
  const storeContextPercent = useStore(s => s.contextPercent);
  const currentSessionPath = useStore(s => s.currentSessionPath);
  const live = status?.enabled && status.sessionPath === currentSessionPath ? status : null;
  useEffect(() => { setOpen(false); }, [currentSessionPath]);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  function control(action: string, preset?: string) {
    const ws = getWebSocket();
    if (ws?.readyState === WebSocket.OPEN && currentSessionPath)
      ws.send(JSON.stringify({ type: 'live_compact', sessionPath: currentSessionPath, action, preset }));
  }
  const storeCompacting = useStore(s => currentSessionPath ? s.compactingSessions.includes(currentSessionPath) : false);
  const composerText = useStore(s => s.composerText);
  const currentModel = useStore(s => s.currentModel);
  const isLocalQwen35 =
    currentModel?.provider === LOCAL_QWEN35_PROVIDER_ID &&
    (currentModel?.id === LOCAL_QWEN35_MODEL_ID || currentModel?.id === 'qwen38-27b-efficientthink-q2-lynnstyle');

  useEffect(() => {
    if (storeContextTokens != null) {
      setTokens(storeContextTokens);
      setContextWindow(storeContextWindow);
      setPercent(storeContextPercent);
    } else {
      setTokens(null);
      autoCompactFired.current = false;
    }
    setCompacting(storeCompacting);
  }, [storeContextTokens, storeContextWindow, storeContextPercent, storeCompacting]);

  // Auto-compact when approaching limit
  useEffect(() => {
    const pct = percent ?? 0;
    if (
      !live && pct >= AUTO_COMPACT_THRESHOLD &&
      !compacting &&
      !autoCompactFired.current &&
      !isStreaming &&
      !composerText.trim() &&
      !isLocalQwen35
    ) {
      autoCompactFired.current = true;
      const ws = getWebSocket();
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'compact' }));
      }
    }
    if (pct < WARNING_THRESHOLD) {
      autoCompactFired.current = false;
    }
  }, [live, percent, compacting, isStreaming, composerText, isLocalQwen35]);

  const handleClick = useCallback(() => {
    if (compacting || isStreaming) return;
    setOpen(false);
    const ws = getWebSocket();
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'compact', sessionPath: currentSessionPath }));
    }
  }, [compacting, currentSessionPath, isStreaming]);

  const pct = percent ?? 0;
  if (tokens == null) return null;

  const r = 6;
  const sw = 2.5;
  const size = (r + sw) * 2;
  const center = size / 2;
  const circumference = 2 * Math.PI * r;
  const strokeDashoffset = circumference * (1 - Math.min(pct, 100) / 100);
  const yuan = agentYuan || 'hanako';

  const tokensK = (tokens / 1000).toFixed(1);
  const windowK = contextWindow != null ? Math.round(contextWindow / 1000) : 0;

  // Warning colors
  const isWarning = pct >= WARNING_THRESHOLD;
  const isCritical = pct >= AUTO_COMPACT_THRESHOLD;
  const ringColor = isCritical ? 'var(--coral, #da6f6f)' : isWarning ? '#d4a043' : 'var(--ring-fg)';

  return (
    <span ref={wrap} className={styles['context-ring-wrap']}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        className={`${styles['context-ring']}${compacting ? ` ${styles.compacting}` : ''}${isWarning ? ` ${styles['context-ring-warning']}` : ''}`}
        data-yuan={yuan}
        aria-label={live ? 'Live Compact' : undefined}
        aria-expanded={live ? open : undefined}
        onClick={live ? () => setOpen(!open) : handleClick}
        disabled={compacting}
        title={`${tokensK}k / ${windowK}k`}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle cx={center} cy={center} r={r} fill="none" stroke="var(--ring-bg)" strokeWidth={sw} />
          <circle
            cx={center} cy={center} r={r}
            fill="none"
            stroke={ringColor}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            transform={`rotate(-90 ${center} ${center})`}
            className={styles['context-ring-progress']}
          />
        </svg>
        <span className={styles['context-ring-label']}>{tokensK}k</span>
      </button>
      {open && live && (
        <div role="dialog" aria-label="Live Compact" className={styles['live-panel']}>
          <strong>Live Compact · {live.frozen ? (zh ? '已冻结' : 'Frozen') : live.preset}</strong>
          <div>{tokensK}k / {windowK}k · {zh ? '峰值' : 'Peak'} {(live.peakTokens / 1000).toFixed(1)}k</div>
          <div>{zh ? '估算节省' : 'Saved'} ~{live.savedTokens.toLocaleString()} tokens</div>
          <div>{zh ? '缓存命中' : 'Cache hit'} {live.cacheHitRate == null ? '—' : (100 * live.cacheHitRate).toFixed(1) + '%'}</div>
          <div>{zh ? '卸载' : 'Offloads'} {live.offloads} · {zh ? '折叠' : 'Folds'} {live.folds} · {zh ? '小切' : 'Cuts'} {live.cuts} · {zh ? '应急' : 'Brakes'} {live.emergency}</div>
          <div>τ {live.tau.toFixed(1)} · q {live.offload_q.toFixed(2)} · {zh ? '快照' : 'Snapshots'} {live.snapshots}</div>
          <div>{zh ? '卸载回读' : 'Rereads'} {live.rereads} · {zh ? '归档回访' : 'Archive visits'} {live.archiveVisits}</div>
          {live.warning && <div role="status">{live.warning}</div>}
          <select aria-label={zh ? '压缩预设' : 'Preset'} value={live.preset} onChange={e => control('preset', e.target.value)}>
            {['latest', 'paper-v1', 'experimental'].map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <button type="button" onClick={() => control(live.frozen ? 'unfreeze' : 'freeze')}>
            {live.frozen ? (zh ? '恢复实时管理' : 'Unfreeze') : (zh ? '冻结当前状态' : 'Freeze')}
          </button>
          <button type="button" disabled={isStreaming || compacting} onClick={handleClick}>
            {zh ? '保存快照并手动压缩' : 'Snapshot and compact'}
          </button>
        </div>
      )}
      {hovered && !open && (
        <div className={styles['context-ring-tooltip']}>
          <div>{tokensK}k / {windowK}k tokens ({Math.round(pct)}%)</div>
          {isWarning && !isCritical && <div style={{ color: '#d4a043' }}>{t('input.contextWarning') || 'Context getting full'}</div>}
          {live && <div>Live Compact · {live.frozen ? (zh ? "已冻结" : "Frozen") : live.preset}</div>}
          {!live && isCritical && <div style={{ color: 'var(--coral, #da6f6f)' }}>{t('input.contextCritical') || 'Auto-compacting...'}</div>}
        </div>
      )}
    </span>
  );
}
