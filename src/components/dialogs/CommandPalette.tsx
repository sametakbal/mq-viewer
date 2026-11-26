import { useMemo, useState } from "react";
import { useApp } from "../../state";
import { n } from "../../lib/format";
import { Icon, press, StatusDot, useFocusOnMount } from "../ui";
import { draftConnId, sendDraft } from "../../lib/drafts";
import type { Connection } from "../../lib/types";

interface Item {
  key: string;
  icon: string;
  label: string;
  meta: string;
  run: () => void;
}

type State = ReturnType<typeof useApp.getState>;
/** Wraps an action so that it closes the palette first. */
type Close = (fn: () => void) => () => void;

/** Drafts with a queue whose name or queue matches; PROD targets open in Put message instead of sending straight away. */
function draftItems(s: State, query: string, close: Close): Item[] {
  const out: Item[] = [];
  for (const t of s.templates) {
    if (!t.queue || (query && !t.name.toUpperCase().includes(query) && !t.queue.includes(query))) continue;
    const queue = t.queue;
    const cid = draftConnId(t);
    const prod = s.connections.find((c) => c.id === cid)?.env === "PROD";
    out.push({
      key: `draft/${t.name}`,
      icon: prod ? "ph-note-pencil" : "ph-paper-plane-tilt",
      label: prod ? `Open draft ${t.name}` : `Send draft ${t.name}`,
      meta: prod ? `→ ${queue} · PROD` : `→ ${queue}`,
      run: close(() => (prod && cid ? s.setOverlay({ kind: "put", connId: cid, queue, draftName: t.name }) : void sendDraft(t))),
    });
  }
  return out;
}

/** A connection's matching queues, the connection itself, and a queue typed by exact name. */
function connectionItems(s: State, c: Connection, query: string, close: Close): Item[] {
  const out: Item[] = [];
  const st = s.status[c.id];
  for (const qi of st?.queues ?? []) {
    if (qi.type === "Model" || (qi.name.startsWith("SYSTEM.") && !query.startsWith("SYSTEM"))) continue;
    if (query && !qi.name.includes(query)) continue;
    const detail = qi.depth == null ? qi.type : n(qi.depth);
    out.push({ key: `${c.id}/${qi.name}`, icon: "ph-tray", label: qi.name, meta: `${c.name} · ${detail}`, run: close(() => s.openBrowse(c.id, qi.name)) });
  }
  if (!query || c.name.toUpperCase().includes(query) || c.qmgr.toUpperCase().includes(query)) {
    out.push({ key: c.id, icon: "ph-hard-drives", label: c.name, meta: `${c.qmgr} · ${c.host}:${c.port}`, run: close(() => s.openQueues(c.id)) });
  }
  // Exact queue names typed by hand, for users without PCF access to list queues.
  const listed = (st?.queues ?? []).some((x) => x.name === query);
  if (query.includes(".") && st?.state === "connected" && !listed && /^[A-Z0-9._/%]+$/.test(query)) {
    out.push({ key: `${c.id}/open/${query}`, icon: "ph-eye", label: `Browse ${query}`, meta: c.name, run: close(() => s.openBrowse(c.id, query)) });
  }
  return out;
}

/** Loaded messages whose MsgId or CorrelId contains the query (at least 6 characters, so it means something). */
function messageItems(s: State, query: string, close: Close): Item[] {
  if (query.length < 6) return [];
  return s.tabs.flatMap((t) =>
    (s.browse[t.id]?.messages ?? [])
      .filter((m) => m.msgId.includes(query) || m.correlId.includes(query))
      .map((m) => ({
        key: `${t.id}/${m.msgId}`, icon: "ph-envelope-simple", label: m.msgId, meta: `#${m.seq} in ${t.queue}`,
        run: close(() => { s.activate(t.id); s.patchBrowse(t.id, { selected: m.msgId, detailClosed: false, search: "" }); }),
      })));
}

/** Ctrl+K: jump to queues of connected queue managers, connections, or loaded messages by MsgId/CorrelId. */
export default function CommandPalette() {
  const connections = useApp((s) => s.connections);
  const status = useApp((s) => s.status);
  const tabs = useApp((s) => s.tabs);
  const browse = useApp((s) => s.browse);
  const drafts = useApp((s) => s.templates);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useFocusOnMount<HTMLInputElement>();

  const items = useMemo(() => {
    const query = q.trim().toUpperCase();
    const s = useApp.getState();
    const close: Close = (fn) => () => {
      s.setOverlay(null);
      fn();
    };
    return [
      ...draftItems(s, query, close),
      ...s.connections.flatMap((c) => connectionItems(s, c, query, close)),
      ...messageItems(s, query, close),
    ].slice(0, 60);
    // The store slices are listed so the list follows them; the rest is read from getState().
  }, [q, drafts, connections, status, tabs, browse]);

  const sel = Math.min(idx, items.length - 1);

  return (
    <div className="modal" style={{ top: 90, width: 620 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 16px", height: 50, borderBottom: "1px solid var(--line)" }}>
        <Icon name="ph-magnifying-glass" size={18} color="var(--muted)" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => { setQ(e.target.value); setIdx(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
            if (e.key === "Enter" && items[sel]) items[sel].run();
          }}
          placeholder="Queue name, connection, MsgId or CorrelId…"
          spellCheck={false}
          style={{ flex: 1, border: "none", background: "transparent", outline: "none", fontSize: 14 }}
        />
        <span className="kbd" style={{ color: "var(--faint)" }}>Esc</span>
      </div>
      <div style={{ maxHeight: 420, overflow: "auto", padding: 6 }}>
        {items.length === 0 && (
          <div style={{ padding: 16, fontSize: 12.5, color: "var(--muted)" }}>
            {connections.some((c) => status[c.id]?.state === "connected") ? "No matches." : "Connect to a queue manager to search its queues."}
          </div>
        )}
        {items.map((it, i) => (
          <div key={it.key} className={`menu-item${i === sel ? " active" : ""}`} onMouseEnter={() => setIdx(i)} {...press(it.run, "option", false)} aria-selected={i === sel} style={{ height: 32 }}>
            <Icon name={it.icon} size={15} color="var(--muted)" />
            <span className="mono ellipsis" style={{ fontSize: 12.5 }}>{it.label}</span>
            <span className="ellipsis" style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--faint)" }}>{it.meta}</span>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 14, padding: "8px 16px", borderTop: "1px solid var(--line)", fontSize: 11.5, color: "var(--faint)" }}>
        {connections.map((c) => status[c.id]?.state === "connected" && (
          <span key={c.id} style={{ display: "flex", alignItems: "center", gap: 5 }}><StatusDot state="connected" size={6} />{c.name}</span>
        ))}
        <span style={{ marginLeft: "auto" }}>↑↓ to move · Enter to open</span>
      </div>
    </div>
  );
}
