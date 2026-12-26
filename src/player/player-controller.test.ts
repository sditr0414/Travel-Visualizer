import type { Map } from 'maplibre-gl';
import { PlayerController, applyUserZoomOffset, mapJourneyTime, photoJourneyDetailZoomBoost, photoJourneyZoom, photoStopZoomBoost, remapJourneyTimeForStops, smoothPhotoStopZoomBoost, stabilizeTileZoomBoundary } from './player-controller';
import { simplePlan } from '../test/fixtures';

describe('photo journey stops', () => {
  const stops = [{ id: 'a', atSec: 10, durationSec: 3 }, { id: 'b', atSec: 20, durationSec: 5 }];

  it('holds route time while a media stop is active', () => {
    expect(mapJourneyTime(11, stops, 60)).toEqual({ routeTimeSec: 10, activeStopId: 'a' });
    expect(mapJourneyTime(15, stops, 60)).toEqual({ routeTimeSec: 12, activeStopId: null });
    expect(mapJourneyTime(25, stops, 60)).toEqual({ routeTimeSec: 20, activeStopId: 'b' });
    expect(mapJourneyTime(31, stops, 60)).toEqual({ routeTimeSec: 23, activeStopId: null });
  });

  it('preserves route progress when photo stops are added or removed', () => {
    const photoStops = [{ id: 'photo', atSec: 10, durationSec: 4 }];
    expect(remapJourneyTimeForStops(18, photoStops, [], 60)).toBe(14);
    expect(remapJourneyTimeForStops(14, [], photoStops, 60)).toBe(18);
  });

  it('preserves progress inside the same media stop when its duration changes', () => {
    expect(remapJourneyTimeForStops(
      12,
      [{ id: 'photo', atSec: 10, durationSec: 4 }],
      [{ id: 'photo', atSec: 10, durationSec: 8 }],
      60
    )).toBe(14);
  });

  it('preserves the visible route position when stops change during arrival or departure', () => {
    const previous = [{ id: 'photo', atSec: 10, durationSec: 2 }];
    const next = [...previous, { id: 'nearby', atSec: 10.25, durationSec: 1 }];
    for (const time of [9.7, 12.1]) {
      const route = mapJourneyTime(time, previous, 30).routeTimeSec;
      const remapped = remapJourneyTimeForStops(time, previous, next, 30);
      expect(mapJourneyTime(remapped, next, 30).routeTimeSec).toBeCloseTo(route, 9);
      expect(remapJourneyTimeForStops(time, previous, [], 30)).toBeCloseTo(route, 9);
    }
  });

  it('keeps short gaps and consecutive photos monotonic and stationary during every dwell', () => {
    const dense = [
      { id: 'first', atSec: 0, durationSec: 1 },
      { id: 'second', atSec: 0, durationSec: 1 },
      { id: 'nearby', atSec: 0.1, durationSec: 1 },
      { id: 'last', atSec: 1, durationSec: 1 }
    ];
    let previousTime = 0;
    for (let i = 0; i <= 1000; i += 1) {
      const frame = mapJourneyTime(i / 200, dense, 1);
      expect(frame.routeTimeSec).toBeGreaterThanOrEqual(previousTime - 1e-10);
      if (frame.activeStopId) expect(frame.routeTimeSec).toBe(dense.find(stop => stop.id === frame.activeStopId)!.atSec);
      previousTime = frame.routeTimeSec;
    }
    expect(previousTime).toBe(1);
  });

  it('does not slow down for zero-duration stops or a route without photos', () => {
    for (const time of [0, 9.8, 10, 10.2, 30]) {
      expect(mapJourneyTime(time, [{ id: 'disabled', atSec: 10, durationSec: 0 }], 30)).toEqual({ routeTimeSec: time, activeStopId: null });
      expect(mapJourneyTime(time, [], 30)).toEqual({ routeTimeSec: time, activeStopId: null });
    }
  });

  it('caches the total stop duration when stops change', () => {
    const map = {
      getSource: () => ({ setData: vi.fn() }),
      jumpTo: vi.fn()
    } as unknown as Map;
    const controller = new PlayerController(map);
    const plan = simplePlan();
    controller.loadPlan(plan, stops);
    expect(controller.getDuration()).toBe(plan.durationSec + 8);
    controller.setStops([{ id: 'only', atSec: 1, durationSec: 2 }]);
    expect(controller.getDuration()).toBe(plan.durationSec + 2);
  });

  it('keeps photo journeys closer with a continuous distance-based detail boost', () => {
    const short = photoJourneyZoom(12, 1_500, 'WALK');
    const medium = photoJourneyZoom(12, 12_000, 'ROAD');
    const long = photoJourneyZoom(12, 60_000, 'ROAD');

    expect(short).toBeGreaterThan(13.5);
    expect(short).toBeGreaterThan(medium);
    expect(medium).toBeGreaterThan(long);
    expect(long).toBeGreaterThan(12.6);
    expect(photoJourneyZoom(8, 1_500, 'FLIGHT')).toBe(8);
  });

  it('adds adjustable detail zoom when photo dwell time is long and the trip extent is small', () => {
    const smallArea = photoJourneyDetailZoomBoost(3, 120, 120, 1, 'WALK');
    const wideArea = photoJourneyDetailZoomBoost(60, 120, 120, 1, 'WALK');
    const shortDwell = photoJourneyDetailZoomBoost(3, 120, 20, 1, 'WALK');

    expect(smallArea).toBeGreaterThan(0.9);
    expect(smallArea).toBeGreaterThan(wideArea);
    expect(smallArea).toBeGreaterThan(shortDwell);
    expect(photoJourneyDetailZoomBoost(3, 120, 120, 0, 'WALK')).toBe(0);
    expect(photoJourneyDetailZoomBoost(3, 120, 120, 1.5, 'WALK')).toBeGreaterThan(smallArea);
    expect(photoJourneyDetailZoomBoost(3, 120, 120, 1.5, 'FLIGHT')).toBe(0);
  });

  it('applies photo detail zoom live without changing the base route controller behavior', () => {
    const jumpTo = vi.fn();
    const map = { getSource: () => ({ setData: vi.fn() }), jumpTo } as unknown as Map;
    const plan = simplePlan();
    plan.durationSec = 60;
    plan.durationLimits.extentKm = 2;
    const controller = new PlayerController(map);
    controller.setPhotoDetailZoomStrength(1);
    controller.loadPlan(plan, [{ id: 'photo', atSec: 0, durationSec: 60 }]);
    const detailed = (jumpTo.mock.calls.at(-1)?.[0] as { zoom: number }).zoom;

    controller.setPhotoDetailZoomStrength(0);
    const base = (jumpTo.mock.calls.at(-1)?.[0] as { zoom: number }).zoom;
    expect(detailed).toBeGreaterThan(base + 0.8);
  });

  it('keeps photo detail strength effective in unlocked cinematic mode without saturating at the legacy boost cap', () => {
    const plan = simplePlan();
    plan.durationSec = 60;
    plan.durationLimits.extentKm = 2;
    const jumpTo = vi.fn();
    const map = { getSource: () => ({ setData: vi.fn() }), jumpTo } as unknown as Map;
    const controller = new PlayerController(map);
    controller.setLockToPosition(false);
    controller.setPhotoDetailZoomStrength(0.5);
    controller.loadPlan(plan, [{ id: 'photo', atSec: 0, durationSec: 60 }]);
    const low = (jumpTo.mock.calls.at(-1)?.[0] as { zoom: number }).zoom;

    controller.setPhotoDetailZoomStrength(1.5);
    const high = (jumpTo.mock.calls.at(-1)?.[0] as { zoom: number }).zoom;
    expect(high).toBeGreaterThan(low + 0.6);
  });

  it('continues easing closer while a short-route photo is on screen', () => {
    const early = photoStopZoomBoost(1_500, 0.25, 'WALK');
    const late = photoStopZoomBoost(1_500, 0.85, 'WALK');
    const longRoute = photoStopZoomBoost(60_000, 0.85, 'ROAD');

    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeGreaterThan(longRoute);
    expect(photoStopZoomBoost(1_500, 0.85, 'FLIGHT')).toBe(0);
  });

  it('releases a photo zoom boost slowly instead of snapping out between nearby photos', () => {
    const peak = photoStopZoomBoost(1_500, 1, 'WALK');
    const afterFirstRelease = smoothPhotoStopZoomBoost(peak, 0, 0.1);
    const afterSecondRelease = smoothPhotoStopZoomBoost(afterFirstRelease, 0, 0.1);

    expect(peak - afterFirstRelease).toBeLessThan(0.02);
    expect(afterSecondRelease).toBeLessThan(afterFirstRelease);
    expect(afterSecondRelease).toBeGreaterThan(peak - 0.03);

    const nextPhotoTarget = Math.max(afterSecondRelease, photoStopZoomBoost(1_500, 0.15, 'WALK'));
    const resumed = smoothPhotoStopZoomBoost(afterSecondRelease, nextPhotoTarget, 0.1);
    expect(resumed).toBeGreaterThanOrEqual(afterSecondRelease);
  });

  it('applies the user zoom offset as an absolute final camera adjustment', () => {
    expect(applyUserZoomOffset(11, 1.2)).toBeCloseTo(12.2, 5);
    expect(applyUserZoomOffset(11, -1.2)).toBeCloseTo(9.8, 5);
    expect(applyUserZoomOffset(8, 1.2)).toBeCloseTo(9.2, 5);
  });

  it('applies user zoom to current-position travel, stable flight, and outro map cameras', () => {
    const jumpTo = vi.fn();
    const map = {
      getSource: () => ({ setData: vi.fn() }),
      jumpTo
    } as unknown as Map;
    const plan = simplePlan();
    plan.zoomOffset = 1.2;
    const first = plan.frames[0];
    const outro = plan.frames[1];
    if (first.kind !== 'TRAVEL' || outro.kind !== 'OUTRO') throw new Error('fixture shape changed');

    const controller = new PlayerController(map);
    controller.setZoomOffset(1.2);
    controller.loadPlan(plan);
    let camera = jumpTo.mock.calls.at(-1)?.[0] as { zoom: number };
    expect(camera.zoom).toBeCloseTo(first.zoom + 1.2, 5);

    controller.seek(plan.durationSec);
    camera = jumpTo.mock.calls.at(-1)?.[0] as { zoom: number };
    expect(camera.zoom).toBeCloseTo(outro.zoom + 1.2, 5);

    const flightPlan = simplePlan();
    const flight = flightPlan.frames[0];
    if (flight.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    flight.mobilityClass = 'FLIGHT';
    flight.zoom = 8;
    flight.lockedZoom = 8;
    const flightController = new PlayerController(map);
    flightController.setZoomOffset(1.2);
    flightController.loadPlan(flightPlan);
    camera = jumpTo.mock.calls.at(-1)?.[0] as { zoom: number };
    expect(camera.zoom).toBeCloseTo(9.2, 5);
  });

  it('applies zoom-out after photo journey boosts so lower clamping does not cancel the user setting', () => {
    const jumpTo = vi.fn();
    const map = {
      getSource: () => ({ setData: vi.fn() }),
      jumpTo
    } as unknown as Map;
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    first.zoom = 4.2;
    first.lockedZoom = 4.2;

    const controller = new PlayerController(map);
    controller.setZoomOffset(-1.5);
    controller.loadPlan(plan, [{ id: 'photo', atSec: 0, durationSec: 1 }]);

    const camera = jumpTo.mock.calls.at(-1)?.[0] as { zoom: number };
    const photoBaseZoom = photoJourneyZoom(4.2, plan.segments[0].distanceMeters, first.mobilityClass);
    expect(camera.zoom).toBeCloseTo(applyUserZoomOffset(photoBaseZoom, -1.5), 5);
  });

  it('does not let an inactive journey controller overwrite the shared map on zoom preference changes', () => {
    const jumpTo = vi.fn();
    const map = {
      getSource: () => ({ setData: vi.fn() }),
      jumpTo
    } as unknown as Map;
    const routeController = new PlayerController(map);
    const photoController = new PlayerController(map);
    routeController.loadPlan(simplePlan());
    photoController.loadPlan(simplePlan(), [{ id: 'photo', atSec: 0, durationSec: 1 }]);
    routeController.seek(0);
    jumpTo.mockClear();

    routeController.setZoomOffset(1);
    const activeCamera = jumpTo.mock.calls.at(-1)?.[0] as { zoom: number };
    expect(activeCamera.zoom).toBeCloseTo(13, 5);
    expect(jumpTo).toHaveBeenCalledTimes(1);

    photoController.setZoomOffset(1);
    expect(jumpTo).toHaveBeenCalledTimes(1);
  });


  it('uses the planned cinematic center directly when current-position tracking is disabled', () => {
    const plan = simplePlan();
    const first = plan.frames[0];
    const outro = plan.frames[1];
    if (first.kind !== 'TRAVEL' || outro.kind !== 'OUTRO') throw new Error('fixture shape changed');
    plan.fps = 4;
    plan.frames = [
      {
        ...first,
        position: { lat: 37.5, lng: 127 },
        center: { lat: 37.7, lng: 127.3 },
        zoom: 11
      },
      {
        ...first,
        timeSec: 0.25,
        progress: 0.5,
        position: { lat: 37.51, lng: 127.01 },
        center: { lat: 37.71, lng: 127.31 },
        zoom: 11
      },
      outro
    ];

    const jumpTo = vi.fn();
    const map = { getSource: () => ({ setData: vi.fn() }), jumpTo } as unknown as Map;
    const controller = new PlayerController(map);
    controller.setLockToPosition(false);
    controller.loadPlan(plan);
    controller.seek(0.125);

    const camera = jumpTo.mock.calls.at(-1)?.[0] as { center: [number, number] };
    expect(camera.center[0]).toBeCloseTo(127.305, 3);
    expect(camera.center[1]).toBeCloseTo(37.705, 3);
  });

  it('replays planned free-camera zoom without a second runtime lag filter', () => {
    const plan = simplePlan();
    const first = plan.frames[0];
    const outro = plan.frames[1];
    if (first.kind !== 'TRAVEL' || outro.kind !== 'OUTRO') throw new Error('fixture shape changed');
    plan.fps = 4;
    plan.durationSec = 0.5;
    plan.frames = [
      { ...first, sceneId: 0, zoom: 10, lockedZoom: 10 },
      { ...first, timeSec: 0.25, progress: 0.5, sceneId: 0, zoom: 14, lockedZoom: 14 },
      { ...outro, timeSec: 0.5 }
    ];

    const jumpTo = vi.fn();
    const map = { getSource: () => ({ setData: vi.fn() }), jumpTo } as unknown as Map;
    let scheduled: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      scheduled = callback;
      return 1;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const controller = new PlayerController(map);
    try {
      controller.setLockToPosition(false);
      controller.loadPlan(plan);
      controller.play();
      expect(scheduled).not.toBeNull();
      for (let ms = 25; ms <= 125; ms += 25) (scheduled as unknown as FrameRequestCallback)(ms);
      const camera = jumpTo.mock.calls.at(-1)?.[0] as { zoom: number };
      // Replaying a flat planned zoom must not inherit an integer-boundary clamp.
      expect(Math.abs(camera.zoom - 12)).toBeLessThanOrEqual(0.0011);
    } finally {
      controller.pause();
      now.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps unlocked flight on the planned cinematic zoom while locked flight stays stable', () => {
    const plan = simplePlan();
    const first = plan.frames[0];
    const outro = plan.frames[1];
    if (first.kind !== 'TRAVEL' || outro.kind !== 'OUTRO') throw new Error('fixture shape changed');
    plan.fps = 4;
    plan.frames = [
      { ...first, mobilityClass: 'FLIGHT', sceneId: 0, zoom: 8, lockedZoom: 8 },
      { ...first, timeSec: 0.25, progress: 0.5, mobilityClass: 'FLIGHT', sceneId: 0, zoom: 10, lockedZoom: 10 },
      outro
    ];

    const unlockedJumpTo = vi.fn();
    const unlockedMap = { getSource: () => ({ setData: vi.fn() }), jumpTo: unlockedJumpTo } as unknown as Map;
    const unlocked = new PlayerController(unlockedMap);
    unlocked.setLockToPosition(false);
    unlocked.loadPlan(plan);
    unlocked.seek(0.125);
    expect((unlockedJumpTo.mock.calls.at(-1)?.[0] as { zoom: number }).zoom).toBeCloseTo(9, 5);

    const lockedJumpTo = vi.fn();
    const lockedMap = { getSource: () => ({ setData: vi.fn() }), jumpTo: lockedJumpTo } as unknown as Map;
    const locked = new PlayerController(lockedMap);
    locked.loadPlan(plan);
    locked.seek(0.125);
    expect((lockedJumpTo.mock.calls.at(-1)?.[0] as { zoom: number }).zoom).toBeCloseTo(8, 5);
  });

  it('keeps level hysteresis from clamping the visible camera zoom', () => {
    const heldBelow = stabilizeTileZoomBoundary(13.98, 14);
    expect(heldBelow.level).toBe(14);
    expect(heldBelow.zoom).toBe(13.98);

    const releasedDown = stabilizeTileZoomBoundary(13.91, 14);
    expect(releasedDown).toEqual({ zoom: 13.91, level: 13 });

    const heldAbove = stabilizeTileZoomBoundary(14.02, 13);
    expect(heldAbove.level).toBe(13);
    expect(heldAbove.zoom).toBe(14.02);

    const releasedUp = stabilizeTileZoomBoundary(14.08, 13);
    expect(releasedUp).toEqual({ zoom: 14.08, level: 14 });
  });

  it('centers current-position tracking on the interpolated route head instead of an offset locked center', () => {
    const plan = simplePlan();
    const first = plan.frames[0];
    const outro = plan.frames[1];
    if (first.kind !== 'TRAVEL' || outro.kind !== 'OUTRO') throw new Error('fixture shape changed');
    plan.fps = 4;
    plan.frames = [
      {
        ...first,
        mobilityClass: 'ROAD',
        position: { lat: 37.5, lng: 127 },
        center: { lat: 37.5, lng: 127 },
        lockedCenter: { lat: 37.8, lng: 127.4 },
        zoom: 11,
        lockedZoom: 11
      },
      {
        ...first,
        timeSec: 0.25,
        progress: 0.5,
        mobilityClass: 'ROAD',
        position: { lat: 37.51, lng: 127.01 },
        center: { lat: 37.51, lng: 127.01 },
        lockedCenter: { lat: 37.81, lng: 127.41 },
        zoom: 11,
        lockedZoom: 11
      },
      outro
    ];

    const jumpTo = vi.fn();
    const map = {
      getSource: () => ({ setData: vi.fn() }),
      jumpTo
    } as unknown as Map;
    const controller = new PlayerController(map);
    controller.loadPlan(plan);
    controller.seek(0.125);

    const camera = jumpTo.mock.calls.at(-1)?.[0] as { center: [number, number]; zoom: number };
    expect(camera.center[0]).toBeCloseTo(127.005, 3);
    expect(camera.center[1]).toBeCloseTo(37.505, 3);
    expect(camera.zoom).toBe(11);
  });

  it('interpolates camera position between planned frames and keeps one flight zoom stable', () => {
    const plan = simplePlan();
    const first = plan.frames[0];
    const outro = plan.frames[1];
    if (first.kind !== 'TRAVEL' || outro.kind !== 'OUTRO') throw new Error('fixture shape changed');
    plan.fps = 4;
    plan.frames = [
      {
        ...first,
        mobilityClass: 'FLIGHT',
        position: { lat: 37.5, lng: 127 },
        center: { lat: 37.5, lng: 127 },
        lockedCenter: { lat: 37.5, lng: 127 },
        zoom: 8,
        lockedZoom: 8
      },
      {
        ...first,
        timeSec: 0.25,
        progress: 0.5,
        mobilityClass: 'FLIGHT',
        position: { lat: 37.51, lng: 127.01 },
        center: { lat: 37.51, lng: 127.01 },
        lockedCenter: { lat: 37.51, lng: 127.01 },
        zoom: 10,
        lockedZoom: 10
      },
      outro
    ];

    const jumpTo = vi.fn();
    const map = {
      getSource: () => ({ setData: vi.fn() }),
      jumpTo
    } as unknown as Map;
    const controller = new PlayerController(map);
    controller.loadPlan(plan);
    controller.seek(0.125);

    const camera = jumpTo.mock.calls.at(-1)?.[0] as { center: [number, number]; zoom: number };
    expect(camera.center[0]).toBeCloseTo(127.005, 3);
    expect(camera.center[1]).toBeCloseTo(37.505, 3);
    expect(camera.zoom).toBe(8);
  });
});
describe('playback continuity', () => {
  function playback() {
    const jumpTo = vi.fn();
    const setData = vi.fn();
    const easeTo = vi.fn();
    const stop = vi.fn();
    const getCenter = vi.fn();
    const getZoom = vi.fn();
    const canvas = { clientWidth: 1000, clientHeight: 800 };
    const map = { getSource: () => ({ setData }), jumpTo, easeTo, stop, getCenter, getZoom, getCanvas: () => canvas } as unknown as Map;
    let next: FrameRequestCallback = () => undefined;
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { next = callback; return 1; }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const onFrame = vi.fn();
    const onTransitionChange = vi.fn();
    const player = new PlayerController(map, { onFrame, onTransitionChange });
    return { player, jumpTo, easeTo, stop, getCenter, getZoom, canvas, setData, onFrame, onTransitionChange, tick: (ms: number) => next(ms) };
  }
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('keeps the media clock running without redrawing an unchanged held map', () => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    first.mobilityClass = 'FLIGHT';
    p.player.loadPlan(plan, [{ id: 'video', atSec: 0, durationSec: 3 }]);
    p.player.play();
    p.jumpTo.mockClear();
    for (let ms = 50; ms <= 1000; ms += 50) p.tick(ms);
    expect(p.jumpTo).not.toHaveBeenCalled();
    expect(p.onFrame.mock.calls.at(-1)?.[4]).toBeCloseTo(1);
    p.player.dispose();
  });

  it('holds a photo at the exact travel endpoint before showing the overview', () => {
    const p = playback();
    const plan = simplePlan();
    p.player.loadPlan(plan, [{ id: 'last', atSec: plan.travelDurationSec, durationSec: 3 }]);
    p.player.seek(3.49);
    expect(p.onFrame.mock.calls.at(-1)?.[0].kind).toBe('TRAVEL');
    expect(p.onFrame.mock.calls.at(-1)?.[3]).toBe('last');
    p.player.seek(3.5);
    expect(p.onFrame.mock.calls.at(-1)?.[0].kind).toBe('OUTRO');
    p.player.dispose();
  });

  it('allows more time for a distant opening pan without stretching playback', () => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    plan.durationSec = 5;
    plan.fps = 20;
    plan.frames = Array.from({ length: 101 }, (_, i) => ({ ...first, timeSec: i / 20 }));
    p.player.loadPlan(plan);
    const scale = 512 * 2 ** first.zoom / 360;
    p.getCenter.mockReturnValue({ ...first.position, lng: first.position.lng - 480 / scale });
    p.getZoom.mockReturnValue(first.zoom);
    p.player.play();
    let last = first.position.lng - 480 / scale;
    for (let ms = 50; ms <= 3300; ms += 50) {
      p.tick(ms);
      const lng = p.jumpTo.mock.calls.at(-1)![0].center[0];
      expect(Math.abs(lng - last) * scale * 20).toBeLessThan(240);
      last = lng;
    }
    expect(last).toBeCloseTo(first.position.lng, 6);
    expect(p.onFrame.mock.calls.at(-1)![2]).toBeCloseTo(3.3, 6);
    p.player.dispose();
  });

  it('keeps the starting point on screen while zooming from an overview', () => {
    const p = playback();
    const plan = simplePlan();
    p.player.loadPlan(plan, [{ id: 'photo', atSec: 0, durationSec: 3 }]);
    p.getCenter.mockReturnValue({ lng: 121, lat: 37.5 });
    p.getZoom.mockReturnValue(5);
    p.player.play();
    for (let ms = 50; ms <= 2000; ms += 50) {
      p.tick(ms);
      const camera = p.jumpTo.mock.calls.at(-1)![0];
      const offsetPx = Math.abs(camera.center[0] - 127) / 360 * 512 * 2 ** camera.zoom;
      expect(offsetPx).toBeLessThan(p.canvas.clientWidth / 2);
    }
    p.player.dispose();
  });

  it('freezes a held video at its limit until the next scene starts', () => {
    const p = playback();
    p.player.loadPlan(simplePlan(), [
      { id: 'clip', atSec: 0, durationSec: 5 },
      { id: 'next', atSec: 0.5, durationSec: 3 }
    ]);
    for (const [time, id, elapsed, holding] of [
      [4.75, 'clip', 4.75, false], [5.25, 'clip', 5, true], [5.5, 'next', 0, false]
    ] as const) {
      p.player.seek(time);
      expect(p.onFrame.mock.calls.at(-1)!.slice(3)).toEqual([id, elapsed, holding]);
    }
    p.player.dispose();
  });

  it('recovers city detail after a fast leg on a compressed clock without exceeding the pan limit', () => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    plan.fps = 20;
    plan.durationSec = plan.durationLimits.minSeconds;
    plan.frames = Array.from({ length: plan.fps * plan.durationSec }, (_, i) => ({
      ...first, timeSec: i / plan.fps, cameraMode: 'AUTO' as const,
      lockedZoom: 7, modeTargetZoom: i < 20 ? 7 : 11,
      position: { ...first.position, lng: 127 + 0.08 * Math.min(i, 20) }
    }));
    p.player.loadPlan(plan);
    p.player.play();
    for (let ms = 50; ms <= 5000; ms += 50) {
      const old = p.jumpTo.mock.calls.at(-1)![0];
      p.tick(ms);
      const now = p.jumpTo.mock.calls.at(-1)![0];
      expect(Math.abs(now.zoom - old.zoom)).toBeLessThan(0.04);
      expect(Math.abs(now.center[0] - old.center[0]) * 512 * 2 ** now.zoom * plan.fps / 360).toBeLessThan(331);
    }
    expect(p.jumpTo.mock.calls.at(-1)![0].zoom).toBeGreaterThan(9);
    p.player.dispose();
  });

  it.each(['AUTO', 'DAY', 'SEGMENT'] as const)('keeps fast %s legs bounded at maximum zoom with and without tracking', mode => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    plan.cameraMode = mode;
    plan.fps = 60;
    plan.frames = Array.from({ length: 61 }, (_, i) => {
      const position = { ...first.position, lng: 127 + i * 0.01 };
      return { ...first, timeSec: i / 60, cameraMode: mode, position, center: position, lockedZoom: 12 };
    });
    p.player.loadPlan(plan);
    p.player.setZoomOffset(1.5);
    for (const lock of [true, false]) {
      p.player.setLockToPosition(lock);
      p.player.seek(0.5);
      const zoom = p.jumpTo.mock.calls.at(-1)![0].zoom;
      expect(0.01 * 512 * 2 ** zoom * plan.fps / 360).toBeLessThanOrEqual(331);
    }
    p.player.dispose();
  });

  it('anticipates a sharp reversal without cutting the corner or changing the clock', () => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    plan.fps = 60;
    plan.durationSec = 6;
    plan.frames = Array.from({ length: 361 }, (_, i) => ({
      ...first, timeSec: i / 60, cameraMode: 'SEGMENT' as const, lockedZoom: 13,
      position: { ...first.position, lng: 127 + 0.001 * (180 - Math.abs(i - 180)) }
    }));
    plan.cameraMode = 'SEGMENT';
    p.player.loadPlan(plan);
    const speedAt = (time: number) => {
      p.player.seek(time);
      const camera = p.jumpTo.mock.calls.at(-1)![0];
      expect(camera.center[0]).toBeCloseTo(127 + Math.min(time, 6 - time) * 0.06, 6);
      return 0.06 * 512 * 2 ** camera.zoom / 360;
    };
    expect(speedAt(0)).toBeGreaterThan(300);
    expect(speedAt(3)).toBeLessThan(180);
    expect(speedAt(6)).toBeGreaterThan(300);
    expect(p.player.getDuration()).toBe(6);
    p.player.dispose();
  });

  it('limits phone travel and resumes a blocked frame without a large jump', () => {
    const p = playback();
    p.canvas.clientWidth = 390;
    p.canvas.clientHeight = 844;
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    plan.fps = 60;
    plan.durationSec = 4;
    plan.frames = Array.from({ length: 241 }, (_, i) => ({
      ...first, timeSec: i / 60, cameraMode: 'AUTO' as const, lockedZoom: 13,
      position: { ...first.position, lng: 127 + i * 0.001 }
    }));
    p.player.loadPlan(plan);
    p.player.play();
    for (const ms of [16, 32, 1032]) {
      const old = p.jumpTo.mock.calls.at(-1)![0];
      p.tick(ms);
      const now = p.jumpTo.mock.calls.at(-1)![0];
      const dx = Math.abs(now.center[0] - old.center[0]) * 512 * 2 ** now.zoom / 360;
      expect(dx).toBeLessThan(ms === 1032 ? 6.1 : 4.1);
      expect(dx).toBeGreaterThan(3.8);
    }
    p.player.dispose();
  });

  it.each([287, 800])('anticipates travel around photos on a %spx high map without stacking slowdowns', height => {
    const p = playback();
    p.canvas.clientHeight = height;
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture shape changed');
    plan.fps = 20;
    plan.durationSec = 6;
    plan.frames = Array.from({ length: 121 }, (_, i) => ({
      ...first, timeSec: i / 20, cameraMode: 'AUTO' as const, lockedZoom: 13,
      position: { ...first.position, lng: 127 + 0.01 * Math.max(0, i - 20) }
    }));
    p.player.loadPlan(plan, [{ id: 'photo', atSec: 2, durationSec: 3 }]);
    p.player.play();
    const held: number[] = [];
    let peakAtStop = 0;
    for (let ms = 50; ms <= 6000; ms += 50) {
      const old = p.jumpTo.mock.calls.at(-1)![0];
      p.tick(ms);
      const now = p.jumpTo.mock.calls.at(-1)![0];
      const speed = Math.abs(now.center[0] - old.center[0]) * 512 * 2 ** now.zoom * 20 / 360;
      const nearStop = ms >= 1450 && ms <= 5600;
      if (nearStop) peakAtStop = Math.max(peakAtStop, speed);
      expect(speed).toBeLessThan(nearStop || height === 287 ? 250 : 320);
      if (ms >= 2050 && ms < 5000) {
        expect(now.center[0]).toBeCloseTo(127.2, 6);
        held.push(now.zoom);
      }
    }
    expect(peakAtStop).toBeGreaterThan(230);
    expect(Math.max(...held) - Math.min(...held)).toBeLessThan(0.11);
    expect(p.player.getDuration()).toBe(9);
    p.player.dispose();
  });

  it('restores a paused photo session without resetting its dwell zoom or clock', () => {
    const p = playback();
    const stops = [{ id: 'photo', atSec: 0, durationSec: 3 }];
    p.player.loadPlan(simplePlan(), stops); p.player.play();
    for (let ms = 50; ms <= 500; ms += 50) p.tick(ms);
    p.player.pause();
    const zoom = p.jumpTo.mock.calls.at(-1)![0].zoom;
    const time = p.onFrame.mock.calls.at(-1)![2];
    p.jumpTo.mockClear(); p.onFrame.mockClear();
    expect(p.player.setStops(stops, { render: false })).toBeCloseTo(time, 9);
    expect(p.jumpTo).not.toHaveBeenCalled();
    p.player.setStops(stops);
    expect(p.onFrame).toHaveBeenCalledTimes(1);
    expect(p.jumpTo.mock.calls.at(-1)![0].zoom).toBe(zoom);
    p.jumpTo.mockClear();
    p.player.restoreView({ viewport: { width: 1000, height: 800 } });
    expect(p.easeTo.mock.calls.at(-1)![0].zoom).toBe(zoom);
    expect(p.jumpTo).not.toHaveBeenCalled();
    expect(p.onFrame.mock.calls.at(-1)![2]).toBe(time);
    expect(p.onFrame.mock.calls.at(-1)![3]).toBe('photo');
    p.player.dispose();
  });

  it('still applies a reordered photo group at the same route position', () => {
    const p = playback();
    const a = { id: 'a', atSec: 0, durationSec: 1 };
    const b = { id: 'b', atSec: 0, durationSec: 1 };
    p.player.loadPlan(simplePlan(), [a, b]); p.player.seek(0.5);
    expect(p.player.setStops([b, a], { render: false })).toBe(1.5);
    p.player.dispose();
  });

  it('uses the destination viewport once, before the split animation finishes', () => {
    const p = playback(); const plan = { ...simplePlan(), viewportWidth: 1000, viewportHeight: 800 };
    p.player.loadPlan(plan);
    const originalZoom = p.jumpTo.mock.calls.at(-1)![0].zoom;
    p.player.restoreView({ viewport: { width: 500, height: 800 } });
    expect(p.easeTo.mock.calls.at(-1)![0].zoom).toBeCloseTo(originalZoom - 1, 9);
    p.canvas.clientWidth = 500; vi.mocked(performance.now).mockReturnValue(600);
    p.player.restoreView({ viewport: { width: 500, height: 800 } });
    expect(p.easeTo.mock.calls.at(-1)![0].zoom).toBeCloseTo(originalZoom - 1, 9);
    p.player.dispose();
  });

  it('updates inactive photo stops without drawing until that session is restored', () => {
    const p = playback(); p.player.loadPlan(simplePlan(), [{ id: 'photo', atSec: 0, durationSec: 3 }]);
    p.player.seek(1); p.jumpTo.mockClear(); p.onFrame.mockClear();
    expect(p.player.setStops([{ id: 'photo', atSec: 0, durationSec: 6 }], { render: false })).toBe(2);
    expect(p.jumpTo).not.toHaveBeenCalled(); expect(p.onFrame).not.toHaveBeenCalled();
    p.player.restoreView({ viewport: { width: 1000, height: 800 }, camera: false });
    expect(p.jumpTo).not.toHaveBeenCalled(); expect(p.easeTo).not.toHaveBeenCalled();
    expect(p.onFrame.mock.calls.at(-1)![2]).toBe(2);
    p.player.dispose();
  });

  it('updates the selected time immediately while an explicit seek eases the camera', () => {
    const p = playback(); p.player.loadPlan(simplePlan()); p.jumpTo.mockClear();
    p.player.seek(0.25, { animate: true });
    expect(p.jumpTo).not.toHaveBeenCalled();
    expect(p.easeTo).toHaveBeenCalledWith(expect.objectContaining({ duration: 480 }));
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBe(0.25);
    expect(p.player.isPlaying()).toBe(false);
    p.player.seek(0.4, { animate: true });
    expect(p.stop).toHaveBeenCalledTimes(2);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBe(0.4);
    p.player.dispose();
  });

  it.each([false, true])('takes over an unfinished seek from its visible camera (near arrival=%s)', nearArrival => {
    const p = playback(); p.player.loadPlan(simplePlan(), [{ id: 'photo', atSec: 0, durationSec: 3 }]);
    p.player.seek(1, { animate: true });
    const center = nearArrival ? { lng: 127.000001, lat: 37.5 } : { lng: 126.9, lat: 37.4 };
    const zoom = nearArrival ? p.easeTo.mock.calls.at(-1)![0].zoom - 0.01 : 11;
    if (nearArrival) vi.mocked(performance.now).mockReturnValue(470);
    p.getCenter.mockReturnValue(center); p.getZoom.mockReturnValue(zoom);
    p.jumpTo.mockClear(); p.player.play();
    expect(p.stop).toHaveBeenCalledTimes(2);
    expect(p.jumpTo.mock.calls[0][0].center[0]).toBeCloseTo(center.lng, 8);
    expect(p.jumpTo.mock.calls[0][0].center[1]).toBeCloseTo(center.lat, 8);
    expect(p.jumpTo.mock.calls[0][0].zoom).toBe(zoom);
    p.player.pause();
    vi.mocked(performance.now).mockReturnValue(5000);
    p.player.play();
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBe(1);
    p.player.dispose();
  });

  it('keeps restore seeks immediate and honors reduced motion for explicit navigation', () => {
    const p = playback(); p.player.loadPlan(simplePlan());
    p.player.seek(0.25);
    expect(p.easeTo).not.toHaveBeenCalled();
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    p.jumpTo.mockClear(); p.player.seek(0.4, { animate: true });
    expect(p.easeTo).not.toHaveBeenCalled();
    expect(p.jumpTo).toHaveBeenCalledTimes(1);
    p.player.dispose();
  });

  it.each([10, 15, 30, 60, 120].flatMap(hz => [390, 1000].map(width => ({ hz, width }))))(
    'keeps elapsed time at $hz Hz on a $width px map', ({ hz, width }) => {
      const p = playback();
      p.canvas.clientWidth = width;
      const plan = simplePlan();
      plan.fps = 60;
      plan.frames = Array.from({ length: 61 }, () => plan.frames[0]);
      p.player.loadPlan(plan);
      p.player.play();
      for (let i = 1; i <= hz; i++) p.tick(i * 1000 / hz);
      expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(1, 6);
      if (p.player.isPlaying()) p.tick(1010);
      expect(p.player.isPlaying()).toBe(false);
      p.player.dispose();
    }
  );

  it('spreads a missed frame on the 519px desktop split while preserving the clock', () => {
    const p = playback();
    p.canvas.clientWidth = 519;
    const plan = simplePlan();
    plan.fps = 60;
    plan.frames = Array.from({ length: 61 }, () => plan.frames[0]);
    p.player.loadPlan(plan);
    p.player.play();
    p.tick(7);
    p.tick(48.6);
    expect(p.onFrame.mock.calls.at(-1)![2] - 0.007).toBeCloseTo(1 / 60, 6);
    for (let ms = 56; ms <= 800; ms += 8) p.tick(ms);
    expect(p.onFrame.mock.calls.at(-1)![2]).toBeCloseTo(0.8, 6);
    p.player.dispose();
  });

  it('shares a missed phone frame across ticks and clears deferred time on seek', () => {
    const p = playback();
    p.canvas.clientWidth = 390;
    const plan = simplePlan();
    plan.fps = 60;
    plan.frames = Array.from({ length: 61 }, () => plan.frames[0]);
    p.player.loadPlan(plan);
    p.player.play();
    p.tick(10);
    p.tick(60);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(0.034, 6);
    for (let ms = 70; ms <= 800; ms += 10) p.tick(ms);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(0.8, 6);
    p.tick(850);
    p.player.seek(0.4);
    p.tick(10);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(0.41, 6);
    p.player.dispose();
  });

  it('does not skip seconds of route after a blocked animation frame', () => {
    const p = playback();
    p.player.loadPlan(simplePlan());
    p.player.play();
    p.tick(16);
    p.tick(2016);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(0.066, 6);
    expect(p.player.isPlaying()).toBe(true);
    p.player.dispose();
  });

  it.each([0, 1])('keeps the content clock and route visible across old-plan gaps in scene %s', sceneId => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture');
    plan.fps = 10;
    plan.durationSec = 1;
    plan.segments.push({ ...plan.segments[0], index: 1, sceneId: 1, start: { lng: 129, lat: 35 } });
    plan.frames = [first, { ...first, sceneId, segmentIndex: 1, position: { lng: 129, lat: 35 }, center: { lng: 129, lat: 35 } }];
    p.player.loadPlan(plan);
    p.player.play();
    p.tick(50); p.tick(100);
    expect(p.onTransitionChange).not.toHaveBeenCalled();
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(0.1, 6);
    p.setData.mockClear();
    p.tick(150); p.tick(200);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(0.2, 6);
    expect(p.jumpTo.mock.calls.at(-1)?.[0].center[0]).toBeGreaterThan(127);
    expect(p.jumpTo.mock.calls.at(-1)?.[0].center[0]).toBeLessThan(129);
    expect(p.setData.mock.calls.every(call => call[0].features.length > 0)).toBe(true);
    for (let ms = 250; ms <= 1050; ms += 50) p.tick(ms);
    expect(p.player.isPlaying()).toBe(false);
    expect(p.onFrame.mock.calls.at(-1)?.[2]).toBeCloseTo(1, 6);
    p.player.seek(0);
    expect(p.jumpTo.mock.calls.at(-1)?.[0].center).toEqual([127, 37.5]);
    p.player.dispose();
  });

  it('interpolates across the date line using the nearby world copy', () => {
    const p = playback();
    const plan = simplePlan();
    const first = plan.frames[0];
    if (first.kind !== 'TRAVEL') throw new Error('fixture');
    plan.frames = [{ ...first, position: { lng: 179, lat: 30 } }, { ...first, position: { lng: -179, lat: 30 } }];
    p.player.loadPlan(plan);
    p.player.seek(0.25);
    expect(p.jumpTo.mock.calls.at(-1)?.[0].center[0]).toBeCloseTo(180, 6);
    p.player.dispose();
  });
});

