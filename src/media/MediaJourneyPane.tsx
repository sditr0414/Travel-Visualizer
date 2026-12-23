import { Film, ImageOff, ImagePlus, Play } from 'lucide-react';
import { videoTargetTime } from './video-sync';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { dayMarkerCueFromId } from './day-markers';
import { sceneTransitionDurationMs, transitSceneTransitionDurationMs } from './scene-transition';
import type { JourneyMedia, MobilityClass } from '../types';
import { MOVEMENT_VISUALS } from '../domain/movement-presentation';
import type { JourneySummaryData } from '../domain/journey-summary';
import { JourneySummary } from '../ui/JourneySummary';

interface Props {
  summary?: JourneySummaryData | null;
  media: JourneyMedia[];
  activeId: string | null;
  playing?: boolean;
  elapsedSec?: number;
  videoMode: 'THUMBNAIL' | 'PLAY';
  videoMuted: boolean;
  photoDisplaySec: number;
  mobilityClass: MobilityClass;
  movementLabel?: string;
  movementDate: string;
  movementSpeed: string;
  movementDistance?: string | null;
  originCity: string | null;
  destinationCity: string | null;
  placeName: string | null;
  onFiles: (files: FileList) => void;
  emptyDescription?: string;
  onOpenLibrary?: () => void;
}

type SceneDescriptor =
  | { kind: 'summary'; key: 'summary'; summary: JourneySummaryData }
  | { kind: 'photo'; key: string; item: JourneyMedia; place: string; url: string | null; video?: HTMLVideoElement }
  | { kind: 'day'; key: string; dayKey: string; dayNumber: number }
  | { kind: 'transit'; key: string; mobilityClass: MobilityClass; movementLabel?: string; movementDate: string; movementSpeed: string; movementDistance?: string | null; originCity: string | null; destinationCity: string | null }
  | { kind: 'empty'; key: 'empty' };

type AssetPreloadStatus = 'loading' | 'ready' | 'error';

interface PreloadedAsset {
  status: AssetPreloadStatus;
  url: string;
  video?: HTMLVideoElement;
}

interface SceneTransitionState {
  currentScene: SceneDescriptor;
  previousScenes: { scene: SceneDescriptor; transitionMs: number }[];
  transitionMs: number;
}

interface PreloadHandle {
  signature: string;
  cleanup: () => void;
}

const MEDIA_PRELOAD_AHEAD = 4;
const MEDIA_PRELOAD_TIMEOUT_MS = 6000;

