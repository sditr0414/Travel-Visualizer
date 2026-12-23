import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { MediaJourneyPane } from './MediaJourneyPane';
import { sceneTransitionDurationMs, transitSceneTransitionDurationMs } from './scene-transition';
import type { JourneyMedia } from '../types';

const media: JourneyMedia = {
  id: 'photo-1',
  file: null,
  sourceUrl: '/api/local-media/photo-1',
  kind: 'image',
  title: 'IMG_111122',
  takenMs: Date.parse('2026-03-18T11:11:22+09:00'),
  lat: 33.883,
  lng: 130.875,
  gpsAccuracyM: 8,
  metadataSource: 'embedded-exif',
  playbackSec: 1,
  matchedLat: 33.883,
  matchedLng: 130.875,
  positionSource: 'gps',
  groupId: 'group-1',
  groupIndex: 2,
  groupCount: 4,
  sourceCount: 4
};

const baseProps = {
  videoMode: 'PLAY' as const,
  videoMuted: true,
  photoDisplaySec: 3,
  mobilityClass: 'WALK' as const,
  movementDate: '3월 18일 (수) 11시',
  movementSpeed: '12 km/h',
  originCity: '기타큐슈',
  destinationCity: '기타큐슈',
  placeName: '기타큐슈시',
  onFiles: () => undefined
};

