import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { clamp, haversineMeters, mercatorProject, mercatorUnproject, shortestLongitudeDelta } from '../geo.js';
import { warmMapTilesAhead } from '../map/tile-warmup';
import { isDayMarkerId } from '../media/day-markers';
import type { Coordinate, MobilityClass, PlaybackFrame, PlaybackPlan, PlaybackStop, TravelFrame } from '../types';
import { heldMediaStopId } from './media-bridge';
import { movementPresentation } from '../domain/movement-presentation';

const PHOTO_JOURNEY_BASE_ZOOM_BOOST = 0.62;
const STOP_RAMP_SEC = 0.6;
const COMPACT_FRAME_SEC = 0.024;
const ROUTE_PAN_BUDGET = 330;
const MEDIA_PAN_BUDGET = 310;
const MEDIA_RAMP_BUDGET = 245;
const HIDDEN_PAN_BUDGET = 230;
// Extra turn protection alone must not push an already wide view down
// to the travel zoom floor (4). Ordinary speed limits still take priority.
const TURN_ZOOM_FLOOR = 4.25;
const TILE_WARMUP_LOOKAHEAD_SEC = 1.4;
const TILE_ZOOM_HYSTERESIS = 0.07;
const ZOOM_OFFSET_MIN = -1.5;
const ZOOM_OFFSET_MAX = 1.5;
const PHOTO_DETAIL_ZOOM_STRENGTH_MAX = 1.5;
const PHOTO_JOURNEY_MAX_ZOOM_BOOST = 3.5;

const COLORS: Record<MobilityClass, string> = {
  WALK: '#ff725d',
  BIKE: '#e0a43f',
  URBAN_TRANSIT: '#20a99a',
  FAST_GROUND: '#507fd4',
  FERRY: '#1b91c7',
  FLIGHT: '#8f6bd8',
  ROAD: '#75808a',
  UNKNOWN: '#64748b'
};

const cameraOwners = new WeakMap<MapLibreMap, PlayerController>();

export interface PlayerCallbacks {
  onFrame?: (frame: PlaybackFrame, frameIndex: number, timeSec: number, activeStopId: string | null, stopElapsedSec?: number, holding?: boolean) => void;
  onTransitionChange?: (message: string | null) => void;
  onComplete?: () => void;
}

interface ScheduledStop extends PlaybackStop {
  journeyStartSec: number;
  journeyEndSec: number;
  addedThroughSec: number;
}

interface StopSchedule {
  stops: PlaybackStop[];
  schedule: ScheduledStop[];
  totalDurationSec: number;
}

interface ScheduledJourneyTime {
  routeTimeSec: number;
  activeStopId: string | null;
  activeStopProgress: number;
  zoomMotion: number;
}

export class PlayerController {
  private plan: PlaybackPlan | null = null;
  private playing = false;
  private timeSec = 0;
  private lastTickAt = 0;
  private frameInterval = 0;
  private deferredSeconds = 0;
  private lastCamera: { center: Coordinate; zoom: number } | null = null;
  private lastFrame: PlaybackFrame | null = null;
  private transition: { from: { center: Coordinate; zoom: number }; position: Coordinate | null; overview: boolean; startSec: number; duration: number } | null = null;
  private lastGeometryPosition = -1;
  private frameIndex = -1;
  private framePosition = -1;
  private raf: number | null = null;
  private seekCameraDurationMs = 0;
  private seekCameraUntil = 0;
  private skipCameraOnce = false;
  private lastViewportAdjustment = 0;
  private viewportOverride: { width: number; height: number; until: number } | null = null;
  private lockToPosition = true;
  private zoomOffset = 0;
  private photoDetailZoomStrength = 0;
  private displayedZoom: number | null = null;
  private displayedZoomTimelineSec = 0;
  private displayedFreeJourneyZoomBoost: number | null = null;
  private displayedFreeJourneyZoomBoostTimelineSec = 0;
  private displayedPhotoStopBoost: number | null = null;
  private displayedPhotoStopBoostTimelineSec = 0;
  private tileZoomLevel: number | null = null;
  private stops: PlaybackStop[] = [];
  private stopSchedule: ScheduledStop[] = [];
  private stopById = new Map<string, ScheduledStop>();
  private stopDurationSec = 0;
  private mediaStopDurationSec = 0;
  private fullRouteData: object = emptyCollection();
  private lastStopId: string | null = null;
  private compression = 0;
  private panZoomLimits: Float64Array = new Float64Array(0);
  private screenZoomLimits: Float64Array = this.panZoomLimits;
  private stableFlightZooms = new Map<string, number>();

  constructor(private readonly map: MapLibreMap, private readonly callbacks: PlayerCallbacks = {}) {}

  loadPlan(plan: PlaybackPlan, stops: PlaybackStop[] = []): void {
    this.pause();
    this.cancelTransition();
    this.lastCamera = null;
    this.lastFrame = null;
    this.lastGeometryPosition = -1;
    this.plan = plan;
    // Keep the default trajectory intact. Only the interval from the
    // recommended duration down to the slider minimum needs faster recovery.
    const { minSeconds, recommendedSeconds } = plan.durationLimits;
    this.compression = plan.cameraMode === 'AUTO'
      ? clamp((recommendedSeconds - plan.durationSec) / Math.max(1, recommendedSeconds - minSeconds), 0, 1)
      : 0;
    this.viewportOverride = null;
    this.timeSec = 0;
    this.frameIndex = -1;
    this.framePosition = -1;
    this.displayedZoom = null;
    this.displayedZoomTimelineSec = 0;
    this.displayedFreeJourneyZoomBoost = null;
    this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
    this.displayedPhotoStopBoost = null;
    this.displayedPhotoStopBoostTimelineSec = 0;
    this.tileZoomLevel = null;
    this.replaceStops(stops);
    this.fullRouteData = fullRoute(plan);
    this.lastStopId = null;
    this.stableFlightZooms = buildStableFlightZooms(plan);
    this.setSource('route-all', this.fullRouteData);
    this.setSource('route-progress', emptyCollection());
    this.render(0, true);
  }

  setStops(stops: PlaybackStop[], options: { render?: boolean } = {}): number {
    const next = buildStopSchedule(stops, this.plan?.durationSec ?? 0);
    if (next.schedule.length === this.stopSchedule.length && next.schedule.every((stop, index) => {
      const previous = this.stopSchedule[index];
      return previous.id === stop.id && previous.atSec === stop.atSec && previous.durationSec === stop.durationSec;
    })) {
      if (options.render !== false) this.renderForTime(true);
      return this.timeSec;
    }
    const routeDurationSec = this.plan?.durationSec ?? 0;
    const remappedTimeSec = this.plan
      ? remapJourneyTimeForStops(this.timeSec, this.stops, stops, routeDurationSec)
      : this.timeSec;
    this.cancelTransition();
    this.replaceStops(stops);
    this.timeSec = clamp(remappedTimeSec, 0, this.getDuration());
    this.resetClock();
    if (options.render !== false) this.renderForTime(true);
    return this.timeSec;
  }

  restoreView(options: { viewport: { width: number; height: number }; camera?: boolean }): void {
    if (!this.plan) return;
    this.pause();
    this.map.stop?.();
    // The split layout animates for 220ms. Aim at its final viewport rather
    // than the dimensions belonging to the mode that is leaving.
    this.viewportOverride = { ...options.viewport, until: performance.now() + 480 };
    if (this.displayedZoom !== null) {
      this.displayedZoom = clamp(this.displayedZoom + this.viewportZoomAdjustment() - this.lastViewportAdjustment, 4, 17.3);
    }
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.seekCameraDurationMs = !reduced && typeof this.map.easeTo === 'function' && options.camera !== false ? 480 : 0;
    this.skipCameraOnce = options.camera === false;
    this.seekCameraUntil = 0;
    this.renderForTime(true);
  }

