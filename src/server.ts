// 댓글 API. node:http 모양의 (req, res, next) 핸들러라서 Express, Vite 개발 서버(connect), 그냥 http 서버 어디에나 붙습니다.
// 붙인 경로 기준으로:
//   GET    /?page=/orders   → { me, comments }
//   POST   /                { page, body, anchor? } 또는 { parentId, body }  (답글)
//   PATCH  /:id             { status: "open" | "resolved" }
//   DELETE /:id             (본인 또는 admin)
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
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
  /** 요청한 사람. null이면 401 */
  getUser: (req: IncomingMessage) => CommentUser | null | Promise<CommentUser | null>;
}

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

  return async function commentsHandler(req: IncomingMessage, res: ServerResponse, next?: Next) {
    const url = new URL(req.url ?? "/", "http://local");
    const id = url.pathname.replace(/^\/+|\/+$/g, "");
    const notFound = () => (next ? next() : send(res, 404, { error: "Not found." }));
    if (id.includes("/")) return notFound();

    try {
      const user = await opts.getUser(req);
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
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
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