export function MediaJourneyPane({ summary, media, activeId, playing = false, elapsedSec = 0, videoMode, videoMuted, photoDisplaySec, mobilityClass, movementLabel, movementDate, movementSpeed, movementDistance, originCity, destinationCity, placeName, onFiles, emptyDescription, onOpenLibrary }: Props) {
  const dayCue = useMemo(() => dayMarkerCueFromId(activeId), [activeId]);
  const byId = useMemo(() => new Map(media.map(item => [item.id, item])), [media]);
  const active = dayCue || !activeId ? null : byId.get(activeId) ?? null;
  const preloadedAssets = useMediaPreload(media, activeId, videoMode);
  const activeAsset = active ? preloadedAssets[active.id] : undefined;
  const desiredScene = useMemo<SceneDescriptor>(() => {
    if (summary) return { kind: 'summary', key: 'summary', summary };
    if (dayCue && activeId) {
      return {
        kind: 'day',
        key: activeId,
        dayKey: dayCue.dayKey,
        dayNumber: dayCue.dayNumber
      };
    }
    if (active) {
      return {
        kind: 'photo',
        key: `photo:${active.id}`,
        item: active,
        place: formatPhotoPlace(placeName, originCity, destinationCity),
        url: activeAsset?.url ?? localSource(active),
        video: activeAsset?.video
      };
    }
    if (media.length) {
      return {
        kind: 'transit',
        key: `transit:${mobilityClass}`,
        mobilityClass,
        movementLabel,
        movementDate,
        movementSpeed,
        movementDistance,
        originCity,
        destinationCity
      };
    }
    return { kind: 'empty', key: 'empty' };
  }, [summary, active, activeAsset?.url, activeAsset?.video, activeId, dayCue, destinationCity, media.length, mobilityClass, movementLabel, movementDate, movementSpeed, movementDistance, originCity, placeName]);
  const canEnterScene = desiredScene.kind !== 'photo' || activeAsset?.status === 'ready' || activeAsset?.status === 'error';
  const { currentScene, previousScenes, transitionMs, removePrevious } = useSceneTransition(desiredScene, photoDisplaySec, canEnterScene);
  const style = { '--scene-transition-ms': `${transitionMs}ms` } as CSSProperties;
  const buffering = desiredScene.kind === 'photo' && desiredScene.key !== currentScene.key;

  return (
    <aside className="media-journey-pane" aria-label="사진 여정">
      <div
        className="media-scene-stack"
        style={style}
        data-transition-ms={transitionMs}
        data-media-buffering={buffering ? 'true' : 'false'}
        aria-live="polite"
      >
        {buffering && <span className="media-buffering" role="status">사진·영상 준비 중…</span>}
        {[...previousScenes, { scene: currentScene, transitionMs }].map(({ scene, transitionMs: duration }) => {
          const current = scene.key === currentScene.key;
          // The outgoing video stays visible while the next layer is prepared.
          // Do not rewind it using the incoming scene's elapsed time.
          const activeLayer = current && scene.key === desiredScene.key;
          return <SceneLayer key={scene.key} sceneKey={scene.key} current={current} duration={duration} onExit={removePrevious}>
            <SceneContent playing={activeLayer && playing} elapsedSec={activeLayer ? elapsedSec : Number.NaN} scene={scene} videoMode={videoMode} videoMuted={current ? videoMuted : true} onFiles={onFiles} emptyDescription={emptyDescription} onOpenLibrary={onOpenLibrary} />
          </SceneLayer>;
        })}
      </div>
    </aside>
  );
}

// Keep keyed layers alive until their own fade finishes. Rapid A → B → A seeks
// reverse from the visible opacity instead of restarting CSS keyframes at 0/1.
function SceneLayer({ sceneKey, current, duration, onExit, children }: {
  sceneKey: string; current: boolean; duration: number; onExit: (key: string) => void; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const ms = reduced ? 0 : duration;
    const from = getComputedStyle(node);
    const opacity = current ? '1' : '0';
    const transform = current ? 'scale(1)' : 'scale(.992)';
    const animation = ms > 0 ? node.animate?.([
      { opacity: from.opacity, transform: from.transform },
      { opacity, transform }
    ], { duration: ms, easing: current ? 'cubic-bezier(.22,.72,.18,1)' : 'cubic-bezier(.35,0,.24,1)', fill: 'forwards' }) : undefined;
    if (!animation) { node.style.opacity = opacity; node.style.transform = transform; }
    const timer = !current ? window.setTimeout(() => onExit(sceneKey), ms + (ms > 0 ? 60 : 0)) : undefined;
    return () => {
      // Capture before cancellation so role changes and interrupted fades start
      // from exactly what was visible on the preceding frame.
      const visible = getComputedStyle(node);
      node.style.opacity = visible.opacity;
      node.style.transform = visible.transform;
      animation?.cancel();
      window.clearTimeout(timer);
    };
  }, [current, duration, onExit, sceneKey]);
  return <div ref={ref} className={`media-scene-layer ${current ? 'is-current' : 'is-previous'}`}
    style={{ animation: 'none', opacity: 0 }} aria-hidden={current ? undefined : true} inert={!current}>{children}</div>;
}

