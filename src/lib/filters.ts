import { CATEGORY_GROUPS, CONFIG, type CategoryGroup } from "../config";
import { addDays, normalizeDate } from "./dates";
import { canonicalStateName, keyOf, zoneOfState } from "./geo";
import type { Row } from "../data/schema";

export type PeriodKind = "7d" | "30d" | "90d" | "since" | "custom";
export type StatusFilter = "verified" | "confirmed";
export type Geography =
  | { type: "nigeria" }
  | { type: "zone"; value: string }
  | { type: "state"; value: string };

export interface Filters {
  period: PeriodKind;
  from: string;
  to: string;
  geography: Geography;
  category: "all" | CategoryGroup;
  status: StatusFilter;
}

export const DEFAULT_FILTERS: Filters = {
  period: "since",
  from: "",
  to: "",
  geography: { type: "nigeria" },
  category: "all",
  status: "verified",
};

const PERIODS: PeriodKind[] = ["7d", "30d", "90d", "since", "custom"];

export function parseFilters(search: string): Filters {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawPeriod = params.get("period") ?? "";
  const period = PERIODS.includes(rawPeriod as PeriodKind) ? (rawPeriod as PeriodKind) : DEFAULT_FILTERS.period;
  const from = normalizeDate(params.get("from") ?? "");
  const to = normalizeDate(params.get("to") ?? "");
  const state = canonicalStateName(params.get("state") ?? "");
  const zone = params.get("zone") ?? "";
  let geography: Geography = { type: "nigeria" };
  if (state) geography = { type: "state", value: state };
  else if (zone) geography = { type: "zone", value: zone };
  const rawCategory = params.get("cat") ?? "all";
  const category = CATEGORY_GROUPS.includes(rawCategory as CategoryGroup)
    ? (rawCategory as CategoryGroup)
    : "all";
  const status: StatusFilter = params.get("status") === "confirmed" ? "confirmed" : "verified";
  return { period, from, to, geography, category, status };
}

export function filtersToParams(filters: Filters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.period !== DEFAULT_FILTERS.period) params.set("period", filters.period);
  if (filters.period === "custom") {
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
  }
  if (filters.geography.type === "state") params.set("state", filters.geography.value);
  if (filters.geography.type === "zone") params.set("zone", filters.geography.value);
  if (filters.category !== "all") params.set("cat", filters.category);
  if (filters.status !== DEFAULT_FILTERS.status) params.set("status", filters.status);
  return params;
}

export function isDefaultFilters(filters: Filters): boolean {
  return (
    filters.period === "since" &&
    filters.geography.type === "nigeria" &&
    filters.category === "all" &&
    filters.status === "verified"
  );
}

/**
 * National scope with no category or status narrowing. Used where the sheet's
 * official aggregates (hist_kpis_daily, and agg_kpis for its 30-day window)
 * are authoritative regardless of the period selection.
 */
export function isNationalUnfiltered(filters: Filters): boolean {
  return (
    filters.geography.type === "nigeria" &&
    filters.category === "all" &&
    filters.status === "verified"
  );
}

export interface ResolvedPeriod {
  from: string;
  to: string;
  label: string;
  shortLabel: string;
}

export function resolvePeriod(filters: Filters, asOf: string): ResolvedPeriod {
  let from: string;
  let to = asOf;
  switch (filters.period) {
    case "7d":
      from = addDays(asOf, -6);
      break;
    case "90d":
      from = addDays(asOf, -89);
      break;
    case "since":
      from = CONFIG.sampleSince;
      break;
    case "custom": {
      from = filters.from || addDays(asOf, -29);
      to = filters.to || asOf;
      if (from > to) [from, to] = [to, from];
      break;
    }
    case "30d":
    default:
      from = addDays(asOf, -29);
      break;
  }
  const labels: Record<PeriodKind, string> = {
    "7d": "Last 7 days",
    "30d": "Last 30 days",
    "90d": "Last 90 days",
    since: "Since 1 Jul 2026",
    custom: "Custom range",
  };
  const short: Record<PeriodKind, string> = {
    "7d": "7 days",
    "30d": "30 days",
    "90d": "90 days",
    since: "since 1 Jul",
    custom: "custom range",
  };
  return { from, to, label: labels[filters.period], shortLabel: short[filters.period] };
}

