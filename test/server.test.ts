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
