import { allocatePlaybackSeconds } from '../playback-pacing.js';
import { buildPlaybackPlan, connectVisualGaps } from './planner';
import type { AnalysisOptions, Movement, TravelFrame } from '../types';

function movement(startMs: number, endMs: number, start: { lat: number; lng: number }, end: { lat: number; lng: number }): Movement {
  const durationSec = Math.max(1, (endMs - startMs) / 1000);
  return {
    startMs,
    endMs,
    start,
    end,
    points: [start, end],
    distanceMeters: 1_000,
    durationSec,
    avgSpeedKmh: 10,
    googleType: 'WALKING',
    googleProbability: 0.9,
    activityProbability: 0.9,
    inferred: false
  };
}

const options: AnalysisOptions = {
  startDate: '2026-03-20',
  endDate: '2026-03-20',
  includeFlights: true,
  targetDurationSec: 60,
  viewportWidth: 1200,
  viewportHeight: 720,
  cameraMode: 'AUTO',
  zoomOffset: 0,
  pacingMode: 'LOCAL_DAYS'
};

describe('planner recording-gap continuity', () => {
  it('keeps recorded travel visible when many short bridges would consume a whole day', () => {
    const gap = { inferenceSource: 'visual-gap', distanceMeters: 100, weight: 1 };
    const leg = { distanceMeters: 12000, weight: 4 };
    const items = [...Array(12).fill(gap), leg, { ...leg, distanceMeters: 48000 }];
    const seconds = allocatePlaybackSeconds(items, 3, 60);
    expect(seconds.reduce((total: number, value: number) => total + value, 0)).toBeCloseTo(3, 9);
    expect(Math.min(...seconds)).toBeGreaterThanOrEqual(2 / 60);
    expect(seconds[12]).toBeGreaterThan(seconds[0]);
    expect(seconds[13]).toBeGreaterThan(seconds[12]);
    expect(seconds[12] + seconds[13]).toBeGreaterThan(1);
    const tiny = allocatePlaybackSeconds(items, 0.1, 60);
    for (const value of tiny) expect(value).toBeCloseTo(0.1 / items.length, 9);
  });

  it('leaves camera time across an excluded flight while preserving total time and other flights', () => {
    const transfer = { inferenceSource: 'visual-gap', inferred: true, hideRoute: true,
      connectionBefore: 'excluded-flight', distanceMeters: 900000, weight: 1 };
    const flight = { inference: { mobilityClass: 'FLIGHT' }, weight: 5 };
    const local = { weight: 4 };
    const items = [local, transfer, local, flight];
    const seconds = allocatePlaybackSeconds(items, 8, 60, 'GLOBAL');
    const ordinary = allocatePlaybackSeconds([local, { ...transfer, hideRoute: false }, local, flight], 8, 60, 'GLOBAL');
    expect(seconds[1]).toBeGreaterThan(2);
    expect(seconds[3]).toBeCloseTo(ordinary[3], 9);
    expect(seconds[0]).toBeGreaterThan(0);
    expect(seconds.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(8, 9);
  });

  it('adds an inferred bridge for nearby consecutive coordinate disagreement', () => {
    const first = movement(
      Date.parse('2026-03-20T10:00:00+09:00'),
      Date.parse('2026-03-20T10:10:00+09:00'),
      { lat: 35.0, lng: 135.0 },
      { lat: 35.01, lng: 135.01 }
    );
    const second = movement(
      first.endMs,
      Date.parse('2026-03-20T10:20:00+09:00'),
      { lat: 35.02, lng: 135.02 },
      { lat: 35.03, lng: 135.03 }
    );

    const connected = connectVisualGaps([first, second]);
    expect(connected).toHaveLength(3);
    expect(connected[1]).toMatchObject({
      inferred: true,
      inferenceSource: 'visual-gap',
      start: first.end,
      end: second.start
    });
    expect(connected[1].points.length).toBeGreaterThan(2);
    expect(connected[1].durationSec).toBe(0);
    expect(connected[1].googleType).toBe('UNKNOWN');
    expect(connected[1].avgSpeedKmh).toBe(0);
  });

  it('plans a continuous travel scene through a bridged recording gap', () => {
    const first = movement(
      Date.parse('2026-03-20T10:00:00+09:00'),
      Date.parse('2026-03-20T10:10:00+09:00'),
      { lat: 35.0, lng: 135.0 },
      { lat: 35.01, lng: 135.01 }
    );
    const second = movement(
      first.endMs,
      Date.parse('2026-03-20T10:20:00+09:00'),
      { lat: 35.02, lng: 135.02 },
      { lat: 35.03, lng: 135.03 }
    );

    const plan = buildPlaybackPlan([first, second], options);
    expect(plan.segments).toHaveLength(3);
    expect(plan.segments[1].inferenceSource).toBe('visual-gap');
    expect(plan.segments[0].end).toEqual(plan.segments[1].start);
    expect(plan.segments[1].end).toEqual(plan.segments[2].start);

    const travel = plan.frames.filter((frame): frame is TravelFrame => frame.kind === 'TRAVEL');
    const sceneIds = new Set(travel.map(frame => frame.sceneId));
    expect(sceneIds.size).toBe(1);
    expect(travel.some(frame => frame.segmentIndex === 1)).toBe(true);
  });

  it('visually connects large gaps without pretending the transport is known', () => {
    const first = movement(0, 60_000, { lat: 35, lng: 135 }, { lat: 35.01, lng: 135.01 });
    const second = movement(60_000, 120_000, { lat: 36, lng: 136 }, { lat: 36.01, lng: 136.01 });
    const connected = connectVisualGaps([first, second]);
    expect(connected).toHaveLength(3);
    expect(connected[1].googleType).toBe('UNKNOWN');
  });
});

it.each(['GLOBAL', 'LOCAL_DAYS'] as const)('reaches the last movement with a tight %s budget', pacingMode => {
  const points = [{ lat: 35, lng: 100 }, { lat: 35, lng: 100.001 }];
  const movements = Array.from({ length: 3000 }, (_, i) => ({
    ...movement(i * 60_000, (i + 1) * 60_000, points[i % 2], points[(i + 1) % 2]),
    distanceMeters: 91
  }));
  const plan = buildPlaybackPlan(movements, { ...options, pacingMode, targetDurationSec: 1 });
  expect(plan.segments.every(s => s.videoSec > 0 && s.endVideoSec > s.startVideoSec)).toBe(true);
  expect(plan.segments.at(-1)?.endVideoSec).toBeCloseTo(plan.travelDurationSec);
  const end = plan.frames.filter((f): f is TravelFrame => f.kind === 'TRAVEL').at(-1);
  expect(end?.segmentIndex).toBe(movements.length - 1);
  expect(end?.position).toEqual(movements.at(-1)?.end);
});

it('fits a long east-west trip into a phone overview', () => {
  const leg = movement(0, 28_800_000, { lat: 35, lng: 100 }, { lat: 35, lng: 170 });
  const plan = buildPlaybackPlan([leg], { ...options, viewportWidth: 390, viewportHeight: 844 });
  expect(512 * 2 ** plan.frames.at(-1)!.zoom * 70 / 360).toBeLessThan(390);
});
