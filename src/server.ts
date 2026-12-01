// 댓글 API. node:http 모양의 (req, res, next) 핸들러라서 Express, Vite 개발 서버(connect), 그냥 http 서버 어디에나 붙습니다.
// 붙인 경로 기준으로:
//   GET    /?page=/orders   → { me, comments }
//   POST   /                { page, body, anchor? } 또는 { parentId, body }  (답글)
//   PATCH  /:id             { status: "open" | "resolved" }
//   DELETE /:id             (본인 또는 admin)
//   POST   /login           { credential }  (google 옵션을 켰을 때: 구글 ID 토큰 → 로그인 쿠키)
//                           { id, password } (password 옵션을 켰을 때: 정해 둔 ID·비밀번호 → 로그인 쿠키)
import { DatabaseSync } from "node:sqlite";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Anchor, Comment } from "./shared.ts";

export interface CommentUser {
  id: string;
  name: string;
  /** 남의 댓글도 지울 수 있습니다 */
  admin?: boolean;
}

export interface CommentsServerOptions {
  /** SQLite 파일 경로, 또는 이미 연 node:sqlite DB. ui_comments 테이블을 만듭니다 */
  db: string | DatabaseSync;
  /** 요청한 사람. null이면 401. google이나 password를 쓰면 빼세요 (로그인 쿠키로 사람을 찾습니다) */
  getUser?: (req: IncomingMessage) => CommentUser | null | Promise<CommentUser | null>;
  /** 기존 로그인이 없을 때: 구글 계정으로 로그인합니다 */
  google?: GoogleLogin;
  /** 기존 로그인이 없을 때: 정해 둔 ID와 비밀번호로 로그인합니다 */
  password?: PasswordLogin;
}

export interface PasswordLogin {
  /** ID → 비밀번호. ID가 작성자 이름으로 보입니다 */
  users: Record<string, string>;
  /** 로그인 쿠키 서명 키. 32자 이상의 무작위 문자열. 바꾸면 모두 로그아웃됩니다 */
  secret: string;
}

export interface GoogleLogin {
  /** Google Cloud에서 만든 OAuth 클라이언트 ID */
  clientId: string;
  /** 이 도메인의 구글 워크스페이스 계정만 받습니다. 예: "sije.io" */
  domain: string;
  /** 로그인 쿠키 서명 키. 32자 이상의 무작위 문자열. 바꾸면 모두 로그아웃됩니다 */
  secret: string;
}

const COOKIE = "comments_session";
const SESSION_DAYS = 30;

type Next = (err?: unknown) => void;

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS ui_comments (
  id TEXT PRIMARY KEY,
  page TEXT NOT NULL,                  -- 어느 화면인지 (기본: location.pathname)
  parent_id TEXT REFERENCES ui_comments(id) ON DELETE CASCADE, -- 답글이면 원댓글 id
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  body TEXT NOT NULL,
  anchor_src TEXT,                     -- 파일:줄:칸 (원댓글만)
  anchor_tag TEXT,
  anchor_text TEXT,
  anchor_occurrence INTEGER,
  status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'resolved'
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS ui_comments_page ON ui_comments(page);
`;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createCommentsHandler(opts: CommentsServerOptions) {
  const db = typeof opts.db === "string" ? new DatabaseSync(opts.db) : opts.db;
  db.exec(SCHEMA);
  const get = (id: string) => db.prepare("SELECT * FROM ui_comments WHERE id = ?").get(id) as unknown as Comment | undefined;
  const { google, password } = opts;
  const secret = google?.secret ?? password?.secret;
  if (secret !== undefined && secret.length < 32) throw new Error("로그인 쿠키 secret은 32자 이상이어야 합니다.");
  const getUser = secret !== undefined ? (req: IncomingMessage) => readSession(req, secret) : opts.getUser;
  if (!getUser) throw new Error("getUser, google, password 중 하나가 필요합니다.");

  return async function commentsHandler(req: IncomingMessage, res: ServerResponse, next?: Next) {
    const url = new URL(req.url ?? "/", "http://local");
    const id = url.pathname.replace(/^\/+|\/+$/g, "");
    const notFound = () => (next ? next() : send(res, 404, { error: "Not found." }));
    if (id.includes("/")) return notFound();

    try {
      if (secret !== undefined && id === "login" && req.method === "POST") {
        const b = await readJson(req);
        const u = google ? await verifyGoogle(str(b.credential, "credential", 5000, 1), google) : checkPassword(b, password!);
        res.setHeader(
          "set-cookie",
          `${COOKIE}=${signSession(u, secret)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`,
        );
        return send(res, 200, { ok: true });
      }

      const user = await getUser(req);
      if (!user) throw new HttpError(401, "Sign in to use comments.");

      if (req.method === "GET" && !id) {
        const page = url.searchParams.get("page");
        const rows =
          page === null
            ? db.prepare("SELECT * FROM ui_comments ORDER BY rowid").all()
            : db.prepare("SELECT * FROM ui_comments WHERE page = ? ORDER BY rowid").all(page);
        return send(res, 200, { me: { id: user.id, admin: !!user.admin }, comments: rows });
      }

      if (req.method === "POST" && !id) {
        const b = await readJson(req);
        const body = str(b.body, "body", 5000, 1);
        let page: string;
        let parentId: string | null = null;
        let a: Anchor | null = null;
        if (b.parentId !== undefined) {
          const parent = get(str(b.parentId, "parentId", 100, 1));
          if (!parent || parent.parent_id) throw new HttpError(400, "Replies go on an existing top-level comment.");
          page = parent.page;
          parentId = parent.id;
        } else {
          page = str(b.page, "page", 500, 1);
          if (b.anchor != null) a = anchor(b.anchor);
        }
        const newId = randomUUID();
        db.prepare(
          `INSERT INTO ui_comments (id, page, parent_id, user_id, user_name, body, anchor_src, anchor_tag, anchor_text, anchor_occurrence)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(newId, page, parentId, user.id, user.name, body, a?.src ?? null, a?.tag ?? null, a?.text ?? null, a?.occurrence ?? null);
        // 해결된 댓글에 답글이 달리면 다시 엽니다
        if (parentId) db.prepare("UPDATE ui_comments SET status = 'open', resolved_at = NULL WHERE id = ?").run(parentId);
        return send(res, 201, { id: newId });
      }

      if ((req.method === "PATCH" || req.method === "DELETE") && id) {
        const c = get(id);
        if (!c) throw new HttpError(404, "Comment not found.");
        if (req.method === "PATCH") {
          const { status } = await readJson(req);
          if (status !== "open" && status !== "resolved") throw new HttpError(400, 'status must be "open" or "resolved".');
          if (c.parent_id) throw new HttpError(400, "Only top-level comments can be resolved.");
          db.prepare(
            "UPDATE ui_comments SET status = ?, resolved_at = CASE WHEN ? = 'resolved' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END WHERE id = ?",
          ).run(status, status, id);
        } else {
          if (c.user_id !== user.id && !user.admin) throw new HttpError(403, "You can only delete your own comments.");
          db.prepare("DELETE FROM ui_comments WHERE id = ?").run(id);
        }
        return send(res, 200, { ok: true });
      }

      return notFound();
    } catch (e) {
      // 401이면 화면이 로그인 버튼(구글) 또는 ID·비밀번호 입력란을 그릴 수 있게 알려 줍니다
      if (e instanceof HttpError) {
        const login = e.status === 401 && { ...(google && { google: google.clientId }), ...(password && { password: true }) };
        return send(res, e.status, { error: e.message, ...login });
      }
      if (next) return next(e);
      console.error(e);
      return send(res, 500, { error: "Server error." });
    }
  };
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

