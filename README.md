<p align="center">
  <img src="public/travel-camera.svg" width="62" alt="">
</p>
<h1 align="center">Travel Camera</h1>
<p align="center">
  <strong>이 사진을 찍기까지 어떤 길을 걸었을까요?</strong><br>
  Google 지도 타임라인과 사진·영상을 연결해 여행을 지도 위에서 다시 재생합니다.
</p>
<p align="center">
  <a href="https://sditr0414.github.io/Travel-Visualizer/"><strong>웹에서 바로 시작하기 ↗</strong></a>　·　
  <a href="docs/USAGE.md">사용 안내</a>　·　
  <a href="docs/PRIVACY.md">개인정보</a>　·　
  <a href="docs/DEVELOPMENT.md">개발 안내</a>
</p>
<p align="center">
  <a href="https://github.com/sditr0414/Travel-Visualizer/actions/workflows/test.yml"><img src="https://github.com/sditr0414/Travel-Visualizer/actions/workflows/test.yml/badge.svg?branch=main" alt="main 검증 및 웹 배포 상태"></a>
</p>

[![오카야마에서 찍은 여행 사진과 그때의 이동 경로를 나란히 보여 주는 사진 여정](docs/assets/screenshots/photo-journey.png)](https://raw.githubusercontent.com/sditr0414/Travel-Visualizer/main/docs/assets/demos/photo-journey.mp4)

<p align="center">
  일본에서 보낸 15일 중 한 장면　·　<a href="https://raw.githubusercontent.com/sditr0414/Travel-Visualizer/main/docs/assets/demos/photo-journey.mp4"><strong>▶ 사진 여정 30초</strong></a>　·　<a href="https://raw.githubusercontent.com/sditr0414/Travel-Visualizer/main/docs/assets/demos/route-view.mp4"><strong>▶ 경로 보기 30초</strong></a>
</p>

## 한 여행을 두 가지 시선으로

| 사진 여정 | 경로 보기 |
| :--- | :--- |
| [![촬영 순서에 따라 사진과 지도가 함께 바뀌는 8초 미리보기](docs/assets/demos/photos-preview.gif)](docs/assets/demos/photo-journey.mp4) | [![현재 위치를 따라 지도가 이동하는 8초 미리보기](docs/assets/demos/route-preview.gif)](docs/assets/demos/route-view.mp4) |
| 사진을 찍은 순간에 잠시 머뭅니다. 지도와 사진 사이의 분할선을 움직여 더 보고 싶은 쪽을 넓히세요. | 걸었던 길과 기차로 이동한 구간을 따라갑니다. 이동수단과 시각, 속도, 구간별 거리를 확인하세요. |

두 모드는 보던 위치를 따로 기억합니다. **전체 경로**를 눌러 여행의 시작과 끝을 한눈에 본 뒤 이어서 감상할 수 있습니다.

<details>
<summary><strong>전체 요약과 경로, 설정 화면 크게 보기</strong></summary>

| 여행 전체 | 이동 중 |
| :--- | :--- |
| [![기간과 전체 거리, 이동수단별 비중](docs/assets/screenshots/journey-summary.png)](docs/assets/screenshots/journey-summary.png) | [![지도 위 현재 위치와 개별 이동의 거리](docs/assets/screenshots/route-view.png)](docs/assets/screenshots/route-view.png) |
| **기간과 카메라** | **경로 표시 옵션** |
| [![여행 기간과 카메라 설정](docs/assets/screenshots/settings.png)](docs/assets/screenshots/settings.png) | [![일시정지 시 전체 경로 표시 설정](docs/assets/screenshots/settings-display.png)](docs/assets/screenshots/settings-display.png) |

</details>

> 사진과 영상은 [이전 버전에서 촬영한 실제 화면](docs/MEDIA.md)입니다. 현재 메뉴 배치는 다를 수 있습니다. 웹앱에는 예시 여행이 포함되지 않습니다.

## 내 여행 시작하기

PC와 휴대폰에서 [Travel Camera](https://sditr0414.github.io/Travel-Visualizer/)를 엽니다. 설치할 필요가 없으며 타임라인만 있어도 시작할 수 있습니다.

1. **타임라인 파일 열기**에서 Google 지도에서 내보낸 타임라인 JSON을 선택합니다. 이동 구간(`semanticSegments`)과 원시 위치 기록(`rawSignals`)을 지원합니다.
2. **추천 여행**을 고르거나 **여행 설정**에서 기간을 지정합니다. 기간을 바꿨다면 **경로 다시 만들기**를 누릅니다.
3. **사진 폴더 선택** 또는 **사진·영상 파일 선택**으로 파일을 연결하고 **재생**을 누릅니다. 사진 없이 보려면 **경로 보기**를 선택하세요.

| 하고 싶은 일 | 이렇게 해보세요 |
| --- | --- |
| 지도를 더 넓게 보기 | **여행 설정 → 지도 확대**를 조절합니다. 경로 재생 시간을 바꿀 때는 **경로 다시 만들기**로 적용합니다. |
| 특정 사진부터 보기 | **사진 목록 관리**에서 파일명이나 날짜로 찾고 **장면 보기**를 누릅니다. 제외한 사진도 다시 포함할 수 있습니다. |
| 다음에 이어 보기 | **여행 저장·열기 → 프로젝트 파일 저장**으로 기간, 설정, 사진 제외 상태와 두 재생 위치를 보관합니다. 다음에는 프로젝트와 원본을 다시 연결하세요. |

**키보드**　<kbd>Space</kbd> 재생·일시정지　 <kbd>←</kbd> <kbd>→</kbd> 5초 이동　 <kbd>Home</kbd> 처음으로　 <kbd>Esc</kbd> 설정 닫기

[사진 시각이 맞지 않을 때](docs/USAGE.md#사진-찾기와-촬영-시간대) · [저장한 여행 복원하기](docs/USAGE.md#여행-저장과-복원) · [지도·영상 문제 해결](docs/USAGE.md#문제가-있을-때)

## 내 파일은 어디에 남나요?

- **원본**은 기기의 브라우저에서 처리하며 업로드하지 않습니다. 새로고침하면 직접 선택했던 파일을 다시 연결해야 합니다.
- **배경 지도**는 인터넷을 사용합니다. 지도 요청에는 현재 화면과 미리 불러오는 주변 영역이 반영됩니다.
- **프로젝트 JSON**은 원본과 GPS 좌표를 담지 않습니다. 여행 날짜, 파일명, 상대 경로, 크기, 수정 시각, 타임라인 해시가 포함되므로 개인 자료로 보관하세요.

[파일 처리와 외부 통신 범위 확인하기 →](docs/PRIVACY.md)

## 로컬 실행

기본 폴더 자동 연결, H.264 영상 사본 만들기, 직접 설정한 온라인 장소 조회가 필요할 때 사용합니다. Git과 Node.js 24 이상을 준비하세요.

```sh
git clone https://github.com/sditr0414/Travel-Visualizer.git
cd Travel-Visualizer
npm ci
npm start
```

브라우저에서 [127.0.0.1:5517](http://127.0.0.1:5517)을 엽니다. 자동 파일 연결을 끄려면 `npm start -- --no-local-data`로 실행하세요. 종료는 <kbd>Ctrl</kbd> + <kbd>C</kbd>입니다.

[Windows 런처와 폴더 설정](docs/USAGE.md#로컬-실행과-종료) · [개발·테스트·배포](docs/DEVELOPMENT.md) · [전체 문서](docs/README.md) · [이전 UI 보존판 v3](https://github.com/sditr0414/Travel-Visualizer/tree/v3)