function SceneContent({ scene, videoMode, videoMuted, onFiles, playing, elapsedSec, emptyDescription, onOpenLibrary }: { emptyDescription?: string; onOpenLibrary?: () => void; playing: boolean; elapsedSec: number; scene: SceneDescriptor; videoMode: Props['videoMode']; videoMuted: boolean; onFiles: Props['onFiles'] }) {
  if (scene.kind === 'summary') return <JourneySummary summary={scene.summary} />;
  if (scene.kind === 'photo') {
    return <PhotoScene playing={playing} elapsedSec={elapsedSec} item={scene.item} place={scene.place} preloadedUrl={scene.url} preparedVideo={scene.video} videoMode={videoMode} videoMuted={videoMuted} />;
  }
  if (scene.kind === 'day') {
    const formatted = formatDayMarker(scene.dayKey);
    return (
      <div className="media-day-marker" data-day-number={scene.dayNumber}>
        <span>여행 {scene.dayNumber}일차</span>
        <time dateTime={scene.dayKey}>{formatted.date}</time>
        <strong>{formatted.weekday}</strong>
      </div>
    );
  }
  if (scene.kind === 'transit') {
    const movement = MOVEMENT_VISUALS[scene.mobilityClass];
    return (
      <div className="media-transit">
        <span className="movement-pictogram" data-mobility={scene.mobilityClass} aria-hidden="true">{movement.icon}</span>
        <div className="movement-primary">
          <time className="movement-date">{scene.movementDate}</time>
          <div className="movement-metrics">{scene.movementSpeed && <span className="movement-speed">{scene.movementSpeed}</span>}{scene.movementDistance != null && <span className="movement-distance" title="이동거리">{scene.movementDistance}</span>}</div>
        </div>
        <strong className="movement-mode">{scene.movementLabel ?? movement.label}</strong>
        {scene.originCity && scene.destinationCity && scene.originCity !== scene.destinationCity && (
          <div className="movement-route" aria-label={`출발 ${scene.originCity}, 도착 ${scene.destinationCity}`}>
            <span>{scene.originCity}</span><span aria-hidden="true">→</span><span>{scene.destinationCity}</span>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="media-empty">
      <span><ImagePlus size={24} /></span>
      <strong>{onOpenLibrary ? '감상할 사진을 선택해 주세요' : '여행에 사진을 더해보세요'}</strong>
      <p>{emptyDescription ?? '사진과 영상을 선택하면 촬영 시각에 맞춰 여행 경로에 연결합니다.'}</p>
      {onOpenLibrary ? <button type="button" className="media-import-action" onClick={onOpenLibrary}>사진 목록 열기</button> : <label className="media-import-action">사진·영상 선택<input type="file" accept="image/*,video/*,.heic,.heif" multiple onChange={event => { if (event.currentTarget.files) onFiles(event.currentTarget.files); event.currentTarget.value = ''; }} /></label>}
    </div>
  );
}

function PhotoScene({ item, place, preloadedUrl, preparedVideo, videoMode, videoMuted, playing, elapsedSec }: { playing: boolean; elapsedSec: number; item: JourneyMedia; place: string; preloadedUrl: string | null; preparedVideo?: HTMLVideoElement; videoMode: Props['videoMode']; videoMuted: boolean }) {
  const fallbackObjectUrl = useMemo(() => {
    if (preloadedUrl || item.sourceUrl || !item.file || typeof URL.createObjectURL !== 'function') return null;
    return URL.createObjectURL(item.file);
  }, [item.file, item.sourceUrl, preloadedUrl]);
  const url = preloadedUrl ?? localSource(item) ?? fallbackObjectUrl;

  useEffect(() => () => {
    if (fallbackObjectUrl) URL.revokeObjectURL(fallbackObjectUrl);
  }, [fallbackObjectUrl]);

  return (
    <article className="media-card">
      <div className="media-frame">
        {url && <MediaAsset key={url} preparedVideo={preparedVideo} playing={playing} elapsedSec={elapsedSec} item={item} url={url} videoMode={videoMode} videoMuted={videoMuted} />}
        {item.kind === 'video' && videoMode === 'THUMBNAIL' && <span className="video-badge"><Film size={15} /> 첫 화면</span>}
      </div>
      <footer className="media-caption">
        <span className="media-caption-place">{place}</span>
        <time className="media-caption-date" dateTime={new Date(item.takenMs).toISOString()}>{formatMediaDate(item.takenMs)}</time>
      </footer>
    </article>
  );
}

function MediaAsset({ item, url, preparedVideo, videoMode, videoMuted, playing, elapsedSec }: { item: JourneyMedia; url: string; preparedVideo?: HTMLVideoElement; videoMode: Props['videoMode']; videoMuted: boolean; playing: boolean; elapsedSec: number }) {
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hostRef = useRef<HTMLSpanElement>(null);
  // Use the already decoded element on first entry. A late preload must
  // never replace a video that is already playing. Retry uses a fresh node.
  const [prepared, setPrepared] = useState(preparedVideo);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!prepared || !host || failed) return;
    const fail = () => setFailed(true);
    prepared.setAttribute('aria-label', item.title);
    prepared.addEventListener('error', fail);
    host.appendChild(prepared);
    videoRef.current = prepared;
    return () => {
      prepared.removeEventListener('error', fail);
      prepared.pause();
      prepared.remove();
      videoRef.current = null;
    };
  }, [prepared, item.title, failed]);
  useLayoutEffect(() => {
    if (videoRef.current) videoRef.current.muted = videoMuted;
  }, [prepared, videoMuted]);
  const playRequested = playing && videoMode === 'PLAY';
  const playIntent = useRef(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || item.kind !== 'video') return;
    let cancelled = false;
    let requesting = false;
    playIntent.current = playRequested;
    const synchronize = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : Infinity;
      const target = videoTargetTime(elapsedSec, duration, videoMode, video.currentTime);
      // On pause, keep the decoded frame if it trails the clock by only
      // a few frames. A tiny forward seek can force decoding a whole GOP.
      // Explicit scrubbing while paused and backward seeks stay precise.
      const pausing = !playRequested && !video.paused && target > video.currentTime;
      const tolerance = playRequested ? 0.45 : pausing ? 0.15 : 0.04;
      if (video.readyState >= 1 && Math.abs(video.currentTime - target) > tolerance) video.currentTime = target;
      if (!playRequested || elapsedSec >= duration) video.pause();
      else if (video.paused && !blocked && !requesting) {
        requesting = true;
        void video.play().then(() => {
          // A new effect/scene may have paused this element while play was pending.
          if (cancelled && !playIntent.current) video.pause();
        }).catch((error: unknown) => {
          if (!cancelled && error instanceof DOMException && error.name === 'NotAllowedError') setBlocked(true);
        }).finally(() => { requesting = false; });
      }
    };
    synchronize();
    video.addEventListener('loadedmetadata', synchronize);
    video.addEventListener('loadeddata', synchronize);
    return () => {
      cancelled = true;
      playIntent.current = false;
      video.removeEventListener('loadedmetadata', synchronize);
      video.removeEventListener('loadeddata', synchronize);
    };
  }, [item.kind, url, videoMode, videoMuted, playRequested, elapsedSec, blocked, failed]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || failed) return;
    const fail = () => { video.pause(); setFailed(true); };
    const timer = window.setTimeout(() => {
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) fail();
    }, 12000);
    return () => window.clearTimeout(timer);
  }, [failed, url]);

  if (failed) return <div className="media-load-error" role="status"><ImageOff size={24} /><strong>이 파일을 표시할 수 없어요</strong><span>지원되지 않는 형식이거나 파일을 읽을 수 없습니다. 사진은 JPEG·PNG, 영상은 H.264 MP4 등 브라우저에서 재생되는 형식으로 변환한 사본을 선택해 주세요. HEVC 영상은 브라우저에 따라 소리만 나오거나 화면이 없을 수 있습니다.</span>
    {item.kind === 'video' && localSource(item) && <span>사진 목록에서 이 영상의 ‘호환 사본’을 선택하면 첫 5초를 변환해 볼 수 있습니다.</span>}
    <button type="button" className="text-button" onClick={() => { setPrepared(undefined); setBlocked(false); setFailed(false); }}>다시 불러오기</button></div>;
  return item.kind === 'image'
    ? <img src={url} alt={item.title} decoding="async" onError={() => setFailed(true)} />
    : <>{prepared ? <span ref={hostRef} style={{ display: 'contents' }} /> : <video ref={videoRef} src={url} aria-label={item.title} muted={videoMuted} playsInline preload="auto" onLoadedData={event => {
        // Some browsers decode the audio track of HEVC MP4s without reporting a
        // media error, even though no video frame can be displayed.
        if (!event.currentTarget.videoWidth || !event.currentTarget.videoHeight) {
          event.currentTarget.pause();
          setFailed(true);
        }
      }} onError={() => setFailed(true)} />}
      {blocked && playRequested && <button className="video-play-prompt" type="button" onClick={() => {
        const video = videoRef.current;
        if (video) void video.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
      }}><Play size={18} />영상 재생 허용</button>}</>;
}

