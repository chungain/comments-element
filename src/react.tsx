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
const p2 = (n: number) => String(n).padStart(2, "0");
/** 26.03.10 18:20:48 (Monolis 날짜 형식) */
const when = (s: string) => {
  const d = new Date(s);
  return `${p2(d.getFullYear() % 100)}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};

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
  /** 로그인이 필요하고, 서버가 ID·비밀번호 방식일 때 */
  const [passwordLogin, setPasswordLogin] = useState(false);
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
    setPasswordLogin(r.status === 401 && d?.password === true);
    if (r.status === 401 && (d?.google || d?.password)) {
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
          댓글 {openThreads.length > 0 && <span className="sc-count">{openThreads.length}</span>}
        </button>
      ) : (
        <div className="sc-panel">
          <div className="sc-head">
            <span className="sc-title">댓글</span>
            <span className="sc-caption sc-ellipsis" title={page}>
              {page}
            </span>
            <span className="sc-spacer" />
            <button
              className="sc-close"
              title="닫기"
              onClick={() => {
                setOpen(false);
                setPicking(false);
              }}
            >
              <IconClose />
            </button>
          </div>
          {error && <div className="sc-error">{error}</div>}
          {login ? (
            <GoogleLogin clientId={login} onCredential={(credential) => void call("POST", `${base}/login`, { credential })} onError={setError} />
          ) : passwordLogin ? (
            <PasswordLogin onSubmit={(id, password) => call("POST", `${base}/login`, { id, password })} />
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
                {openThreads.length > 1 && (
                  <button className="sc-btn" onClick={() => copy("all", openThreads)}>
                    {copied === "all" ? "복사했습니다" : `열린 댓글 ${openThreads.length}개 AI용 복사`}
                  </button>
                )}
                <span className="sc-spacer" />
                <label className="sc-check">
                  <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
                  해결됨 보기
                </label>
              </div>
              <div className="sc-list">
                {visible.length === 0 && (
                  <div className="sc-empty">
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
              <Composer
                pending={pending}
                picking={picking}
                onClearAnchor={() => {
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
            </>
          )}
        </div>
      )}
    </>,
    mount.root,
  );
}

// Monolis 아이콘 (Figma Icon/24 x-circle-filled, Icon/16 check-circle-filled)
const IconClose = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="currentColor"
      d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20ZM9.7 8.3a1 1 0 0 0-1.4 1.4l2.3 2.3-2.3 2.3a1 1 0 1 0 1.4 1.4l2.3-2.3 2.3 2.3a1 1 0 0 0 1.4-1.4L13.4 12l2.3-2.3a1 1 0 0 0-1.4-1.4L12 10.6 9.7 8.3Z"
    />
  </svg>
);
const IconCheck = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}>
    <path
      fill="var(--blue)"
      d="M8 1.33a6.67 6.67 0 1 1 0 13.34A6.67 6.67 0 0 1 8 1.33Zm3.09 4.16a.67.67 0 0 0-.94.08L7.36 8.93 5.87 6.93a.67.67 0 0 0-1.07.8l2 2.67a.67.67 0 0 0 1.05.03l3.33-4a.67.67 0 0 0-.09-.94Z"
    />
  </svg>
);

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

function PasswordLogin(p: { onSubmit: (id: string, password: string) => Promise<boolean> }) {
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="sc-login"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await p.onSubmit(id.trim(), password);
        setBusy(false);
      }}
    >
      <div className="sc-muted">댓글을 보고 달려면 받은 ID와 비밀번호로 로그인하세요.</div>
      <input className="sc-input" placeholder="ID" autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} />
      <input
        className="sc-input"
        type="password"
        placeholder="비밀번호"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <button className="sc-btn sc-primary" disabled={!id.trim() || !password || busy}>
        로그인
      </button>
    </form>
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

function AnchorChip({ a, onClick }: { a: Anchor; onClick?: () => void }) {
  const label = (
    <>
      &lt;{a.tag}&gt; {a.text && `“${a.text}” `}· {fileLine(a.src)}
    </>
  );
  return onClick ? (
    <button className="sc-anchor" title="화면에서 위치 보기" onClick={onClick}>
      {label}
    </button>
  ) : (
    <span className="sc-anchor">{label}</span>
  );
}

function Composer(p: {
  pending: Anchor | null;
  picking: boolean;
  onClearAnchor: () => void;
  onSubmit: (body: string) => Promise<boolean>;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (p.pending) ref.current?.focus();
  }, [p.pending]);

  // 줄 수에 맞춰 늘어납니다 (최대 높이는 CSS)
  const fit = () => {
    const t = ref.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight}px`;
  };

  async function submit() {
    if (!body.trim() || busy) return;
    setBusy(true);
    if (await p.onSubmit(body.trim())) {
      setBody("");
      if (ref.current) ref.current.style.height = "";
    }
    setBusy(false);
  }

  return (
    <div className="sc-compose">
      {(p.pending || p.picking) && (
        <div className="sc-target">
          {p.pending ? (
            <>
              <AnchorChip a={p.pending} />
              <button className="sc-x" title="요소 빼기" onClick={p.onClearAnchor}>
                ✕
              </button>
            </>
          ) : (
            <span className="sc-caption">화면에서 댓글을 달 요소를 클릭하세요.</span>
          )}
        </div>
      )}
      <div className="sc-field">
        <textarea
          ref={ref}
          rows={1}
          placeholder={p.pending ? "이 요소에 댓글 쓰기… (⌘/Ctrl+Enter)" : "화면 전체에 댓글 쓰기… (⌘/Ctrl+Enter)"}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            fit();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) void submit();
          }}
        />
        <button className="sc-btn sc-primary sc-post" disabled={!body.trim() || busy} onClick={submit}>
          등록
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
    <div ref={ref} className={`sc-card ${c.status}${p.focused ? " focused" : ""}`} onMouseEnter={() => p.onLocate(c, false)}>
      <Message c={c} badge={`#${p.t.number}`} canDelete={p.canDelete(c)} onDelete={p.onDelete} />
      {c.anchor_src ? (
        <AnchorChip
          a={{ src: c.anchor_src, tag: c.anchor_tag ?? "", text: c.anchor_text ?? "", occurrence: c.anchor_occurrence ?? 0 }}
          onClick={() => p.onLocate(c, true)}
        />
      ) : (
        <span className="sc-anchor">화면 전체</span>
      )}
      {p.t.replies.map((r) => (
        <Message key={r.id} c={r} canDelete={p.canDelete(r)} onDelete={p.onDelete} reply />
      ))}
      {c.status === "resolved" && (
        <div className="sc-status">
          <IconCheck />
          <div className="sc-status-text">
            <b>해결됨</b>
            <span className="sc-caption">답글을 달면 다시 열립니다</span>
          </div>
          <span className="sc-date">{when(c.resolved_at ?? c.created_at)}</span>
        </div>
      )}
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

