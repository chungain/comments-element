# @sije/comments-element

개발 중인 React 앱 화면의 요소를 클릭해서 댓글을 다는 모듈입니다. ssot 저장소에 있는 Studio의 댓글 기능을 일반 앱에서 쓸 수 있게 뽑았습니다.

- 요소를 클릭하면 그 요소가 **코드의 몇 번째 줄**(`src/OrderTable.tsx:42:9`)에서 나왔는지와 함께 댓글이 저장됩니다.
- 화면에 번호 핀이 뜨고, 오른쪽 패널에서 답글, 해결, 삭제를 합니다.
- "AI용 복사"를 누르면 댓글을 Claude Code 같은 코딩 에이전트에 그대로 붙여 넣을 지시문으로 복사합니다.

세 조각으로 되어 있습니다.

| 조각 | 가져오는 곳 | 하는 일 |
|---|---|---|
| Vite 플러그인 | `@sije/comments-element/vite` | 개발 서버에서 JSX 요소마다 `data-comment-src="파일:줄:칸"`을 붙이고, 원하면 댓글 API도 엽니다 |
| React 레이어 | `@sije/comments-element/react` | 화면 위의 댓글 버튼, 요소 고르기, 핀, 패널 |
| 서버 핸들러 | `@sije/comments-element/server` | 댓글 API + SQLite 저장. Express, Vite 개발 서버, 그냥 `http` 서버 어디에나 붙습니다 |

## 필요한 것

- Node 22.13 이상 (저장에 내장 `node:sqlite`를 씁니다)
- React 18 이상, Vite 5 이상
- 프로젝트에 `typescript` 설치 (JSX 위치를 찾는 데 씁니다. `.jsx`만 쓰는 프로젝트도 필요합니다)

## 설치

아직 npm에 올리지 않았으므로 이 폴더를 받아 둔 곳에서 바로 설치합니다. 아래 예는 이 폴더와 적용할 프로젝트가 같은 상위 폴더(예: `~/Documents/`)에 있다고 가정합니다.

```bash
cd comments-element && npm install
```

`npm install`이 `dist/`도 빌드합니다. 이 폴더의 코드를 고친 뒤에는 `npm run build`를 다시 실행하세요.

적용할 프로젝트에서 (경로는 그 프로젝트 기준):

```bash
npm install -D file:../comments-element
```

## 프론트엔드

### 1. Vite 플러그인

```ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { comments } from "@sije/comments-element/vite";

export default defineConfig({
  plugins: [comments(), react()],
});
```

플러그인은 개발 서버(`vite`, `npm run dev`)에서만 동작합니다. `vite build` 결과물에는 아무것도 넣지 않습니다.

### 2. 댓글 레이어 그리기

앱의 가장 바깥, `createRoot(...).render` 하는 곳에 한 줄 넣습니다.

```tsx
// src/main.tsx
import { createRoot } from "react-dom/client";
import { CommentLayer } from "@sije/comments-element/react";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <>
    <App />
    {import.meta.env.DEV && <CommentLayer />}
  </>,
);
```

오른쪽 아래에 "댓글" 버튼이 생깁니다. 패널은 Shadow DOM 안에 그려지므로 앱의 CSS와 섞이지 않습니다.

| prop | 기본값 | 설명 |
|---|---|---|
| `api` | `"/__comments"` | 댓글 API 주소. 같은 출처(origin)여야 합니다 |
| `page` | `location.pathname` | 댓글이 속한 화면. 주소가 바뀌면 자동으로 따라갑니다. `/orders/123`과 `/orders/456`을 같은 화면으로 묶으려면 `page="/orders/:id"`처럼 직접 넘기세요 |

### 쓰는 법

1. "댓글" 버튼으로 패널을 엽니다.
2. "+ 요소에 댓글"을 누르면 요소 고르기 모드가 됩니다. 이 모드에서는 앱의 버튼과 링크가 동작하지 않습니다. Esc를 누르면 빠져나옵니다.
3. 요소를 클릭하고 내용을 쓴 뒤 "댓글 달기"(⌘/Ctrl+Enter)를 누릅니다. 요소를 고르지 않고 쓰면 화면 전체에 다는 댓글이 됩니다.
4. 고칠 사람은 "AI용 복사"를 눌러 Claude Code에 붙여 넣습니다. 열린 댓글이 여러 개면 패널 위쪽의 "열린 댓글 N개 AI용으로 복사"로 한 번에 복사할 수 있습니다.

## 백엔드

### A. 혼자 또는 각자 PC에서 쓸 때: 설정 없음

`comments()`는 기본으로 Vite 개발 서버의 `/__comments`에 API를 열고, 프로젝트 폴더의 `.comments.db`에 저장합니다. 작성자 이름은 그 PC의 OS 계정 이름입니다.

`.gitignore`에 DB 파일을 넣으세요.

```gitignore
.comments.db*
```

저장 위치를 바꾸려면:

```ts
comments({ server: { db: "data/comments.db" } })
```