  setLockToPosition(enabled: boolean): void {
    const changed = this.lockToPosition !== enabled;
    this.lockToPosition = enabled;
    if (changed && this.plan) this.updatePanLimits(this.plan);
    this.displayedZoom = null;
    this.displayedFreeJourneyZoomBoost = null;
    this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
    this.tileZoomLevel = null;
    if (this.ownsCamera()) this.renderForTime(true);
  }

  setZoomOffset(offset: number): void {
    this.zoomOffset = clamp(Number(offset) || 0, ZOOM_OFFSET_MIN, ZOOM_OFFSET_MAX);
    this.displayedZoom = null;
    this.displayedZoomTimelineSec = this.timeSec;
    this.tileZoomLevel = null;
    if (this.ownsCamera()) this.renderForTime(true);
  }

  setPhotoDetailZoomStrength(strength: number): void {
    this.photoDetailZoomStrength = clamp(Number(strength) || 0, 0, PHOTO_DETAIL_ZOOM_STRENGTH_MAX);
    this.displayedFreeJourneyZoomBoost = null;
    this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
    this.displayedZoom = null;
    this.displayedZoomTimelineSec = this.timeSec;
    this.tileZoomLevel = null;
    if (this.ownsCamera()) this.renderForTime(true);
  }

  getDuration(): number {
    return (this.plan?.durationSec ?? 0) + this.stopDurationSec;
  }

  play(): void {
    if (!this.plan?.frames.length || this.playing) return;
    if (this.timeSec >= this.getDuration()) this.reset();
    this.playing = true;
    const seekRemainingSec = Math.max(0, (this.seekCameraUntil - performance.now()) / 1000);
    this.map.stop?.();
    this.seekCameraUntil = 0;
    const actualCenter = this.map.getCenter?.();
    const actualZoom = this.map.getZoom?.();
    if (this.lastCamera && actualCenter && actualZoom !== undefined &&
      (seekRemainingSec > 0 || haversineMeters(actualCenter, this.lastCamera.center) > 5 || Math.abs(actualZoom - this.lastCamera.zoom) > 0.05)) {
      const destination = this.lastCamera;
      this.lastCamera = { center: { lng: actualCenter.lng, lat: actualCenter.lat }, zoom: actualZoom };
      // A wide overview can place the starting point hundreds of pixels
      // away. Give that opening pan more time without delaying playback.
      const dx = shortestLongitudeDelta(actualCenter.lng, destination.center.lng) / 360;
      const dy = mercatorProject(destination.center).y - mercatorProject(actualCenter).y;
      const distancePx = Math.hypot(dx, dy) * 512 * 2 ** actualZoom;
      const duration = this.timeSec === 0 ? clamp(distancePx / 150, 2, 3.2) : 2;
      this.beginTransition(destination, false, seekRemainingSec > 0 ? Math.max(0.18, seekRemainingSec) : duration);
    }
    this.resetClock();
    this.tick(performance.now());
  }