function Message(p: { c: Comment; badge?: string; canDelete: boolean; onDelete: (id: string) => void; reply?: boolean }) {
  const { c } = p;
  return (
    <div className={p.reply ? "sc-msg sc-reply" : "sc-msg"}>
      <div className="sc-person">
        <span className="sc-avatar">{c.user_name.slice(0, 1).toUpperCase()}</span>
        <span className="sc-name">{c.user_name}</span>
        {p.badge && <span className="sc-badge">{p.badge}</span>}
        <span className="sc-spacer" />
        <span className="sc-date">{when(c.created_at)}</span>
        {p.canDelete && (
          <button className="sc-x" title="지우기" onClick={() => confirm("이 댓글을 지울까요?") && p.onDelete(c.id)}>
            ✕
          </button>
        )}
      </div>
      <div className="sc-text">{c.body}</div>
    </div>
  );
}

// 색은 Monolis 토큰 (monolis-design assets/tokens.css), 모양은 Figma "FRP" 댓글 패널
const STYLES = `
:host{all:initial}
.sc{
  --ink:#24232e;--white:#fff;--blue:#5550ff;--blue-50:#f6f6ff;--blue-a10:#5550ff1a;
  --cool-gray-100:#f5f8fc;--cool-gray-150:#ebf1f7;--cool-gray-200:#e3e9ef;--cool-gray-300:#dae0e6;--cool-gray-400:#c2cad1;
  --cool-gray-500:#a1aab2;--cool-gray-600:#838c94;--cool-gray-700:#69727a;--cool-gray-800:#515961;
  --danger:#f65959;--danger-50:#fff7f7;--warning:#ff9b3f;
  font:500 14px/1.4 "Switzer","Pretendard",system-ui,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:var(--ink)
}
.sc *{box-sizing:border-box}
.sc :where(button,input,textarea){font:inherit;color:inherit}
.sc-launch{position:fixed;right:16px;bottom:16px;z-index:2147483646;display:flex;align-items:center;gap:6px;height:36px;padding:0 14px;border:0;border-radius:100px;background:var(--ink);color:var(--white);font-weight:600;cursor:pointer;box-shadow:0 8px 20px #a1aab280}
.sc-count{min-width:18px;height:18px;padding:0 5px;border-radius:100px;background:var(--danger);font-size:11px;line-height:18px;text-align:center}
.sc-panel{position:fixed;top:16px;right:16px;bottom:16px;width:420px;max-width:calc(100vw - 32px);z-index:2147483646;display:flex;flex-direction:column;gap:16px;padding:16px;border-radius:16px;background:var(--white);box-shadow:0 8px 20px #a1aab280}
.sc-head{display:flex;align-items:center;gap:12px;min-height:28px}
.sc-title{flex:none;font-size:20px;font-weight:700}
.sc-close{flex:none;display:flex;padding:0;border:0;background:none;color:var(--cool-gray-700);cursor:pointer}
.sc-close:hover{color:var(--ink)}
.sc-spacer{flex:1}
.sc-caption{font-size:12px;font-weight:400;color:var(--cool-gray-600)}
.sc-ellipsis{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sc-tools{display:flex;align-items:center;gap:8px}
.sc-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:12px}
.sc-empty{padding:24px 8px;text-align:center;font-size:12px;color:var(--cool-gray-600)}
.sc-card{flex:none;display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:8px;background:var(--white)}
.sc-card:hover{background:var(--cool-gray-100)}
.sc-card.focused{background:var(--blue-50)}
.sc-card.resolved .sc-msg{opacity:.6}
.sc-msg{display:flex;flex-direction:column;gap:12px}
.sc-reply{padding-top:12px;border-top:1px solid var(--cool-gray-150)}
.sc-person{display:flex;align-items:center;gap:8px;min-width:0}
.sc-avatar{flex:none;width:20px;height:20px;border-radius:50%;background:var(--blue-a10);color:var(--blue);font-size:11px;font-weight:600;line-height:20px;text-align:center}
.sc-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sc-badge{flex:none;padding:1px 6px 2px;border-radius:4px;background:var(--cool-gray-150);color:var(--cool-gray-700);font-size:12px}
.sc-date{flex:none;font-size:12px;font-weight:400;color:var(--cool-gray-600)}
.sc-text{padding:0 8px;white-space:pre-wrap;word-break:break-word}
.sc-anchor{align-self:flex-start;max-width:100%;margin-left:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 6px;border:0;border-radius:4px;background:var(--cool-gray-100);color:var(--cool-gray-800);font:400 12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:left}
.sc-target .sc-anchor{margin-left:0}
button.sc-anchor{cursor:pointer}
button.sc-anchor:hover{color:var(--blue)}
.sc-status{display:flex;align-items:center;gap:8px;padding:12px 16px;border-radius:8px;background:linear-gradient(124deg,#eff1fe 0%,#effafc 100%)}
.sc-status-text{flex:1;display:flex;flex-direction:column}
.sc-status-text b{font-weight:600}
.sc-actions{display:flex;align-items:center;gap:6px}
.sc-btn{height:28px;padding:0 10px;border:1px solid var(--cool-gray-200);border-radius:6px;background:var(--white);color:var(--cool-gray-700);font-size:13px;white-space:nowrap;cursor:pointer}
.sc-btn:hover{background:var(--cool-gray-100)}
.sc-primary,.sc-primary:hover{background:var(--blue);border-color:var(--blue);color:var(--white)}
.sc-ghost{border-color:transparent;background:transparent}
.sc-btn:disabled{background:var(--cool-gray-100);border-color:var(--cool-gray-100);color:var(--cool-gray-300);cursor:default}
.sc-x{flex:none;padding:2px 4px;border:0;background:none;color:var(--cool-gray-600);cursor:pointer}
.sc-x:hover{color:var(--danger)}
.sc-check{display:flex;align-items:center;gap:4px;font-size:12px;color:var(--cool-gray-700);cursor:pointer}
.sc-check input{accent-color:var(--blue)}
.sc-error{padding:8px 12px;border-radius:8px;background:var(--danger-50);color:var(--danger);font-size:12px}
.sc-input{flex:1;min-width:0;height:28px;padding:0 8px;border:1px solid var(--cool-gray-300);border-radius:6px;background:var(--white);font-size:13px;outline:none}
.sc-input:focus,.sc-field:focus-within{border-color:var(--ink)}
.sc-input::placeholder,.sc-field textarea::placeholder{color:var(--cool-gray-400)}
.sc-compose{flex:none;display:flex;flex-direction:column;gap:8px}
.sc-target{display:flex;align-items:center;gap:4px;min-width:0}
.sc-field{display:flex;align-items:flex-end;gap:8px;min-height:44px;padding:6px 6px 6px 12px;border:1px solid var(--cool-gray-300);border-radius:8px;background:var(--white)}
.sc-field textarea{flex:1;min-width:0;max-height:124px;padding:5px 0;border:0;outline:none;resize:none;background:none;line-height:1.4}
.sc-post{height:32px;padding:0 12px;font-size:14px}
.sc-login{display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:8px 0}
.sc-login .sc-input{flex:none;width:100%}
.sc-muted{color:var(--cool-gray-600)}
.sc-pin{position:fixed;z-index:2147483645;min-width:20px;height:20px;padding:0 5px;border:2px solid var(--white);border-radius:10px 10px 10px 2px;background:var(--blue);color:var(--white);font:600 11px/16px "Switzer","Pretendard",system-ui,sans-serif;cursor:pointer;box-shadow:0 1px 3px #24232e4d}
.sc-pin.done{background:var(--cool-gray-500)}
.sc-hover{position:fixed;z-index:2147483644;pointer-events:none;border:2px solid var(--blue);border-radius:3px;background:var(--blue-a10)}
.sc-flash{position:fixed;z-index:2147483644;pointer-events:none;border:2px solid var(--warning);border-radius:3px}
.sc-tip{position:fixed;z-index:2147483645;pointer-events:none;padding:2px 6px;border-radius:4px;background:#24232ecc;color:var(--white);font:11px/1.4 ui-monospace,Menlo,monospace;white-space:nowrap}
`;
