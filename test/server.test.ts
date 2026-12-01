import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createCommentsHandler } from "../src/server.ts";

test("댓글 API: 만들기, 답글, 해결, 권한", async (t) => {
  const handler = createCommentsHandler({
    db: ":memory:",
    getUser: (req) => {
      const id = req.headers["x-user"];
      return typeof id === "string" ? { id, name: id.toUpperCase(), admin: id === "boss" } : null;
    },
  });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as { port: number }).port}`;
  const call = async (user: string | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (user) headers["x-user"] = user;
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };

  assert.equal((await call(null, "GET", "/")).status, 401);

  const anchor = { src: "src/App.tsx:11:9", tag: "td", text: "PO-24001", occurrence: 1 };
  const root = await call("ann", "POST", "/", { page: "/orders", body: "  오른쪽 정렬  ", anchor });
  assert.equal(root.status, 201);
  const rootId = root.data.id;

  // 다른 화면의 댓글은 섞이지 않습니다
  await call("ann", "POST", "/", { page: "/home", body: "다른 화면" });
  const list = await call("bob", "GET", "/?page=%2Forders");
  assert.deepEqual(list.data.me, { id: "bob", admin: false });
  assert.equal(list.data.comments.length, 1);
  const c = list.data.comments[0];
  assert.equal(c.body, "오른쪽 정렬");
  assert.equal(c.user_name, "ANN");
  assert.equal(c.anchor_occurrence, 1);

  assert.equal((await call("bob", "PATCH", `/${rootId}`, { status: "resolved" })).status, 200);
  const reply = await call("bob", "POST", "/", { parentId: rootId, body: "아직 왼쪽이에요" });
  assert.equal(reply.status, 201);
  const after = (await call("bob", "GET", "/?page=%2Forders")).data.comments;
  assert.equal(after.find((x: { id: string }) => x.id === rootId).status, "open", "답글이 달리면 다시 열립니다");
  assert.equal(after.find((x: { id: string }) => x.id === reply.data.id).page, "/orders");

  assert.equal((await call("bob", "POST", "/", { parentId: reply.data.id, body: "답글의 답글" })).status, 400);
  assert.equal((await call("bob", "POST", "/", { page: "/orders", body: "   " })).status, 400);
  assert.equal((await call("bob", "POST", "/", { page: "/orders", body: "x", anchor: { ...anchor, occurrence: -1 } })).status, 400);
  const form = await fetch(base, { method: "POST", headers: { "x-user": "bob", "content-type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 415);

  assert.equal((await call("bob", "DELETE", `/${rootId}`)).status, 403);
  assert.equal((await call("boss", "DELETE", `/${rootId}`)).status, 200);
  assert.equal((await call("bob", "GET", "/?page=%2Forders")).data.comments.length, 0, "원댓글을 지우면 답글도 지워집니다");
  assert.equal((await call("bob", "GET", "/missing/x")).status, 404);
});

test("구글 로그인: 회사 도메인만, 서명된 쿠키로 사용자 확인", async (t) => {
  // Google tokeninfo 응답을 흉내 냅니다. 토큰 문자열이 곧 이메일
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (!u.startsWith("https://oauth2.googleapis.com/tokeninfo")) return realFetch(input, init);
    const email = new URL(u).searchParams.get("id_token")!;
    if (email === "bad") return new Response("{}", { status: 400 });
    const hd = email.split("@")[1];
    return Response.json({ aud: "cid", iss: "https://accounts.google.com", email, email_verified: "true", hd, name: "Ain" });
  }) as typeof fetch;
  t.after(() => (globalThis.fetch = realFetch));

  assert.throws(() => createCommentsHandler({ db: ":memory:", google: { clientId: "cid", domain: "sije.io", secret: "short" } }));
  const handler = createCommentsHandler({ db: ":memory:", google: { clientId: "cid", domain: "sije.io", secret: "x".repeat(32) } });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as { port: number }).port}`;
  const login = (credential: string) =>
    fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential }) });

  const anon = await fetch(base);
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).google, "cid", "401에 클라이언트 ID가 실려야 로그인 버튼을 그립니다");

  assert.equal((await login("bad")).status, 401);
  assert.equal((await login("eve@gmail.com")).status, 403);
  assert.equal((await login("eve@sije.io.evil.com")).status, 403);

  const ok = await login("ain@sije.io");
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/);
  const session = cookie.split(";")[0];

  const me = await fetch(base, { headers: { cookie: session } });
  assert.deepEqual((await me.json()).me, { id: "ain@sije.io", admin: false });

  // 서명을 건드린 쿠키는 거절합니다
  const [payload] = session.split("=")[1].split(".");
  const forged = Buffer.from(JSON.stringify({ id: "boss@sije.io", name: "Boss", exp: Date.now() + 1e9 })).toString("base64url");
  assert.equal((await fetch(base, { headers: { cookie: `comments_session=${forged}.${session.split(".")[1]}` } })).status, 401);
  assert.equal((await fetch(base, { headers: { cookie: `comments_session=${payload}.AAAA` } })).status, 401);
});

test("ID·비밀번호 로그인: 맞는 ID와 비밀번호만, ID가 작성자", async (t) => {
  const handler = createCommentsHandler({ db: ":memory:", password: { users: { ain: "pw-ain", pm: "pw-pm" }, secret: "x".repeat(32) } });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as { port: number }).port}`;
  const login = (body: unknown) =>
    fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const anon = await fetch(base);
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).password, true, "401에 password가 실려야 입력란을 그립니다");

  assert.equal((await login({ id: "ain", password: "pw-pm" })).status, 401, "남의 비밀번호");
  assert.equal((await login({ id: "ain", password: "" })).status, 401);
  assert.equal((await login({ id: "eve", password: "pw-ain" })).status, 401, "없는 ID");
  assert.equal((await login({ id: "constructor", password: "x" })).status, 401, "객체 기본 속성 이름");

  const ok = await login({ id: "ain", password: "pw-ain" });
  assert.equal(ok.status, 200);
  const session = ok.headers.get("set-cookie")!.split(";")[0];
  const cookie = { cookie: session };
  assert.deepEqual((await (await fetch(base, { headers: cookie })).json()).me, { id: "ain", admin: false });

  const post = await fetch(base, { method: "POST", headers: { ...cookie, "content-type": "application/json" }, body: JSON.stringify({ page: "/", body: "hi" }) });
  assert.equal(post.status, 201);
  const [c] = (await (await fetch(base, { headers: cookie })).json()).comments;
  assert.equal(c.user_name, "ain");
});