  pause(): void {
    this.playing = false;
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  seek(seconds: number, options: { animate?: boolean } = {}): void {
    if (!this.plan) return;
    this.map.stop?.();
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.seekCameraDurationMs = options.animate && !reducedMotion && typeof this.map.easeTo === 'function' ? 480 : 0;
    this.seekCameraUntil = 0;
    this.cancelTransition();
    this.lastFrame = null;
    this.timeSec = Math.max(0, Math.min(this.getDuration(), Number(seconds) || 0));
    this.resetClock();
    this.displayedZoom = null;
    this.displayedZoomTimelineSec = this.timeSec;
    this.displayedFreeJourneyZoomBoost = null;
    this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
    this.displayedPhotoStopBoost = null;
    this.displayedPhotoStopBoostTimelineSec = this.timeSec;
    this.tileZoomLevel = null;
    this.renderForTime(true);
  }

  seekToStop(id: string): boolean {
    const stop = this.stopById.get(id);
    if (!stop || stop.durationSec <= 0) return false;
    this.pause();
    this.seek(stop.journeyStartSec + Math.min(0.01, stop.durationSec / 2), { animate: true });
    return true;
  }

  reset(): void {
    this.map.stop?.();
    this.seekCameraUntil = 0;
    this.pause();
    this.cancelTransition();
    this.lastFrame = null;
    this.timeSec = 0;
    this.frameIndex = -1;
    this.framePosition = -1;
    this.displayedZoom = null;
    this.displayedZoomTimelineSec = 0;
    this.displayedFreeJourneyZoomBoost = null;
    this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
    this.displayedPhotoStopBoost = null;
    this.displayedPhotoStopBoostTimelineSec = 0;
    this.tileZoomLevel = null;
    this.lastStopId = null;
    this.render(0, true);
  }

  dispose(): void {
    if (this.ownsCamera()) this.map.stop?.();
    this.pause();
    this.cancelTransition();
    if (cameraOwners.get(this.map) === this) cameraOwners.delete(this.map);
    this.plan = null;
    this.stops = [];
    this.stopSchedule = [];
    this.stopById.clear();
    this.stopDurationSec = 0;
    this.mediaStopDurationSec = 0;
    this.fullRouteData = emptyCollection();
    this.displayedZoom = null;
    this.displayedZoomTimelineSec = 0;
    this.displayedFreeJourneyZoomBoost = null;
    this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
    this.displayedPhotoStopBoost = null;
    this.displayedPhotoStopBoostTimelineSec = 0;
    this.tileZoomLevel = null;
    this.panZoomLimits = new Float64Array(0);
    this.screenZoomLimits = this.panZoomLimits;
    this.stableFlightZooms.clear();
  }

  isPlaying(): boolean {
    return this.playing;
  }

  private resetClock(): void {
    this.lastTickAt = performance.now();
    this.frameInterval = 0;
    this.deferredSeconds = 0;
  }

  private frameDelta(now: number): number {
    const elapsed = Math.max(0, (now - this.lastTickAt) / 1000);
    this.lastTickAt = now;
    const compact = this.screenPanBudget() < ROUTE_PAN_BUDGET;
    if (elapsed > 0.25) {
      this.deferredSeconds = 0;
      return compact ? COMPACT_FRAME_SEC : 0.05;
    }
    const delta = Math.min(elapsed, 0.125);
    // A dropped frame also makes the map jump on desktop, including
    // splits just above the compact width. Follow the measured cadence
    // so steady 10–30 Hz displays keep their normal clock.
    const typical = this.frameInterval || delta;
    if (delta > 0.002) this.frameInterval = lerp(typical, delta, 0.1);
    const limit = Math.max(compact ? COMPACT_FRAME_SEC : 1 / 60, typical * 1.25);
    const step = Math.min(limit, delta + Math.min(this.deferredSeconds, delta * 0.04));
    this.deferredSeconds = clamp(this.deferredSeconds + delta - step, 0, 0.1);
    return step;
  }

  private tick = (now: number): void => {
    if (!this.playing || !this.plan) return;
    const dt = this.frameDelta(now);
    this.timeSec = Math.min(this.timeSec + dt, this.getDuration());
    this.renderForTime();
    if (this.timeSec >= this.getDuration()) {
      this.pause();
      this.callbacks.onComplete?.();
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  private renderForTime(force = false): void {
    if (!this.plan) return;
    const mapped = mapScheduledJourneyTime(this.timeSec, this.stopSchedule, this.plan.durationSec);
    const displayStopId = mapped.activeStopId ?? heldMediaStopId(mapped.routeTimeSec, this.stops);
    const activeMediaStop = Boolean(mapped.activeStopId && !isDayMarkerId(mapped.activeStopId));
    const stopChanged = displayStopId !== this.lastStopId;
    this.lastStopId = displayStopId;
    // An end-of-trip photo can land exactly on the first overview sample.
    // Use the destination frame until its dwell ends, keeping the same clock.
    const position = mapped.routeTimeSec * this.plan.fps;
    const index = Math.floor(position);
    const atOverview = activeMediaStop && this.plan.frames[index]?.kind === 'OUTRO'
      && this.plan.frames[index - 1]?.kind === 'TRAVEL';
    this.renderAtPosition(
      atOverview ? index - 1 : position,
      force || stopChanged || Boolean(mapped.activeStopId),
      displayStopId,
      activeMediaStop ? mapped.activeStopProgress : 0,
      activeMediaStop,
      mapped.zoomMotion
    );
  }

  private render(index: number, force = false, activeStopId: string | null = null): void {
    this.renderAtPosition(index, force, activeStopId, 0, false);
  }

  private renderAtPosition(
    framePosition: number,
    force = false,
    activeStopId: string | null = null,
    activeMediaProgress = 0,
    activeMediaStop = false,
    zoomMotion = 1
  ): void {
    if (!this.plan?.frames.length) return;
    const stop = activeStopId ? this.stopById.get(activeStopId) : null;
    const holding = Boolean(stop && this.timeSec >= stop.journeyEndSec);
    const elapsed = stop ? clamp(this.timeSec - stop.journeyStartSec, 0, stop.durationSec) : 0;
    const clampedPosition = clamp(framePosition, 0, this.plan.frames.length - 1);
    if (!force && !this.transition && Math.abs(clampedPosition - this.framePosition) < 0.001) return;
    const baseIndex = Math.floor(clampedPosition);
    const nextIndex = Math.min(baseIndex + 1, this.plan.frames.length - 1);
    const mix = clampedPosition - baseIndex;
    const baseFrame = this.plan.frames[baseIndex];
    let frame = interpolatePlaybackFrame(baseFrame, this.plan.frames[nextIndex], mix, this.plan);
    let center: Coordinate;
    let zoom = frame.zoom;
    if (frame.kind !== 'TRAVEL') {
      center = frame.center;
    } else if (this.lockToPosition) {
      center = frame.position;
      zoom = Number.isFinite(frame.lockedZoom) ? frame.lockedZoom! : frame.zoom;
    } else {
      // The planner already solves a scene-aware cinematic camera path. Re-chasing
      // its raw look-ahead target here caused a second, frame-rate-dependent pan
      // filter that drifted out of phase with the planned zoom trajectory.
      center = frame.center;
    }
    if (frame.kind === 'TRAVEL' && frame.mobilityClass === 'FLIGHT' && this.lockToPosition) {
      zoom = this.stableFlightZooms.get(flightZoomKey(frame)) ?? zoom;
    }
    if (frame.kind === 'TRAVEL' && this.mediaStopDurationSec > 0) {
      const segment = this.plan.segments[frame.segmentIndex];
      const photoDistanceMeters = segment?.pathDistanceMeters ?? segment?.distanceMeters ?? 0;
      const journeyBoostTarget = this.photoJourneyBoost(photoDistanceMeters, frame.mobilityClass);
      zoom = clamp(zoom + (this.lockToPosition
        ? journeyBoostTarget
        : this.stabilizeFreeJourneyZoomBoost(journeyBoostTarget, this.timeSec)), 4, 17.3);
      if (frame.mobilityClass === 'FLIGHT') {
        this.displayedPhotoStopBoost = 0;
        this.displayedPhotoStopBoostTimelineSec = this.timeSec;
      } else {
        const rawStopBoost = activeMediaStop
          ? photoStopZoomBoost(photoDistanceMeters, activeMediaProgress, frame.mobilityClass)
          : 0;
        const stopBoostTarget = activeMediaStop && this.displayedPhotoStopBoost !== null
          ? Math.max(rawStopBoost, this.displayedPhotoStopBoost)
          : rawStopBoost;
        zoom += this.stabilizePhotoStopZoomBoost(stopBoostTarget, this.timeSec);
      }
    }
    const viewportAdjustment = this.viewportZoomAdjustment();
    this.lastViewportAdjustment = viewportAdjustment;
    zoom = frame.kind === 'OUTRO'
      ? overviewZoom(frame, viewportAdjustment, this.zoomOffset)
      : applyUserZoomOffset(zoom + viewportAdjustment, this.zoomOffset);
    if (this.lockToPosition && frame.kind === 'TRAVEL') {
      const limit = this.panZoomLimit(clampedPosition);
      const target = this.trackingZoom(frame, zoom, limit, viewportAdjustment);
      zoom = this.stabilizeZoom(target, this.timeSec, zoomMotion, elapsed);
      // A delayed zoom-out must not carry street magnification onto a fast leg.
      zoom = Math.min(zoom, limit);
      this.displayedZoom = zoom;
    } else {
      // The free camera uses the planned trajectory directly, bounded by
      // the same screen travel limits as the locked camera.
      if (frame.kind === 'TRAVEL') zoom = Math.min(zoom, this.panZoomLimit(clampedPosition));
      this.displayedZoom = zoom;
      this.displayedZoomTimelineSec = this.timeSec;
    }
    if (frame.kind === 'TRAVEL') {
      const tileZoom = stabilizeTileZoomBoundary(zoom, this.tileZoomLevel);
      zoom = tileZoom.zoom;
      this.tileZoomLevel = tileZoom.level;
    } else {
      this.tileZoomLevel = Math.floor(zoom);
    }
    const previous = this.lastFrame;
    const gap = previous?.kind === 'TRAVEL' && frame.kind === 'TRAVEL' && previous.segmentIndex !== frame.segmentIndex
      ? haversineMeters(this.plan.segments[previous.segmentIndex].end, this.plan.segments[frame.segmentIndex].start) : 0;
    const changesScene = previous?.kind === 'TRAVEL' && frame.kind === 'TRAVEL' && previous.sceneId !== frame.sceneId;
    const beginsOverview = previous?.kind === 'TRAVEL' && frame.kind === 'OUTRO';
    if (this.playing && this.lastCamera && (gap > 30 || changesScene || beginsOverview)) {
      // The planned outro already eases toward the overview. Blending toward
      // that moving target a second time concentrates motion in the middle.
      // A closer locked arrival needs more time to reach the same overview.
      // Leave at least 32% of the existing outro for the complete route.
      const overviewSeconds = this.lockToPosition ? lerp(3.2, 4.4, this.compression) : 3.2;
      const duration = beginsOverview ? Math.min(overviewSeconds, this.plan.outroSec * 0.68) : 2;
      this.beginTransition({ center, zoom }, !beginsOverview, duration, beginsOverview);
    }
    this.lastFrame = frame;
    const blending = Boolean(this.transition);
    if (this.transition) {
      const blend = this.transition;
      const ratio = clamp((this.timeSec - blend.startSec) / blend.duration, 0, 1);
      const t = ratio * ratio * (3 - 2 * ratio);
      const final = this.plan.frames.at(-1)!;
      if (frame.kind === 'OUTRO' && final.targetZoom !== undefined && blend.overview) {
        center = final.center;
        zoom = overviewZoom(final, viewportAdjustment, this.zoomOffset);
      }
      // As the map recedes, keep pan distance proportional to the visible
      // span. A linear geographic pan at street zoom can cross many screens.
      const span = blend.overview ? blend.from.zoom - zoom : 0;
      // On entry from the overview, shrink the remaining screen-space
      // distance as zoom grows. Geographic interpolation loses the head.
      const zoomIn = zoom - blend.from.zoom;
      const pan = span > 0.01 ? (2 ** (span * t) - 1) / (2 ** span - 1)
        : !blend.position && zoomIn > 0 ? 1 - (1 - t) * 2 ** (-zoomIn * t) : t;
      center = interpolateCoordinate(blend.from.center, center, pan);
      zoom = lerp(blend.from.zoom, zoom, t);
      if (frame.kind === 'TRAVEL' && blend.position) {
        frame = { ...frame, position: interpolateCoordinate(blend.position, frame.position, t) };
      }
      if (ratio >= 1) this.transition = null;
    }
    if (!this.lockToPosition && frame.kind === 'TRAVEL') {
      const canvas = this.map.getCanvas?.();
      if (canvas) center = keepHeadVisible(center, frame.position, zoom, canvas.clientWidth, canvas.clientHeight);
    }
    // A held frame still advances video and HUD time. Avoid firing move
    // events and redrawing the vector map for identical camera updates.
    const stationary = this.playing && activeMediaStop && !blending && this.ownsCamera()
      && this.lastCamera?.zoom === zoom && this.lastCamera.center.lng === center.lng
      && this.lastCamera.center.lat === center.lat && this.framePosition === clampedPosition;
    this.lastCamera = { center, zoom };
    const camera = { center: [center.lng, center.lat] as [number, number], zoom };
    if (this.skipCameraOnce) {
      this.skipCameraOnce = false;
    } else if (this.seekCameraDurationMs > 0) {
      // Only explicit navigation uses MapLibre's short camera transition. The
      // logical cursor and selected media update immediately, even while paused.
      this.map.easeTo({ ...camera, duration: this.seekCameraDurationMs, easing: t => t * t * (3 - 2 * t) });
      this.seekCameraUntil = performance.now() + this.seekCameraDurationMs;
      this.seekCameraDurationMs = 0;
    } else if (!stationary) this.map.jumpTo(camera);
    cameraOwners.set(this.map, this);
    this.warmTilesAhead(viewportAdjustment);
    this.frameIndex = baseIndex;
    this.framePosition = clampedPosition;

    const geometryChanged = this.lastGeometryPosition !== clampedPosition || blending;
    // A separate 30 Hz geometry clock made the trail lag behind the rAF camera.
    // Keep one bounded (four-second) source update per rendered playback frame.
    if (!this.playing || geometryChanged) {
      this.lastGeometryPosition = clampedPosition;
      if (frame.kind === 'TRAVEL') {
        const trail = trailForFrame(this.plan, baseIndex, frame) as { type: string; features: object[] };
        const segment = this.plan.segments[frame.segmentIndex];
        const smallGap = segment?.hideRoute && segment.inferenceSource === 'visual-gap'
          && segment.connectionBefore === 'missing-recording' && segment.distanceMeters < 30;
        if (!segment?.hideRoute || smallGap) {
          // A short GPS seam moves the marker continuously without drawing or
          // counting an unrecorded line, or flashing an unknown-mode marker.
          trail.features.push(headForFrame(smallGap
            ? { ...frame, mobilityClass: movementPresentation(this.plan.segments, frame.segmentIndex).mobilityClass }
            : frame));
        }
        this.setSource('route-progress', trail);
      } else if (previous?.kind !== 'OUTRO' || force || !this.playing) {
        this.setSource('route-progress', this.fullRouteData);
      }
    }
    this.callbacks.onFrame?.(zoom === frame.zoom ? frame : { ...frame, zoom }, baseIndex, this.timeSec, activeStopId, elapsed, holding);
  }

  private cancelTransition(): void {
    this.transition = null;
    this.lastGeometryPosition = -1;
  }

  private beginTransition(to: { center: Coordinate; zoom: number }, moveHead: boolean, durationSec = 2, overview = false): void {
    if (!this.lastCamera) return;
    this.transition = {
      from: this.lastCamera, overview,
      position: moveHead && this.lastFrame?.kind === 'TRAVEL' ? this.lastFrame.position : null,
      startSec: this.timeSec,
      duration: Math.max(1 / (this.plan?.fps || 60), Math.min(durationSec, this.getDuration() - this.timeSec))
    };
    warmMapTilesAhead(this.map, to.center, to.zoom);
  }

  private photoJourneyBoost(distanceMeters: number, mobilityClass: MobilityClass): number {
    const baseBoost = photoJourneyZoomBoost(distanceMeters, mobilityClass);
    if (!this.plan) return baseBoost;
    return baseBoost + photoJourneyDetailZoomBoost(
      this.plan.durationLimits?.extentKm ?? this.plan.durationLimits?.distanceKm ?? 0,
      this.plan.durationSec,
      this.mediaStopDurationSec,
      this.photoDetailZoomStrength,
      mobilityClass
    );
  }

  private stabilizeFreeJourneyZoomBoost(targetBoost: number, timelineSec: number): number {
    const target = clamp(Number(targetBoost) || 0, 0, PHOTO_JOURNEY_MAX_ZOOM_BOOST);
    if (this.displayedFreeJourneyZoomBoost === null || timelineSec + 0.001 < this.displayedFreeJourneyZoomBoostTimelineSec) {
      this.displayedFreeJourneyZoomBoost = target;
      this.displayedFreeJourneyZoomBoostTimelineSec = timelineSec;
      return target;
    }

    const elapsed = timelineSec - this.displayedFreeJourneyZoomBoostTimelineSec;
    this.displayedFreeJourneyZoomBoostTimelineSec = timelineSec;
    if (!(elapsed > 0)) return this.displayedFreeJourneyZoomBoost;

    const dt = clamp(elapsed, 1 / 240, 0.25);
    const delta = target - this.displayedFreeJourneyZoomBoost;
    if (Math.abs(delta) < 0.001) {
      this.displayedFreeJourneyZoomBoost = target;
      return target;
    }
    const zoomingOut = delta < 0;
    const tauSec = zoomingOut ? 0.82 : 1.35;
    const maxRate = zoomingOut ? 0.72 : 0.52;
    const easedStep = delta * (1 - Math.exp(-dt / tauSec));
    const step = clamp(easedStep, -maxRate * dt, maxRate * dt);
    this.displayedFreeJourneyZoomBoost = clamp(this.displayedFreeJourneyZoomBoost + step, 0, PHOTO_JOURNEY_MAX_ZOOM_BOOST);
    return this.displayedFreeJourneyZoomBoost;
  }

  private stabilizePhotoStopZoomBoost(targetBoost: number, timelineSec: number): number {
    const target = clamp(Number(targetBoost) || 0, 0, 0.5);
    if (this.displayedPhotoStopBoost === null || timelineSec + 0.001 < this.displayedPhotoStopBoostTimelineSec) {
      this.displayedPhotoStopBoost = target;
      this.displayedPhotoStopBoostTimelineSec = timelineSec;
      return target;
    }

    const elapsed = timelineSec - this.displayedPhotoStopBoostTimelineSec;
    this.displayedPhotoStopBoostTimelineSec = timelineSec;
    if (!(elapsed > 0)) return this.displayedPhotoStopBoost;

    this.displayedPhotoStopBoost = smoothPhotoStopZoomBoost(this.displayedPhotoStopBoost, target, elapsed);
    return this.displayedPhotoStopBoost;
  }

  private panZoomLimit(position: number): number {
    if (!this.panZoomLimits.length) return 17.3;
    const index = Math.floor(position);
    const next = this.plan?.frames[index + 1];
    const end = next?.kind === 'TRAVEL' && !next.sceneBreak ? index + 1 : index;
    const mix = position - index;
    const budget = this.mediaStopDurationSec > 0 ? MEDIA_PAN_BUDGET : ROUTE_PAN_BUDGET;
    const limit = lerp(this.panZoomLimits[index], this.panZoomLimits[end], mix) + Math.log2(budget);
    // Use CSS pixels, including the destination size during a split change.
    // Never compound the narrow-map limit with the arrival slowdown.
    const screenBudget = this.screenPanBudget();
    const screenLimit = lerp(this.screenZoomLimits[index], this.screenZoomLimits[end], mix) + Math.log2(screenBudget);
    // Positive zoom still applies to the target, not to the maximum pan
    // speed. Otherwise +1.5 can nearly triple motion on a fast transfer.
    return applyUserZoomOffset(Math.min(limit, screenLimit), Math.min(0, this.zoomOffset));
  }

  private trackingZoom(frame: TravelFrame, zoom: number, limit: number, viewportAdjustment: number): number {
    if (frame.cameraMode !== 'AUTO') return zoom;
    // Long trips can inherit a distant view after a flight. Recover detail
    // only where the measured motion leaves enough room on screen.
    const detail = frame.mobilityClass === 'FLIGHT' ? clamp(-viewportAdjustment * 0.5, 0, 0.75)
      : Math.min(0.75, Math.max(0, 8.5 + this.zoomOffset - zoom) * 0.55);
    // Recover toward the local target only within the measured pan limit.
    if (this.compression && frame.modeTargetZoom != null && frame.mobilityClass !== 'FLIGHT' && !frame.longDistanceException) {
      const local = frame.modeTargetZoom + viewportAdjustment + this.zoomOffset;
      return Math.min(limit, Math.max(zoom + detail, lerp(zoom, local, this.compression)));
    }
    return Math.min(limit, zoom + detail);
  }

  private stabilizeZoom(targetZoom: number, timelineSec: number, zoomMotion: number, stopElapsed: number): number {
    const target = clamp(Number(targetZoom) || 0, 4, 17.3);
    if (this.displayedZoom === null || timelineSec + 0.001 < this.displayedZoomTimelineSec) {
      this.displayedZoom = target;
      this.displayedZoomTimelineSec = timelineSec;
      return target;
    }

    const elapsed = timelineSec - this.displayedZoomTimelineSec;
    this.displayedZoomTimelineSec = timelineSec;
    if (!(elapsed > 0)) return this.displayedZoom;

    const dt = clamp(elapsed, 1 / 240, 0.25);
    const delta = target - this.displayedZoom;
    const zoomingOut = delta < 0;
    const tauSec = zoomingOut ? 0.70 : lerp(1.25, 0.42, this.compression);
    // Settle the incoming zoom within two seconds, even on a long video.
    // The departure ramp takes over while the previous scene remains visible.
    const residual = 0.095 * Math.max(0, 1 - stopElapsed / 2);
    const travelRate = zoomingOut ? 0.78 : lerp(0.62, 0.74, this.compression);
    const maxRate = lerp(residual, travelRate, zoomMotion);
    if (Math.abs(delta) < Math.min(0.004, maxRate * dt)) {
      this.displayedZoom = target;
      return target;
    }
    const easedStep = delta * (1 - Math.exp(-dt / tauSec));
    const step = clamp(easedStep, -maxRate * dt, maxRate * dt);
    this.displayedZoom = clamp(this.displayedZoom + step, 4, 17.3);
    return this.displayedZoom;
  }

  private warmTilesAhead(viewportAdjustment: number): void {
    if (!this.plan?.frames.length) return;
    const lookAheadTimeSec = Math.min(this.getDuration(), this.timeSec + TILE_WARMUP_LOOKAHEAD_SEC);
    const mapped = mapScheduledJourneyTime(lookAheadTimeSec, this.stopSchedule, this.plan.durationSec);
    const framePosition = clamp(mapped.routeTimeSec * this.plan.fps, 0, this.plan.frames.length - 1);
    const baseIndex = Math.floor(framePosition);
    const nextIndex = Math.min(baseIndex + 1, this.plan.frames.length - 1);
    const frame = interpolatePlaybackFrame(this.plan.frames[baseIndex], this.plan.frames[nextIndex], framePosition - baseIndex, this.plan);
    let center = frame.center;
    let zoom = frame.zoom;

    if (frame.kind === 'TRAVEL') {
      if (this.lockToPosition) {
        center = frame.position;
        zoom = Number.isFinite(frame.lockedZoom) ? frame.lockedZoom! : frame.zoom;
      }
      if (this.lockToPosition && frame.mobilityClass === 'FLIGHT') {
        zoom = this.stableFlightZooms.get(flightZoomKey(frame)) ?? zoom;
      }
    }
    if (frame.kind === 'TRAVEL' && this.mediaStopDurationSec > 0) {
      const segment = this.plan.segments[frame.segmentIndex];
      const photoDistanceMeters = segment?.pathDistanceMeters ?? segment?.distanceMeters ?? 0;
      zoom = clamp(zoom + this.photoJourneyBoost(photoDistanceMeters, frame.mobilityClass), 4, 17.3);
      const futureMediaStop = Boolean(mapped.activeStopId && !isDayMarkerId(mapped.activeStopId));
      if (futureMediaStop && frame.mobilityClass !== 'FLIGHT') {
        zoom += photoStopZoomBoost(photoDistanceMeters, mapped.activeStopProgress, frame.mobilityClass);
      }
    }
    zoom = frame.kind === 'OUTRO'
      ? overviewZoom(frame, viewportAdjustment, this.zoomOffset)
      : applyUserZoomOffset(zoom + viewportAdjustment, this.zoomOffset);
    if (frame.kind === 'TRAVEL') {
      const limit = this.panZoomLimit(framePosition);
      zoom = this.lockToPosition ? this.trackingZoom(frame, zoom, limit, viewportAdjustment) : Math.min(limit, zoom);
    }
    warmMapTilesAhead(this.map, center, zoom, this.lastCamera?.zoom);
  }

  private cameraViewport(): { width: number; height: number } {
    if (this.viewportOverride && performance.now() < this.viewportOverride.until) return this.viewportOverride;
    const canvas = this.map.getCanvas?.();
    return {
      width: canvas?.clientWidth || this.plan?.viewportWidth || Infinity,
      height: canvas?.clientHeight || this.plan?.viewportHeight || Infinity
    };
  }

  private screenPanBudget(): number {
    const { width, height } = this.cameraViewport();
    // Keep motion near two thirds of the shorter side per second. A tiny
    // split should not pull the camera farther back than a photo arrival.
    return Math.max(MEDIA_RAMP_BUDGET, Math.min(width, height) * 0.64);
  }

  private viewportZoomAdjustment(): number {
    if (!this.plan?.viewportWidth || !this.plan.viewportHeight) return 0;
    const { width, height } = this.cameraViewport();
    return Math.log2(Math.min(width / this.plan.viewportWidth, height / this.plan.viewportHeight));
  }

  private ownsCamera(): boolean {
    return cameraOwners.get(this.map) === this;
  }

  private setSource(id: string, data: object): void {
    (this.map.getSource(id) as GeoJSONSource | undefined)?.setData(data as never);
  }

  private updatePanLimits(plan: PlaybackPlan): void {
    const { limits, screen } = buildPanZoomLimits(plan, this.stopSchedule, this.compression, this.mediaStopDurationSec > 0, this.lockToPosition);
    this.panZoomLimits = limits;
    this.screenZoomLimits = screen;
  }

  private replaceStops(stops: PlaybackStop[]): void {
    const next = buildStopSchedule(stops, this.plan?.durationSec ?? 0);
    this.stops = next.stops;
    this.stopSchedule = next.schedule;
    this.stopById = new Map(next.schedule.map(stop => [stop.id, stop]));
    this.stopDurationSec = next.totalDurationSec;
    this.mediaStopDurationSec = next.stops.reduce((sum, stop) =>
      isDayMarkerId(stop.id) ? sum : sum + Math.max(0, Number(stop.durationSec) || 0), 0);
    if (this.plan) this.updatePanLimits(this.plan);
    if (!this.mediaStopDurationSec) {
      this.displayedFreeJourneyZoomBoost = null;
      this.displayedFreeJourneyZoomBoostTimelineSec = this.timeSec;
      this.displayedPhotoStopBoost = null;
      this.displayedPhotoStopBoostTimelineSec = this.timeSec;
    }
  }
}

// The final overview already has a planned zoom curve and must contain the whole trip.
function overviewZoom(frame: PlaybackFrame, viewportAdjustment: number, offset: number): number {
  const value = frame.zoom + viewportAdjustment;
  if (frame.kind !== 'OUTRO' || frame.targetZoom === undefined) return applyUserZoomOffset(value, offset);
  return clamp(value + Math.min(0, offset), 0, 17.3);
}

function keepHeadVisible(center: Coordinate, position: Coordinate, zoom: number, width: number, height: number): Coordinate {
  if (!(width > 0 && height > 0)) return center;
  const scale = 512 * 2 ** zoom;
  const anchor = mercatorProject(center);
  const head = mercatorProject(position);
  const dx = shortestLongitudeDelta(center.lng, position.lng) / 360;
  const dy = head.y - anchor.y;
  const xLimit = width * 0.40 / scale;
  const yLimit = height * 0.38 / scale;
  if (Math.abs(dx) <= xLimit && Math.abs(dy) <= yLimit) return center;
  return mercatorUnproject({
    x: anchor.x + dx - clamp(dx, -xLimit, xLimit),
    y: anchor.y + dy - clamp(dy, -yLimit, yLimit)
  });
}

export function applyUserZoomOffset(baseZoom: number, currentOffset: number): number {
  const current = clamp(Number(currentOffset) || 0, ZOOM_OFFSET_MIN, ZOOM_OFFSET_MAX);
  return clamp((Number(baseZoom) || 0) + current, 4, 17.3);
}

export function photoJourneyZoomBoost(distanceMeters: number, mobilityClass: MobilityClass): number {
  if (mobilityClass === 'FLIGHT') return 0;
  const distanceKm = Math.max(0, Number(distanceMeters) || 0) / 1000;
  return PHOTO_JOURNEY_BASE_ZOOM_BOOST + 1.08 * Math.exp(-distanceKm / 20);
}

export function photoJourneyDetailZoomBoost(
  extentKm: number,
  routeDurationSec: number,
  mediaStopDurationSec: number,
  strength: number,
  mobilityClass: MobilityClass
): number {
  if (mobilityClass === 'FLIGHT') return 0;
  const resolvedStrength = clamp(Number(strength) || 0, 0, PHOTO_DETAIL_ZOOM_STRENGTH_MAX);
  const stopSeconds = Math.max(0, Number(mediaStopDurationSec) || 0);
  if (!(resolvedStrength > 0) || !(stopSeconds > 0)) return 0;

  const extent = Math.max(0, Number(extentKm) || 0);
  const routeSeconds = Math.max(1, Number(routeDurationSec) || 1);
  const dwellRatio = stopSeconds / routeSeconds;
  const smallAreaFactor = Math.exp(-extent / 24);
  const dwellFactor = 1 - Math.exp(-dwellRatio / 0.55);
  return clamp(1.35 * smallAreaFactor * dwellFactor * resolvedStrength, 0, 1.8);
}

export function photoJourneyZoom(baseZoom: number, distanceMeters: number, mobilityClass: MobilityClass): number {
  return clamp(baseZoom + photoJourneyZoomBoost(distanceMeters, mobilityClass), 4, 17.3);
}

export function photoStopZoomBoost(distanceMeters: number, progress: number, mobilityClass: MobilityClass): number {
  if (mobilityClass === 'FLIGHT') return 0;
  const distanceKm = Math.max(0, Number(distanceMeters) || 0) / 1000;
  const shortRouteFactor = Math.exp(-distanceKm / 18);
  const maxBoost = 0.08 + 0.18 * shortRouteFactor;
  const normalized = clamp(Number(progress) || 0, 0, 1);
  const eased = 1 - Math.pow(1 - normalized, 2.0);
  return maxBoost * eased;
}

export function smoothPhotoStopZoomBoost(currentBoost: number, targetBoost: number, elapsedSec: number): number {
  const current = clamp(Number(currentBoost) || 0, 0, 0.5);
  const target = clamp(Number(targetBoost) || 0, 0, 0.5);
  const dt = clamp(Number(elapsedSec) || 0, 0, 0.25);
  if (!(dt > 0) || Math.abs(target - current) < 0.0005) return target;

  const releasing = target < current;
  const tauSec = releasing ? 4.8 : 0.75;
  const maxRate = releasing ? 0.09 : 0.34;
  const delta = target - current;
  const easedStep = delta * (1 - Math.exp(-dt / tauSec));
  const step = clamp(easedStep, -maxRate * dt, maxRate * dt);
  return clamp(current + step, 0, 0.5);
}

export function stabilizeTileZoomBoundary(zoom: number, currentLevel: number | null): { zoom: number; level: number } {
  const target = clamp(Number(zoom) || 0, 4, 17.3);
  if (currentLevel === null || !Number.isFinite(currentLevel)) {
    return { zoom: target, level: Math.floor(target) };
  }

  let level = Math.floor(currentLevel);
  if (target >= level + 1 + TILE_ZOOM_HYSTERESIS || target < level - TILE_ZOOM_HYSTERESIS) {
    level = Math.floor(target);
    return { zoom: target, level };
  }

  // Hysteresis may retain a bookkeeping level, never the visible camera zoom.
  // Holding at n +/- .001 then releasing at n +/- .07 made every integer
  // crossing freeze and jump even when playback was rendering at display rate.
  return { zoom: target, level };
}

function interpolatePlaybackFrame(frame: PlaybackFrame, next: PlaybackFrame, mix: number, plan: PlaybackPlan): PlaybackFrame {
  const ratio = clamp(mix, 0, 1);
  if (ratio <= 0 || frame.kind !== next.kind) return frame;
  if (frame.kind !== 'TRAVEL' || next.kind !== 'TRAVEL') {
    return {
      ...frame,
      center: interpolateCoordinate(frame.center, next.center, ratio),
      position: interpolateCoordinate(frame.position, next.position, ratio),
      zoom: lerp(frame.zoom, next.zoom, ratio)
    };
  }
  if (framesDisconnected(plan, frame, next)) return frame;
  const targetA = trackingTargetProjected(frame);
  const targetB = trackingTargetProjected(next);
  const lockedCenter = frame.lockedCenter && next.lockedCenter
    ? interpolateCoordinate(frame.lockedCenter, next.lockedCenter, ratio)
    : frame.lockedCenter;
  const lockedZoom = Number.isFinite(frame.lockedZoom) && Number.isFinite(next.lockedZoom)
    ? lerp(frame.lockedZoom!, next.lockedZoom!, ratio)
    : frame.lockedZoom;
  return {
    ...frame,
    position: interpolateCoordinate(frame.position, next.position, ratio),
    center: interpolateCoordinate(frame.center, next.center, ratio),
    lockedCenter,
    lockedZoom,
    zoom: lerp(frame.zoom, next.zoom, ratio),
    targetCenterX: lerp(targetA.x, targetB.x, ratio),
    targetCenterY: lerp(targetA.y, targetB.y, ratio),
    speedKmh: lerp(frame.speedKmh, next.speedKmh, ratio),
    progress: frame.segmentIndex === next.segmentIndex ? lerp(frame.progress, next.progress, ratio) : frame.progress
  };
}

function interpolateCoordinate(a: Coordinate, b: Coordinate, mix: number): Coordinate {
  const projectedA = mercatorProject(a);
  const projectedB = mercatorProject({ ...b, lng: a.lng + shortestLongitudeDelta(a.lng, b.lng) });
  return mercatorUnproject({
    x: lerp(projectedA.x, projectedB.x, mix),
    y: lerp(projectedA.y, projectedB.y, mix)
  });
}

function lerp(a: number, b: number, mix: number): number {
  return a + (b - a) * mix;
}

// In Mercator space the projected step scales by 2^zoom. Store the zoom
// for one pixel/second, independent of viewport and preferences. The two
// passes anticipate a fast edge and ease back after it without moving the
// marker, modifying the route clock, or allocating frames for long holds.
function buildPanZoomLimits(plan: PlaybackPlan, schedule: ScheduledStop[], compression: number, hasMedia: boolean, locked: boolean) {
  const limits = new Float64Array(plan.frames.length).fill(18);
  // Only photo journeys need a second ceiling. Share the projection
  // work and keep both trajectories independent of live split sizes.
  const screen = hasMedia ? limits.slice() : limits;
  const ramps = new Uint8Array(plan.frames.length);
  let stopIndex = 0;
  let previousDx = 0;
  let previousDy = 0;
  for (let i = 1; i < plan.frames.length; i++) {
    const a = plan.frames[i - 1];
    const b = plan.frames[i];
    if (a.kind !== 'TRAVEL' || b.kind !== 'TRAVEL' || framesDisconnected(plan, a, b)) {
      previousDx = previousDy = 0;
      continue;
    }
    const seconds = i / plan.fps;
    while (stopIndex < schedule.length && schedule[stopIndex].atSec < seconds) stopIndex++;
    const previous = schedule[stopIndex - 1];
    const next = schedule[stopIndex];
    // The derivative of the stop ramp u²(2-u) peaks at 4/3.
    const leaving = previous && seconds - previous.atSec <= STOP_RAMP_SEC;
    const arriving = next && next.atSec - seconds <= STOP_RAMP_SEC;
    const ramp = leaving || arriving;
    if (ramp) ramps[i] = 1;
    const mediaRamp = (leaving && !isDayMarkerId(previous.id)) || (arriving && !isDayMarkerId(next.id));
    const dx = shortestLongitudeDelta(a.position.lng, b.position.lng) / 360;
    const dy = mercatorProject(b.position).y - mercatorProject(a.position).y;
    let distance = Math.hypot(dx, dy);
    // A reversal can be jarring even when both edges respect the speed
    // limit. Anticipate the change of velocity without cutting the corner.
    const change = locked && (previousDx || previousDy)
      ? Math.hypot(dx - previousDx, dy - previousDy) : 0;
    previousDx = dx;
    previousDy = dy;
    if (!locked) {
      const cx = shortestLongitudeDelta(a.center.lng, b.center.lng) / 360;
      const cy = mercatorProject(b.center).y - mercatorProject(a.center).y;
      distance = Math.max(distance, Math.hypot(cx, cy));
    }
    const scale = 512 * plan.fps * (ramp ? 4 / 3 : 1);
    const turn = Math.min(change * scale * 1.1, MEDIA_RAMP_BUDGET / 2 ** TURN_ZOOM_FLOOR);
    const speed = Math.max(distance * scale, turn);
    if (speed > 0) {
      // A lower peak during stops also softens short high-speed legs
      // between two groups without changing the allocated travel time.
      const base = Math.log2(1 / speed);
      if (hasMedia) {
        screen[i - 1] = Math.min(screen[i - 1], base);
        screen[i] = base;
      }
      // Use one limit on hidden transfers, including photo arrivals.
      const budget = hasMedia ? MEDIA_PAN_BUDGET : ROUTE_PAN_BUDGET;
      const peak = plan.segments[b.segmentIndex]?.hideRoute ? HIDDEN_PAN_BUDGET
        : mediaRamp ? MEDIA_RAMP_BUDGET : budget;
      const ceiling = base + Math.log2(peak / budget);
      limits[i - 1] = Math.min(limits[i - 1], ceiling);
      limits[i] = ceiling;
    }
  }
  const zoomOut = lerp(0.72, 0.78, compression);
  const zoomIn = lerp(0.55, 0.74, compression);
  for (let i = limits.length - 2; i >= 0; i--) {
    const next = plan.frames[i + 1];
    if (next.kind === 'TRAVEL' && next.sceneBreak) continue;
    // Compensate for the ramp derivative in both passes. Otherwise the
    // ceiling itself can force an abrupt zoom even on a smooth trajectory.
    const step = (ramps[i + 1] ? 0.42 : zoomOut) / plan.fps;
    limits[i] = Math.min(limits[i], limits[i + 1] + step);
    if (hasMedia) screen[i] = Math.min(screen[i], screen[i + 1] + step);
  }
  for (let i = 1; i < limits.length; i++) {
    const current = plan.frames[i];
    if (current.kind === 'TRAVEL' && current.sceneBreak) continue;
    const step = (ramps[i] ? 0.36 : zoomIn) / plan.fps;
    limits[i] = Math.min(limits[i], limits[i - 1] + step);
    if (hasMedia) screen[i] = Math.min(screen[i], screen[i - 1] + step);
  }
  return { limits, screen };
}

function buildStableFlightZooms(plan: PlaybackPlan): Map<string, number> {
  const result = new Map<string, number>();
  for (const frame of plan.frames) {
    if (frame.kind !== 'TRAVEL' || frame.mobilityClass !== 'FLIGHT') continue;
    const candidate = Number.isFinite(frame.lockedZoom) ? frame.lockedZoom! : frame.zoom;
    const key = flightZoomKey(frame);
    const previous = result.get(key);
    result.set(key, previous === undefined ? candidate : Math.min(previous, candidate));
  }
  return result;
}

function flightZoomKey(frame: TravelFrame): string {
  return `${frame.sceneId}:${frame.mobilityClass}`;
}

function buildStopSchedule(stops: PlaybackStop[], routeDurationSec: number): StopSchedule {
  const sorted = stops.filter(stop => stop.durationSec > 0).sort((a, b) => {
    const time = a.atSec - b.atSec;
    if (Math.abs(time) > 1e-9) return time;
    return Number(isDayMarkerId(b.id)) - Number(isDayMarkerId(a.id));
  });
  let added = 0;
  const schedule = sorted.map(stop => {
    const duration = Math.max(0, Number(stop.durationSec) || 0);
    const routeTimeSec = clamp(stop.atSec, 0, routeDurationSec);
    const journeyStartSec = routeTimeSec + added;
    added += duration;
    return { ...stop, atSec: routeTimeSec, durationSec: duration, journeyStartSec, journeyEndSec: journeyStartSec + duration, addedThroughSec: added };
  });
  return { stops: sorted, schedule, totalDurationSec: added };
}

function mapScheduledJourneyTime(timeSec: number, schedule: ScheduledStop[], routeDurationSec: number): ScheduledJourneyTime {
  let low = 0;
  let high = schedule.length - 1;
  let index = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (schedule[middle].journeyStartSec <= timeSec) {
      index = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  const stop = schedule[index];
  if (stop && timeSec < stop.journeyEndSec) {
    const duration = Math.max(stop.journeyEndSec - stop.journeyStartSec, 1e-9);
    return {
      routeTimeSec: clamp(stop.atSec, 0, routeDurationSec),
      activeStopId: stop.id,
      activeStopProgress: clamp((timeSec - stop.journeyStartSec) / duration, 0, 1),
      zoomMotion: 0
    };
  }
  const routeTime = clamp(timeSec - (stop?.addedThroughSec ?? 0), 0, routeDurationSec);
  const next = schedule[index + 1];
  // Match the zoom rate to the existing arrival/departure ramp. Work in
  // journey seconds so consecutive photos never briefly return to full speed.
  const distance = Math.min(
    stop ? timeSec - stop.journeyEndSec : Infinity,
    next ? next.journeyStartSec - timeSec : Infinity
  );
  const u = clamp(distance / STOP_RAMP_SEC, 0, 1);
  return {
    routeTimeSec: easeStopRouteTime(routeTime, stop, next, routeDurationSec),
    activeStopId: null,
    activeStopProgress: 0,
    zoomMotion: u * u * (3 - 2 * u)
  };
}

// Sample the existing planned path with a bounded time curve. Both the camera
// and route geometry stop at the photo; no second camera tracking filter or
// extra journey time is introduced. Neighboring windows never overlap.
function easeStopRouteTime(routeTime: number, previous: ScheduledStop | undefined, next: ScheduledStop | undefined, duration: number): number {
  const start = previous?.atSec ?? 0;
  const end = next?.atSec ?? duration;
  const window = Math.min(STOP_RAMP_SEC, (end - start) / 2);
  if (!(window > 0)) return routeTime;
  if (previous && routeTime < start + window) {
    const u = clamp((routeTime - start) / window, 0, 1);
    return start + window * u * u * (2 - u);
  }
  if (next && routeTime > end - window) {
    const u = clamp((routeTime - (end - window)) / window, 0, 1);
    return end - window + window * (u + u * u * (1 - u));
  }
  return routeTime;
}

function journeyTimeForRouteTime(routeTimeSec: number, schedule: ScheduledStop[], routeDurationSec: number): number {
  const routeTime = clamp(routeTimeSec, 0, routeDurationSec);
  const index = schedule.findIndex(stop => stop.atSec >= routeTime);
  const next = index < 0 ? undefined : schedule[index];
  const previous = schedule[(index < 0 ? schedule.length : index) - 1];
  let nominalTime = routeTime;
  // Invert only inside a ramp when live stop settings change. This preserves
  // the visible route position, including just before or after a photo.
  if (Math.abs(easeStopRouteTime(routeTime, previous, next, routeDurationSec) - routeTime) > 1e-12) {
    let low = previous?.atSec ?? 0;
    let high = next?.atSec ?? routeDurationSec;
    for (let i = 0; i < 48; i += 1) {
      const middle = (low + high) / 2;
      if (easeStopRouteTime(middle, previous, next, routeDurationSec) < routeTime) low = middle;
      else high = middle;
    }
    nominalTime = (low + high) / 2;
  }
  return nominalTime + (previous?.addedThroughSec ?? 0);
}

export function remapJourneyTimeForStops(timeSec: number, previousStops: PlaybackStop[], nextStops: PlaybackStop[], routeDurationSec: number): number {
  const previous = buildStopSchedule(previousStops, routeDurationSec);
  const next = buildStopSchedule(nextStops, routeDurationSec);
  const mapped = mapScheduledJourneyTime(timeSec, previous.schedule, routeDurationSec);
  if (mapped.activeStopId) {
    const oldStop = previous.schedule.find(stop => stop.id === mapped.activeStopId);
    const newStop = next.schedule.find(stop => stop.id === mapped.activeStopId);
    if (oldStop && newStop) {
      const oldDuration = Math.max(oldStop.journeyEndSec - oldStop.journeyStartSec, 1e-9);
      const progress = clamp((timeSec - oldStop.journeyStartSec) / oldDuration, 0, 1);
      return newStop.journeyStartSec + (newStop.journeyEndSec - newStop.journeyStartSec) * progress;
    }
  }
  return journeyTimeForRouteTime(mapped.routeTimeSec, next.schedule, routeDurationSec);
}

export function mapJourneyTime(timeSec: number, stops: PlaybackStop[], routeDurationSec: number): { routeTimeSec: number; activeStopId: string | null } {
  const { schedule } = buildStopSchedule(stops, routeDurationSec);
  const { routeTimeSec, activeStopId } = mapScheduledJourneyTime(timeSec, schedule, routeDurationSec);
  return { routeTimeSec, activeStopId };
}

function trackingTargetProjected(frame: TravelFrame): { x: number; y: number } {
  return Number.isFinite(frame.targetCenterX) && Number.isFinite(frame.targetCenterY)
    ? { x: frame.targetCenterX!, y: frame.targetCenterY! }
    : mercatorProject(frame.center || frame.position);
}

function fullRoute(plan: PlaybackPlan): object {
  const travel = plan.frames.filter((frame): frame is TravelFrame => frame.kind === 'TRAVEL');
  return lineFeatures(travel, plan);
}

function trailForFrame(plan: PlaybackPlan, index: number, current?: TravelFrame): object {
  const maxFrames = Math.max(2, Math.round(plan.fps * 4));
  const frames: TravelFrame[] = [];
  for (let cursor = index; cursor >= 0 && frames.length < maxFrames; cursor -= 1) {
    const frame = plan.frames[cursor];
    if (frame.kind !== 'TRAVEL') break;
    frames.push(frame);
  }
  frames.reverse();
  if (current && frames.length) frames[frames.length - 1] = current;
  return lineFeatures(frames, plan, true);
}

function framesDisconnected(plan: PlaybackPlan, a: TravelFrame, b: TravelFrame): boolean {
  if (a.sceneId !== b.sceneId) return true;
  return a.segmentIndex !== b.segmentIndex && haversineMeters(plan.segments[a.segmentIndex].end, plan.segments[b.segmentIndex].start) > 30;
}

function lineFeatures(frames: TravelFrame[], plan: PlaybackPlan, trail = false): object {
  if (!frames.length) return emptyCollection();
  if (frames.some(frame => plan.segments[frame.segmentIndex]?.hideRoute)) {
    const groups: TravelFrame[][] = [];
    let group: TravelFrame[] = [];
    for (const frame of frames) {
      if (plan.segments[frame.segmentIndex]?.hideRoute) {
        if (group.length) groups.push(group);
        group = [];
      } else group.push(frame);
    }
    if (group.length) groups.push(group);
    return { type: 'FeatureCollection', features: groups.flatMap(items =>
      (lineFeatures(items, plan, trail) as { features: object[] }).features) };
  }
  const features: object[] = [];
  let mode = frames[0].mobilityClass;
  let scene = frames[0].sceneId;
  let coordinates: number[][] = [[frames[0].position.lng, frames[0].position.lat]];

  const flush = () => {
    if (coordinates.length === 1) coordinates.push([...coordinates[0]]);
    features.push({
      type: 'Feature',
      properties: { mobilityClass: mode, color: COLORS[mode], trail },
      geometry: { type: 'LineString', coordinates }
    });
  };

  for (let index = 1; index < frames.length; index += 1) {
    const frame = frames[index];
    if (frame.mobilityClass !== mode || frame.sceneId !== scene || framesDisconnected(plan, frames[index - 1], frame)) {
      flush();
      const continuous = !framesDisconnected(plan, frames[index - 1], frame);
      mode = frame.mobilityClass;
      scene = frame.sceneId;
      // A transport/color change still shares its boundary edge with the route.
      // Scene cuts and hidden recording gaps must remain disconnected.
      coordinates = continuous
        ? [[frames[index - 1].position.lng, frames[index - 1].position.lat], [frame.position.lng, frame.position.lat]]
        : [[frame.position.lng, frame.position.lat]];
    } else {
      coordinates.push([frame.position.lng, frame.position.lat]);
    }
  }
  flush();
  return { type: 'FeatureCollection', features };
}

function headForFrame(frame: TravelFrame): object {
  return {
    type: 'Feature',
    properties: { color: COLORS[frame.mobilityClass] },
    geometry: { type: 'Point', coordinates: [frame.position.lng, frame.position.lat] }
  };
}

function emptyCollection(): object {
  return { type: 'FeatureCollection', features: [] };
}