이 방식은 DB가 각자의 PC에 있어서 팀원끼리 댓글이 공유되지 않습니다. 같이 보려면 B로 갑니다.

### B. 팀이 같이 쓸 때: 기존 백엔드에 붙이기

**1) 백엔드에 핸들러를 붙입니다.** Express 예:

```ts
// server.ts
import express from "express";
import { createCommentsHandler } from "@sije/comments-element/server";

const app = express();
// ... 기존 로그인 미들웨어 (req.user를 채우는 것)

app.use(
  "/api/comments",
  createCommentsHandler({
    db: "data/comments.db",
    // 로그인한 사람을 알려 주는 함수. null이면 401
    getUser: (req: any) =>
      req.user ? { id: req.user.id, name: req.user.name, admin: req.user.role === "admin" } : null,
  }),
);
```

- `db`에는 파일 경로를 넣거나, 이미 열어 둔 `node:sqlite`의 `DatabaseSync`를 넘길 수 있습니다. 테이블 이름은 `ui_comments`이므로 기존 테이블과 겹치지 않습니다.
- `getUser`는 꼭 기존 로그인과 연결하세요. 아무나 `{ id: "x" }`를 돌려주게 두면 누구나 남의 이름으로 댓글을 달 수 있습니다.
- `admin: true`인 사람은 남의 댓글도 지울 수 있습니다.
- `express.json()`을 앞에 두든 안 두든 동작합니다.

Express 없이 Node `http` 서버만 쓸 때는 경로를 직접 나눠서 넘깁니다. 핸들러는 붙인 경로 기준의 `req.url`을 기대합니다.

```ts
import { createServer } from "node:http";
import { createCommentsHandler } from "@sije/comments-element/server";

const comments = createCommentsHandler({ db: "comments.db", getUser: (req) => /* 세션에서 사용자 */ null });

createServer((req, res) => {
  if (req.url?.startsWith("/api/comments")) {
    req.url = req.url.slice("/api/comments".length) || "/";
    return comments(req, res);
  }
  // ... 나머지 라우트
}).listen(3000);
```

**2) 프론트에서 그 API를 보게 합니다.** Vite 개발 서버의 기본 API는 끄고, `/api`를 백엔드로 넘깁니다. 그래야 같은 출처라서 로그인 쿠키가 함께 갑니다.

```ts
// vite.config.ts
export default defineConfig({
  plugins: [comments({ server: false }), react()],
  server: { proxy: { "/api": "http://localhost:3000" } },
});
```

```tsx
{import.meta.env.DEV && <CommentLayer api="/api/comments" />}
```

### C. 개발용 배포(S3 + CloudFront)에서 PM, 디자이너가 쓸 때: 구글 로그인

백엔드가 없고, 개발자가 아닌 사람이 배포된 개발 화면에 댓글을 다는 경우입니다. 댓글 서버는 이 저장소를 Railway 같은 곳에 그대로 띄웁니다.

```
S3 개발 빌드 ─ CloudFront ─┬─ /*            → S3
                           └─ /__comments*  → Railway (이 저장소, npm start) → SQLite (볼륨)
```

**1) 구글 OAuth 클라이언트 ID**: Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션). "승인된 JavaScript 원본"에 CloudFront 주소(예: `https://dev.example.com`)를 넣습니다.

**2) Railway**: 이 GitHub 저장소로 서비스를 만들고 볼륨을 `/data`에 붙인 뒤 환경 변수를 넣습니다. 시작 명령은 `npm start`입니다. 인스턴스는 1개로 둡니다(SQLite).

| 변수 | 예 |
|---|---|
| `GOOGLE_CLIENT_ID` | `1234-abc.apps.googleusercontent.com` |
| `COMMENTS_DOMAIN` | `sije.io` (이 도메인의 구글 워크스페이스 계정만 로그인) |
| `COMMENTS_SECRET` | `openssl rand -base64 32` 결과. 바꾸면 모두 로그아웃됩니다 |
| `COMMENTS_DB` | `/data/comments.db` (볼륨 안이어야 재배포해도 남습니다) |

**3) CloudFront**: 동작(Behavior) `/__comments*`를 추가해 원본을 Railway 주소로 둡니다. 캐시 정책 `CachingDisabled`, 원본 요청 정책 `AllViewerExceptHostHeader`, 허용 메서드는 전부(GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE). 같은 주소에서 나가므로 CORS 설정이 필요 없고 로그인 쿠키도 그대로 갑니다.

**4) 앱**: 개발용 배포 빌드에만 위치 정보와 레이어를 넣습니다. 아래는 `vite build --mode staging`으로 S3용 빌드를 만드는 경우입니다.

```ts
// vite.config.ts
export default defineConfig(({ mode }) => ({
  plugins: [comments({ server: false, build: mode === "staging" }), react()],
}));
```

```tsx
{(import.meta.env.DEV || import.meta.env.MODE === "staging") && <CommentLayer />}
```

