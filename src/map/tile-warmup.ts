import type { Map as MapLibreMap, MapEventType, StyleSpecification } from 'maplibre-gl';
import type { Coordinate } from '../types';

const DEFAULT_TILE_SIZE = 512;
const WARMUP_INTERVAL_MS = 320;
const WARMUP_CACHE_TTL_MS = 45_000;
const MAX_CONCURRENT_REQUESTS = 2;
const MAX_TASKS_PER_PASS = 36;
const NEXT_TILE_LEVEL_THRESHOLD = 0.62;
const MAX_MERCATOR_LAT = 85.05112878;

interface RuntimeTileSource {
  type?: string;
  tiles?: string[];
  scheme?: 'xyz' | 'tms';
  tileSize?: number;
  roundZoom?: boolean;
  minzoom?: number;
  maxzoom?: number;
}

interface WarmupTile {
  z: number;
  x: number;
  y: number;
}

interface WarmupTask {
  key: string;
  run: (signal: AbortSignal) => Promise<void>;
}

class MapTileWarmup {
  private readonly abort = new AbortController();
  private lastWarmAt = -Infinity;
  private pending: { center: Coordinate; zoom: number; fromZoom?: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: WarmupTask[] = [];
  private queuedKeys = new Set<string>();
  private inFlightKeys = new Set<string>();
  private recentlyWarmed = new Map<string, number>();

  constructor(private readonly map: MapLibreMap) {}

  warm(center: Coordinate, zoom: number, fromZoom?: number): void {
    if (this.abort.signal.aborted) return;
    if (!Number.isFinite(center.lng) || !Number.isFinite(center.lat) || !Number.isFinite(zoom)) return;
    this.pending = { center: { ...center }, zoom, fromZoom };
    if (this.timer !== null) return;
    const delay = WARMUP_INTERVAL_MS - (nowMs() - this.lastWarmAt);
    if (delay > 0) {
      // Keep the latest destination even when a short zoom finishes between passes.
      this.timer = setTimeout(() => { this.timer = null; this.flush(); }, delay);
    } else {
      this.flush();
    }
  }

  private flush(): void {
    if (this.abort.signal.aborted || !this.pending) return;
    const { center, zoom, fromZoom } = this.pending;
    this.pending = null;
    const now = nowMs();
    this.lastWarmAt = now;

    const canvas = this.map.getCanvas();
    const width = Math.max(1, canvas.clientWidth || canvas.width || 1);
    const height = Math.max(1, canvas.clientHeight || canvas.height || 1);
    const tasks = collectWarmupTasks(this.map, center, zoom, width, height, fromZoom);

    this.queue = [];
    this.queuedKeys.clear();
    this.pruneRecentlyWarmed(now);

    for (const task of tasks) {
      if (this.queue.length >= MAX_TASKS_PER_PASS) break;
      if (this.inFlightKeys.has(task.key) || this.queuedKeys.has(task.key)) continue;
      const warmedAt = this.recentlyWarmed.get(task.key);
      if (warmedAt !== undefined && now - warmedAt < WARMUP_CACHE_TTL_MS) continue;
      this.queue.push(task);
      this.queuedKeys.add(task.key);
    }
    this.pump();
  }

  dispose(): void {
    this.abort.abort();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    this.queue = [];
    this.queuedKeys.clear();
    this.recentlyWarmed.clear();
  }

  private pump(): void {
    while (!this.abort.signal.aborted && this.inFlightKeys.size < MAX_CONCURRENT_REQUESTS && this.queue.length) {
      const task = this.queue.shift()!;
      this.queuedKeys.delete(task.key);
      this.inFlightKeys.add(task.key);
      void task.run(this.abort.signal)
        .then(() => this.recentlyWarmed.set(task.key, nowMs()))
        .catch(() => undefined)
        .finally(() => {
          this.inFlightKeys.delete(task.key);
          this.pump();
        });
    }
  }

  private pruneRecentlyWarmed(now: number): void {
    for (const [key, warmedAt] of this.recentlyWarmed) {
      if (now - warmedAt >= WARMUP_CACHE_TTL_MS) this.recentlyWarmed.delete(key);
    }
  }
}

const warmups = new WeakMap<MapLibreMap, MapTileWarmup>();

export function disposeMapTileWarmup(map: MapLibreMap): void {
  warmups.get(map)?.dispose();
  warmups.delete(map);
}

export function warmMapTilesAhead(map: MapLibreMap, center: Coordinate, zoom: number, fromZoom?: number): void {
  const candidate = map as Partial<MapLibreMap>;
  if (typeof candidate.getCanvas !== 'function' || typeof candidate.getStyle !== 'function' || typeof candidate.getSource !== 'function') return;
  let warmup = warmups.get(map);
  if (!warmup) {
    warmup = new MapTileWarmup(map);
    warmups.set(map, warmup);
  }
  warmup.warm(center, zoom, fromZoom);
}

export function bindMapTileWarmupInteractions(map: MapLibreMap): () => void {
  let previousZoom = map.getZoom();
  const onZoom = (event: MapEventType['zoom']) => {
    const zoom = map.getZoom();
    const direction = Math.sign(zoom - previousZoom);
    previousZoom = zoom;
    // Playback has its own route prediction; only forecast direct user input here.
    if (!event.originalEvent || !direction) return;
    const target = Math.floor(zoom) + direction;
    warmMapTilesAhead(map, map.getCenter(), Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), target)));
  };
  map.on('zoom', onZoom);
  return () => { map.off('zoom', onZoom); };
}