describe('MediaJourneyPane', () => {
  it('does not render an off-device photo URL', () => {
    const remote = { ...media, sourceUrl: 'https://invalid.example/photo.jpg' };
    const { container } = render(<MediaJourneyPane media={[remote]} activeId={remote.id} {...baseProps} />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('uses the preloaded video and holds its last frame during the outgoing fade', async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const create = vi.spyOn(document, 'createElement');
    try {
      const clip = { ...media, kind: 'video' as const, title: 'clip' };
      const view = render(<MediaJourneyPane media={[clip]} activeId={null} {...baseProps} />);
      const prepared = create.mock.results.find(result => result.value instanceof HTMLVideoElement)?.value as HTMLVideoElement;
      expect(prepared).toBeDefined();
      Object.defineProperties(prepared, {
        videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: { value: 2 }
      });
      await act(async () => { fireEvent.loadedData(prepared); });
      view.rerender(<MediaJourneyPane media={[clip]} activeId={clip.id} {...baseProps} elapsedSec={2} />);
      // The layout effect mounts the element before the playback effect seeks.
      await waitFor(() => {
        expect(view.container.querySelector('.is-current video')).toBe(prepared);
        expect(prepared.currentTime).toBe(2);
      });
      view.rerender(<MediaJourneyPane media={[clip]} activeId={null} {...baseProps} elapsedSec={0} />);
      await waitFor(() => expect(view.container.querySelector('.is-previous video')).toBe(prepared));
      expect(prepared.currentTime).toBe(2);
      expect(prepared.getAttribute('src')).toBe(clip.sourceUrl);
      expect(prepared.muted).toBe(true);
      view.unmount();
    } finally { create.mockRestore(); pause.mockRestore(); }
  });

  it('waits for loaded data before rejecting a video whose metadata is still loading', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    try {
      const videoMedia = { ...media, kind: 'video' as const };
      const { container } = render(<MediaJourneyPane media={[videoMedia]} activeId={videoMedia.id} {...baseProps} />);
      const video = container.querySelector('video')!;
      fireEvent.loadedMetadata(video);
      expect(container.querySelector('.media-load-error')).toBeNull();
      Object.defineProperties(video, { videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: { value: 2 } });
      fireEvent.loadedData(video);
      expect(container.querySelector('.media-load-error')).toBeNull();
      expect(container.querySelector('video')).toBe(video);
    } finally { pause.mockRestore(); }
  });

  it('explains audio-only decoding instead of showing a blank video scene', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    try {
      const videoMedia = { ...media, kind: 'video' as const };
      const { container } = render(<MediaJourneyPane media={[videoMedia]} activeId={videoMedia.id} {...baseProps} />);
      const video = container.querySelector('video')!;
      Object.defineProperty(video, 'readyState', { value: 4 });
      fireEvent.loadedData(video);
      expect(container.querySelector('.media-load-error')).toHaveTextContent('H.264 MP4');
      expect(container.querySelector('video')).toBeNull();
      expect(pause).toHaveBeenCalled();
      fireEvent.click(container.querySelector('.media-load-error button')!);
      expect(container.querySelector('video')).not.toBeNull();
    } finally { pause.mockRestore(); }
  });

  it('shows coarse place before a Korean-unit timestamp without a place icon', () => {
    const { container } = render(<MediaJourneyPane media={[media]} activeId={media.id} {...baseProps} />);

    const footer = container.querySelector('.media-caption');
    expect(footer).toHaveTextContent('기타큐슈시');
    expect(footer).toHaveTextContent('2026년 3월 18일 11시 11분');
    expect(footer?.firstElementChild).toHaveClass('media-caption-place');
    expect(footer?.lastElementChild).toHaveClass('media-caption-date');
    expect(footer?.querySelector('svg')).not.toBeInTheDocument();
    expect(footer).not.toHaveTextContent('날짜');
    expect(footer).not.toHaveTextContent('장소');
    expect(footer).not.toHaveTextContent('IMG_111122');
  });

  it('shows a large day card when a photo journey day marker is active', () => {
    const { container } = render(<MediaJourneyPane
      media={[media]}
      activeId="__day__:2:2026-03-19"
      {...baseProps}
    />);

    const marker = container.querySelector('.media-day-marker');
    expect(marker).toHaveTextContent('여행 2일차');
    expect(marker).toHaveTextContent('2026년 3월 19일');
    expect(marker).toHaveTextContent('목요일');
    expect(marker?.querySelector('time')).toHaveAttribute('datetime', '2026-03-19');
    expect(container.querySelector('.media-card')).not.toBeInTheDocument();
  });

  it('shows unknown instead of borrowing a city for an overly detailed place label', () => {
    const { container } = render(<MediaJourneyPane
      media={[media]}
      activeId={media.id}
      {...baseProps}
      originCity="인천"
      destinationCity="인천"
      placeName="북도면"
    />);

    const place = container.querySelector('.media-caption-place');
    expect(place).toHaveTextContent('장소 정보 없음');
    expect(place).not.toHaveTextContent('인천');
    expect(place).not.toHaveTextContent('북도면');
  });

  it('never exposes raw coordinates and shows unknown instead of a nearby city', () => {
    const { container } = render(<MediaJourneyPane
      media={[media]}
      activeId={media.id}
      {...baseProps}
      originCity="인천"
      destinationCity="인천"
      placeName="37.456, 126.440"
    />);

    const place = container.querySelector('.media-caption-place');
    expect(place).toHaveTextContent('장소 정보 없음');
    expect(place).not.toHaveTextContent('인천');
    expect(place).not.toHaveTextContent('37.456');
    expect(place).not.toHaveTextContent('126.440');
  });

  it('combines a district-level label with its surrounding city', () => {
    const { container } = render(<MediaJourneyPane
      media={[media]}
      activeId={media.id}
      {...baseProps}
      originCity="인천"
      destinationCity="인천"
      placeName="중구"
    />);

    expect(container.querySelector('.media-caption-place')).toHaveTextContent('인천 중구');
  });

  it('keeps an already combined coarse place label intact', () => {
    const { container } = render(<MediaJourneyPane
      media={[media]}
      activeId={media.id}
      {...baseProps}
      originCity="인천"
      destinationCity="인천"
      placeName="인천광역시 중구"
    />);

    expect(container.querySelector('.media-caption-place')).toHaveTextContent('인천광역시 중구');
    expect(container.querySelector('.media-caption-place')).not.toHaveTextContent('인천 인천광역시');
  });

  it('aligns pictogram/date and transport/route into matching rows', () => {
    const { container } = render(<MediaJourneyPane
      media={[media]}
      activeId={null}
      {...baseProps}
      mobilityClass="ROAD"
      movementSpeed="82 km/h"
      movementDistance="24.6 km"
      originCity="후쿠오카"
      destinationCity="기타큐슈"
      placeName={null}
    />);

    expect(container.querySelector('.movement-pictogram')).toHaveAttribute('data-mobility', 'ROAD');
    expect(container.querySelector('.movement-mode')).toHaveTextContent('차량');
    expect(container.querySelector('.movement-primary')).toHaveTextContent('3월 18일 (수) 11시');
    expect(container.querySelector('.movement-primary')).toHaveTextContent('82 km/h');
    expect(container.querySelector('.movement-distance')).toHaveTextContent('24.6 km');
    expect(container.querySelector('.movement-distance')).toHaveAttribute('title', '이동거리');
    expect(container.querySelector('.movement-route')).toHaveTextContent('후쿠오카→기타큐슈');
    expect(container.querySelector('.movement-mode')).not.toHaveTextContent('도로 이동');
  });


  it('shows the estimated transport label with its matching pictogram', () => {
    const { container } = render(<MediaJourneyPane media={[media]} activeId={null} {...baseProps}
      mobilityClass="WALK" movementLabel="도보" movementSpeed="—" />);
    expect(container.querySelector('.movement-mode')).toHaveTextContent('도보');
    expect(container.querySelector('.movement-pictogram')).toHaveTextContent('🚶');
    expect(container.querySelector('.movement-speed')).toHaveTextContent('—');
  });

  it('shows only the journey total in the closing overview', () => {
    const { container } = render(<MediaJourneyPane media={[media]} activeId={null} {...baseProps}
      mobilityClass="UNKNOWN" movementLabel="전체 경로" movementDate="여행 전체"
      movementSpeed="" movementDistance="총 2.5 km" />);
    expect(container.querySelector('.movement-distance')).toHaveTextContent('총 2.5 km');
    expect(container.querySelector('.movement-speed')).toBeNull();
  });

  it.each([
    ['WALK', '🚶'], ['BIKE', '🚲'], ['URBAN_TRANSIT', '🚇'], ['FAST_GROUND', '🚆'],
    ['FERRY', '⛴️'], ['FLIGHT', '✈️'], ['ROAD', '🚗'], ['UNKNOWN', '●']
  ] as const)('uses a recognizable emoji for %s rather than an accessibility symbol', async (mobilityClass, icon) => {
    const { container } = render(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass={mobilityClass} />);
    await act(async () => {});
    const pictogram = container.querySelector('.movement-pictogram');
    expect(pictogram).toHaveTextContent(icon);
    expect(pictogram?.querySelector('svg')).toBeNull();
  });

  it('preloads upcoming photos and holds the previous scene until the active photo is decoded', async () => {
    const nativeImage = globalThis.Image;
    const preloadImages: MockPreloadImage[] = [];
    class ControlledImage {
      decoding = 'auto';
      complete = false;
      naturalWidth = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = '';
      decode = vi.fn().mockResolvedValue(undefined);

      constructor() {
        preloadImages.push(this);
      }
    }
    vi.stubGlobal('Image', ControlledImage);
    const second: JourneyMedia = {
      ...media,
      id: 'photo-2',
      sourceUrl: '/api/local-media/photo-2',
      title: 'IMG_111223',
      takenMs: media.takenMs + 60_000,
      playbackSec: 2
    };

    try {
      const view = render(<MediaJourneyPane media={[media, second]} activeId={null} {...baseProps} />);
      expect(preloadImages.map(image => image.src)).toEqual(expect.arrayContaining([
        '/api/local-media/photo-1',
        '/api/local-media/photo-2'
      ]));

      view.rerender(<MediaJourneyPane media={[media, second]} activeId={media.id} {...baseProps} />);
      expect(view.container.querySelector('.media-scene-layer.is-current .media-transit')).toBeInTheDocument();
      expect(view.container.querySelector('.media-scene-stack')).toHaveAttribute('data-media-buffering', 'true');

      const first = preloadImages.find(image => image.src === '/api/local-media/photo-1');
      expect(first).toBeDefined();
      await act(async () => {
        first?.onload?.();
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => expect(view.container.querySelector('.media-scene-layer.is-current .media-card')).toBeInTheDocument());
      expect(view.container.querySelector('.media-scene-stack')).toHaveAttribute('data-media-buffering', 'false');
    } finally {
      vi.stubGlobal('Image', nativeImage);
    }
  });

  it('keeps the outgoing scene mounted during the photo cross-dissolve', () => {
    vi.useFakeTimers();
    const view = render(<MediaJourneyPane media={[media]} activeId={media.id} {...baseProps} photoDisplaySec={2} />);

    view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} photoDisplaySec={2} />);
    act(() => vi.advanceTimersByTime(20));
    expect(view.container.querySelector('.media-scene-layer.is-previous .media-card')).toBeInTheDocument();
    expect(view.container.querySelector('.media-scene-layer.is-current .media-transit')).toBeInTheDocument();
    expect(view.container.querySelector('.media-scene-stack')).toHaveAttribute('data-transition-ms', String(sceneTransitionDurationMs(2)));

    act(() => vi.advanceTimersByTime(sceneTransitionDurationMs(2) + 60));
    expect(view.container.querySelector('.media-scene-layer.is-previous')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('preserves visible layers and opacity when rapid navigation reverses a fade', () => {
    vi.useFakeTimers();
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    const original = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = animate as unknown as typeof original;
    const view = render(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="WALK" />);
    try {
      const first = view.container.querySelector<HTMLElement>('.is-current')!;
      first.style.opacity = '0.65';
      view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="ROAD" />);
      act(() => vi.advanceTimersByTime(20));
      expect(first).toHaveClass('is-previous');
      expect(animate.mock.calls.some(call => (call as unknown as [Keyframe[]])[0][0].opacity === '0.65')).toBe(true);
      view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="BIKE" />);
      act(() => vi.advanceTimersByTime(20));
      expect(view.container.querySelectorAll('.is-previous')).toHaveLength(2);
      view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="WALK" />);
      act(() => vi.advanceTimersByTime(20));
      expect(view.container.querySelector('.is-current')).toBe(first);
      const calls = animate.mock.calls.length;
      view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="WALK" playing />);
      act(() => vi.advanceTimersByTime(20));
      expect(animate).toHaveBeenCalledTimes(calls);
      act(() => vi.advanceTimersByTime(1000));
      expect(view.container.querySelector('.is-previous')).toBeNull();
    } finally { view.unmount(); HTMLElement.prototype.animate = original; vi.useRealTimers(); }
  });

  it('keeps quick pictogram changes smooth without letting the dissolve dominate the scene', () => {
    vi.useFakeTimers();
    const view = render(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="WALK" />);
    act(() => vi.advanceTimersByTime(400));

    view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="ROAD" />);
    act(() => vi.advanceTimersByTime(20));

    expect(view.container.querySelector('.media-scene-layer.is-previous .movement-pictogram')).toHaveAttribute('data-mobility', 'WALK');
    expect(view.container.querySelector('.media-scene-layer.is-current .movement-pictogram')).toHaveAttribute('data-mobility', 'ROAD');
    expect(view.container.querySelector('.media-scene-stack')).toHaveAttribute('data-transition-ms', '180');
    vi.useRealTimers();
  });

  it('does not restart the pictogram cross-fade when only route text changes', () => {
    vi.useFakeTimers();
    const view = render(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="ROAD" originCity="서울" destinationCity="인천" />);
    act(() => vi.advanceTimersByTime(500));

    view.rerender(<MediaJourneyPane media={[media]} activeId={null} {...baseProps} mobilityClass="ROAD" originCity="인천" destinationCity="수원" />);
    act(() => vi.advanceTimersByTime(20));

    expect(view.container.querySelector('.media-scene-layer.is-previous')).not.toBeInTheDocument();
    expect(view.container.querySelector('.movement-route')).toHaveTextContent('인천→수원');
    vi.useRealTimers();
  });

  it('keeps photo dissolves stable while pictograms remain dwell-adaptive', () => {
    expect(sceneTransitionDurationMs(1.5)).toBe(560);
    expect(sceneTransitionDurationMs(3)).toBe(592);
    expect(sceneTransitionDurationMs(8)).toBe(700);
    expect(transitSceneTransitionDurationMs(0.4)).toBe(180);
    expect(transitSceneTransitionDurationMs(2)).toBe(280);
    expect(transitSceneTransitionDurationMs(8)).toBe(420);
  });
});

interface MockPreloadImage {
  src: string;
  onload: (() => void) | null;
}