function useMediaPreload(
  media: JourneyMedia[],
  activeId: string | null,
  videoMode: Props['videoMode']
): Record<string, PreloadedAsset> {
  const [assets, setAssets] = useState<Record<string, PreloadedAsset>>({});
  const handlesRef = useRef(new Map<string, PreloadHandle>());
  const lastActiveIdRef = useRef<string | null>(null);

  const ordered = useMemo(() => [...media].sort((left, right) =>
    left.playbackSec - right.playbackSec || left.takenMs - right.takenMs), [media]);
  useEffect(() => {
    const activeIndex = activeId ? ordered.findIndex(item => item.id === activeId) : -1;
    if (activeIndex >= 0) lastActiveIdRef.current = activeId;
    const lastActiveIndex = lastActiveIdRef.current
      ? ordered.findIndex(item => item.id === lastActiveIdRef.current)
      : -1;
    if (lastActiveIdRef.current && lastActiveIndex < 0) lastActiveIdRef.current = null;

    const startIndex = activeIndex >= 0
      ? activeIndex
      : lastActiveIndex >= 0 ? lastActiveIndex + 1 : 0;
    const candidates = ordered.slice(startIndex, startIndex + MEDIA_PRELOAD_AHEAD + 1);
    const keepIds = new Set(candidates.map(item => item.id));

    for (const [id, handle] of handlesRef.current) {
      if (keepIds.has(id)) continue;
      handle.cleanup();
      handlesRef.current.delete(id);
    }
    queueMicrotask(() => {
      setAssets(current => {
        const entries = Object.entries(current).filter(([id]) => keepIds.has(id));
        return entries.length === Object.keys(current).length
          ? current
          : Object.fromEntries(entries) as Record<string, PreloadedAsset>;
      });
    });

    for (const item of candidates) {
      const signature = mediaAssetSignature(item, videoMode);
      const existing = handlesRef.current.get(item.id);
      if (existing?.signature === signature) continue;
      existing?.cleanup();

      const resolved = mediaAssetUrl(item);
      if (!resolved) continue;
      // Keep loading and ready notifications in order even for cached media
      // that is already decoded when the preload listeners are installed.
      let live = true;
      const publish = (status: AssetPreloadStatus, video?: HTMLVideoElement) => {
        queueMicrotask(() => {
          if (live) setAssets(current => ({ ...current, [item.id]: { status, url: resolved.url, video } }));
        });
      };
      publish('loading');
      const preloadCleanup = preloadMediaAsset(item, resolved.url, publish);
      handlesRef.current.set(item.id, {
        signature,
        cleanup: () => {
          live = false;
          preloadCleanup();
          if (resolved.owned && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(resolved.url);
        }
      });
    }
  }, [activeId, ordered, videoMode]);

  useEffect(() => () => {
    for (const handle of handlesRef.current.values()) handle.cleanup();
    handlesRef.current.clear();
  }, []);

  return assets;
}

function mediaAssetSignature(item: JourneyMedia, videoMode: Props['videoMode']): string {
  if (item.sourceUrl) return `${item.id}\0${item.sourceUrl}\0${item.kind}\0${videoMode}`;
  if (item.file) return `${item.id}\0${item.file.name}\0${item.file.size}\0${item.file.lastModified}\0${item.kind}\0${videoMode}`;
  return `${item.id}\0missing\0${item.kind}\0${videoMode}`;
}

function localSource(item: JourneyMedia): string | null {
  return item.sourceUrl && /^\/api\/local-media\/[a-zA-Z0-9_-]+$/.test(item.sourceUrl) ? item.sourceUrl : null;
}

function mediaAssetUrl(item: JourneyMedia): { url: string; owned: boolean } | null {
  const local = localSource(item);
  if (local) return { url: local, owned: false };
  if (item.file && typeof URL.createObjectURL === 'function') return { url: URL.createObjectURL(item.file), owned: true };
  return null;
}

function preloadMediaAsset(
  item: JourneyMedia,
  url: string,
  onStatus: (status: AssetPreloadStatus, video?: HTMLVideoElement) => void
): () => void {
  let cancelled = false;
  let settled = false;
  let timeout = 0;
  const settle = (status: AssetPreloadStatus, video?: HTMLVideoElement) => {
    if (cancelled || settled) return;
    settled = true;
    window.clearTimeout(timeout);
    onStatus(status, video);
  };
  timeout = window.setTimeout(() => settle('error'), MEDIA_PRELOAD_TIMEOUT_MS);

  if (item.kind === 'image') {
    const image = new Image();
    image.decoding = 'async';
    const ready = () => {
      const decode = typeof image.decode === 'function' ? image.decode() : Promise.resolve();
      void decode.catch(() => undefined).then(() => settle('ready'));
    };
    image.onload = ready;
    image.onerror = () => settle('error');
    image.src = url;
    if (image.complete && image.naturalWidth > 0) ready();
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      image.onload = null;
      image.onerror = null;
      image.src = '';
    };
  }

  const video = document.createElement('video');
  const readyState = 2;
  const readyEvent = 'loadeddata';
  const ready = () => {
    if (video.videoWidth > 0 && video.videoHeight > 0) settle('ready', video);
    else settle('error');
  };
  const failed = () => settle('error');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.addEventListener(readyEvent, ready, { once: true });
  video.addEventListener('error', failed, { once: true });
  video.src = url;
  if (video.readyState >= readyState) ready();
  return () => {
    cancelled = true;
    window.clearTimeout(timeout);
    video.removeEventListener(readyEvent, ready);
    video.removeEventListener('error', failed);
    // An outgoing layer owns the frame until its cross-fade finishes.
    if (!video.isConnected) video.removeAttribute('src');
  };
}

