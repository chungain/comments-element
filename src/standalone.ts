// 댓글 서버만 따로 띄울 때 (Railway 등): npm start
// 앞단(CloudFront)이 /__comments/* 를 이 서버로 넘긴다고 가정합니다.
// 환경 변수: COMMENTS_SECRET(32자 이상), COMMENTS_DB(기본 comments.db), PORT, 그리고 로그인 방식 하나
//   ID·비밀번호: COMMENTS_USERS="ain:비밀번호,pm:비밀번호" (ID에 ":", 비밀번호에 "," 는 못 씀)
//   구글:        GOOGLE_CLIENT_ID, COMMENTS_DOMAIN(예: sije.io)
import { createServer } from "node:http";
import { createCommentsHandler } from "./server.ts";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} 환경 변수가 필요합니다.`);
  return v;
};

function parseUsers(raw: string): Record<string, string> {
  const users: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const at = pair.indexOf(":");
    const id = pair.slice(0, at).trim();
    if (at < 1 || !id || !pair.slice(at + 1)) throw new Error(`COMMENTS_USERS 형식이 틀렸습니다: "${id || pair}"`);
    users[id] = pair.slice(at + 1);
  }
  return users;
}

const PREFIX = "/__comments";
const secret = need("COMMENTS_SECRET");
const users = process.env.COMMENTS_USERS;
const handle = createCommentsHandler({
  db: process.env.COMMENTS_DB || "comments.db",
  ...(users
    ? { password: { users: parseUsers(users), secret } }
    : { google: { clientId: need("GOOGLE_CLIENT_ID"), domain: need("COMMENTS_DOMAIN"), secret } }),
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
