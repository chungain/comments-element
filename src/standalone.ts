// 댓글 서버만 따로 띄울 때 (Railway 등): npm start
// 앞단(CloudFront)이 /__comments/* 를 이 서버로 넘긴다고 가정합니다.
// 환경 변수: GOOGLE_CLIENT_ID, COMMENTS_DOMAIN(예: sije.io), COMMENTS_SECRET(32자 이상), COMMENTS_DB(기본 comments.db), PORT
import { createServer } from "node:http";
import { createCommentsHandler } from "./server.ts";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} 환경 변수가 필요합니다.`);
  return v;
};

const PREFIX = "/__comments";
const handle = createCommentsHandler({
  db: process.env.COMMENTS_DB || "comments.db",
  google: { clientId: need("GOOGLE_CLIENT_ID"), domain: need("COMMENTS_DOMAIN"), secret: need("COMMENTS_SECRET") },
});

const port = Number(process.env.PORT) || 4000;
createServer((req, res) => {
  if (req.url !== PREFIX && !req.url?.startsWith(`${PREFIX}/`) && !req.url?.startsWith(`${PREFIX}?`)) {
    res.writeHead(404).end();
    return;
  }
  req.url = req.url.slice(PREFIX.length) || "/";
  void handle(req, res);
}).listen(port, () => console.log(`comments server on :${port}${PREFIX}`));