function collectWarmupTasks(
  map: MapLibreMap,
  center: Coordinate,
  zoom: number,
  width: number,
  height: number,
  fromZoom?: number
): WarmupTask[] {
  const tasks: WarmupTask[] = [];
  const style = map.getStyle();
  const sourceIds = Object.keys(style.sources ?? {});

  for (const sourceId of sourceIds) {
    if (!sourceHasVisibleLayer(style.layers ?? [], sourceId, zoom)) continue;
    const source = map.getSource(sourceId) as unknown as RuntimeTileSource | undefined;
    if (!source || (source.type !== 'vector' && source.type !== 'raster')) continue;

    const minzoom = clampInteger(source.minzoom ?? 0, 0, 24);
    const maxzoom = clampInteger(source.maxzoom ?? 22, minzoom, 24);
    const tileSize = Math.max(128, Number(source.tileSize) || DEFAULT_TILE_SIZE);
    const round = source.roundZoom ?? source.type === 'raster';
    const levels = fromZoom === undefined
      ? warmupZoomLevels(zoom, minzoom, maxzoom, tileSize, round)
      : playbackTileLevels(fromZoom, zoom, minzoom, maxzoom, tileSize, round);
    const templates = Array.isArray(source.tiles) ? source.tiles.filter(Boolean) : [];

    for (const tileZoom of levels) {
      // Playback already knows the future center. Limit speculative traffic to
      // the visible tiles and a small margin. Keep manual gestures unchanged.
      const playback = fromZoom !== undefined;
      const offset = Math.log2(DEFAULT_TILE_SIZE / tileSize) + (round ? 0.5 : 0);
      // An intermediate level must use its own scale, not the distant
      // destination's. Otherwise a multi-level zoom-out covers thousands of tiles.
      const viewZoom = playback ? Math.max(tileZoom - offset, Math.min(zoom, tileZoom + 1 - offset)) : zoom;
      const tiles = warmupTilesForViewport(center, viewZoom, tileZoom, width, height, playback);
      for (const tile of tiles) {
        for (const template of templates) {
          if (!/^https?:\/\//i.test(template)) continue;
          const url = renderTileTemplate(template, tile, source.scheme ?? 'xyz', map.getPixelRatio());
          tasks.push({
            key: `http:${url}`,
            run: async signal => {
              const request = new AbortController();
              const abort = () => request.abort();
              signal.addEventListener('abort', abort, { once: true });
              const timeout = setTimeout(abort, 4000);
              try {
                if (signal.aborted) request.abort();
                const response = await fetch(url, { cache: 'force-cache', signal: request.signal, priority: 'low' });
                if (!response.ok) { await response.body?.cancel(); throw new Error(`Tile warmup failed: ${response.status}`); }
                // Headers alone do not mean the transfer or browser cache is ready.
                await response.arrayBuffer();
              } finally {
                clearTimeout(timeout);
                signal.removeEventListener('abort', abort);
              }
            }
          });
          break;
        }
      }
    }
  }

  // Apply the pass limit after deduplication so cached near tiles cannot starve
  // the upcoming zoom level at the end of this list.
  return tasks;
}

function sourceHasVisibleLayer(layers: StyleSpecification['layers'], sourceId: string, zoom: number): boolean {
  return layers.some(layer => {
    if (!('source' in layer) || layer.source !== sourceId) return false;
    if (layer.layout?.visibility === 'none') return false;
    const minzoom = Number(layer.minzoom ?? 0);
    const maxzoom = Number(layer.maxzoom ?? 24);
    return zoom >= minzoom && zoom < maxzoom;
  });
}

export function warmupZoomLevels(zoom: number, minzoom: number, maxzoom: number, tileSize = DEFAULT_TILE_SIZE, roundZoom = false): number[] {
  const safeMin = clampInteger(minzoom, 0, 24);
  const safeMax = clampInteger(maxzoom, safeMin, 24);
  // Match MapLibre's coveringZoomLevel: raster tiles may be 256px and round.
  const sourceZoom = (Number(zoom) || 0) + Math.log2(DEFAULT_TILE_SIZE / tileSize) + (roundZoom ? 0.5 : 0);
  const rawFloor = Math.floor(sourceZoom);
  const base = clampInteger(rawFloor, safeMin, safeMax);
  const result = [base];
  const fraction = sourceZoom - rawFloor;
  if (fraction >= NEXT_TILE_LEVEL_THRESHOLD && base < safeMax) result.push(base + 1);
  return result;
}

export function playbackTileLevels(fromZoom: number, zoom: number, min: number, max: number, size: number, round: boolean): number[] {
  const offset = Math.log2(DEFAULT_TILE_SIZE / size) + (round ? 0.5 : 0);
  const current = clampInteger(Math.floor(fromZoom + offset), min, max);
  const target = clampInteger(Math.floor(zoom + offset), min, max);
  // At a crossing the renderer already owns the current level. During rapid
  // multi-level moves, give the next visible level a head start too.
  if (target !== current) {
    const next = current + Math.sign(target - current);
    return next === target ? [target] : [next, target];
  }
  const fraction = zoom + offset - Math.floor(zoom + offset);
  if (zoom > fromZoom && fraction >= NEXT_TILE_LEVEL_THRESHOLD && target < max) return [target + 1, target];
  if (zoom < fromZoom && fraction <= 1 - NEXT_TILE_LEVEL_THRESHOLD && target > min) return [target - 1, target];
  return [target];
}

export function warmupTilesForViewport(
  center: Coordinate,
  cameraZoom: number,
  tileZoom: number,
  width: number,
  height: number,
  playback = false
): WarmupTile[] {
  const z = clampInteger(tileZoom, 0, 24);
  const scale = 2 ** z;
  const lng = normalizeLongitude(center.lng);
  const lat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, center.lat));
  const centerX = ((lng + 180) / 360) * scale;
  const latRad = lat * Math.PI / 180;
  const centerY = (1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2 * scale;
  const tilePixels = Math.max(1, DEFAULT_TILE_SIZE * 2 ** (cameraZoom - z));
  const halfExtent = (pixels: number) => {
    const visible = pixels / (2 * tilePixels);
    return playback ? visible + 0.12 : Math.max(0.5, visible) + 0.75;
  };
  const halfTilesX = halfExtent(width);
  const halfTilesY = halfExtent(height);
  const minX = Math.floor(centerX - halfTilesX);
  const maxX = Math.floor(centerX + halfTilesX);
  const minY = Math.max(0, Math.floor(centerY - halfTilesY));
  const maxY = Math.min(scale - 1, Math.floor(centerY + halfTilesY));
  const tiles: Array<WarmupTile & { distance: number }> = [];
  const seen = new Set<string>();

  for (let rawX = minX; rawX <= maxX; rawX += 1) {
    const x = modulo(rawX, scale);
    for (let y = minY; y <= maxY; y += 1) {
      const key = `${x}/${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const dx = rawX + 0.5 - centerX;
      const dy = y + 0.5 - centerY;
      tiles.push({ z, x, y, distance: dx * dx + dy * dy });
    }
  }

  tiles.sort((a, b) => a.distance - b.distance);
  return tiles.map(({ z: tileZ, x, y }) => ({ z: tileZ, x, y }));
}

export function renderTileTemplate(
  template: string,
  tile: WarmupTile,
  scheme: 'xyz' | 'tms' = 'xyz',
  pixelRatio = 1
): string {
  const scale = 2 ** tile.z;
  const flippedY = scale - tile.y - 1;
  const sourceY = scheme === 'tms' ? flippedY : tile.y;
  return template
    .replaceAll('{z}', String(tile.z))
    .replaceAll('{x}', String(tile.x))
    .replaceAll('{y}', String(sourceY))
    .replaceAll('{-y}', String(flippedY))
    .replaceAll('{ratio}', pixelRatio > 1 ? '@2x' : '');
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.trunc(Number(value) || 0)));
}

function normalizeLongitude(lng: number): number {
  return ((Number(lng) + 180) % 360 + 360) % 360 - 180;
}

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