function useSceneTransition(desiredScene: SceneDescriptor, photoDisplaySec: number, canEnterScene: boolean): SceneTransitionState & { removePrevious: (key: string) => void } {
  const latestSceneRef = useRef(desiredScene);
  const enteredAtRef = useRef<number | null>(null);
  const initialTransitionMs = desiredScene.kind === 'transit'
    ? transitSceneTransitionDurationMs(1)
    : sceneTransitionDurationMs(photoDisplaySec);
  const [transition, setTransition] = useState<SceneTransitionState>({
    currentScene: desiredScene,
    previousScenes: [],
    transitionMs: initialTransitionMs
  });

  useLayoutEffect(() => {
    if (!canEnterScene) return;
    const prior = latestSceneRef.current;
    if (prior.key === desiredScene.key) {
      const updateFrame = window.requestAnimationFrame(() => {
        latestSceneRef.current = desiredScene;
        setTransition(current => current.currentScene === desiredScene
          ? current
          : { ...current, currentScene: desiredScene });
      });
      return () => window.cancelAnimationFrame(updateFrame);
    }

    const now = performance.now();
    const enteredAt = enteredAtRef.current;
    const measuredDwellSec = enteredAt === null ? 0 : Math.max(0, (now - enteredAt) / 1000);
    const transitionMs = prior.kind === 'transit'
      ? transitSceneTransitionDurationMs(measuredDwellSec)
      : sceneTransitionDurationMs(measuredDwellSec > 0.05 ? measuredDwellSec : photoDisplaySec);
    const showFrame = window.requestAnimationFrame(() => {
      enteredAtRef.current = now;
      latestSceneRef.current = desiredScene;
      setTransition(current => ({
        currentScene: desiredScene,
        previousScenes: [
          ...current.previousScenes.filter(item => item.scene.key !== desiredScene.key && item.scene.key !== prior.key),
          { scene: prior, transitionMs }
        ],
        transitionMs
      }));
    });
    return () => {
      window.cancelAnimationFrame(showFrame);
    };
  }, [canEnterScene, desiredScene, photoDisplaySec]);

  const removePrevious = useCallback((key: string) => {
    setTransition(current => current.previousScenes.some(item => item.scene.key === key)
      ? { ...current, previousScenes: current.previousScenes.filter(item => item.scene.key !== key) }
      : current);
  }, []);

  useLayoutEffect(() => {
    if (enteredAtRef.current === null) enteredAtRef.current = performance.now();
  }, []);

  return { ...transition, removePrevious };
}

