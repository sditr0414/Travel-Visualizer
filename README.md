<h1 align="center">
  <img src="public/travel-camera.svg" width="38" height="38" align="absmiddle" alt="">
  Travel Camera
</h1>

<p align="center">
  Google 지도 타임라인과 사진으로 다시 보는 여행<br>
  PC와 휴대폰에서 설치 없이 사용할 수 있습니다.
</p>

<p align="center">
  <a href="https://sditr0414.github.io/Travel-Visualizer/"><img src="docs/start.svg" width="208" height="46" alt="웹에서 바로 시작하기 ↗"></a>
</p>

<p align="center">
  <img src="docs/assets/demos/route-preview.gif" width="48%" alt="경로 보기에서 지도가 이동 경로를 따라가는 모습">
  <img src="docs/assets/demos/photos-preview.gif" width="48%" alt="사진 여정에서 지도 옆에 여행 사진이 나타나는 모습">
</p>

**경로 보기**에서는 기차로 이동한 구간과 역에서 숙소까지 걸어간 길을 큰 지도에서 따라갑니다. **사진 여정**으로 바꾸면 사진을 찍은 곳에서 지도가 잠시 멈추고, 그때 찍은 사진과 영상이 차례로 나옵니다.

## 시작하기

휴대폰의 Google 지도에서 타임라인을 내보내세요. 처음이라면 첫 화면의 **타임라인 준비 방법**을 참고하세요.

1. **타임라인 파일 열기**에서 JSON 파일을 선택합니다.
2. 추천 여행을 고르거나 **여행 설정**에서 시작일과 마지막 날을 지정합니다. 기간을 바꿨다면 **경로 다시 만들기**를 누릅니다.
3. 여행 사진과 영상이 담긴 폴더나 파일을 선택하고 **재생**을 누릅니다. 경로만 볼 때는 사진을 건너뛰어도 됩니다.

지도와 사진 사이의 분할선을 움직여 화면 비율을 바꿀 수 있습니다. **전체 경로**를 누르면 보던 위치를 그대로 두고 여행 동선 전체를 볼 수 있습니다.

## 다음에 이어 보기

**여행 설정 → 여행 저장·열기**에서 **프로젝트 파일 저장**을 누르세요. 여행 기간과 설정, 제외한 사진, 두 모드에서 각각 보던 위치를 기억합니다.

다음에는 **저장한 여행 열기**에서 `.travel-camera.json` 파일을 선택하고 타임라인과 사진 폴더를 다시 연결합니다. 프로젝트에 원본은 포함되지 않으니 따로 보관하세요.

## 자주 묻는 질문

<details>
<summary><strong>원하는 사진부터 볼 수 있나요?</strong></summary>

**여행 설정 → 사진 목록 관리**에서 날짜나 파일명으로 사진을 찾고 **장면 보기**를 누르세요. 해당 사진에서 재생이 멈춥니다. 목록에서 제외한 사진은 체크해서 다시 포함할 수 있습니다.

</details>

<details>
<summary><strong>걸었던 길이 너무 빨리 지나가요.</strong></summary>

**여행 설정 → 경로 재생 설정**에서 **경로 재생 시간**을 늘린 뒤 **경로 다시 만들기**를 누르세요. 하루만 자세히 보고 싶다면 시작일과 마지막 날을 같은 날짜로 맞추면 됩니다.

주변을 더 넓게 보려면 **지도 확대**를 왼쪽으로 옮기세요. 확대 정도는 바로 바뀝니다.

</details>

<details>
<summary><strong>영상에서 소리만 나오고 화면이 보이지 않아요.</strong></summary>

먼저 **다시 불러오기**를 눌러 보세요. 브라우저가 HEVC 영상을 지원하지 않으면 H.264 MP4 사본을 사용하세요.

PC에서 [로컬로 실행](docs/USAGE.md#로컬-실행과-종료)하면 기본 사진 폴더에 있는 영상의 [호환 사본](docs/USAGE.md#로컬-영상-한-개의-호환-사본)을 만들 수 있습니다. 이 기능에는 FFmpeg와 ffprobe가 필요합니다.

</details>

<details>
<summary><strong>사진이나 위치 기록이 외부로 전송되나요?</strong></summary>

웹앱은 타임라인과 사진·영상 원본을 브라우저에서 처리합니다. 배경 지도를 불러올 때는 OpenFreeMap에 현재 화면과 주변 지역의 지도 타일을 요청하므로 지도 서비스가 대략적인 열람 지역을 알 수 있습니다.

프로젝트 파일에는 여행 날짜와 파일명, 상대 경로 등이 남습니다. 공유하기 전에 [파일과 개인정보](docs/PRIVACY.md)를 확인하세요.

</details>

---

[사용 안내](docs/USAGE.md) · [로컬 실행](docs/USAGE.md#로컬-실행과-종료) · [개발 및 테스트](docs/DEVELOPMENT.md) · [개인정보](docs/PRIVACY.md) · [문제 신고](https://github.com/sditr0414/Travel-Visualizer/issues)