describe('route color boundary continuity', () => {
  it('shares the boundary edge when transport changes, without connecting a scene cut', () => {
    for (const disconnected of [false, true]) {
      const plan = simplePlan();
      const first = plan.frames[0];
      if (first.kind !== 'TRAVEL') throw new Error('travel fixture required');
      const next = { ...first, timeSec: .5, progress: .5, mobilityClass: 'ROAD' as const,
        sceneId: disconnected ? 1 : 0, position: { lat: 37.501, lng: 127.001 } };
      plan.fps = 2;
      plan.frames = [first, next];
      const setData = vi.fn();
      const map = { getSource: () => ({ setData }), jumpTo: vi.fn() } as unknown as Map;
      const controller = new PlayerController(map);
      controller.loadPlan(plan);
      controller.seek(.5);
      const collections = setData.mock.calls.map(call => call[0]);
      const geometry = collections.findLast(data => data.features?.some((f: {properties: {mobilityClass?: string}}) => f.properties.mobilityClass === 'ROAD'));
      const road = geometry.features.find((f: {properties: {mobilityClass?: string}}) => f.properties.mobilityClass === 'ROAD');
      expect(road.geometry.coordinates[0]).toEqual(disconnected ? [next.position.lng, next.position.lat] : [first.position.lng, first.position.lat]);
      expect(road.geometry.coordinates.at(-1)).toEqual([next.position.lng, next.position.lat]);
      controller.dispose();
    }
  });
});

