"use client";
// The workspace as a graph: pages are dots, links between them are lines.
// A small force layout places linked pages close together; drag to pan,
// scroll or pinch to zoom, click a page to open it.
import { z } from "zod";
import { elementOf } from "@/modules/ui/dom-target";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { documentError } from "./document-action";
import { counted } from "@/modules/i18n/counted";
import type { Positions } from "@/modules/documents/graph-layout";
import { layOutInWorker } from "./graph-layout";
import { useT } from "@/modules/i18n/ui/i18n";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { Graph, MagnifyingGlass } from "@phosphor-icons/react";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { LoadState } from "@/modules/ui/ui/load-state";
import { EmptyState } from "@/modules/ui/ui/ui-kit";
import { api } from "@/modules/ui/ui/ui";
import { GraphOptions, type ChosenPlaces, type GraphPlaces, type GraphSettings } from "./graph-options";

// Records carry the database they belong to (pageId); a month of a journal
// the journal it opens (journalId) and how many days it stands for.
type Node = { id: string; title: string; icon: string; kind: string; links: number; pageId?: string; pageTitle?: string; journalId?: string; days?: number };
type Edge = { from: string; to: string; kind: "link" | "relation" | "parent" };
type Answer = {
  nodes: Node[];
  edges: Edge[];
  places: GraphPlaces;
  // Dots left out of a graph too large to draw (modules/documents/page-graph.ts).
  omitted: { linked: number; below: number; alone: number; lines: boolean };
};
export { layoutGraph, layoutSteps } from "@/modules/documents/graph-layout";

// The choices kept on this device; a browser without storage keeps none.
const kept = (key: string) => {
  try {
    return localStorage.getItem(`flowplan:graph-${key}`);
  } catch {
    return null;
  }
};
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(`flowplan:graph-${key}`, value);
  } catch {}
};
// Small enough for the largest graph to fit on a phone.
const MIN_ZOOM = 0.05;
// With more dots than this they get smaller, and zoomed out only the best
// connected ones carry their title.
const CROWDED = 300;
const CROWDED_TITLES = 60;
const NOWHERE: ChosenPlaces = { spaces: [], databases: [] };
type Drawing = { nodes: Node[]; edges: Edge[]; positions: Positions; missing: number; linesMissing: boolean };
const NOTHING: Drawing = { nodes: [], edges: [], positions: new Map(), missing: 0, linesMissing: false };
export function keptPlaces(raw: string | null): ChosenPlaces {
  try {
    const id = z.string().regex(/^[0-9a-f-]{36}$/i);
    const ids = z.array(id.catch("")).catch([]).transform((list) => list.filter(Boolean).slice(0, 50));
    return z.object({ spaces: ids, databases: ids }).parse(JSON.parse(raw || "{}"));
  } catch {
    return NOWHERE;
  }
}

export function PageGraph(props: Parameters<typeof WorkspaceGraph>[0]) {
  return <WorkspaceGraph key={props.workspaceId} {...props} />;
}

