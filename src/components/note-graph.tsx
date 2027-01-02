"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { Graph, GraphNode } from "@/lib/graph";
import { NOTE_TYPES, typeIcon, type NoteType } from "@/lib/types";

type SimNode = GraphNode & SimulationNodeDatum & { r: number };
type SimLink = SimulationLinkDatum<SimNode>;
type Scope = "all" | 1 | 2;

// 各類型的顏色（深淺色模式都看得清楚）
const TYPE_COLOR: Record<NoteType, string> = {
  note: "#16a34a",
  quick: "#f59e0b",
  journal: "#3b82f6",
  news: "#a855f7",
};
const ZOOM_BUTTON = "size-8 rounded-md bg-surface text-stone-600 shadow ring-1 ring-stone-200 hover:bg-stone-50";
const MIN_K = 0.1;
const MAX_K = 5;

const radius = (degree: number) => 4 + Math.sqrt(degree) * 3;

/** 從 focus 出發走 depth 步能到的筆記 */
function neighborhood(adj: Map<string, Set<string>>, focus: string, depth: number) {
  const seen = new Set([focus]);
  let frontier = [focus];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const n of adj.get(id) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        next.push(n);
      }
    }
    frontier = next;
  }
  return seen;
}

export default function NoteGraph({ graph, initialFocus }: { graph: Graph; initialFocus?: string }) {
  const router = useRouter();
  const validFocus = initialFocus && graph.nodes.some((n) => n.id === initialFocus) ? initialFocus : null;
  const [focus, setFocus] = useState<string | null>(validFocus);
  const [scope, setScope] = useState<Scope>(validFocus ? 2 : "all");
  const [showOrphans, setShowOrphans] = useState(graph.edges.length === 0);
  const [types, setTypes] = useState<Set<NoteType>>(new Set(NOTE_TYPES.map((t) => t.type)));
  const [query, setQuery] = useState("");

  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const adj = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const { a, b } of graph.edges) {
      if (!m.has(a)) m.set(a, new Set());
      if (!m.has(b)) m.set(b, new Set());
      m.get(a)!.add(b);
      m.get(b)!.add(a);
    }
    return m;
  }, [graph]);

  // 目前要畫的筆記與連線
  const visible = useMemo(() => {
    let ids: Set<string>;
    if (focus && scope !== "all") ids = neighborhood(adj, focus, scope);
    else ids = new Set(graph.nodes.filter((n) => showOrphans || n.degree > 0 || n.id === focus).map((n) => n.id));
    for (const id of [...ids]) if (!types.has(byId.get(id)!.type) && id !== focus) ids.delete(id);
    return {
      nodes: graph.nodes.filter((n) => ids.has(n.id)),
      edges: graph.edges.filter((e) => ids.has(e.a) && ids.has(e.b)),
    };
  }, [graph, adj, byId, focus, scope, showOrphans, types]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? visible.nodes.filter((n) => n.title.toLowerCase().includes(q)) : [];
  }, [query, visible]);

  // ---- 畫布與模擬（每個 tick 直接重畫，不經過 React） ----
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const view = useRef({ x: 0, y: 0, k: 1 });
  const size = useRef({ w: 0, h: 0 });
  const hoverRef = useRef<string | null>(null);
  const focusRef = useRef<string | null>(focus);
  const matchRef = useRef<Set<string>>(new Set());
  const frame = useRef(0);
  const needFit = useRef(true);

  const draw = useCallback(() => {
    frame.current = 0;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { w, h } = size.current;
    const dpr = window.devicePixelRatio || 1;
    const css = getComputedStyle(document.documentElement);
    const edgeColor = css.getPropertyValue("--color-stone-300").trim() || "#d6d3d1";
    const textColor = css.getPropertyValue("--color-stone-700").trim() || "#44403c";
    const haloColor = css.getPropertyValue("--color-surface").trim() || "#ffffff";
    const accent = css.getPropertyValue("--color-accent").trim() || "#166534";
    const { x, y, k } = view.current;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.translate(x, y);
    ctx.scale(k, k);

    const active = hoverRef.current ?? focusRef.current;
    const near = active ? new Set([active, ...(adj.get(active) ?? [])]) : null;
    const dim = (id: string) => near !== null && !near.has(id);

    ctx.lineWidth = 1 / k;
    for (const l of linksRef.current) {
      const s = l.source as SimNode;
      const t = l.target as SimNode;
      const hit = active !== null && (s.id === active || t.id === active);
      ctx.globalAlpha = near && !hit ? 0.12 : 1;
      ctx.strokeStyle = hit ? accent : edgeColor;
      ctx.lineWidth = (hit ? 2 : 1) / k;
      ctx.beginPath();
      ctx.moveTo(s.x!, s.y!);
      ctx.lineTo(t.x!, t.y!);
      ctx.stroke();
    }

    const matched = matchRef.current;
    for (const n of nodesRef.current) {
      ctx.globalAlpha = dim(n.id) ? 0.15 : 1;
      ctx.fillStyle = TYPE_COLOR[n.type];
      ctx.beginPath();
      ctx.arc(n.x!, n.y!, n.r, 0, Math.PI * 2);
      ctx.fill();
      if (n.id === focusRef.current || matched.has(n.id)) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3 / k;
        ctx.beginPath();
        ctx.arc(n.x!, n.y!, n.r + 3 / k, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 標題：放大時全部顯示；縮小時只顯示連結多的、滑過／選取的與它的鄰居、搜尋到的
    const fontSize = 12 / k;
    ctx.font = `${fontSize}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    const many = nodesRef.current.length;
    const bigDegree = many > 40 ? ([...nodesRef.current].sort((a, b) => b.degree - a.degree)[14]?.degree ?? 0) : 0;
    for (const n of nodesRef.current) {
      const show =
        k >= 1.4 ||
        many <= 40 ||
        (near?.has(n.id) ?? false) ||
        matched.has(n.id) ||
        (n.degree > 0 && n.degree >= bigDegree);
      if (!show || (near && !near.has(n.id) && !matched.has(n.id))) continue;
      const label = n.title.length > 24 ? `${n.title.slice(0, 23)}…` : n.title;
      ctx.globalAlpha = 1;
      ctx.lineWidth = 3 / k;
      ctx.strokeStyle = haloColor;
      ctx.strokeText(label, n.x!, n.y! + n.r + 2 / k);
      ctx.fillStyle = textColor;
      ctx.fillText(label, n.x!, n.y! + n.r + 2 / k);
    }
    ctx.globalAlpha = 1;
  }, [adj]);

  const redraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  /** 讓所有筆記剛好放進畫面 */
  const fit = useCallback(() => {
    const nodes = nodesRef.current;
    const { w, h } = size.current;
    if (!nodes.length || !w) return;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x! - n.r);
      maxX = Math.max(maxX, n.x! + n.r);
      minY = Math.min(minY, n.y! - n.r);
      maxY = Math.max(maxY, n.y! + n.r + 16);
    }
    const k = Math.min(
      MAX_K,
      Math.max(MIN_K, Math.min((w - 40) / (maxX - minX || 1), (h - 40) / (maxY - minY || 1), 2)),
    );
    view.current = { k, x: w / 2 - ((minX + maxX) / 2) * k, y: h / 2 - ((minY + maxY) / 2) * k };
    redraw();
  }, [redraw]);

  const centerOn = useCallback(
    (id: string) => {
      const n = nodesRef.current.find((x) => x.id === id);
      if (!n) return;
      const k = Math.max(view.current.k, 1.2);
      view.current = { k, x: size.current.w / 2 - n.x! * k, y: size.current.h / 2 - n.y! * k };
      redraw();
    },
    [redraw],
  );

  // 可見的筆記變了：重建模擬（保留原本的位置，畫面不會整個跳掉）
  useEffect(() => {
    const nodes: SimNode[] = visible.nodes.map((n) => ({ ...n, r: radius(n.degree), ...positions.current.get(n.id) }));
    const index = new Map(nodes.map((n) => [n.id, n]));
    const links: SimLink[] = visible.edges.map((e) => ({ source: index.get(e.a)!, target: index.get(e.b)! }));
    nodesRef.current = nodes;
    linksRef.current = links;
    const fresh = nodes.some((n) => n.x === undefined);

    const sim = forceSimulation(nodes)
      .force("link", forceLink<SimNode, SimLink>(links).distance(50).strength(0.6))
      .force("charge", forceManyBody<SimNode>().strength(-90).distanceMax(400))
      .force("center", forceCenter(0, 0))
      .force("x", forceX<SimNode>(0).strength(0.04))
      .force("y", forceY<SimNode>(0).strength(0.04))
      .force(
        "collide",
        forceCollide<SimNode>((n) => n.r + 2),
      )
      .stop();
    // 先在背景算好大致的位置再顯示，不會一開始全部擠在中間
    if (fresh) sim.tick(Math.min(200, 40 + nodes.length / 2));
    sim.alpha(fresh ? 0.3 : 0.15).alphaDecay(0.03);
    sim.on("tick", () => {
      for (const n of nodes) positions.current.set(n.id, { x: n.x!, y: n.y! });
      redraw();
    });
    sim.restart();
    simRef.current = sim;
    if (needFit.current) {
      needFit.current = false;
      if (focusRef.current && scope === "all") centerOn(focusRef.current);
      else fit();
    }
    redraw();
    return () => {
      sim.stop();
    };
  }, [visible, redraw, fit, centerOn, scope]);

  useEffect(() => {
    focusRef.current = focus;
    matchRef.current = new Set(matches.map((m) => m.id));
    redraw();
  }, [focus, matches, redraw]);

  // 畫布大小跟著容器；切換深淺色時重畫
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const resize = () => {
      const { width, height } = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const first = size.current.w === 0;
      size.current = { w: width, h: height };
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      if (first) fit();
      redraw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    const mo = new MutationObserver(redraw);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [fit, redraw]);

  // ---- 滑鼠／觸控：拖曳筆記、拖曳平移、滾輪與雙指縮放；點一下選取、點兩下打開 ----
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: "drag"; node: SimNode; sx: number; sy: number; moved: boolean }
    | { kind: "pan"; sx: number; sy: number; vx: number; vy: number; moved: boolean }
    | { kind: "pinch"; dist: number; k: number; cx: number; cy: number; vx: number; vy: number }
    | null
  >(null);

  const local = (e: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const nodeAt = (px: number, py: number) => {
    const { x, y, k } = view.current;
    const wx = (px - x) / k;
    const wy = (py - y) / k;
    const nodes = nodesRef.current;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const r = n.r + 6 / k;
      if ((n.x! - wx) ** 2 + (n.y! - wy) ** 2 <= r * r) return n;
    }
    return null;
  };
  const zoomAt = useCallback(
    (px: number, py: number, k: number) => {
      const v = view.current;
      const nk = Math.min(MAX_K, Math.max(MIN_K, k));
      view.current = { k: nk, x: px - ((px - v.x) / v.k) * nk, y: py - ((py - v.y) / v.k) * nk };
      redraw();
    },
    [redraw],
  );

  const zoomBy = useCallback(
    (factor: number) => zoomAt(size.current.w / 2, size.current.h / 2, view.current.k * factor),
    [zoomAt],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // 滾輪要能 preventDefault（不讓整頁捲動），React 的 onWheel 是 passive
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      zoomAt(p.x, p.y, view.current.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (gesture.current?.kind === "drag") gesture.current.node.fx = gesture.current.node.fy = null;
      gesture.current = {
        kind: "pinch",
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        k: view.current.k,
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
        vx: view.current.x,
        vy: view.current.y,
      };
      return;
    }
    const node = nodeAt(p.x, p.y);
    if (node) {
      gesture.current = { kind: "drag", node, sx: p.x, sy: p.y, moved: false };
    } else {
      gesture.current = { kind: "pan", sx: p.x, sy: p.y, vx: view.current.x, vy: view.current.y, moved: false };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = local(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (!g) {
      if (e.pointerType === "mouse") {
        const id = nodeAt(p.x, p.y)?.id ?? null;
        if (id !== hoverRef.current) {
          hoverRef.current = id;
          e.currentTarget.style.cursor = id ? "pointer" : "grab";
          redraw();
        }
      }
      return;
    }
    if (g.kind === "pinch") {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const k = Math.min(MAX_K, Math.max(MIN_K, (g.k * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist));
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      // 以兩指中心縮放，並跟著中心移動
      view.current = { k, x: cx - ((g.cx - g.vx) / g.k) * k, y: cy - ((g.cy - g.vy) / g.k) * k };
      redraw();
      return;
    }
    const dx = p.x - g.sx;
    const dy = p.y - g.sy;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (g.kind === "pan") {
      view.current = { ...view.current, x: g.vx + dx, y: g.vy + dy };
      redraw();
    } else {
      const { x, y, k } = view.current;
      g.node.fx = (p.x - x) / k;
      g.node.fy = (p.y - y) / k;
      simRef.current?.alphaTarget(0.3).restart();
    }
  };

  const lastTap = useRef({ id: "", time: 0 });
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g?.kind === "pinch") {
      if (pointers.current.size === 0) gesture.current = null;
      return;
    }
    gesture.current = null;
    if (!g) return;
    if (g.kind === "drag") {
      g.node.fx = g.node.fy = null;
      simRef.current?.alphaTarget(0);
      if (g.moved) return;
      // 點一下選取；同一則在 0.4 秒內再點一下就打開
      const now = e.timeStamp;
      if (lastTap.current.id === g.node.id && now - lastTap.current.time < 400) {
        router.push(`/notes/${g.node.id}`);
        return;
      }
      lastTap.current = { id: g.node.id, time: now };
      setFocus(g.node.id);
    } else if (!g.moved) {
      setFocus(null); // 點空白處取消選取
    }
  };

  const selected = focus ? byId.get(focus) : null;
  const topLinked = useMemo(
    () =>
      graph.nodes
        .filter((n) => n.degree > 0)
        .sort((a, b) => b.degree - a.degree)
        .slice(0, 10),
    [graph],
  );
  const orphanCount = graph.nodes.filter((n) => n.degree === 0).length;
  const select = (id: string) => {
    setFocus(id);
    // 選到目前沒顯示的筆記（例如沒有連結的）時，切到它的鄰近範圍
    if (!visible.nodes.some((n) => n.id === id)) setScope(1);
    requestAnimationFrame(() => centerOn(id));
  };

  if (!graph.nodes.length) {
    return <p className="text-stone-500">還沒有筆記。</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches[0]) select(matches[0].id);
          }}
          placeholder="搜尋標題…（Enter 跳到第一則）"
          aria-label="搜尋關聯圖中的筆記"
          className="w-56 rounded-md border border-stone-300 bg-surface px-2 py-1 outline-none focus:border-brand-500"
        />
        {query.trim() && <span className="text-xs text-stone-500">找到 {matches.length} 則</span>}
        <div role="group" aria-label="筆記類型" className="flex flex-wrap gap-1">
          {NOTE_TYPES.map((t) => (
            <label
              key={t.type}
              className="flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 ring-1 ring-stone-200"
            >
              <input
                type="checkbox"
                checked={types.has(t.type)}
                onChange={(e) => {
                  const next = new Set(types);
                  if (e.target.checked) next.add(t.type);
                  else next.delete(t.type);
                  setTypes(next);
                }}
                className="sr-only"
              />
              <span
                aria-hidden
                className="size-2.5 rounded-full"
                style={{ background: TYPE_COLOR[t.type], opacity: types.has(t.type) ? 1 : 0.25 }}
              />
              <span className={types.has(t.type) ? "" : "text-stone-400 line-through"}>{t.label}</span>
            </label>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-stone-600">
          <input
            type="checkbox"
            checked={showOrphans}
            onChange={(e) => setShowOrphans(e.target.checked)}
            disabled={scope !== "all" && !!focus}
            className="accent-brand-600"
          />
          顯示沒有連結的筆記（{orphanCount}）
        </label>
      </div>

      <div
        ref={wrapRef}
        className="relative h-[calc(100dvh-16rem)] min-h-96 overflow-hidden rounded-xl border border-stone-200 bg-surface"
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`筆記關聯圖：${visible.nodes.length} 則筆記、${visible.edges.length} 條連結`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={() => {
            if (hoverRef.current && !gesture.current) {
              hoverRef.current = null;
              redraw();
            }
          }}
          className="block cursor-grab touch-none select-none"
        />
        <div className="absolute right-2 top-2 flex flex-col gap-1">
          <button onClick={() => zoomBy(1.4)} aria-label="放大" title="放大" className={ZOOM_BUTTON}>
            ＋
          </button>
          <button onClick={() => zoomBy(1 / 1.4)} aria-label="縮小" title="縮小" className={ZOOM_BUTTON}>
            －
          </button>
          <button onClick={fit} aria-label="全部顯示" title="全部顯示" className={ZOOM_BUTTON}>
            ⤢
          </button>
        </div>
        {selected && (
          <div className="absolute bottom-2 left-2 right-2 rounded-lg bg-surface p-3 text-sm shadow-lg ring-1 ring-stone-200 sm:right-auto sm:w-80">
            <div className="flex items-start gap-2">
              <span>{typeIcon(selected.type)}</span>
              <span className="min-w-0 flex-1 break-words font-medium">{selected.title}</span>
              <button onClick={() => setFocus(null)} aria-label="取消選取" className="text-stone-400">
                ✕
              </button>
            </div>
            <p className="mt-1 text-xs text-stone-500">連結 {selected.degree} 則筆記</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Link
                href={`/notes/${selected.id}`}
                className="rounded-full bg-brand-600 px-3 py-1 text-xs font-medium text-white hover:bg-brand-700"
              >
                打開筆記
              </Link>
              <span className="text-xs text-stone-500">範圍</span>
              {(["all", 1, 2] as Scope[]).map((s) => (
                <button
                  key={String(s)}
                  onClick={() => {
                    setScope(s);
                    needFit.current = true;
                  }}
                  aria-pressed={scope === s}
                  className={`rounded-full px-2 py-0.5 text-xs ring-1 ${
                    scope === s ? "bg-brand-100 text-accent ring-brand-500" : "ring-stone-200 hover:bg-stone-50"
                  }`}
                >
                  {s === "all" ? "全部" : `${s} 層`}
                </button>
              ))}
            </div>
          </div>
        )}
        {visible.edges.length === 0 && (
          <p className="pointer-events-none absolute inset-x-0 top-4 text-center text-sm text-stone-500">
            {graph.edges.length === 0
              ? "還沒有筆記互相連結。在筆記裡輸入 [[筆記標題]] 就會出現連線。"
              : "目前的篩選沒有連線。"}
          </p>
        )}
      </div>

      <p className="text-xs text-stone-500">
        共 {graph.nodes.length} 則筆記、{graph.edges.length}{" "}
        條連結。滾輪或雙指縮放、拖曳移動；點一下筆記會標出和它相連的筆記，點兩下直接打開。
      </p>

      {topLinked.length > 0 && (
        <section aria-label="連結最多的筆記">
          <h2 className="mb-2 text-sm font-semibold text-stone-500">連結最多的筆記</h2>
          <ol className="grid gap-1 text-sm sm:grid-cols-2">
            {topLinked.map((n) => (
              <li key={n.id} className="flex items-center gap-2">
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: TYPE_COLOR[n.type] }} />
                <button onClick={() => select(n.id)} className="min-w-0 truncate text-left hover:text-accent">
                  {n.title}
                </button>
                <span className="text-xs text-stone-400">{n.degree}</span>
                <Link href={`/notes/${n.id}`} className="ml-auto shrink-0 text-xs text-accent hover:underline">
                  打開
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