function formatDayMarker(dayKey: string): { date: string; weekday: string } {
  const [year, month, day] = dayKey.split('-').map(Number);
  const value = Date.UTC(year, Math.max(0, month - 1), day, 12);
  const date = new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Asia/Seoul'
  }).format(value);
  const weekday = new Intl.DateTimeFormat('ko-KR', {
    weekday: 'long',
    timeZone: 'Asia/Seoul'
  }).format(value);
  return { date, weekday };
}

function formatPhotoPlace(placeName: string | null, originCity: string | null, destinationCity: string | null): string {
  const city = originCity && destinationCity
    ? originCity === destinationCity ? originCity : null
    : originCity ?? destinationCity;
  const place = placeName?.trim() ?? '';
  const unknown = '장소 정보 없음';

  if (!place || place === '촬영 위치' || place === 'Timeline 위치' || place === unknown || place === '알 수 없음' || looksLikeCoordinates(place)) return unknown;

  if (/(구|区)$/u.test(place)) {
    if (/\s/u.test(place)) return place;
    if (city && normalizePlace(city) !== normalizePlace(place)) return `${city} ${place}`;
    return place;
  }
  if (/(특별시|광역시|특별자치시|시|市)$/u.test(place)) return place;
  if (/(동|읍|면|리|가|로|길|町|村|丁目)$/u.test(place)) return unknown;

  return place;
}

function looksLikeCoordinates(value: string): boolean {
  return /^-?\d{1,3}(?:\.\d+)?\s*,\s*-?\d{1,3}(?:\.\d+)?$/.test(value);
}

function normalizePlace(value: string): string {
  return value.replace(/\s+/g, '').toLocaleLowerCase('ko-KR');
}

function formatMediaDate(value: number): string {
  const parts = new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Seoul'
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(candidate => candidate.type === type)?.value ?? '';
  return `${part('year')}년 ${part('month')}월 ${part('day')}일 ${part('hour')}시 ${part('minute')}분`;
}
