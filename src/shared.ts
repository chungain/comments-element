// 서버와 화면이 같이 쓰는 모양과 순수 함수
export const SRC_ATTR = "data-comment-src";

/** 댓글이 가리키는 요소: 소스 위치(파일:줄:칸), 태그, 보이던 글자, 같은 위치에서 그려진 요소 중 몇 번째 */
export interface Anchor {
  src: string;
  tag: string;
  text: string;
  occurrence: number;
}

export interface Comment {
  id: string;
  page: string;
  parent_id: string | null;
  user_id: string;
  user_name: string;
  body: string;
  anchor_src: string | null;
  anchor_tag: string | null;
  anchor_text: string | null;
  anchor_occurrence: number | null;
  status: "open" | "resolved";
  created_at: string;
  resolved_at: string | null;
}

export interface Thread {
  root: Comment;
  replies: Comment[];
  number: number;
}

export function toThreads(comments: Comment[]): Thread[] {
  return comments
    .filter((c) => !c.parent_id)
    .map((root, i) => ({ root, replies: comments.filter((c) => c.parent_id === root.id), number: i + 1 }));
}

/** 댓글을 Claude Code 같은 코딩 에이전트에 붙여 넣을 지시문으로 바꿉니다 */
export function toPrompt(threads: Thread[], page: string): string {
  const parts = threads.map((t) => {
    const c = t.root;
    const occ = c.anchor_occurrence ?? 0;
    const where = c.anchor_src
      ? `Element: <${c.anchor_tag}> written at ${c.anchor_src}${occ > 0 ? ` (rendered instance #${occ + 1} of that element)` : ""}${c.anchor_text ? `, showing "${c.anchor_text}"` : ""}`
      : "Element: (no specific element; applies to the whole screen)";
    return [
      `${t.number}. ${where}`,
      `   ${c.user_name}: ${c.body}`,
      ...t.replies.map((r) => `   ${r.user_name} (reply): ${r.body}`),
    ].join("\n");
  });
  return `Address these review comments left on the ${page} screen of the running app. Positions are file:line:column in the source when the comment was written; if the code has moved, find the element by its tag and text. Change only what the comments ask for.\n\n${parts.join("\n\n")}`;
}
