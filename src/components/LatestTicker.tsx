import { useMemo, useState } from "preact/hooks";
import type { Dataset } from "../data/source";
import { tabRows } from "../data/source";
import type { Row } from "../data/schema";
import { formatDayShort, normalizeDate } from "../lib/dates";
import { number } from "../lib/format";
import { canonicalStateName } from "../lib/geo";

type TickerTone = "critical" | "alert" | "info";

interface TickerItem {
  key: string;
  tone: TickerTone;
  status: string;
  text: string;
  state: string;
  date: string;
}

const MAX_ITEMS = 5;

function toneFor(deaths: number, categoryGroup: string): TickerTone {
  if (deaths > 0) return "critical";
  const group = categoryGroup.trim().toLowerCase();
  if (group === "violence" || group === "intimidation") return "alert";
  return "info";
}

function place(row: Row): string {
  const state = canonicalStateName(String(row.state ?? ""));
  const lga = String(row.lga ?? "").trim();
  if (!lga || lga.toLowerCase() === "not recorded") return state || "State not recorded";
  return state ? `${lga}, ${state}` : lga;
}

function toll(row: Row): string {
  const deaths = Number(row.confirmed_deaths) || 0;
  const injuries = Number(row.confirmed_injuries) || 0;
  const parts: string[] = [];
  if (deaths > 0) parts.push(`${number(deaths)} death${deaths === 1 ? "" : "s"}`);
  if (injuries > 0) parts.push(`${number(injuries)} injured`);
  return parts.join(", ");
}

function sentenceFor(row: Row): string {
  const what = String(row.category ?? "").trim() || "Incident";
  const where = place(row);
  const date = formatDayShort(String(row.date_lagos ?? ""));
  const harm = toll(row);
  return `${what} in ${where}${date ? ` on ${date}` : ""}${harm ? ` — ${harm}` : ""}`;
}

function itemFor(row: Row): TickerItem | null {
  const date = normalizeDate(row.date_lagos);
  if (!date) return null;
  const deaths = Number(row.confirmed_deaths) || 0;
  return {
    key: String(row.incident_id ?? `${row.date_lagos}-${row.state}`),
    tone: toneFor(deaths, String(row.category_group ?? "")),
    status: String(row.status ?? "").trim() || "Verified",
    text: sentenceFor(row),
    state: canonicalStateName(String(row.state ?? "")),
    date,
  };
}

export function LatestTicker({
  dataset,
  onSelectState,
}: {
  dataset: Dataset;
  onSelectState: (state: string) => void;
}) {
  const items = useMemo(() => {
    const rows = tabRows(dataset, "incidents");
    return rows
      .map(itemFor)
      .filter((item): item is TickerItem => item !== null)
      .sort((a, b) => (a.date === b.date ? b.key.localeCompare(a.key) : b.date.localeCompare(a.date)))
      .slice(0, MAX_ITEMS);
  }, [dataset]);

  const [paused, setPaused] = useState(false);
  if (items.length === 0) return null;

  const renderItems = (hidden: boolean) => (
    <div className={`ticker-sequence${hidden ? " ticker-echo" : ""}`} aria-hidden={hidden ? "true" : undefined}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          className={`ticker-item ticker-${item.tone}`}
          onClick={() => item.state && onSelectState(item.state)}
          title={`Open ${item.state || "state"} page`}
        >
          <span className={`ticker-status ticker-status-${item.tone}`}>{item.status}</span>
          <span className="ticker-text">{item.text}</span>
        </button>
      ))}
    </div>
  );

  return (
    <section
      className={`latest-ticker${paused ? " is-paused" : ""}`}
      aria-label="Latest verified incident updates"
      data-testid="latest-ticker"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusIn={() => setPaused(true)}
      onFocusOut={() => setPaused(false)}
    >
      <div className="ticker-inner">
        <span className="ticker-label">
          <span className="ticker-pulse" aria-hidden="true" />
          Latest verified updates
        </span>
        <div className="ticker-viewport">
          <div className="ticker-track">
            {renderItems(false)}
            {renderItems(true)}
          </div>
        </div>
      </div>
    </section>
  );
}
