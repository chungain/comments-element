import test from "node:test";
import assert from "node:assert/strict";
import { annotateJsx } from "../src/annotate.ts";

test("HTML 요소에만 소스 위치를 붙이고 줄 번호는 그대로 둡니다", () => {
  const code = [
    "export const A = () => (",
    '  <div className="x">',
    "    <Button />",
    '    <span data-comment-src="keep">hi</span>',
    "    <input />",
    "  </div>",
    ");",
  ].join("\n");
  const out = annotateJsx(code, "src/A.tsx");
  const lines = out.split("\n");
  assert.equal(lines.length, 7);
  assert.equal(lines[1], '  <div data-comment-src={"src/A.tsx:2:3"} className="x">');
  assert.equal(lines[2], "    <Button />");
  assert.equal(lines[3], '    <span data-comment-src="keep">hi</span>');
  assert.equal(lines[4], '    <input data-comment-src={"src/A.tsx:5:5"} />');
});

test("문법 오류가 있으면 원본 그대로", () => {
  const code = "const A = () => <div>;";
  assert.equal(annotateJsx(code, "A.tsx"), code);
});
