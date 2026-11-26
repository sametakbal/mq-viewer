import { activeTabOf, connOf, useApp, type BrowseState, type ConnStatus } from "../state";
import { clock, tlsLabel } from "../lib/format";
import { Icon } from "./ui";

type Tab = ReturnType<typeof activeTabOf>;
type Conn = NonNullable<ReturnType<typeof connOf>>;
type Status = ConnStatus | undefined;
type Browse = BrowseState | undefined;

/** Host, channel, queue manager and TLS of the connection in focus. */
function connItems(conn: Conn, st: Status) {
  const items = [{ icon: "ph-hard-drives", t: `${conn.host}:${conn.port}` }, { icon: "ph-plugs-connected", t: conn.channel }, { icon: "ph-database", t: st?.info?.qmgr ?? conn.qmgr }];
  if (st?.state === "connected" && st.info?.tlsProtocol) {
    items.push({ icon: "ph-lock-simple", t: [tlsLabel(st.info.tlsProtocol), st.info.tlsCipher].filter(Boolean).join(" · ") });
  } else if (conn.tls.enabled) {
    items.push({ icon: "ph-lock-simple", t: `TLS · ${conn.tls.cipher}` });
  }
  return items;
}

/** The status dot, the state text on the left and the freshness text on the right. */
function connState(conn: Conn, st: Status, tab: Tab, b: Browse, interval: number) {
  switch (st?.state) {
    case "connected": {
      let right = `Connected in ${st.info?.elapsedMs ?? "—"} ms`;
      if (b?.browsedAt) {
        const auto = b.auto && interval ? `auto ${interval}s` : "auto off";
        right = `Last refresh ${clock(b.browsedAt)} · ${auto}`;
      } else if (st.queuesAt) right = `Queues refreshed ${clock(st.queuesAt)}`;
      return { dot: "var(--ok)", state: "Connected", right };
    }
    case "connecting":
      return { dot: "var(--warn)", state: "Connecting…", right: tab?.queue ? `Opening ${tab.queue}` : `Opening ${conn.qmgr}` };
    case "error":
      return {
        dot: "var(--err)",
        state: `Disconnected · MQRC ${st.error?.code || st.error?.name}`,
        right: st.lastAttempt ? `Last attempt ${clock(st.lastAttempt)}` : "",
      };
    default:
      return { dot: "var(--faint)", state: "Disconnected", right: "" };
  }
}

export default function StatusBar() {
  const tab = useApp(activeTabOf);
  const conn = useApp((s) => connOf(s, tab?.connId ?? s.focusConn));
  const st = useApp((s) => (conn ? s.status[conn.id] : undefined));
  const b = useApp((s) => (tab ? s.browse[tab.id] : undefined));
  const interval = useApp((s) => s.settings.refreshInterval);

  const items = conn ? connItems(conn, st) : [];
  const { dot, state, right } = conn
    ? connState(conn, st, tab, b, interval)
    : { dot: "var(--faint)", state: "No active connection", right: `mq-viewer ${__APP_VERSION__}` };

  return (
    <div className="mono" style={{ height: 26, flex: "none", display: "flex", alignItems: "center", gap: 16, padding: "0 12px", background: "var(--chrome)", borderTop: "1px solid var(--line)", fontSize: 11, color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden" }}>
      <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text)" }}>
        <span style={{ width: 7, height: 7, borderRadius: "50%", background: dot }} />{state}
      </span>
      {items.map((it) => (
        <span key={it.icon} style={{ display: "flex", alignItems: "center", gap: 5 }}><Icon name={it.icon} size={12} color="var(--faint)" />{it.t}</span>
      ))}
      <div className="spacer" />
      <span>{right}</span>
    </div>
  );
}