function WorkspaceGraph({
  workspaceId,
  currentId,
  onOpen,
  onError,
}: {
  workspaceId: string;
  currentId?: string | null;
  onOpen: (id: string, rowId?: string) => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [graph, setGraph] = useState<Answer | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState("");
  const [settings, setSettings] = useState<GraphSettings>(() => {
    const days = kept("days");
    return {
      parents: false,
      orphans: true,
      days: days === "hide" || days === "show" ? days : "month",
      // Off at first: with it every linked record of every database is a dot.
      relations: kept("relations") === "1",
      linked: kept("linked") === "1",
    };
  });
  const { parents, orphans, days, relations, linked } = settings;
  const change = (patch: Partial<GraphSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    if (patch.days) keep("days", patch.days);
    if (patch.relations !== undefined) keep("relations", patch.relations ? "1" : "0");
    if (patch.linked !== undefined) keep("linked", patch.linked ? "1" : "0");
  };
  // The chosen places, kept per workspace.
  const [chosen, setChosen] = useState(() => keptPlaces(kept(`places:${workspaceId}`)));
  const choose = (next: ChosenPlaces) => {
    setChosen(next);
    keep(`places:${workspaceId}`, JSON.stringify(next));
  };
  const spaceIds = chosen.spaces.join(","),
    databaseIds = chosen.databases.join(",");
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const loadGraph = useCallback((signal: AbortSignal) => {
    const query = new URLSearchParams({
      workspace: workspaceId,
      days,
      ...(!!spaceIds && { spaces: spaceIds }),
      ...(!!databaseIds && { databases: databaseIds }),
      ...(linked && !!(spaceIds || databaseIds) && { linked: "1" }),
      ...(!!relations && { relations: "1" }),
    });
    return api<Answer>(`/api/graph?${query}`, undefined, {}, signal);
  }, [workspaceId, days, spaceIds, databaseIds, linked, relations]);
  useAbortableTask(loadGraph, {
    reload: attempt,
    onStart: () => setFailed(null),
    onSuccess(next) {
      setGraph(next);
      const offered = new Set([...next.places.spaces, ...next.places.databases].map((p) => p.id));
      if ((spaceIds || databaseIds) && ![...spaceIds.split(","), ...databaseIds.split(",")].some((id) => offered.has(id))) setChosen(NOWHERE);
    },
    onError(e) {
      if (graph) onError(documentError(e));
      else setFailed(e);
    },
  });
  const scene = useMemo(() => {
    if (!graph) return null;
    const { omitted } = graph;
    const edges = graph.edges.filter((e) => parents || e.kind !== "parent");
    const connected = new Set(edges.flatMap((e) => [e.from, e.to]));
    const nodes = graph.nodes.filter((n) => orphans || connected.has(n.id) || n.id === currentId);
    const missing = omitted.linked + (parents || orphans ? omitted.below : 0) + (orphans ? omitted.alone : 0);
    return { nodes, edges, missing, linesMissing: omitted.lines };
  }, [graph, parents, orphans, currentId]);
  // What is drawn: the picture before stays until the next one is laid out.
  const [drawn, setDrawn] = useState<typeof NOTHING | null>(null);
  useSubscription(() => {
    return scene ? layOutInWorker(scene, (positions) => setDrawn({ ...scene, positions })) : () => {};
  }, [scene]);
  const { nodes, edges, positions, missing, linesMissing } = drawn || NOTHING;
  // Enlarge a small dot's target up to halfway to its nearest neighbour.
  // Stop looking along the x axis as soon as a closer point is impossible.
  const hitLimits = useMemo(() => {
    const sorted = [...positions].sort((a, b) => a[1].x - b[1].x);
    const limits = new Map<string, number>();
    for (const [i, [id, point]] of sorted.entries()) {
      let nearest = Infinity;
      for (const step of [-1, 1]) {
        for (let j = i + step; sorted[j]; j += step) {
          const other = sorted[j][1];
          if (Math.abs(point.x - other.x) >= nearest) break;
          nearest = Math.min(nearest, Math.hypot(point.x - other.x, point.y - other.y));
        }
      }
      limits.set(id, nearest / 2);
    }
    return limits;
  }, [positions]);
  // Fit the graph into view once it is laid out.
  useLayoutSync(() => {
    if (!svg.current || !nodes.length) return;
    const xs = [...positions.values()].map((p) => p.x);
    const ys = [...positions.values()].map((p) => p.y);
    const width = svg.current.clientWidth || 800;
    const height = svg.current.clientHeight || 600;
    const spanX = Math.max(100, Math.max(...xs) - Math.min(...xs) + 120);
    const spanY = Math.max(100, Math.max(...ys) - Math.min(...ys) + 80);
    const k = Math.min(2, Math.max(MIN_ZOOM, Math.min(width / spanX, height / spanY)));
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    setView({ x: width / 2 - cx * k, y: height / 2 - cy * k, k });
  }, [positions, nodes.length]);
  const neighbours = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of edges) {
      (map.get(e.from) || map.set(e.from, new Set()).get(e.from)!).add(e.to);
      (map.get(e.to) || map.set(e.to, new Set()).get(e.to)!).add(e.from);
    }
    return map;
  }, [edges]);
  const needle = filter.trim().toLocaleLowerCase("de");
  const focus = hover || currentId || null;
  const near = focus ? neighbours.get(focus) : undefined;
  // Dots and labels keep their size on screen when zoomed out.
  const screen = 1 / Math.min(1, view.k);
  const dayCount = nodes.reduce((sum, n) => sum + (n.kind === "journal-month" ? n.days || 0 : 0), 0);
  const recordCount = nodes.filter((n) => n.kind === "record").length;
  const pageCount = nodes.filter((n) => n.kind !== "journal-month").length - recordCount;
  const relationCount = edges.filter((e) => e.kind === "relation").length;
  // Wheel zooms the graph and must not scroll the page as well (#761): React's
  // onWheel is passive, so a native listener that may preventDefault.
  const shown = nodes.length > 0;
  useSubscription(() => {
    const el = svg.current;
    if (!shown || !el) return () => {};
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      setView((v) => {
        const k = Math.min(4, Math.max(MIN_ZOOM, v.k * factor));
        const f = k / v.k;
        return { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [shown]);
  // Drawn again only when something in them changes, not while panning or
  // hovering.
  const labelled = view.k > 0.9;
  const lines = useMemo(
    () =>
      edges.map((edge) => {
        const a = positions.get(edge.from);
        const b = positions.get(edge.to);
        if (!a || !b) return null;
        const key = `${edge.from}-${edge.to}-${edge.kind}`,
          shared = { className: `graph-edge [vector-effect:non-scaling-stroke] ${edge.kind}`, "data-from": edge.from, "data-to": edge.to };
        // A relation bends: a link between the same two stays visible next to it.
        if (edge.kind === "relation")
          return <path key={key} {...shared} d={`M${a.x} ${a.y}Q${(a.x + b.x) / 2 + (b.y - a.y) * 0.15} ${(a.y + b.y) / 2 - (b.x - a.x) * 0.15} ${b.x} ${b.y}`} />;
        return <line key={key} {...shared} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
      }),
    [edges, positions],
  );
  const titled = useMemo(
    () => (nodes.length > CROWDED ? new Set([...nodes].sort((a, b) => b.links - a.links).slice(0, CROWDED_TITLES).map((n) => n.id)) : null),
    [nodes],
  );
  const dots = useMemo(() => {
    const size = screen * Math.min(1, Math.sqrt(CROWDED / nodes.length));
    const radius = (n: Node) => (5 + Math.min(12, Math.sqrt(n.links) * 2.4)) * size;
    const open = (node: Node) =>
      node.journalId ? onOpen(node.journalId) : node.pageId ? onOpen(node.pageId, node.id) : onOpen(node.id);
    return nodes.map((node) => {
      const p = positions.get(node.id)!;
      const match = needle && node.title.toLocaleLowerCase("de").includes(needle);
      const dim = needle && !match;
      const showLabel = (titled ? titled.has(node.id) : node.links > 0) || match || labelled;
      return (
        <g
          key={node.id}
          data-node={node.id}
          className={`graph-node kind-${node.kind}${node.id === currentId ? " current" : ""}${dim ? " dim" : ""}${match ? " match" : ""}`}
          transform={`translate(${p.x} ${p.y})`}
          role="link"
          tabIndex={0}
          aria-label={
            node.pageTitle
              ? `${node.title} · ${node.pageTitle}`
              : node.kind === "journal-month"
                ? node.days === 1 ? t(`${node.title} · 1 Journaltag`, `${node.title} · 1 journal day`) : t(`${node.title} · ${node.days} Journaltage`, `${node.title} · ${node.days} journal days`)
                : node.title
          }
          onPointerEnter={() => setHover(node.id)}
          onPointerLeave={() => setHover(null)}
          onFocus={() => setHover(node.id)}
          onBlur={() => setHover(null)}
          onClick={() => open(node)}
          onKeyDown={(e) => e.key === "Enter" && open(node)}
        >
          <circle r={Math.max(radius(node), Math.min(12 / view.k, hitLimits.get(node.id)!))} style={{ fill: "transparent", stroke: "none", pointerEvents: "all" }} />
          <circle r={radius(node)} />
          {/* Without a label of its own it shows it while in focus. */}
          <text className={showLabel ? undefined : "unlabelled"} y={radius(node) + 12 * screen} textAnchor="middle" style={{ fontSize: 11 * screen }}>
            {node.title.length > 32 ? `${node.title.slice(0, 30)}…` : node.title}
          </text>
        </g>
      );
    });
  }, [nodes, positions, needle, currentId, screen, labelled, titled, t, onOpen, view.k, hitLimits]);
  // The dot in focus and what it is connected with stand out (.graph-canvas
  // [data-focus] in app/globals.css). Marked on the elements: hovering would
  // draw thousands of dots and lines again.
  useSubscription(() => {
    const canvas = svg.current;
    if (!canvas || !focus || !dots.length) return () => {};
    const id = CSS.escape(focus);
    const lit = [
      ...(lines.length ? canvas.querySelectorAll(`[data-from="${id}"],[data-to="${id}"]`) : []),
      ...[...canvas.querySelectorAll<SVGGElement>("[data-node]")].filter((dot) => dot.dataset.node === focus || near?.has(dot.dataset.node!)),
    ];
    for (const el of lit) el.setAttribute("data-lit", "");
    canvas.setAttribute("data-focus", "");
    return () => {
      for (const el of lit) el.removeAttribute("data-lit");
      canvas.removeAttribute("data-focus");
    };
  }, [focus, near, lines, dots]);
  return (
    <div className="utility-content page-graph">
      <div className="utility-title">
        <Graph size={30} />
        <h1>{t("Graph", "Graph")}</h1>
        <p>{t("Wie deine Seiten und Datensätze miteinander verlinkt sind. Größere Punkte haben mehr Verbindungen.", "How your pages and records link to each other. Bigger dots have more connections.")}</p>
      </div>
      <div className="graph-toolbar flex flex-wrap items-center gap-[theme(--spacing-fixed-8)_theme(--spacing-fixed-16)] mb-fixed-10">
        <label className="graph-search flex-row items-center gap-fixed-6 m-[0] p-[theme(--spacing-fixed-5)_theme(--spacing-fixed-10)]">
          <MagnifyingGlass size={15} />
          <input
            aria-label={t("Seiten im Graph hervorheben", "Highlight pages in the graph")}
            placeholder={t("Hervorheben …", "Highlight …")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <GraphOptions places={graph?.places ?? null} chosen={chosen} onChoose={choose} settings={settings} onChange={change} />
        <span className="graph-count ml-auto [font-size:var(--text-md)] text-muted-foreground">
          {counted(t, "pages", pageCount)} ·{" "}
          {recordCount > 0 && <>{counted(t, "records", recordCount)} ·{" "}</>}
          {dayCount > 0 && <>{counted(t, "journalDays", dayCount)} ·{" "}</>}
          {counted(t, "links", edges.filter((e) => e.kind === "link").length)}
          {relationCount > 0 && <> · {counted(t, "relations", relationCount)}</>}
        </span>
      </div>
      {/* Only with more than one kind of line. */}
      {relationCount > 0 && (
        <ul className="graph-legend" aria-label={t("Linien im Graph", "Lines in the graph")}>
          <LegendLine kind="link" label={t("Link", "Link")} />
          <LegendLine kind="relation" label={t("Relation", "Relation")} />
          {parents && <LegendLine kind="parent" label={t("Unterseite", "Sub-page")} />}
        </ul>
      )}
      {missing > 0 && (
        <p className="graph-limit" role="status">
          {t(
            `Der Graph zeigt ${number(nodes.length)} von ${number(nodes.length + missing)} Punkten, ausgehend von denen mit den meisten Verbindungen. Unter „Zeigen“ kannst du ihn eingrenzen.`,
            `The graph shows ${number(nodes.length)} of ${number(nodes.length + missing)} dots, starting from those with the most connections. Narrow it down under "Show".`,
          )}
        </p>
      )}
      {linesMissing && (
        <p className="graph-limit" role="status">
          {t("Es sind zu viele Linien, um alle zu zeichnen. Einige fehlen.", "There are too many lines to draw them all. Some are missing.")}
        </p>
      )}
      {!drawn ? (
        <LoadState error={failed} onRetry={() => setAttempt((n) => n + 1)}>
          <p className="muted">{t("Graph wird berechnet …", "Computing graph …")}</p>
        </LoadState>
      ) : !nodes.length ? (
        <EmptyState
          size="sm"
          title={t("Nichts zu zeigen", "Nothing to show")}
          text={t("Wähl unter „Zeigen“ andere Bereiche oder Datenbanken, oder blende Seiten ohne Verbindung ein.", 'Choose other spaces or databases under "Show", or show pages without connections.')}
        />
      ) : (
        <svg
          ref={svg}
          className={`graph-canvas w-full h-[min(72vh,theme(--spacing-fixed-760))] [background:radial-gradient(circle_at_theme(--spacing-fixed-1)_theme(--spacing-fixed-1),_color-mix(in_srgb,_var(--text)_9%,_transparent)_theme(--spacing-fixed-1),_transparent_0)_0_0_/_theme(--spacing-fixed-22)_theme(--spacing-fixed-22),_var(--surface)] touch-none [user-select:none]${titled ? " crowded" : ""}`}
          // A group, not an image: its pages are links.
          role="group"
          aria-label={nodes.length === 1 ? t("Graph mit 1 Seite", "Graph with 1 page") : t(`Graph mit ${nodes.length} Seiten`, `Graph with ${nodes.length} pages`)}
          onPointerDown={(e) => {
            if (elementOf(e.target)?.closest("[data-node]")) return;
            drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
            if (e.target instanceof Element) e.target.setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            d.moved = true;
            setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          // The system took the finger (a back swipe, a call): no drag goes on.
          onPointerCancel={() => {
            drag.current = null;
          }}
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {lines}
            {dots}
          </g>
        </svg>
      )}
    </div>
  );
}

const number = (n: number) => n.toLocaleString(LOCALE_TAG);
function LegendLine({ kind, label }: { kind: Edge["kind"]; label: string }) {
  return (
    <li>
      <svg width="34" height="8" aria-hidden>
        <line className={`graph-edge [vector-effect:non-scaling-stroke] ${kind}`} x1="1" y1="4" x2="33" y2="4" />
      </svg>
      {label}
    </li>
  );
}
