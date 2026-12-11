import {
  ChefHat,
  CreditCard,
  Database,
  History,
  KeyRound,
  LayoutDashboard,
  List,
  RefreshCw,
  Settings,
  Terminal,
  Upload,
  Usb,
  Wrench,
} from "lucide-react";

import type { AppInfo, Page, SessionState } from "../types";

type Props = {
  page: Page;
  onNavigate: (page: Page) => void;
  session: SessionState | null;
  appInfo: AppInfo | null;
  t: (key: string) => string;
  expert: boolean;
};

const items: Array<{ page: Page; icon: typeof LayoutDashboard; key: string }> = [
  { page: "device", icon: LayoutDashboard, key: "nav.device" },
  { page: "console", icon: Terminal, key: "nav.console" },
  { page: "commands", icon: List, key: "nav.commands" },
  { page: "library", icon: Database, key: "nav.library" },
  { page: "cards", icon: CreditCard, key: "nav.cards" },
  { page: "dictionaries", icon: KeyRound, key: "nav.dictionaries" },
  { page: "recipes", icon: ChefHat, key: "nav.recipes" },
  { page: "write", icon: Upload, key: "nav.write" },
  { page: "tools", icon: Wrench, key: "nav.tools" },
  { page: "updates", icon: RefreshCw, key: "nav.updates" },
  { page: "operations", icon: History, key: "nav.operations" },
  { page: "settings", icon: Settings, key: "nav.settings" },
];

export default function Sidebar({
  page,
  onNavigate,
  session,
  appInfo,
  t,
  expert,
}: Props) {
  const visibleItems = expert
    ? items
    : items.filter(
        (item) => item.page !== "commands" && item.page !== "operations",
      );
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">PS</div>
        <div className="brand-text">
          <strong>Proxmark</strong>
          <span>Studio</span>
        </div>
      </div>

      <nav className="nav">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.page}
              className={`nav-item ${page === item.page ? "active" : ""}`}
              onClick={() => onNavigate(item.page)}
              type="button"
            >
              <Icon size={18} />
              <span>{t(item.key)}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <div
          className={`connection-card ${
            session ? (session.status === "offline" ? "warning" : "online") : ""
          }`}
        >
          <div className="connection-row">
            <span
              className={`status-dot ${
                session ? (session.status === "offline" ? "warning" : "online") : ""
              }`}
            />
            <span>
              {session
                ? session.status === "offline"
                  ? t("status.offline")
                  : t("status.connected")
                : t("status.disconnected")}
            </span>
          </div>
          <div className="connection-detail">
            <Usb size={13} />
            <span>
              {session
                ? session.port || t("device.portAuto")
                : t("status.disconnected")}
            </span>
          </div>
        </div>
        <div className="version-line">
          {t("app.version")} {appInfo?.version ?? "0.3.0"}
        </div>
      </div>
    </aside>
  );
}
