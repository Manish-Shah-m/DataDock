import { Activity, ChartColumn, FolderTree, Gauge, History, Plug, Settings, SquareTerminal, Table2, Workflow } from "lucide-react";

export const NAV = [
  { href: "/", label: "Overview", icon: Gauge, keywords: "home health status dashboard" },
  { href: "/connections", label: "Connections", icon: Plug, keywords: "databases connect add credentials" },
  { href: "/explorer", label: "Database Explorer", icon: FolderTree, keywords: "tables schemas collections browse structure" },
  { href: "/data", label: "Data Editor", icon: Table2, keywords: "records rows edit crud grid" },
  { href: "/query", label: "Query Studio", icon: SquareTerminal, keywords: "sql mongo editor run" },
  { href: "/schema", label: "Schema Designer", icon: Workflow, keywords: "diagram er relationships ddl" },
  { href: "/visualize", label: "Data Visualization", icon: ChartColumn, keywords: "charts dashboards analytics" },
  { href: "/activity", label: "Activity & History", icon: History, keywords: "queries audit log saved" },
  { href: "/settings", label: "Settings", icon: Settings, keywords: "profile workspace members theme" },
] as const;

export const NAV_ICON_ACTIVITY = Activity;