export interface FilterOptions {
  ignorePeriod?: boolean;
  ignoreGeography?: boolean;
  status?: "all" | StatusFilter;
  since?: string;
  zoneOf?: (state: string) => string;
}

/**
 * "Verified" does not re-verify rows: Election Data is already verified-only.
 * "Confirmed only" narrows those rows to Confirmed or Resolved statuses.
 */
export function statusMatches(status: unknown, filter: "all" | StatusFilter): boolean {
  if (filter === "all" || filter === "verified") return true;
  const value = String(status ?? "").trim().toLowerCase();
  return value === "confirmed" || value === "resolved";
}

export function geographyMatches(
  row: { state?: unknown; zone?: unknown },
  filters: Filters,
  zoneOf: (state: string) => string = zoneOfState,
): boolean {
  if (filters.geography.type === "nigeria") return true;
  if (filters.geography.type === "state") {
    return canonicalStateName(row.state) === filters.geography.value;
  }
  const zone = String(row.zone ?? "").trim() || zoneOf(canonicalStateName(row.state));
  return keyOf(zone) === keyOf(filters.geography.value);
}

export function categoryMatches(row: { category_group?: unknown }, filters: Filters): boolean {
  if (filters.category === "all") return true;
  return keyOf(row.category_group) === keyOf(filters.category);
}

export function filterIncidents(
  rows: Row[],
  filters: Filters,
  asOf: string,
  options: FilterOptions = {},
): Row[] {
  const range = resolvePeriod(filters, asOf);
  const status = options.status ?? filters.status;
  const zoneOf = options.zoneOf ?? zoneOfState;
  return rows.filter((row) => {
    const date = normalizeDate(row.date_lagos);
    if (!options.ignorePeriod) {
      if (!date || date < range.from || date > range.to) return false;
    } else if (options.since) {
      if (!date || date < options.since || date > asOf) return false;
    }
    if (!options.ignoreGeography && !geographyMatches(row, filters, zoneOf)) return false;
    if (!categoryMatches(row, filters)) return false;
    if (!statusMatches(row.status, status)) return false;
    return true;
  });
}

export function filterHeadlines(
  rows: Row[],
  filters: Filters,
  asOf: string,
  options: { ignorePeriod?: boolean; since?: string; zoneOf?: (state: string) => string } = {},
): Row[] {
  const range = resolvePeriod(filters, asOf);
  const zoneOf = options.zoneOf ?? zoneOfState;
  return rows.filter((row) => {
    const date = normalizeDate(row.published_date);
    if (!options.ignorePeriod) {
      if (!date || date < range.from || date > range.to) return false;
    } else if (options.since) {
      if (!date || date < options.since || date > asOf) return false;
    }
    if (filters.geography.type === "nigeria") return true;
    const state = canonicalStateName(row.state);
    if (!state) return false;
    if (filters.geography.type === "state") return state === filters.geography.value;
    return keyOf(zoneOf(state)) === keyOf(filters.geography.value);
  });
}

export function changeWindows(anchor: string): { current: [string, string]; prior: [string, string] } {
  return {
    current: [addDays(anchor, -6), anchor],
    prior: [addDays(anchor, -13), addDays(anchor, -7)],
  };
}

export function inRange(date: string, [from, to]: [string, string]): boolean {
  return date >= from && date <= to;
}

export function incidentTotals(rows: Row[]): {
  incidents: number;
  deaths: number;
  injuries: number;
  states: number;
} {
  const states = new Set<string>();
  let deaths = 0;
  let injuries = 0;
  for (const row of rows) {
    deaths += Number(row.confirmed_deaths) || 0;
    injuries += Number(row.confirmed_injuries) || 0;
    const state = canonicalStateName(row.state);
    if (state) states.add(state);
  }
  return { incidents: rows.length, deaths, injuries, states: states.size };
}
