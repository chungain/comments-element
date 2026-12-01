// 앱 화면 위에 띄우는 댓글 레이어: 요소 고르기, 핀, 댓글 패널.
// Shadow DOM 안에 그려서 앱의 CSS와 서로 섞이지 않습니다.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SRC_ATTR, toPrompt, toThreads, type Anchor, type Comment, type Thread } from "./shared.ts";

export interface CommentLayerProps {
  /** 댓글 API 주소 (같은 출처). 기본: Vite 플러그인이 여는 "/__comments" */
  api?: string;
  /** 댓글이 속한 화면. 기본: location.pathname (주소가 바뀌면 따라갑니다) */
  page?: string;
}

type Me = { id: string; admin: boolean };

// 고르는 중에는 앱이 클릭에 반응하지 않게 막습니다
const BLOCKED = ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "submit"];
const sel = (src: string) => `[${SRC_ATTR}="${CSS.escape(src)}"]`;
const findEl = (src: string, occ: number | null) => {
  const all = document.querySelectorAll(sel(src));
  return all[occ ?? 0] ?? all[0] ?? null;
};
const fileLine = (src: string) => src.replace(/:(\d+):\d+$/, ":$1");
const when = (s: string) => new Date(s).toLocaleString();

export function CommentLayer({ api = "/__comments", page: pageProp }: CommentLayerProps) {
  const base = api.replace(/\/+$/, "");
  const [mount] = useState(() => {
    if (typeof document === "undefined") return null;
    const host = document.createElement("div");
    host.setAttribute("data-comment-layer", "");
    const root = document.createElement("div");
    root.className = "sc";
    host.attachShadow({ mode: "open" }).append(root);
    return { host, root };
  });
  useEffect(() => {
    if (!mount) return;
    document.body.append(mount.host);
    return () => mount.host.remove();
  }, [mount]);

  const [path, setPath] = useState(() => (typeof location === "undefined" ? "/" : location.pathname));
  const page = pageProp ?? path;
  const [comments, setComments] = useState<Comment[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  /** 로그인이 필요할 때 서버가 알려 준 구글 클라이언트 ID */
  const [login, setLogin] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState<Anchor | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [hover, setHover] = useState<Element | null>(null);
  const [flash, setFlash] = useState<Element | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [, setTick] = useState(0);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(async () => {
    const r = await fetch(`${base}?page=${encodeURIComponent(page)}`);
    const d = await r.json().catch(() => null);
    setLogin(r.status === 401 && typeof d?.google === "string" ? d.google : null);
    if (r.status === 401 && d?.google) {
      setMe(null);
      setComments([]);
      return;
    }
    if (!r.ok) throw new Error(d?.error ?? `댓글을 불러오지 못했습니다 (HTTP ${r.status})`);
    setMe(d.me);
    setComments(d.comments);
  }, [base, page]);

  useEffect(() => {
    setPending(null);
    setFocusId(null);
    setError("");
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  async function call(method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<boolean> {
    setError("");
    try {
      const r = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
      await load();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }

  // 핀이 요소를 따라가게 다시 그리고, SPA 주소 이동을 따라갑니다
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    const timer = setInterval(() => {
      bump();
      setPath(location.pathname);
    }, 500);
    addEventListener("scroll", bump, true);
    addEventListener("resize", bump);
    return () => {
      clearInterval(timer);
      removeEventListener("scroll", bump, true);
      removeEventListener("resize", bump);
    };
  }, []);

  // 요소 고르기
  useEffect(() => {
    if (!picking || !mount) {
      setHover(null);
      return;
    }
    const inLayer = (t: EventTarget | null) => t instanceof Node && mount.host.contains(t);
    const target = (t: EventTarget | null) => (t instanceof Element ? t.closest(`[${SRC_ATTR}]`) : null);
    const onMove = (e: MouseEvent) => setHover(inLayer(e.target) ? null : target(e.target));
    const block = (e: Event) => {
      if (inLayer(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onClick = (e: MouseEvent) => {
      if (inLayer(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const t = target(e.target);
      if (!t) return;
      const src = t.getAttribute(SRC_ATTR)!;
      const text = ((t as HTMLElement).innerText || t.getAttribute("aria-label") || t.getAttribute("placeholder") || "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 80);
      setPending({ src, tag: t.tagName.toLowerCase(), text, occurrence: Array.from(document.querySelectorAll(sel(src))).indexOf(t) });
      setPicking(false);
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPicking(false);
    addEventListener("mousemove", onMove, true);
    addEventListener("click", onClick, true);
    addEventListener("keydown", onKey);
    for (const ev of BLOCKED) addEventListener(ev, block, true);
    document.documentElement.style.cursor = "crosshair";
    return () => {
      removeEventListener("mousemove", onMove, true);
      removeEventListener("click", onClick, true);
      removeEventListener("keydown", onKey);
      for (const ev of BLOCKED) removeEventListener(ev, block, true);
      document.documentElement.style.cursor = "";
    };
  }, [picking, mount]);

  function locate(c: Comment, scroll: boolean) {
    const el = c.anchor_src && findEl(c.anchor_src, c.anchor_occurrence);
    if (!el) return;
    if (scroll) el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(el);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 1500);
  }

  function copy(key: string, ts: Thread[]) {
    navigator.clipboard.writeText(toPrompt(ts, page)).then(
      () => {
        setCopied(key);
        setTimeout(() => setCopied((k) => (k === key ? null : k)), 1500);
      },
      () => setError("클립보드에 복사하지 못했습니다."),
    );
  }

  if (!mount) return null;
  const threads = toThreads(comments);
  const openThreads = threads.filter((t) => t.root.status === "open");
  const visible = threads.filter((t) => showResolved || t.root.status === "open" || t.root.id === focusId);
  const canDelete = (c: Comment) => !!me && (c.user_id === me.id || me.admin);

  return createPortal(
    <>
      <style>{STYLES}</style>
      {visible.map((t) => (
        <Pin
          key={t.root.id}
          t={t}
          onOpen={() => {
            setOpen(true);
            setFocusId(t.root.id);
          }}
        />
      ))}
      {picking && hover && <Outline el={hover} className="sc-hover" tip />}
      {flash && <Outline el={flash} className="sc-flash" />}

      {!open ? (
        <button className="sc-launch" onClick={() => setOpen(true)}>
          댓글 {openThreads.length > 0 && <span className="sc-badge">{openThreads.length}</span>}
        </button>
      ) : (
        <div className="sc-panel">
          <div className="sc-head">
            <b>댓글</b>
            <span className="sc-muted sc-small sc-ellipsis" title={page}>
              {page}
            </span>
            <span className="sc-spacer" />
            <button
              className="sc-x"
              title="닫기"
              onClick={() => {
                setOpen(false);
                setPicking(false);
              }}
            >
              ✕
            </button>
          </div>
          {login ? (
            <>
              {error && <div className="sc-error">{error}</div>}
              <GoogleLogin
                clientId={login}
                onCredential={(credential) => void call("POST", `${base}/login`, { credential })}
                onError={setError}
              />
            </>
          ) : (
          <>
          <div className="sc-tools">
            <button
              className={picking ? "sc-btn sc-primary" : "sc-btn"}
              onClick={() => {
                setPending(null);
                setPicking(!picking);
              }}
            >
              {picking ? "요소 선택 중… (Esc)" : "+ 요소에 댓글"}
            </button>
            <span className="sc-spacer" />
            <label className="sc-check">
              <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
              해결됨 보기
            </label>
          </div>
          {error && <div className="sc-error">{error}</div>}
          <div className="sc-body">
            {(pending || picking) && (
              <NewComment
                pending={pending}
                onCancel={() => {
                  setPending(null);
                  setPicking(false);
                }}
                onSubmit={async (body) => {
                  const ok = await call("POST", base, { page, body, anchor: pending ?? undefined });
                  if (ok) {
                    setPending(null);
                    setPicking(false);
                  }
                  return ok;
                }}
              />
            )}
            {openThreads.length > 1 && (
              <button className="sc-btn" onClick={() => copy("all", openThreads)}>
                {copied === "all" ? "복사했습니다" : `열린 댓글 ${openThreads.length}개 AI용으로 복사`}
              </button>
            )}
            {visible.length === 0 && !pending && !picking && (
              <div className="sc-muted sc-empty">
                {threads.length ? "열린 댓글이 없습니다." : "“+ 요소에 댓글”을 누르고 화면에서 요소를 클릭하세요."}
              </div>
            )}
            {visible.map((t) => (
              <ThreadView
                key={t.root.id}
                t={t}
                focused={focusId === t.root.id}
                copied={copied === t.root.id}
                canDelete={canDelete}
                onLocate={locate}
                onCopy={() => copy(t.root.id, [t])}
                onReply={(body) => call("POST", base, { parentId: t.root.id, body })}
                onStatus={(status) => void call("PATCH", `${base}/${t.root.id}`, { status })}
                onDelete={(id) => void call("DELETE", `${base}/${id}`)}
              />
            ))}
          </div>
          </>
          )}
        </div>
      )}
    </>,
    mount.root,
  );
}

type Gsi = { accounts: { id: { initialize(o: object): void; renderButton(el: HTMLElement, o: object): void } } };
let gsi: Promise<Gsi> | undefined;
const loadGsi = () =>
  (gsi ??= new Promise<Gsi>((ok, fail) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.onload = () => ok((window as unknown as { google: Gsi }).google);
    s.onerror = () => {
      gsi = undefined;
      fail(new Error("구글 로그인을 불러오지 못했습니다."));
    };
    document.head.append(s);
  }));

function GoogleLogin(p: { clientId: string; onCredential: (credential: string) => void; onError: (msg: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    loadGsi().then(
      (g) => {
        if (!live || !ref.current) return;
        g.accounts.id.initialize({ client_id: p.clientId, callback: (r: { credential: string }) => p.onCredential(r.credential) });
        g.accounts.id.renderButton(ref.current, { theme: "outline", size: "large", text: "signin_with" });
      },
      (e: Error) => p.onError(e.message),
    );
    return () => {
      live = false;
    };
  }, [p.clientId]);
  return (
    <div className="sc-login">
      <div className="sc-muted">댓글을 보고 달려면 회사 구글 계정으로 로그인하세요.</div>
      <div ref={ref} />
    </div>
  );
}

function Pin({ t, onOpen }: { t: Thread; onOpen: () => void }) {
  const c = t.root;
  const el = c.anchor_src ? findEl(c.anchor_src, c.anchor_occurrence) : null;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return (
    <button
      className={c.status === "resolved" ? "sc-pin done" : "sc-pin"}
      style={{ left: Math.max(0, r.right - 10), top: Math.max(0, r.top - 10) }}
      title={c.body}
      onClick={onOpen}
    >
      {t.number}
    </button>
  );
}

function Outline({ el, className, tip }: { el: Element; className: string; tip?: boolean }) {
  const r = el.getBoundingClientRect();
  return (
    <>
      <div className={className} style={{ left: r.left - 2, top: r.top - 2, width: r.width + 4, height: r.height + 4 }} />
      {tip && (
        <div className="sc-tip" style={{ left: Math.max(0, r.left), top: Math.max(0, r.top - 22) }}>
          {el.tagName.toLowerCase()} · {el.getAttribute(SRC_ATTR)}
        </div>
      )}
    </>
  );
}

function NewComment(p: { pending: Anchor | null; onCancel: () => void; onSubmit: (body: string) => Promise<boolean> }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (p.pending) ref.current?.focus();
  }, [p.pending]);

  async function submit() {
    if (!body.trim() || busy) return;
    setBusy(true);
    if (await p.onSubmit(body.trim())) setBody("");
    setBusy(false);
  }

  return (
    <div className="sc-thread">
      {p.pending ? (
        <div className="sc-chip">
          &lt;{p.pending.tag}&gt; {p.pending.text && <span className="sc-muted">“{p.pending.text}”</span>}
          <span className="sc-muted sc-small"> · {fileLine(p.pending.src)}</span>
        </div>
      ) : (
        <div className="sc-muted sc-small">화면에서 댓글을 달 요소를 클릭하세요. 요소 없이 화면 전체에 달 수도 있습니다.</div>
      )}
      <textarea
        ref={ref}
        className="sc-textarea"
        rows={3}
        placeholder="예: 이 열은 오른쪽 정렬, 천 단위 쉼표 (⌘/Ctrl+Enter)"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void submit();
        }}
      />
      <div className="sc-actions sc-end">
        <button className="sc-btn sc-ghost" onClick={p.onCancel}>
          취소
        </button>
        <button className="sc-btn sc-primary" disabled={!body.trim() || busy} onClick={submit}>
          댓글 달기
        </button>
      </div>
    </div>
  );
}

function ThreadView(p: {
  t: Thread;
  focused: boolean;
  copied: boolean;
  canDelete: (c: Comment) => boolean;
  onLocate: (c: Comment, scroll: boolean) => void;
  onCopy: () => void;
  onReply: (body: string) => Promise<boolean>;
  onStatus: (status: "open" | "resolved") => void;
  onDelete: (id: string) => void;
}) {
  const [reply, setReply] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const c = p.t.root;
  useEffect(() => {
    if (p.focused) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [p.focused]);

  return (
    <div ref={ref} className={`sc-thread ${c.status}${p.focused ? " focused" : ""}`} onMouseEnter={() => p.onLocate(c, false)}>
      <div className="sc-thread-head">
        <span className={c.status === "resolved" ? "sc-num done" : "sc-num"}>{p.t.number}</span>
        {c.anchor_src ? (
          <button className="sc-chip" title="화면에서 위치 보기" onClick={() => p.onLocate(c, true)}>
            &lt;{c.anchor_tag}&gt; {c.anchor_text && <span className="sc-muted">“{c.anchor_text}”</span>}
            <span className="sc-muted sc-small"> · {fileLine(c.anchor_src)}</span>
          </button>
        ) : (
          <span className="sc-chip sc-muted">화면 전체</span>
        )}
      </div>
      <Message c={c} canDelete={p.canDelete(c)} onDelete={p.onDelete} />
      {p.t.replies.map((r) => (
        <Message key={r.id} c={r} canDelete={p.canDelete(r)} onDelete={p.onDelete} reply />
      ))}
      <div className="sc-actions">
        <input
          className="sc-input"
          placeholder="답글 (Enter)"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={async (e) => {
            // 한글 조합 중의 Enter는 무시합니다 (안 그러면 마지막 글자가 두 번 들어갑니다)
            if (e.key === "Enter" && !e.nativeEvent.isComposing && reply.trim()) {
              if (await p.onReply(reply.trim())) setReply("");
            }
          }}
        />
        <button className="sc-btn" title="Claude Code 같은 코딩 에이전트에 붙여 넣을 지시문으로 복사합니다" onClick={p.onCopy}>
          {p.copied ? "복사됨" : "AI용 복사"}
        </button>
        <button className="sc-btn sc-ghost" onClick={() => p.onStatus(c.status === "open" ? "resolved" : "open")}>
          {c.status === "open" ? "해결" : "다시 열기"}
        </button>
      </div>
    </div>
  );
}

function Message({ c, canDelete, onDelete, reply }: { c: Comment; canDelete: boolean; onDelete: (id: string) => void; reply?: boolean }) {
  return (
    <div className={reply ? "sc-msg sc-reply" : "sc-msg"}>
      <div className="sc-msg-head">
        <b>{c.user_name}</b>
        <span className="sc-muted sc-small">{when(c.created_at)}</span>
        <span className="sc-spacer" />
        {canDelete && (
          <button className="sc-x" title="지우기" onClick={() => confirm("이 댓글을 지울까요?") && onDelete(c.id)}>
            ✕
          </button>
        )}
      </div>
      <div className="sc-msg-body">{c.body}</div>
    </div>
  );
}

const STYLES = `
:host{all:initial}
.sc{font:13px/1.45 system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#1b2430}
.sc *{box-sizing:border-box}
.sc-launch{position:fixed;right:16px;bottom:16px;z-index:2147483646;display:flex;align-items:center;gap:6px;height:36px;padding:0 14px;border:0;border-radius:18px;background:#1b2430;color:#fff;font:600 13px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)}
.sc-badge{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#f04438;font-size:11px;line-height:18px;text-align:center}
.sc-panel{position:fixed;top:0;right:0;bottom:0;width:340px;max-width:100vw;z-index:2147483646;display:flex;flex-direction:column;background:#fff;border-left:1px solid #e3e7ee;box-shadow:-4px 0 16px rgba(0,0,0,.08)}
.sc-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #e3e7ee}
.sc-tools{display:flex;align-items:center;gap:8px;padding:8px 12px}
.sc-body{flex:1;overflow:auto;display:flex;flex-direction:column;gap:8px;padding:0 12px 12px}
.sc-spacer{flex:1}
.sc-muted{color:#6b7685}
.sc-small{font-size:11px}
.sc-ellipsis{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sc-btn{height:28px;padding:0 10px;border:1px solid #d5dbe4;border-radius:6px;background:#fff;color:inherit;font:inherit;white-space:nowrap;cursor:pointer}
.sc-btn:hover{background:#f4f6f9}
.sc-btn:disabled{opacity:.5;cursor:default}
.sc-primary,.sc-primary:hover{background:#3b5bff;border-color:#3b5bff;color:#fff}
.sc-ghost{border-color:transparent;background:transparent}
.sc-x{padding:2px 4px;border:0;background:none;color:#6b7685;font:inherit;cursor:pointer}
.sc-x:hover{color:#f04438}
.sc-check{display:flex;align-items:center;gap:4px;cursor:pointer}
.sc-error{margin:0 12px 8px;padding:6px 8px;border-radius:6px;background:#fdecea;color:#b42318}
.sc-empty{padding:24px 8px;text-align:center}
.sc-login{display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:16px 12px}
.sc-thread{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid #e3e7ee;border-radius:8px;background:#fff}
.sc-thread.resolved{opacity:.65}
.sc-thread.focused{border-color:#3b5bff;box-shadow:0 0 0 2px rgba(59,91,255,.15)}
.sc-thread-head{display:flex;align-items:center;gap:6px;min-width:0}
.sc-num{flex:none;min-width:20px;height:20px;padding:0 5px;border-radius:10px 10px 10px 2px;background:#f04438;color:#fff;font-size:11px;font-weight:600;line-height:20px;text-align:center}
.sc-num.done{background:#8a96a3}
.sc-chip{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 6px;border:0;border-radius:4px;background:#f4f6f9;color:inherit;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;text-align:left}
button.sc-chip{cursor:pointer}
.sc-msg-head{display:flex;align-items:center;gap:6px}
.sc-msg-body{white-space:pre-wrap;word-break:break-word}
.sc-reply{padding-left:10px;border-left:2px solid #e3e7ee}
.sc-actions{display:flex;align-items:center;gap:6px}
.sc-end{justify-content:flex-end}
.sc-input,.sc-textarea{width:100%;padding:5px 8px;border:1px solid #d5dbe4;border-radius:6px;background:#fff;color:inherit;font:inherit}
.sc-input{flex:1;min-width:0;height:28px}
.sc-textarea{resize:vertical}
.sc-pin{position:fixed;z-index:2147483645;min-width:20px;height:20px;padding:0 5px;border:2px solid #fff;border-radius:10px 10px 10px 2px;background:#f04438;color:#fff;font:600 11px/16px system-ui,sans-serif;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.3)}
.sc-pin.done{background:#8a96a3}
.sc-hover{position:fixed;z-index:2147483644;pointer-events:none;border:2px solid #3b5bff;border-radius:3px;background:rgba(59,91,255,.08)}
.sc-flash{position:fixed;z-index:2147483644;pointer-events:none;border:2px solid #f04438;border-radius:3px}
.sc-tip{position:fixed;z-index:2147483645;pointer-events:none;padding:2px 6px;border-radius:4px;background:#1b2430;color:#fff;font:11px/1.4 ui-monospace,Menlo,monospace;white-space:nowrap}
`;
