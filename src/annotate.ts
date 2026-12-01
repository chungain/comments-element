// JSX의 HTML 요소마다 data-comment-src="파일:줄:칸"을 붙입니다 (개발 서버에서만).
// 화면에서 요소를 클릭하면 이 값으로 댓글이 코드의 어느 줄을 가리키는지 압니다.
// 다시 찍지 않고 글자만 끼워 넣어서, 줄 번호와 나머지 코드는 그대로입니다.
import ts from "typescript";
import { SRC_ATTR } from "./shared.ts";

export function annotateJsx(code: string, relPath: string): string {
  try {
    const kind = relPath.endsWith(".jsx") ? ts.ScriptKind.JSX : ts.ScriptKind.TSX;
    const sf = ts.createSourceFile(relPath, code, ts.ScriptTarget.Latest, true, kind);
    // 문법 오류가 있으면 손대지 않습니다: 번들러가 원래 위치로 오류를 보여주게
    if ((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length) return code;

    const inserts: [number, string][] = [];
    const visit = (node: ts.Node) => {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        // 소문자 태그(div, td …)만: 컴포넌트는 그 안의 실제 HTML 요소가 위치를 가집니다
        /^[a-z]/.test(node.tagName.text) &&
        !node.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === SRC_ATTR)
      ) {
        const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        inserts.push([node.tagName.end, ` ${SRC_ATTR}={${JSON.stringify(`${relPath}:${line + 1}:${character + 1}`)}}`]);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    let out = code;
    for (const [pos, text] of inserts.sort((a, b) => b[0] - a[0])) out = out.slice(0, pos) + text + out.slice(pos);
    return out;
  } catch {
    return code;
  }
}