패널을 열면 "Google로 로그인" 버튼이 나오고, 한 번 로그인하면 30일 동안 유지됩니다. 작성자는 구글 계정 이름으로 표시되고, 각자 자기 댓글만 지울 수 있습니다.

`createCommentsHandler`에 `google: { clientId, domain, secret }`을 직접 넘겨 다른 서버에 붙일 수도 있습니다. 이때는 `getUser`를 빼세요.

#### 구글 대신 정해 둔 ID·비밀번호로

구글 OAuth 클라이언트를 만들기 어렵다면, Railway 환경 변수에서 `GOOGLE_CLIENT_ID`·`COMMENTS_DOMAIN` 대신 `COMMENTS_USERS`를 넣습니다. 있으면 ID·비밀번호 로그인이 됩니다.

| 변수 | 예 |
|---|---|
| `COMMENTS_USERS` | `ain:9fK2…,pm:Qx7v…` (ID에 `:`, 비밀번호에 `,`는 못 씁니다) |

패널을 열면 ID·비밀번호 입력란이 나오고, 로그인하면 30일 동안 유지됩니다. 작성자는 ID로 표시됩니다. 사람을 더하거나 비밀번호를 바꾸려면 이 변수를 고치고 다시 배포합니다. 로그인 시도 횟수를 제한하지 않으므로 비밀번호는 `openssl rand -base64 18` 같은 무작위 값으로 만드세요.

직접 붙일 때는 `password: { users: { ain: "비밀번호" }, secret }`을 넘깁니다.

### API

붙인 경로(예: `/api/comments`) 기준입니다. 모든 요청에 `getUser`가 사용자를 돌려줘야 합니다.

| 요청 | 본문 | 응답 |
|---|---|---|
| `GET /?page=/orders` | | `{ me: { id, admin }, comments: Comment[] }`. `page`를 빼면 전체 |
| `POST /` | `{ page, body, anchor? }` | `201 { id }` |
| `POST /` (답글) | `{ parentId, body }` | `201 { id }`. 해결된 댓글에 답글이 달리면 다시 열립니다 |
| `PATCH /:id` | `{ status: "open" \| "resolved" }` | `{ ok: true }`. 원댓글만 됩니다 |
| `DELETE /:id` | | `{ ok: true }`. 본인 또는 admin만 되고, 답글도 함께 지워집니다 |
| `POST /login` | `{ credential }` | `google` 옵션일 때만. 구글 ID 토큰을 확인하고 로그인 쿠키를 심습니다. 다른 도메인이면 403. 로그인 전 요청의 401 응답에는 `google: 클라이언트 ID`가 실립니다 |
| `POST /login` | `{ id, password }` | `password` 옵션일 때만. 맞으면 로그인 쿠키를 심고, 틀리면 401. 로그인 전 요청의 401 응답에는 `password: true`가 실립니다 |

- `anchor`는 `{ src: "src/A.tsx:12:5", tag: "td", text: "PO-24001", occurrence: 0 }` 모양입니다. `occurrence`는 같은 줄에서 나온 요소가 여러 개일 때(표의 행 등) 몇 번째인지입니다.
- `POST`와 `PATCH`는 `Content-Type: application/json`만 받습니다(그 외는 415). 다른 사이트의 폼이 로그인 쿠키를 달고 보내는 요청(CSRF)을 막기 위해서입니다.
- 길이 제한: 본문 1~5000자, page 500자.
- 오류는 `{ error: "..." }`로 돌려줍니다.

## 알아 둘 점

- **위치가 붙는 것은 직접 쓴 HTML 태그(`div`, `td`, `button` …)뿐입니다.** `<Button>` 같은 컴포넌트나 라이브러리(MUI 등) 안쪽 요소를 클릭하면 그것을 감싼 가장 가까운 내 HTML 요소에 댓글이 달립니다.
- **위치는 댓글을 단 시점의 코드 기준입니다.** 코드가 바뀌어 요소를 찾지 못하면 그 핀은 화면에 뜨지 않지만, 패널의 댓글과 "AI용 복사" 내용(태그, 글자 포함)은 그대로 남습니다.
- **배포 빌드에는 기본으로 위치 정보가 없습니다.** 개발용 배포에서 위치가 필요하면 `comments({ build: true })`로 켭니다(C 참고). 켜면 소스 파일 경로가 화면 HTML에 드러나므로 실제 서비스 빌드에서는 켜지 마세요.
- 번들러는 Vite만 지원합니다.
- 패널이 열려 있으면 화면 오른쪽 340px를 가립니다. 닫으면 버튼만 남습니다.

## 개발

```bash
npm run build   # dist/ 만들기
npm test        # JSX 위치 붙이기, 서버 API 테스트
```

ssot 저장소의 Studio에는 iframe 미리보기 방식의 원래 구현(`studio/server/comments.ts`, `studio/server/overlay.ts`, `studio/web/pages/CommentsPanel.tsx`)이 그대로 있습니다. 이 모듈은 그 구현을 바탕으로 따로 만든 것이라 Studio는 이 모듈을 쓰지 않습니다.
