import { relative, resolve, sep } from "node:path";
import { userInfo } from "node:os";
import type { Plugin } from "vite";
import { annotateJsx } from "./annotate.ts";
import { createCommentsHandler, type CommentsServerOptions } from "./server.ts";

export interface CommentsPluginOptions {
  /**
   * 개발 서버의 /__comments 에 댓글 API를 붙입니다. 기본: { db: ".comments.db" }, 사용자는 이 PC의 OS 계정.
   * db의 상대 경로는 Vite root 기준으로 풉니다.
   * 팀이 같이 보는 서버에 API를 따로 붙였으면 false (그때는 CommentLayer의 api를 그 주소로).
   */
  server?: false | (Pick<CommentsServerOptions, "db"> & Partial<Pick<CommentsServerOptions, "getUser">>);
}

/** 개발 서버에서만 동작합니다: JSX 요소에 소스 위치를 붙이고, 댓글 API를 엽니다. 배포 빌드에는 아무것도 넣지 않습니다. */
export function comments(opts: CommentsPluginOptions = {}): Plugin {
  const server = opts.server ?? { db: ".comments.db" };
  let root = process.cwd();
  return {
    name: "comments-element",
    apply: "serve",
    enforce: "pre",
    configResolved(c) {
      root = c.root;
    },
    transform(code, id) {
      const file = id.split("?")[0];
      if (id.startsWith("\0") || !/\.[jt]sx$/.test(file) || file.includes("/node_modules/")) return null;
      const out = annotateJsx(code, relative(root, file).split(sep).join("/"));
      return out === code ? null : { code: out, map: null };
    },
    configureServer(s) {
      if (!server) return;
      const me = userInfo().username;
      const db = typeof server.db === "string" && server.db !== ":memory:" ? resolve(root, server.db) : server.db;
      s.middlewares.use("/__comments", createCommentsHandler({ getUser: () => ({ id: me, name: me, admin: true }), ...server, db }));
    },
  };
}