/** JSON 본문만 받습니다. 다른 사이트의 form이 쿠키를 달고 보내는 요청(CSRF)을 막는 효과도 있습니다 */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Send JSON.");
  // Express에서 express.json()이 먼저 읽었으면 그 값을 씁니다
  let data: unknown = (req as IncomingMessage & { body?: unknown }).body;
  if (data === undefined) {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 64_000) throw new HttpError(413, "Body too large.");
    }
    try {
      data = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "Invalid JSON.");
    }
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new HttpError(400, "Send a JSON object.");
  return data as Record<string, unknown>;
}

function str(v: unknown, name: string, max: number, min = 0): string {
  if (typeof v !== "string") throw new HttpError(400, `${name} must be a string.`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `${name} must be ${min}-${max} characters.`);
  return s;
}

function anchor(v: unknown): Anchor {
  if (typeof v !== "object" || v === null) throw new HttpError(400, "anchor must be an object.");
  const a = v as Record<string, unknown>;
  const occurrence = a.occurrence;
  if (typeof occurrence !== "number" || !Number.isInteger(occurrence) || occurrence < 0 || occurrence > 100_000) {
    throw new HttpError(400, "anchor.occurrence must be a non-negative integer.");
  }
  return { src: str(a.src, "anchor.src", 500, 1), tag: str(a.tag, "anchor.tag", 40, 1), text: str(a.text, "anchor.text", 200), occurrence };
}

// ponytail: 서명·만료 확인을 Google tokeninfo에 맡김. 로그인할 때만 부르므로 충분, 호출이 잦아지면 JWKS로 직접 검증
async function verifyGoogle(token: string, g: GoogleLogin): Promise<CommentUser> {
  const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`);
  const t = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok || t.aud !== g.clientId || (t.iss !== "accounts.google.com" && t.iss !== "https://accounts.google.com")) {
    throw new HttpError(401, "Google sign-in failed.");
  }
  const email = String(t.email ?? "").toLowerCase();
  if (t.hd !== g.domain || String(t.email_verified) !== "true" || !email.endsWith(`@${g.domain}`)) {
    throw new HttpError(403, `Only @${g.domain} accounts can comment.`);
  }
  return { id: email, name: typeof t.name === "string" && t.name ? t.name : email };
}

// ponytail: 횟수 제한 없음. 비밀번호를 길게 무작위로 만들어 버팀, 공개 범위가 넓어지면 IP별 제한 추가
function checkPassword(b: Record<string, unknown>, p: PasswordLogin): CommentUser {
  const id = str(b.id, "id", 100, 1);
  const given = typeof b.password === "string" ? b.password : "";
  const want = Object.hasOwn(p.users, id) ? p.users[id] : undefined;
  // 길이가 달라도 같은 시간이 걸리게 해시끼리 비교합니다
  const digest = (s: string) => createHash("sha256").update(s).digest();
  if (want === undefined || !timingSafeEqual(digest(want), digest(given))) throw new HttpError(401, "ID 또는 비밀번호가 맞지 않습니다.");
  return { id, name: id };
}

const hmac = (s: string, secret: string) => createHmac("sha256", secret).update(s).digest("base64url");

function signSession(u: CommentUser, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ id: u.id, name: u.name, exp: Date.now() + SESSION_DAYS * 86400_000 })).toString("base64url");
  return `${payload}.${hmac(payload, secret)}`;
}

function readSession(req: IncomingMessage, secret: string): CommentUser | null {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "");
  const [payload, sig] = m ? m[1].split(".") : [];
  if (!payload || !sig) return null;
  const want = Buffer.from(hmac(payload, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString());
    return s.exp > Date.now() ? { id: s.id, name: s.name } : null;
  } catch {
    return null;
  }
}
