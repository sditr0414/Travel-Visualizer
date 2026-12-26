import { useEffect } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from './App';
import { simplePlan } from './test/fixtures';
import type { TimelineWorkerPort } from './services/timeline-worker-client';

const fakeMap = {
  getContainer: () => screen.getByTestId('map-stage'),
  resize: vi.fn(),
  getCanvas: () => ({ clientWidth: 1200, clientHeight: 700 }),
  getSource: () => ({ setData: vi.fn() }),
  getLayer: () => ({}),
  setLayoutProperty: vi.fn(),
  jumpTo: vi.fn(),
  fitBounds: vi.fn()
};

vi.mock('./map/MapStage', () => ({
  MapStage: ({ onReady }: { onReady: (map: unknown) => void }) => {
    useEffect(() => onReady(fakeMap), [onReady]);
    return <div data-testid="map-stage" />;
  }
}));

describe('App integration', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
      headers: new Headers({ 'Content-Type': 'application/json' }),
      status: url.includes('/api/local-timeline') ? 404 : 200,
      ok: !url.includes('/api/local-timeline'),
      json: () => Promise.resolve({ available: false, items: [] }),
      text: () => Promise.resolve(url.includes('timeline') ? '{"semanticSegments":[]}' : '')
    })));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('keeps the previous journey and cursor when replacement scanning or planning fails', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }), cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.1' } });
    const before = (screen.getByLabelText('재생 위치') as HTMLInputElement).value;
    vi.mocked(worker.scan).mockRejectedValueOnce(new Error('Invalid replacement'));
    fireEvent.change(screen.getByLabelText('타임라인 파일 열기', { exact: true }), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Invalid replacement'));
    expect((screen.getByLabelText('재생 위치') as HTMLInputElement).value).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: '기존 여행으로 돌아가기' }));
    vi.mocked(worker.plan).mockRejectedValueOnce(new Error('No movements'));
    fireEvent.change(screen.getByLabelText('타임라인 파일 열기', { exact: true }), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No movements'));
    expect((screen.getByLabelText('재생 위치') as HTMLInputElement).value).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: '기존 여행으로 돌아가기' }));
    expect(screen.getByRole('button', { name: '재생' })).toBeEnabled();
  });

  it('changes checkbox settings only from the checkbox, never its row or help name', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.click(screen.getByText('여행 설정'));
    expandSettings('경로 재생 설정');
    for (const name of ['항공 경로 포함', '현재 위치 따라가기', '일시정지 시 전체 경로 표시']) {
      const checkbox = screen.getByRole('checkbox', { name }) as HTMLInputElement;
      const initial = checkbox.checked;
      fireEvent.click(checkbox.parentElement!);
      expect(checkbox.checked).toBe(initial);
      fireEvent.click(screen.getByRole('button', { name: `${name} 설명` }));
      expect(checkbox.checked).toBe(initial);
      expect(checkbox.closest('label')).toBeNull();
      fireEvent.click(checkbox);
      expect(checkbox.checked).toBe(!initial);
    }
  });

  it('exposes named sliders and applies their values after expanding detailed settings', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }), cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.click(screen.getByText('여행 설정'));

    const zoom = screen.getByRole('slider', { name: '지도 확대' });
    fireEvent.change(zoom, { target: { value: '0.8' } });
    expect(zoom).toHaveValue('0.8');
    expect(screen.queryByRole('slider', { name: '사진 표시 시간' })).not.toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: '영상 최대 재생' })).not.toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: '경로 재생 시간' })).not.toBeInTheDocument();

    expandSettings('사진·영상 설정');
    const photoTime = screen.getByRole('slider', { name: '사진 표시 시간' });
    const videoTime = screen.getByRole('slider', { name: '영상 최대 재생' });
    expect(photoTime).toHaveValue('3');
    expect(videoTime).toHaveValue('5');
    fireEvent.change(photoTime, { target: { value: '4.5' } });
    fireEvent.change(videoTime, { target: { value: '7' } });
    expect(JSON.parse(localStorage.getItem('travel-camera.preferences.v3')!)).toMatchObject({
      zoomOffset: 0.8, photoDisplaySec: 4.5, videoMaxSec: 7
    });
    fireEvent.click(screen.getByRole('button', { name: '사진·영상 설정' }));
    expect(screen.queryByRole('slider', { name: '사진 표시 시간' })).not.toBeInTheDocument();
    expandSettings('사진·영상 설정');
    expect(screen.getByRole('slider', { name: '사진 표시 시간' })).toHaveValue('4.5');
    expect(screen.getByRole('slider', { name: '영상 최대 재생' })).toHaveValue('7');

    expandSettings('경로 재생 설정');
    fireEvent.change(screen.getByRole('slider', { name: '경로 재생 시간' }), { target: { value: '90' } });
    const rebuild = screen.getByRole('button', { name: '경로 다시 만들기' });
    expect(rebuild).toBeEnabled();
    fireEvent.click(rebuild);
    await waitFor(() => expect(worker.plan).toHaveBeenLastCalledWith(expect.objectContaining({
      targetDurationSec: 90, zoomOffset: 0.8
    }), expect.any(Function)));
  });

  it('keeps the welcome screen when a static host returns HTML for local API paths', async () => {
    const request = vi.fn().mockImplementation(() => Promise.resolve(new Response('<html>SPA fallback</html>', {
      headers: { 'Content-Type': 'text/html' }
    })));
    vi.stubGlobal('fetch', request);
    const worker: TimelineWorkerPort = { scan: vi.fn(), plan: vi.fn(), cancel: vi.fn(), dispose: vi.fn() };
    render(<App workerClient={worker} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(screen.getByRole('heading', { name: '다녀온 여행을 다시 펼쳐보세요' })).toBeInTheDocument();
    expect(worker.scan).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('automatically loads the configured local Timeline', async () => {
    const contents = '{"semanticSegments":[]}';
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
      headers: new Headers({ 'Content-Type': 'application/json' }),
      status: 200,
      ok: true,
      json: () => Promise.resolve({ available: false, items: [] }),
      text: () => Promise.resolve(url.includes('/api/local-timeline') ? contents : '')
    })));
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(),
      dispose: vi.fn()
    };

    render(<App workerClient={worker} />);

    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    expect(worker.scan).toHaveBeenCalledWith(
      { kind: 'local-file', name: '타임라인.json' },
      contents,
      expect.any(Function)
    );
  });

  it('waits for a local Timeline, creates a midpoint-duration plan, and enables playback controls', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(),
      dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    expect(screen.getByTestId('map-stage')).toBeInTheDocument();
    expect(screen.getByText('다녀온 여행을 다시 펼쳐보세요')).toBeInTheDocument();
    expect(worker.scan).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), {
      target: { files: [timelineFile()] }
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '재생' }));
    expect(screen.getByRole('button', { name: '일시정지' })).toBeInTheDocument();
    expect(worker.scan).toHaveBeenCalled();
    expect(worker.plan).toHaveBeenCalledWith(expect.objectContaining({
      startDate: '2026-03-01', endDate: '2026-04-11', cameraMode: 'AUTO', zoomOffset: 0,
      pacingMode: 'LOCAL_DAYS', targetDurationSec: 0
    }), expect.any(Function));
    expect(fakeMap.setLayoutProperty).toHaveBeenCalledWith('route-all', 'visibility', 'none');
    fireEvent.click(screen.getByRole('button', { name: '일시정지' }));
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.1' } });
    expect(fakeMap.setLayoutProperty).toHaveBeenLastCalledWith('route-all', 'visibility', 'none');

    fireEvent.click(screen.getByText('여행 설정'));
    expect(screen.getByText('여행 기간')).toBeInTheDocument();
    const rebuildButton = screen.getByRole('button', { name: '경로 다시 만들기' });
    expect(rebuildButton).toBeDisabled();
    const zoomSlider = screen.getByRole('slider', { name: '지도 확대' });
    expect(zoomSlider).toHaveValue('0');
    expect(screen.getByLabelText('여행 시작')).toHaveValue('2026-03-01');
    expect(screen.getByLabelText('여행 마지막 날')).toHaveValue('2026-04-11');
    expect(screen.getByRole('button', { name: '경로 재생 설정' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('현재 위치 따라가기')).not.toBeVisible();
    expandSettings('경로 재생 설정');
    const followCurrentPosition = screen.getByLabelText('현재 위치 따라가기');
    fireEvent.click(followCurrentPosition);
    expect(screen.queryByText('따라가기 반응 속도')).not.toBeInTheDocument();
    expect(rebuildButton).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '전체 기간' }));
    expect(screen.getByLabelText('여행 시작')).toHaveValue('2026-03-01');
    expect(screen.getByLabelText('여행 마지막 날')).toHaveValue('2026-04-11');
    expect(rebuildButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText('여행 시작'), { target: { value: '2026-03-02' } });
    expect(rebuildButton).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '전체 기간' }));
    expect(screen.getByLabelText('여행 시작')).toHaveValue('2026-03-01');
    expect(screen.getByLabelText('여행 마지막 날')).toHaveValue('2026-04-11');
    expect(rebuildButton).toBeDisabled();
  });


  it.each(['경로 보기', '사진 여정'])('keeps paused %s focused while preserving requested and journey overviews', async mode => {
    // Existing saved preferences must also default the new option to off.
    localStorage.setItem('travel-camera.preferences.v3', JSON.stringify({ includeFlights: true, showDayMarkers: false }));
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(), dispose: vi.fn()
    };
    const { unmount } = render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: mode }));
    const expectRoute = (visibility: string) => expect(fakeMap.setLayoutProperty).toHaveBeenLastCalledWith('route-all', 'visibility', visibility);
    expectRoute('visible');
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.1' } });
    expectRoute('none');
    fireEvent.click(screen.getByRole('button', { name: '재생' }));
    fireEvent.click(screen.getByRole('button', { name: '일시정지' }));
    expectRoute('none');
    fireEvent.click(screen.getByRole('button', { name: '전체 경로' }));
    expectRoute('visible');
    expect(screen.getByLabelText('재생 위치')).toHaveValue('0.1');
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.2' } });
    expectRoute('none');
    fireEvent.click(screen.getByRole('button', { name: '전체 경로' }));
    fireEvent.click(screen.getByRole('button', { name: '재생' }));
    expectRoute('none');
    fireEvent.click(screen.getByRole('button', { name: '일시정지' }));
    expectRoute('none');
    fireEvent.click(screen.getByText('여행 설정'));
    expandSettings('경로 재생 설정');
    const option = screen.getByRole('checkbox', { name: '일시정지 시 전체 경로 표시' });
    expect(option).not.toBeChecked();
    fireEvent.click(option);
    expectRoute('visible');
    expect(screen.getByRole('button', { name: '경로 다시 만들기' })).toBeDisabled();
    expect(worker.plan).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('travel-camera.preferences.v3')!).showFullRouteWhenPaused).toBe(true);
    fireEvent.click(option);
    expectRoute('none');
    fireEvent.click(screen.getByText('여행 설정'));
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '1' } });
    expectRoute('visible');
    fireEvent.click(screen.getByRole('button', { name: '처음부터 보기' }));
    expectRoute('visible');
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.1' } });
    expectRoute('none');
    fireEvent.click(screen.getByText('여행 설정'));
    fireEvent.click(option);
    unmount();
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.1' } });
    expectRoute('visible');
    fireEvent.click(screen.getByText('여행 설정'));
    expect(screen.getByRole('button', { name: '경로 재생 설정' })).toHaveTextContent('변경 1개');
    expandSettings('경로 재생 설정');
    expect(screen.getByRole('checkbox', { name: '일시정지 시 전체 경로 표시' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '기본 설정으로 되돌리기' }));
    expect(screen.getByRole('checkbox', { name: '일시정지 시 전체 경로 표시' })).not.toBeChecked();
    expectRoute('none');
  });

  it('offers multiple recommended trips with destination hints and lets the user select one', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({
        startDate: '2026-03-01', endDate: '2026-07-03', semanticSegments: 40,
        recommendedRange: { startDate: '2026-07-01', endDate: '2026-07-03' },
        tripCandidates: [
          { id: 'japan', startDate: '2026-07-01', endDate: '2026-07-03', activeDays: 3, distanceMeters: 2300000, destinationHint: '일본', representativeCoordinate: { lat: 35.67, lng: 139.65 } },
          { id: 'gangneung', startDate: '2026-05-02', endDate: '2026-05-04', activeDays: 3, distanceMeters: 380000, destinationHint: '강릉', representativeCoordinate: { lat: 37.75, lng: 128.88 } }
        ]
      }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(),
      dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    expect(worker.plan).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2026-07-01', endDate: '2026-07-03' }), expect.any(Function));

    fireEvent.click(screen.getByText('여행 설정'));
    const picker = screen.getByRole('combobox', { name: '추천 여행' });
    expect(picker).toHaveValue('japan');
    fireEvent.change(picker, { target: { value: 'gangneung' } });
    expect(screen.getByLabelText('여행 시작')).toHaveValue('2026-05-02');
    expect(screen.getByLabelText('여행 마지막 날')).toHaveValue('2026-05-04');
    expect(picker).toHaveValue('gangneung');
    expect(screen.queryByRole('button', { name: /강릉/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '경로 다시 만들기' })).toBeEnabled();
  });

  it('restores the split and does not require rebuilding an already default plan', async () => {
    const plan = { ...simplePlan(), durationSec: 175 };
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan }), cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '사진 여정' }));
    fireEvent.click(screen.getByText('여행 설정'));
    const ratio = screen.getByRole('slider', { name: '지도·사진 화면 비율' });
    const initial = (ratio as HTMLInputElement).value;
    fireEvent.change(ratio, { target: { value: '65' } });
    expect(ratio).toHaveValue('65');
    fireEvent.click(screen.getByRole('button', { name: '기본 설정으로 되돌리기' }));
    expect(ratio).toHaveValue(initial);
    expect(screen.getByRole('button', { name: '경로 다시 만들기' })).toBeDisabled();
  });

  it('keeps live camera settings out of rebuild state and rebuilds only after a planned camera change', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockImplementation(() => Promise.resolve({ trip: {}, plan: simplePlan() })),
      cancel: vi.fn(),
      dispose: vi.fn()
    };
    fakeMap.jumpTo.mockClear();
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), {
      target: { files: [timelineFile()] }
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());

    fireEvent.click(screen.getByText('여행 설정'));
    const zoomSlider = screen.getByRole('slider', { name: '지도 확대' });
    if (!zoomSlider) throw new Error('map zoom slider missing');
    fireEvent.change(zoomSlider, { target: { value: '1.2' } });
    await waitFor(() => expect(fakeMap.jumpTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 13.2 })));

    const rebuildButton = screen.getByRole('button', { name: '경로 다시 만들기' });
    expect(rebuildButton).toBeDisabled();
    expect(worker.plan).toHaveBeenCalledTimes(1);

    expandSettings('경로 재생 설정');
    fireEvent.change(screen.getByLabelText('지도 보기 방식'), { target: { value: 'DAY' } });
    expect(rebuildButton).toBeEnabled();
    fireEvent.click(rebuildButton);
    await waitFor(() => expect(worker.plan).toHaveBeenCalledTimes(2));
    expect(worker.plan).toHaveBeenLastCalledWith(expect.objectContaining({ cameraMode: 'DAY', zoomOffset: 1.2 }), expect.any(Function));
    await waitFor(() => expect(rebuildButton).toBeDisabled());
    await waitFor(() => expect(fakeMap.jumpTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 13.2 })));
  });

  it('keeps exact online place lookup opt-in live and out of rebuild state', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
      headers: new Headers({ 'Content-Type': 'application/json' }),
      status: url.includes('/api/local-timeline') ? 404 : 200,
      ok: !url.includes('/api/local-timeline'),
      json: () => Promise.resolve(url.includes('/api/photo-place-status')
        ? { available: true, provider: '테스트 장소 서비스', cache: true }
        : { available: false, items: [] }),
      text: () => Promise.resolve('')
    })));
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(),
      dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '사진 여정' }));
    fireEvent.click(screen.getByText('여행 설정'));

    expandSettings('사진·영상 설정');
    const exactPlace = await screen.findByLabelText('정확한 장소 온라인 확인');
    await waitFor(() => expect(exactPlace).toBeEnabled());
    const rebuildButton = screen.getByRole('button', { name: '경로 다시 만들기' });
    expect(rebuildButton).toBeDisabled();
    fireEvent.click(exactPlace);
    expect(exactPlace).toBeChecked();
    expect(rebuildButton).toBeDisabled();
  });

  it('pauses playback whenever the journey presentation mode changes', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(),
      dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), {
      target: { files: [timelineFile()] }
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: '사진 여정' }));
    fireEvent.click(screen.getByRole('button', { name: '재생' }));
    expect(screen.getByRole('button', { name: '일시정지' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '경로 보기' }));
    expect(screen.getByRole('button', { name: '재생' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '재생' }));
    expect(screen.getByRole('button', { name: '일시정지' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '사진 여정' }));
    expect(screen.getByRole('button', { name: '재생' })).toBeInTheDocument();
  });

  it('keeps route and photo playback cursors independent', async () => {
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-03-01', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan: simplePlan() }),
      cancel: vi.fn(),
      dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), {
      target: { files: [timelineFile()] }
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());

    const position = screen.getByLabelText('재생 위치');
    fireEvent.change(position, { target: { value: '0.5' } });
    expect(position).toHaveValue('0.5');

    fireEvent.click(screen.getByRole('button', { name: '사진 여정' }));
    await waitFor(() => expect(position).toHaveValue('0'));
    fireEvent.change(position, { target: { value: '1' } });
    expect(position).toHaveValue('1');

    fireEvent.click(screen.getByRole('button', { name: '경로 보기' }));
    await waitFor(() => expect(position).toHaveValue('0.5'));
    fireEvent.click(screen.getByRole('button', { name: '사진 여정' }));
    await waitFor(() => expect(position).toHaveValue('1'));
  });

  it('updates individual distance on seek and replan and shows the journey total for the overview', async () => {
    const firstPlan = simplePlan();
    const firstFrame = firstPlan.frames.find(frame => frame.kind === 'TRAVEL')!;
    const outro = firstPlan.frames.find(frame => frame.kind === 'OUTRO')!;
    firstPlan.segments.push({ ...firstPlan.segments[0], index: 1, distanceMeters: 650,
      startVideoSec: 0.5, endVideoSec: 1.5, videoSec: 1 });
    firstPlan.frames = [firstFrame, { ...firstFrame, timeSec: 0.5, segmentIndex: 1 }, { ...outro, timeSec: 2 }];
    firstPlan.durationSec = 2;
    firstPlan.travelDurationSec = 1.5;
    firstPlan.outroStartSec = 1.5;
    const secondPlan = simplePlan();
    secondPlan.segments[0].distanceMeters = 5000;
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValueOnce({ trip: {}, plan: firstPlan }).mockResolvedValue({ trip: {}, plan: secondPlan }),
      cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByLabelText('전체 여정 분석')).toBeInTheDocument());
    const openingSummary = screen.getByLabelText('전체 여정 분석').textContent;
    expect(screen.getByLabelText('전체 여정 분석').querySelector('.journey-summary-total')).toHaveTextContent('2.7 km');
    expect(screen.getByLabelText('재생 위치')).toHaveValue('0');
    expect(fakeMap.fitBounds).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '재생' }));
    expect(screen.queryByLabelText('전체 여정 분석')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '일시정지' }));
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.5' } });
    expect(screen.getByText('650 m')).toBeInTheDocument();
    expect(screen.queryByText('2 km')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '2' } });
    expect(screen.queryByText('650 m')).not.toBeInTheDocument();
    expect(screen.queryByText('2 km')).not.toBeInTheDocument();
    expect(screen.getByLabelText('전체 여정 분석').textContent).toBe(openingSummary);
    expect(screen.getByLabelText('전체 여정 분석')).not.toHaveTextContent('km/h');
    fireEvent.click(screen.getByRole('button', { name: '처음부터 보기' }));
    expect(screen.getByLabelText('전체 여정 분석').textContent).toBe(openingSummary);
    expect(screen.getByLabelText('재생 위치')).toHaveValue('0');
    fireEvent.click(screen.getByText('여행 설정'));
    expandSettings('경로 재생 설정');
    fireEvent.change(screen.getByLabelText('지도 보기 방식'), { target: { value: 'DAY' } });
    fireEvent.click(screen.getByRole('button', { name: '경로 다시 만들기' }));
    await waitFor(() => expect(screen.getByLabelText('전체 여정 분석').querySelector('.journey-summary-total')).toHaveTextContent('5 km'));
    expect(screen.queryByText('2 km')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '1' } });
    expect(screen.getByLabelText('전체 여정 분석').querySelector('.journey-summary-total')).toHaveTextContent('5 km');
  });

  it('shows estimated speed for an unknown gap without changing the playback plan', async () => {
    const plan = simplePlan();
    const walk = plan.segments[0];
    plan.segments.push({ ...walk, index: 1, distanceMeters: 200, startMs: walk.endMs, endMs: walk.endMs,
      inferenceSource: 'visual-gap', inference: { ...walk.inference, mobilityClass: 'UNKNOWN', speedKmh: 0 } });
    plan.frames[0] = { ...plan.frames[0], kind: 'TRAVEL', segmentIndex: 1, sceneId: 0, progress: 0, speedKmh: 0, mobilityClass: 'UNKNOWN' };
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockResolvedValue({ trip: {}, plan }), cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), { target: { files: [timelineFile()] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('재생 위치'), { target: { value: '0.1' } });
    expect(screen.getByText('12 km/h')).toBeInTheDocument();
    expect(screen.getByText('2.2 km')).toBeInTheDocument();
    expect(plan.segments[1].inference.speedKmh).toBe(0);
  });

  it('starts photo journeys with preview media and keeps the route tab after replanning', async ({ onTestFinished }) => {
    // Vitest's URL bridge expects the old jsdom private Blob buffer. Exercise the
    // public URL lifecycle here and actual image decoding in the Pages browsers.
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:trip-photo');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    onTestFinished(() => { create.mockRestore(); revoke.mockRestore(); });
    const worker: TimelineWorkerPort = {
      scan: vi.fn().mockResolvedValue({ startDate: '2026-04-10', endDate: '2026-04-11', semanticSegments: 4 }),
      plan: vi.fn().mockImplementation(() => Promise.resolve({ trip: {}, plan: simplePlan() })), cancel: vi.fn(), dispose: vi.fn()
    };
    render(<App workerClient={worker} />);
    fireEvent.change(screen.getByLabelText('시작할 사진 폴더 선택'), {
      target: { files: [new File(['image'], 'IMG_trip.png', { type: 'image/png', lastModified: Date.parse('2026-04-10T00:00:00Z') })] }
    });
    expect(screen.getByText('선택한 파일 · 1개')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('시작할 타임라인 파일 열기'), {
      target: { files: [timelineFile()] }
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    await waitFor(() => expect(screen.getByLabelText('재생 위치')).toHaveAttribute('max', '6.5'));
    expect(create).toHaveBeenCalledWith(expect.any(File));
    expect(screen.queryByAltText('IMG trip')).not.toBeInTheDocument();
    expect(screen.getByText('도보')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('전체 여정 분석')).toBeInTheDocument());
    expect(screen.getByLabelText('전체 여정 분석')).toHaveTextContent('총 1일');
    expect(screen.getByLabelText('전체 여정 분석').querySelector('.journey-summary-total')).toHaveTextContent('2 km');
    expect(screen.queryByText('12 km/h')).not.toBeInTheDocument();
    expect(screen.queryByText(/개의 사진·영상이 경로에 연결되었습니다/)).not.toBeInTheDocument();
    expect(screen.queryByText('현재 장면')).not.toBeInTheDocument();
    const playerStatus = screen.getByLabelText('재생 컨트롤').querySelector('.player-status');
    expect(playerStatus).toBeEmptyDOMElement();
    expect(playerStatus?.previousElementSibling).toHaveTextContent('0:00');
    expect(playerStatus?.nextElementSibling).toHaveTextContent('0:07');
    const separator = screen.getByRole('separator', { name: '경로와 사진 영역 크기 조절' });
    expect(separator).toHaveAttribute('aria-valuenow', '38');
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(separator).toHaveAttribute('aria-valuenow', '40');
    fireEvent.click(screen.getByText('여행 설정'));
    expect(screen.getByText('여행 설정').closest('.settings-panel')).toHaveAttribute('data-placement', 'topbar');
    expect(screen.getByRole('button', { name: '사진 목록 관리' })).toBeVisible();
    expect(screen.getByRole('button', { name: '사진·영상 설정' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('표시할 사진')).not.toBeVisible();
    expandSettings('사진·영상 설정');
    expandSettings('경로 재생 설정');
    expect(screen.getByLabelText('지도 보기 방식')).toHaveValue('AUTO');
    expect(screen.getByText(/타임라인과 사진·영상 원본은 외부로 업로드하지 않습니다/)).toBeInTheDocument();
    expect(screen.getByLabelText('정확한 장소 온라인 확인')).toBeDisabled();
    expect(screen.queryByText('전체 경로 미리 보기')).not.toBeInTheDocument();
    expect(screen.getByLabelText('표시할 사진')).toHaveValue('PREVIEW');
    expect(screen.getByLabelText('사진을 볼 때 지도 확대')).toHaveValue('AUTO');
    expect(screen.getByRole('slider', { name: '상세 확대 강도' })).toHaveValue('1');
    fireEvent.change(screen.getByLabelText('사진을 볼 때 지도 확대'), { target: { value: 'OFF' } });
    expect(screen.queryByRole('slider', { name: '상세 확대 강도' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('사진을 볼 때 지도 확대'), { target: { value: 'AUTO' } });
    fireEvent.change(screen.getByRole('slider', { name: '상세 확대 강도' }), { target: { value: '1.4' } });
    expect(screen.getByRole('slider', { name: '상세 확대 강도' })).toHaveValue('1.4');
    expect(screen.getByLabelText('날짜 변경 표시')).toBeChecked();
    expect(screen.getByRole('slider', { name: '날짜 표시 시간' })).toHaveValue('2.5');
    expect(screen.getByRole('slider', { name: '날짜 표시 시간' })).toHaveAttribute('min', '1');
    expect(screen.getByRole('slider', { name: '날짜 표시 시간' })).toHaveAttribute('max', '5');
    expect(screen.getByRole('slider', { name: '날짜 표시 시간' })).toHaveAttribute('step', '0.5');
    expect(screen.getByLabelText('영상 재생')).toHaveValue('PLAY');
    expect(screen.getByLabelText('영상 소리 재생')).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('표시할 사진'), { target: { value: 'ALL' } });
    expect(screen.getByLabelText('표시할 사진')).toHaveValue('ALL');

    const rebuildButton = screen.getByRole('button', { name: '경로 다시 만들기' });
    expect(rebuildButton).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '경로 보기' }));
    expect(screen.getByRole('button', { name: '경로 보기' })).toHaveClass('active');
    expandSettings('경로 재생 설정');
    fireEvent.change(screen.getByLabelText('지도 보기 방식'), { target: { value: 'SEGMENT' } });
    expect(rebuildButton).toBeEnabled();
    fireEvent.click(rebuildButton);
    await waitFor(() => expect(worker.plan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('여행 설정').closest('details')).not.toHaveAttribute('open'));
    await waitFor(() => expect(screen.getByRole('button', { name: '재생' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '경로 보기' })).toHaveClass('active');
  });
});

function expandSettings(name: '경로 재생 설정' | '사진·영상 설정'): void {
  const button = screen.getByRole('button', { name });
  if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
}

function timelineFile(): File {
  const contents = '{"semanticSegments":[]}';
  const file = new File([contents], 'timeline.json', { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(contents) });
  return file;
}
