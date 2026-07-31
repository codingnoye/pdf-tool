# PDF 편집기

브라우저에서 바로 쓰는 PDF 편집기입니다. 여러 PDF를 올려 **합치고**, 페이지를 **재정렬·회전·삭제**한 뒤 하나의 PDF로 **내려받습니다**. 모든 처리는 사용자의 브라우저 안에서만 이뤄지며, 파일은 어떤 서버로도 전송되지 않습니다.

## 주요 기능

- **여러 PDF 병합** — 파일을 여러 개 올리면 순서대로 이어집니다.
- **페이지 재정렬** — 드래그로 페이지 순서를 바꿉니다(여러 개 동시 선택 후 이동 가능).
- **회전** — 선택한 페이지를 좌/우 90°씩 돌립니다.
- **삭제** — 필요 없는 페이지를 지웁니다.
- **실행취소** — 페이지 추가·재정렬·회전·삭제를 최대 50단계까지 되돌립니다.
- **선택** — 클릭, `Shift`+클릭(범위), `Cmd/Ctrl`+클릭(토글), 빈 곳 드래그(마퀴), `Cmd/Ctrl`+`A`(전체).
- **내보내기** — 편집 결과를 `merged.pdf`로 저장합니다.

### 키보드 단축키

| 키 | 동작 |
| --- | --- |
| `Delete` / `Backspace` | 선택 페이지 삭제 |
| `[` / `]` | 왼쪽 / 오른쪽 회전 |
| `Cmd/Ctrl` + `Z` | 마지막 편집 실행취소 |
| `Cmd/Ctrl` + `A` | 전체 선택 |
| `Esc` | 선택 해제 |

## 로컬에서 실행

정적 파일이라 별도 빌드가 없습니다. 파일 경로가 상대경로라 `file://`로 열어도 대부분 동작하지만, PDF 워커(Web Worker)가 안정적으로 동작하려면 로컬 서버로 여는 것을 권장합니다.

```bash
# 아무 정적 서버나 사용하면 됩니다
python3 -m http.server 5501
# 또는 VS Code의 Live Server (포트 5501로 설정되어 있음)
```

그 뒤 브라우저에서 `http://localhost:5501` 을 엽니다.

## GitHub Pages 배포

이 저장소에는 GitHub Actions 워크플로(`.github/workflows/deploy.yml`)가 포함되어 있어, `main` 브랜치에 푸시하면 자동으로 GitHub Pages에 배포됩니다.

최초 1회 설정:

1. 저장소를 GitHub에 올립니다.
2. **Settings → Pages → Build and deployment → Source** 를 **GitHub Actions** 로 설정합니다.
3. `main` 브랜치에 푸시하면 워크플로가 실행되고, 완료되면 `https://<사용자>.github.io/<저장소>/` 에서 열립니다.

프로젝트 페이지의 하위 경로(`/<저장소>/`)에서도 동작하도록 모든 자원을 상대경로로 참조합니다.

## 구조

```
.
├── index.html              # 진입점 (마크업 + 스크립트 로드)
├── css/style.css           # 스타일 + Pretendard @font-face
├── js/
│   ├── app.js              # 앱 로직 (React, JSX 없이 createElement 사용)
│   └── vendor/             # 로컬로 포함한 라이브러리 (CDN 의존성 없음)
│       ├── react.production.min.js
│       ├── react-dom.production.min.js
│       ├── pdf.min.js          # pdf.js 3.11.174 — 썸네일 렌더링
│       ├── pdf.worker.min.js   # pdf.js 워커
│       └── pdf-lib.min.js      # pdf-lib — 병합/회전/내보내기
├── fonts/                  # Pretendard woff2 (400/500/600/700)
└── .github/workflows/deploy.yml
```

모든 라이브러리와 폰트를 저장소에 포함해 외부 CDN·네트워크에 의존하지 않습니다. 따라서 오프라인에서도, 폐쇄망에서도 동작합니다.

## 기술 스택

- **UI**: React 18 (UMD, JSX 없이 `React.createElement` 사용 — 빌드 단계 불필요)
- **썸네일 렌더링**: [pdf.js](https://github.com/mozilla/pdf.js) 3.11.174
- **PDF 병합/회전/저장**: [pdf-lib](https://github.com/Hopding/pdf-lib)
- **폰트**: [Pretendard](https://github.com/orioncactus/pretendard)

## 개인정보

업로드한 PDF는 브라우저 메모리 안에서만 처리되며 외부로 전송·저장되지 않습니다. 네트워크 요청 없이 완전히 클라이언트에서 동작합니다.

## 라이선스

- 애플리케이션 코드: [MIT](./LICENSE)
- Pretendard 폰트: SIL Open Font License 1.1 — [fonts/LICENSE](./fonts/LICENSE)
- 포함된 라이브러리(pdf.js Apache-2.0 · pdf-lib MIT · React MIT)의 저작권·라이선스 전문: [js/vendor/LICENSES.md](./js/vendor/LICENSES.md)

모두 퍼미시브 라이선스라 공개 저장소 배포와 웹 호스팅에 제약이 없습니다. 폰트는 OFL 조건상 "폰트만 단독 판매"만 아니면 자유롭게 번들·배포할 수 있습니다.