it('lets a planned overview zoom below street playback limits despite a positive offset', () => {
  const plan = simplePlan();
  const last = plan.frames.at(-1)!;
  last.zoom = 1.4;
  last.targetZoom = 1.4;
  const jumpTo = vi.fn();
  const player = new PlayerController({ getSource: () => undefined, jumpTo } as unknown as Map);
  player.setZoomOffset(1.5);
  player.loadPlan(plan);
  player.seek(plan.durationSec);
  expect(jumpTo.mock.calls.at(-1)?.[0].zoom).toBeCloseTo(1.4);
  player.setLockToPosition(false);
  expect(jumpTo.mock.calls.at(-1)?.[0].zoom).toBeCloseTo(1.4);
});

it('keeps the head inside the phone map after free camera zoom', () => {
  const plan = simplePlan();
  const first = plan.frames[0];
  first.center = { ...first.position, lng: first.position.lng + 0.1 };
  const jumpTo = vi.fn();
  const player = new PlayerController({
    getSource: () => undefined, jumpTo, getCanvas: () => ({ clientWidth: 390, clientHeight: 340 })
  } as unknown as Map);
  player.setLockToPosition(false);
  player.setZoomOffset(1.5);
  player.loadPlan(plan);
  const camera = jumpTo.mock.calls.at(-1)?.[0];
  expect(Math.abs(camera.center[0] - first.position.lng) * 512 * 2 ** camera.zoom / 360).toBeLessThan(160);
});

it('does not zoom closer for a day marker without photos', () => {
  const jumpTo = vi.fn();
  const player = new PlayerController({ getSource: () => undefined, jumpTo } as unknown as Map);
  const plan = simplePlan();
  player.loadPlan(plan, [{ id: '__day__:1', atSec: 0, durationSec: 2 }]);
  expect(jumpTo.mock.calls.at(-1)?.[0].zoom).toBeCloseTo(plan.frames[0].zoom);
});
