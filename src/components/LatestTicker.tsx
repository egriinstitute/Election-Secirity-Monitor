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
  url: string;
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
  const zone = String(row.zone ?? "").trim();
  const lga = String(row.lga ?? "").trim();
  const base = state || "State not recorded";
  if (!lga || lga.toLowerCase() === "not recorded") {
    return zone ? `${base} (${zone})` : base;
  }
  return state ? `${lga}, ${state}${zone ? ` (${zone})` : ""}` : lga;
}

function toll(row: Row): string {
  const deaths = Number(row.confirmed_deaths) || 0;
  const injuries = Number(row.confirmed_injuries) || 0;
  if (deaths > 0 && injuries > 0) return `${number(deaths)} death${deaths === 1 ? "" : "s"}, ${number(injuries)} injured`;
  if (deaths > 0) return `${number(deaths)} death${deaths === 1 ? "" : "s"} confirmed, no reported injuries`;
  if (injuries > 0) return `${number(injuries)} injured, no confirmed deaths`;
  return "no confirmed deaths or injuries";
}

function sentenceFor(row: Row): string {
  const summary = String(row.public_summary ?? "").trim();
  if (summary) return summary;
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
    url: String(row.public_source_url ?? "").trim(),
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
      {items.map((item) =>
        item.url ? (
          <a
            key={item.key}
            className={`ticker-item ticker-${item.tone}`}
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Open the published source article"
          >
            <span className={`ticker-status ticker-status-${item.tone}`}>{item.status}</span>
            <span className="ticker-text">{item.text}</span>
            <span className="ticker-ext" aria-hidden="true">
              ↗
            </span>
          </a>
        ) : (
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
        ),
      )}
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
