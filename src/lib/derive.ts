import { CATEGORY_GROUPS, CONFIG, type CategoryGroup, type RiskLevel } from "../config";
import type { Row } from "../data/schema";
import {
  addDays,
  diffDays,
  formatMonthShort,
  mondayOf,
  monthKey,
  normalizeDate,
  formatMonth,
} from "./dates";
import {
  changeWindows,
  filterIncidents,
  geographyMatches,
  inRange,
  incidentTotals,
  isNationalUnfiltered,
  resolvePeriod,
  type Filters,
} from "./filters";
import { canonicalStateName, lgaKey, STATES, ZONE_BY_STATE, ZONES, zoneOfState } from "./geo";
import { ols, type OlsResult } from "./ols";
import { riskLevel } from "./format";

const str = (row: Row, key: string): string => String(row[key] ?? "").trim();
const num = (row: Row, key: string): number => Number(row[key]) || 0;

export interface WeekPoint {
  week_start: string;
  incidents: number;
  deaths: number;
  ma4: number;
}

export function weekStarts(from: string, to: string): string[] {
  const start = mondayOf(from);
  const end = mondayOf(to);
  const weeks: string[] = [];
  for (let week = start; week <= end; week = addDays(week, 7)) weeks.push(week);
  return weeks;
}

export function weeklySeries(rows: Row[], from: string, to: string): WeekPoint[] {
  const weeks = weekStarts(from, to);
  const counts = new Map<string, { incidents: number; deaths: number }>();
  for (const week of weeks) counts.set(week, { incidents: 0, deaths: 0 });
  for (const row of rows) {
    const date = normalizeDate(row.date_lagos);
    if (!date) continue;
    const week = normalizeDate(row.week_start) || mondayOf(date);
    const entry = counts.get(week);
    if (!entry) continue;
    entry.incidents += 1;
    entry.deaths += num(row, "confirmed_deaths");
  }
  return weeks.map((week, index) => {
    const entry = counts.get(week) as { incidents: number; deaths: number };
    const window = weeks.slice(Math.max(0, index - 3), index + 1);
    const ma4 =
      window.reduce((sum, w) => sum + (counts.get(w)?.incidents ?? 0), 0) / Math.max(1, window.length);
    return {
      week_start: week,
      incidents: entry.incidents,
      deaths: entry.deaths,
      ma4: Math.round(ma4 * 100) / 100,
    };
  });
}

export interface CumulativePoint {
  week_start: string;
  incidents: number;
  deaths: number;
}

export function cumulativeSeries(rows: Row[], from: string, to: string): CumulativePoint[] {
  const weeks = weekStarts(from, to);
  const counts = new Map<string, { incidents: number; deaths: number }>();
  for (const week of weeks) counts.set(week, { incidents: 0, deaths: 0 });
  for (const row of rows) {
    const date = normalizeDate(row.date_lagos);
    if (!date) continue;
    const week = normalizeDate(row.week_start) || mondayOf(date);
    const entry = counts.get(week);
    if (!entry) continue;
    entry.incidents += 1;
    entry.deaths += num(row, "confirmed_deaths");
  }
  let incidents = 0;
  let deaths = 0;
  return weeks.map((week) => {
    const entry = counts.get(week) as { incidents: number; deaths: number };
    incidents += entry.incidents;
    deaths += entry.deaths;
    return { week_start: week, incidents, deaths };
  });
}

export interface CategoryCount {
  category: string;
  count: number;
  deaths: number;
}

export function categoryCounts(rows: Row[]): CategoryCount[] {
  const map = new Map<string, CategoryCount>();
  for (const row of rows) {
    const category = str(row, "category") || "Other";
    const entry = map.get(category) ?? { category, count: 0, deaths: 0 };
    entry.count += 1;
    entry.deaths += num(row, "confirmed_deaths");
    map.set(category, entry);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

export function deathsByCategory(rows: Row[]): CategoryCount[] {
  return categoryCounts(rows)
    .filter((row) => row.deaths > 0)
    .sort((a, b) => b.deaths - a.deaths || a.category.localeCompare(b.category));
}

/** Main-label aggregation: groups incidents by category_group. */
export function categoryGroupCounts(rows: Row[]): CategoryCount[] {
  const map = new Map<string, CategoryCount>();
  for (const row of rows) {
    const category = str(row, "category_group") || "Other";
    const entry = map.get(category) ?? { category, count: 0, deaths: 0 };
    entry.count += 1;
    entry.deaths += num(row, "confirmed_deaths");
    map.set(category, entry);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

export function deathsByCategoryGroup(rows: Row[]): CategoryCount[] {
  return categoryGroupCounts(rows)
    .filter((row) => row.deaths > 0)
    .sort((a, b) => b.deaths - a.deaths || a.category.localeCompare(b.category));
}

export interface CategoryDetailCount {
  group: string;
  category: string;
  count: number;
  deaths: number;
}

export function categoryDetailCounts(rows: Row[]): CategoryDetailCount[] {
  const map = new Map<string, CategoryDetailCount>();
  for (const row of rows) {
    const group = str(row, "category_group") || "Other";
    const category = str(row, "category") || "Other";
    const key = `${group}|${category}`;
    const entry = map.get(key) ?? { group, category, count: 0, deaths: 0 };
    entry.count += 1;
    entry.deaths += num(row, "confirmed_deaths");
    map.set(key, entry);
  }
  return [...map.values()].sort(
    (a, b) => a.group.localeCompare(b.group) || b.count - a.count || a.category.localeCompare(b.category),
  );
}

export interface MonthMixRow {
  month: string;
  label: string;
  toDate: boolean;
  total: number;
  values: Record<CategoryGroup, number>;
}

function emptyGroups(): Record<CategoryGroup, number> {
  return { Violence: 0, Intimidation: 0, Misconduct: 0, Information: 0, Other: 0 };
}

export function categoryMixByMonth(rows: Row[], from: string, to: string, asOf: string): MonthMixRow[] {
  const months: string[] = [];
  const start = new Date(`${monthKey(from)}-15T12:00:00Z`);
  const end = new Date(`${monthKey(to)}-15T12:00:00Z`);
  for (let date = start; date <= end; date = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 15))) {
    months.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  const map = new Map<string, MonthMixRow>();
  for (const month of months) {
    map.set(month, { month, label: formatMonthShort(month), toDate: month === monthKey(asOf), total: 0, values: emptyGroups() });
  }
  for (const row of rows) {
    const date = normalizeDate(row.date_lagos);
    if (!date) continue;
    const month = monthKey(date);
    const entry = map.get(month);
    if (!entry) continue;
    const group = str(row, "category_group") as CategoryGroup;
    if (!CATEGORY_GROUPS.includes(group)) continue;
    entry.values[group] += 1;
    entry.total += 1;
  }
  return months.map((month) => map.get(month) as MonthMixRow);
}

export interface ZoneCategoryRow {
  zone: string;
  total: number;
  values: Record<CategoryGroup, number>;
}

export function zoneCategoryMatrix(rows: Row[]): ZoneCategoryRow[] {
  const map = new Map<string, ZoneCategoryRow>();
  for (const zone of ZONES) map.set(zone, { zone, total: 0, values: emptyGroups() });
  for (const row of rows) {
    const zone = str(row, "zone") || zoneOfState(row.state);
    const entry = map.get(zone);
    if (!entry) continue;
    const group = str(row, "category_group") as CategoryGroup;
    if (!CATEGORY_GROUPS.includes(group)) continue;
    entry.values[group] += 1;
    entry.total += 1;
  }
  return [...map.values()];
}

export interface StateRankingRow {
  state: string;
  zone: string;
  risk: RiskLevel;
  riskApprovedDate: string;
  verified: number;
  last30: number;
  deaths: number;
}

/**
 * Ranks states from an already scope-filtered set of incident rows (period
 * intentionally ignored, so "Verified" covers the full data window and
 * "30 days" is the trailing 30-day slice). Risk comes only from agg_state.
 */
export function stateRanking(
  rows: Row[],
  stateAgg: Row[],
  asOf: string,
  scope?: string[],
): StateRankingRow[] {
  const last30From = addDays(asOf, -29);
  const riskMap = new Map(
    stateAgg.map((row) => [
      canonicalStateName(row.state),
      { risk: riskLevel(row.risk_level), approved: normalizeDate(row.risk_approved_date) },
    ]),
  );
  const states = scope ?? STATES.map((state) => state.name);
  return states
    .map((state) => {
      const stateRows = rows.filter((row) => canonicalStateName(row.state) === state);
      const info = riskMap.get(state);
      return {
        state,
        zone: ZONE_BY_STATE.get(state) ?? "",
        risk: info?.risk ?? "Not assessed",
        riskApprovedDate: info?.approved ?? "",
        verified: stateRows.length,
        last30: stateRows.filter((row) => {
          const date = normalizeDate(row.date_lagos);
          return date >= last30From && date <= asOf;
        }).length,
        deaths: stateRows.reduce((sum, row) => sum + num(row, "confirmed_deaths"), 0),
      };
    })
    .sort((a, b) => b.verified - a.verified || b.deaths - a.deaths || a.state.localeCompare(b.state));
}

export type SortKey = "state" | "zone" | "risk" | "verified" | "last30" | "deaths";

const RISK_ORDER: Record<string, number> = {
  "Not assessed": 0,
  Low: 1,
  Medium: 2,
  "Medium-High": 3,
  High: 4,
  Critical: 5,
};

export function sortStateRanking(rows: StateRankingRow[], key: SortKey, direction: "asc" | "desc"): StateRankingRow[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "risk") return ((RISK_ORDER[a.risk] ?? 0) - (RISK_ORDER[b.risk] ?? 0)) * factor;
    if (key === "verified" || key === "last30" || key === "deaths") return (a[key] - b[key]) * factor;
    return a[key].localeCompare(b[key]) * factor;
  });
}

export function zoneTotals(rows: Row[]): { zone: string; count: number }[] {
  const map = new Map<string, number>(ZONES.map((zone) => [zone, 0]));
  for (const row of rows) {
    const zone = str(row, "zone") || zoneOfState(row.state);
    if (!map.has(zone)) continue;
    map.set(zone, (map.get(zone) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([zone, count]) => ({ zone, count }))
    .sort((a, b) => b.count - a.count || ZONES.indexOf(a.zone) - ZONES.indexOf(b.zone));
}

export interface LgaSeriesRow {
  lga: string;
  key: string;
  incidents: number;
  deaths: number;
  recorded: boolean;
}

export function lgaSeries(
  rows: Row[],
  geoLgas: string[],
): { rows: LgaSeriesRow[]; affected: number; total: number; unmatched: string[] } {
  const geoMap = new Map(geoLgas.map((lga) => [lgaKey(lga), lga]));
  const map = new Map<string, LgaSeriesRow>();
  const unmatched = new Set<string>();
  for (const row of rows) {
    const raw = str(row, "lga");
    const key = lgaKey(raw);
    const notRecorded = !raw || key === "notrecorded";
    const mapKey = notRecorded ? "__notrecorded__" : key;
    const recorded = !notRecorded && geoMap.has(key);
    if (!notRecorded && !recorded) unmatched.add(raw);
    const lga = notRecorded ? "Not recorded" : geoMap.get(key) ?? raw;
    const entry = map.get(mapKey) ?? { lga, key: mapKey, incidents: 0, deaths: 0, recorded };
    entry.incidents += 1;
    entry.deaths += num(row, "confirmed_deaths");
    map.set(mapKey, entry);
  }
  const values = [...map.values()].sort((a, b) => {
    if (a.key === "__notrecorded__") return 1;
    if (b.key === "__notrecorded__") return -1;
    return b.incidents - a.incidents || a.lga.localeCompare(b.lga);
  });
  const affected = values.filter((row) => row.recorded && row.incidents > 0).length;
  return { rows: values, affected, total: geoLgas.length, unmatched: [...unmatched] };
}

export function topStates(rows: Row[], limit = 6): { state: string; count: number }[] {
  const map = new Map<string, number>();
  for (const row of rows) {
    const state = canonicalStateName(row.state);
    if (!state) continue;
    map.set(state, (map.get(state) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([state, count]) => ({ state, count }))
    .sort((a, b) => b.count - a.count || a.state.localeCompare(b.state))
    .slice(0, limit);
}

export interface Concentration {
  top5Share: number;
  violentShare: number;
  deathsPerIncident: number;
  total: number;
}

export function concentration(rows: Row[]): Concentration {
  const total = rows.length;
  if (!total) return { top5Share: 0, violentShare: 0, deathsPerIncident: 0, total: 0 };
  const stateCounts = new Map<string, number>();
  let violent = 0;
  let deaths = 0;
  for (const row of rows) {
    const state = canonicalStateName(row.state);
    stateCounts.set(state, (stateCounts.get(state) ?? 0) + 1);
    if (str(row, "category_group") === "Violence") violent += 1;
    deaths += num(row, "confirmed_deaths");
  }
  const top5 = [...stateCounts.values()]
    .sort((a, b) => b - a)
    .slice(0, 5)
    .reduce((sum, value) => sum + value, 0);
  return {
    top5Share: top5 / total,
    violentShare: violent / total,
    deathsPerIncident: deaths / total,
    total,
  };
}

export interface TrendResult {
  result: OlsResult;
  weeks: number;
  weeksWithData: number;
}

export function weeklyTrend(points: WeekPoint[]): TrendResult | null {
  const weeksWithData = points.filter((point) => point.incidents > 0).length;
  if (points.length < 8 || weeksWithData < 8) return null;
  const result = ols(points.map((point, index) => ({ x: index, y: point.incidents })));
  if (!result) return null;
  return { result, weeks: points.length, weeksWithData };
}

export function pollBuckets(rows: Row[], pollDate: string): { label: string; count: number }[] {
  const buckets = [
    { label: "150+", count: 0 },
    { label: "121–150", count: 0 },
    { label: "91–120", count: 0 },
    { label: "61–90", count: 0 },
    { label: "31–60", count: 0 },
    { label: "0–30", count: 0 },
  ];
  let after = 0;
  for (const row of rows) {
    const date = normalizeDate(row.date_lagos);
    if (!date) continue;
    const days = diffDays(date, pollDate);
    if (days < 0) after += 1;
    else if (days > 150) (buckets[0] as { count: number }).count += 1;
    else if (days > 120) (buckets[1] as { count: number }).count += 1;
    else if (days > 90) (buckets[2] as { count: number }).count += 1;
    else if (days > 60) (buckets[3] as { count: number }).count += 1;
    else if (days > 30) (buckets[4] as { count: number }).count += 1;
    else (buckets[5] as { count: number }).count += 1;
  }
  if (after > 0) buckets.push({ label: "After poll", count: after });
  return buckets;
}

export interface IncreaseRow {
  state: string;
  current: number;
  prior: number;
  change: number;
}

export function biggestIncreases(rows: Row[], asOf: string, limit = 7): IncreaseRow[] {
  const current: [string, string] = [addDays(asOf, -29), asOf];
  const prior: [string, string] = [addDays(asOf, -59), addDays(asOf, -30)];
  const map = new Map<string, IncreaseRow>();
  for (const row of rows) {
    const state = canonicalStateName(row.state);
    if (!state) continue;
    const date = normalizeDate(row.date_lagos);
    if (!inRange(date, current) && !inRange(date, prior)) continue;
    const entry = map.get(state) ?? { state, current: 0, prior: 0, change: 0 };
    if (inRange(date, current)) entry.current += 1;
    else entry.prior += 1;
    map.set(state, entry);
  }
  return [...map.values()]
    .map((row) => ({ ...row, change: row.current - row.prior }))
    .sort((a, b) => b.change - a.change || b.current - a.current || a.state.localeCompare(b.state))
    .slice(0, limit);
}

export interface KpiValue {
  value: number;
  change: number | null;
}

export interface KpiSparklines {
  incidents: number[];
  deaths: number[];
  injuries: number[];
  states: number[];
  highCritical: number[];
}

export interface KpiSet {
  incidents: KpiValue;
  deaths: KpiValue;
  injuries: KpiValue;
  states: KpiValue;
  highCritical: KpiValue;
  sparklines: KpiSparklines;
  official: boolean;
  mismatch: boolean;
}

const SPARK_DAYS = 14;

function sparkDates(anchor: string): string[] {
  return Array.from({ length: SPARK_DAYS }, (_, index) => addDays(anchor, -(SPARK_DAYS - 1 - index)));
}

function sparklinesFromHist(rows: Row[], anchor: string): KpiSparklines | null {
  const dates = sparkDates(anchor);
  const map = new Map<string, Row>();
  for (const row of rows) {
    const date = normalizeDate(row.date);
    if (date) map.set(date, row);
  }
  if (dates.filter((date) => map.has(date)).length < 7) return null;
  const series = (key: string) =>
    dates.map((date) => {
      const row = map.get(date);
      return row ? num(row, key) : 0;
    });
  return {
    incidents: series("verified_incidents"),
    deaths: series("confirmed_deaths"),
    injuries: series("confirmed_injuries"),
    states: series("states_affected"),
    highCritical: series("high_critical_states"),
  };
}

function dailySparklines(rows: Row[], dates: string[]): Omit<KpiSparklines, "highCritical"> {
  const incidents: number[] = [];
  const deaths: number[] = [];
  const injuries: number[] = [];
  const states: number[] = [];
  for (const date of dates) {
    const dayRows = rows.filter((row) => normalizeDate(row.date_lagos) === date);
    incidents.push(dayRows.length);
    deaths.push(dayRows.reduce((sum, row) => sum + num(row, "confirmed_deaths"), 0));
    injuries.push(dayRows.reduce((sum, row) => sum + num(row, "confirmed_injuries"), 0));
    const affected = new Set<string>();
    for (const row of dayRows) {
      const state = canonicalStateName(row.state);
      if (state) affected.add(state);
    }
    states.push(affected.size);
  }
  return { incidents, deaths, injuries, states };
}

function highCriticalSparkline(riskHistory: Row[], scope: Set<string>, dates: string[]): number[] {
  const events = new Map<string, { date: string; high: boolean }[]>();
  for (const row of riskHistory) {
    const state = canonicalStateName(row.state);
    const date = normalizeDate(row.approved_date);
    if (!state || !date || !scope.has(state)) continue;
    const entry = events.get(state) ?? [];
    entry.push({ date, high: ["High", "Critical"].includes(riskLevel(row.risk_level)) });
    events.set(state, entry);
  }
  if (events.size === 0) return [];
  for (const entry of events.values()) entry.sort((a, b) => a.date.localeCompare(b.date));
  return dates.map((date) => {
    let count = 0;
    for (const entry of events.values()) {
      let high = false;
      for (const event of entry) {
        if (event.date <= date) high = event.high;
        else break;
      }
      if (high) count += 1;
    }
    return count;
  });
}

export function stateScope(filters: Filters): string[] {
  const geography = filters.geography;
  if (geography.type === "state") return [geography.value];
  if (geography.type === "zone") {
    return STATES.filter((state) => state.zone === geography.value).map((state) => state.name);
  }
  return STATES.map((state) => state.name);
}

function officialKpiMap(rows: Row[]): Map<string, { value: number; change: number | null }> {
  const map = new Map<string, { value: number; change: number | null }>();
  for (const row of rows) {
    const rawChange = row.change_7d;
    const change =
      rawChange === null || rawChange === undefined || String(rawChange).trim() === ""
        ? null
        : Number(rawChange);
    map.set(str(row, "metric"), {
      value: num(row, "value"),
      change: change === null || !Number.isFinite(change) ? null : change,
    });
  }
  return map;
}

function sumHist(rows: Row[], key: string, window: [string, string]): number {
  return rows.reduce((sum, row) => {
    const date = normalizeDate(row.date);
    return inRange(date, window) ? sum + num(row, key) : sum;
  }, 0);
}

function latestRiskByState(riskHistory: Row[]): Map<string, { level: RiskLevel; date: string }> {
  const map = new Map<string, { level: RiskLevel; date: string }>();
  for (const row of riskHistory) {
    const state = canonicalStateName(row.state);
    const date = normalizeDate(row.approved_date);
    if (!state || !date) continue;
    const current = map.get(state);
    if (!current || date > current.date) map.set(state, { level: riskLevel(row.risk_level), date });
  }
  return map;
}

export function computeKpis(opts: {
  incidents: Row[];
  stateAgg: Row[];
  riskHistory: Row[];
  histKpis: Row[];
  aggKpis: Row[];
  filters: Filters;
  asOf: string;
}): KpiSet {
  const { incidents, stateAgg, riskHistory, histKpis, aggKpis, filters, asOf } = opts;
  const range = resolvePeriod(filters, asOf);
  const periodRows = filterIncidents(incidents, filters, asOf);
  const totals = incidentTotals(periodRows);
  const scope = stateScope(filters);
  const scopeSet = new Set(scope);
  const highCriticalValue = stateAgg.filter(
    (row) =>
      scopeSet.has(canonicalStateName(row.state)) && ["High", "Critical"].includes(riskLevel(row.risk_level)),
  ).length;

  const anchor = range.to;
  const windows = changeWindows(anchor);
  const baseRows = filterIncidents(incidents, filters, anchor, { ignorePeriod: true });
  const inWindow = (date: string, window: [string, string]) => inRange(date, window);
  const currentRows = baseRows.filter((row) => inWindow(normalizeDate(row.date_lagos), windows.current));
  const priorRows = baseRows.filter((row) => inWindow(normalizeDate(row.date_lagos), windows.prior));
  const currentTotals = incidentTotals(currentRows);
  const priorTotals = incidentTotals(priorRows);

  const useHist = isNationalUnfiltered(filters);
  const histHasRows = histKpis.length > 0;
  const incidentsChange = useHist && histHasRows
    ? sumHist(histKpis, "verified_incidents", windows.current) - sumHist(histKpis, "verified_incidents", windows.prior)
    : currentTotals.incidents - priorTotals.incidents;
  const deathsChange = useHist && histHasRows
    ? sumHist(histKpis, "confirmed_deaths", windows.current) - sumHist(histKpis, "confirmed_deaths", windows.prior)
    : currentTotals.deaths - priorTotals.deaths;
  const injuriesChange = useHist && histHasRows
    ? sumHist(histKpis, "confirmed_injuries", windows.current) - sumHist(histKpis, "confirmed_injuries", windows.prior)
    : currentTotals.injuries - priorTotals.injuries;

  const latestRisk = latestRiskByState(riskHistory);
  let highCriticalChange = 0;
  for (const [state, info] of latestRisk) {
    if (!scopeSet.has(state)) continue;
    if (["High", "Critical"].includes(info.level) && inWindow(info.date, windows.current)) highCriticalChange += 1;
  }

  const dates = sparkDates(anchor);
  const histSpark = useHist && histHasRows ? sparklinesFromHist(histKpis, anchor) : null;
  const sparklines: KpiSparklines = histSpark ?? {
    ...dailySparklines(baseRows, dates),
    highCritical: highCriticalSparkline(riskHistory, scopeSet, dates),
  };

  const computed: KpiSet = {
    incidents: { value: totals.incidents, change: incidentsChange },
    deaths: { value: totals.deaths, change: deathsChange },
    injuries: { value: totals.injuries, change: injuriesChange },
    states: { value: totals.states, change: currentTotals.states - priorTotals.states },
    highCritical: { value: highCriticalValue, change: highCriticalChange },
    sparklines,
    official: false,
    mismatch: false,
  };

  // agg_kpis carries the sheet's 30-day window figures, so the official
  // comparison and fallback only apply when the period really is Last 30 days.
  if (filters.period === "30d" && isNationalUnfiltered(filters)) {
    const official = officialKpiMap(aggKpis);
    const keys: [keyof KpiSet, string][] = [
      ["incidents", "verified_incidents"],
      ["deaths", "confirmed_deaths"],
      ["injuries", "confirmed_injuries"],
      ["states", "states_affected"],
      ["highCritical", "high_critical_states"],
    ];
    const present = keys.filter(([, metric]) => official.has(metric));
    const mismatch = present.some(([key, metric]) => {
      const entry = computed[key];
      const expected = official.get(metric) as { value: number; change: number | null };
      return typeof entry === "object" && "value" in entry && entry.value !== expected.value;
    });
    if (mismatch) {
      console.warn(
        "[EGRI] Browser totals do not match agg_kpis; showing the official sheet figures in the KPI cards.",
      );
      computed.official = true;
      computed.mismatch = true;
    }
    // On default filters the official agg_kpis value and change_7d (which may be
    // blank/null until history exists) are authoritative.
    for (const [key, metric] of present) {
      const expected = official.get(metric) as { value: number; change: number | null };
      const entry = computed[key];
      if (typeof entry === "object" && "value" in entry) {
        entry.value = expected.value;
        entry.change = expected.change;
      }
    }
  }

  return computed;
}

export interface TermRow {
  term: string;
  theme: string;
  mentions: number;
  change?: number;
}

export function countTerms(rows: Row[], refThemes: Row[]): TermRow[] {
  const map = new Map<string, TermRow>();
  for (const row of refThemes) {
    const term = str(row, "term");
    if (!term) continue;
    map.set(term, { term, theme: str(row, "theme") || "Other", mentions: 0 });
  }
  for (const headline of rows) {
    const title = str(headline, "title").toLowerCase();
    for (const entry of map.values()) {
      const needle = entry.term.toLowerCase();
      const count = title.split(needle).length - 1;
      entry.mentions += count;
    }
  }
  return [...map.values()].filter((entry) => entry.mentions > 0).sort((a, b) => b.mentions - a.mentions);
}

export function risingTerms(rows: Row[], refThemes: Row[], asOf: string): TermRow[] {
  const current: [string, string] = [addDays(asOf, -27), asOf];
  const prior: [string, string] = [addDays(asOf, -55), addDays(asOf, -28)];
  const currentCounts = countTerms(
    rows.filter((row) => inRange(normalizeDate(row.published_date), current)),
    refThemes,
  );
  const priorCounts = countTerms(
    rows.filter((row) => inRange(normalizeDate(row.published_date), prior)),
    refThemes,
  );
  const priorMap = new Map(priorCounts.map((row) => [row.term, row.mentions]));
  return currentCounts
    .map((row) => ({ ...row, change: row.mentions - (priorMap.get(row.term) ?? 0) }))
    .filter((row) => (row.change ?? 0) > 0)
    .sort((a, b) => (b.change ?? 0) - (a.change ?? 0) || b.mentions - a.mentions);
}

export interface ThemeWeekRow {
  week_start: string;
  theme: string;
  headlines: number;
}

export function themeWeeklySeries(
  rows: Row[],
  from: string,
  to: string,
  themes: string[],
): ThemeWeekRow[] {
  const weeks = weekStarts(from, to);
  const map = new Map<string, ThemeWeekRow>();
  for (const week of weeks) {
    for (const theme of themes) map.set(`${week}|${theme}`, { week_start: week, theme, headlines: 0 });
  }
  for (const row of rows) {
    const date = normalizeDate(row.published_date);
    if (!date) continue;
    const week = mondayOf(date);
    const theme = str(row, "theme") || "Other";
    const entry = map.get(`${week}|${theme}`);
    if (entry) entry.headlines += 1;
  }
  return weeks.flatMap((week) => themes.map((theme) => map.get(`${week}|${theme}`) as ThemeWeekRow));
}

export interface OutletRow {
  outlet: string;
  total: number;
  values: Record<string, number>;
}

export function outletThemeMatrix(rows: Row[], themes: string[]): OutletRow[] {
  const map = new Map<string, OutletRow>();
  for (const row of rows) {
    const outlet = str(row, "outlet") || "Unknown outlet";
    const entry = map.get(outlet) ?? { outlet, total: 0, values: Object.fromEntries(themes.map((t) => [t, 0])) };
    const theme = str(row, "theme") || "Other";
    if (theme in entry.values) entry.values[theme] = (entry.values[theme] ?? 0) + 1;
    entry.total += 1;
    map.set(outlet, entry);
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.outlet.localeCompare(b.outlet));
}

export function latestHeadlines(rows: Row[], limit = 4): Row[] {
  return [...rows]
    .sort((a, b) => {
      const da = normalizeDate(a.published_date);
      const db = normalizeDate(b.published_date);
      return db.localeCompare(da);
    })
    .slice(0, limit);
}

export function themeTotals(rows: Row[], themes: string[]): Record<string, number> {
  const totals = Object.fromEntries(themes.map((theme) => [theme, 0]));
  for (const row of rows) {
    const theme = str(row, "theme");
    if (theme in totals) totals[theme] = (totals[theme] ?? 0) + 1;
  }
  return totals;
}

export function monthLabels(from: string, to: string): { month: string; label: string }[] {
  const months: { month: string; label: string }[] = [];
  const start = new Date(`${monthKey(from)}-15T12:00:00Z`);
  const end = new Date(`${monthKey(to)}-15T12:00:00Z`);
  for (let date = start; date <= end; date = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 15))) {
    const month = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    months.push({ month, label: formatMonth(month) });
  }
  return months;
}

export function riskScopeCounts(stateAgg: Row[], filters: Filters): { highCritical: number; total: number } {
  const scope = new Set(stateScope(filters));
  let highCritical = 0;
  let total = 0;
  for (const row of stateAgg) {
    const state = canonicalStateName(row.state);
    if (!scope.has(state)) continue;
    total += 1;
    if (["High", "Critical"].includes(riskLevel(row.risk_level))) highCritical += 1;
  }
  return { highCritical, total: total || scope.size };
}

export function incidentsForScope(
  rows: Row[],
  filters: Filters,
  ignorePeriod = true,
  since?: string,
  asOf: string = CONFIG.sampleSince,
): Row[] {
  return filterIncidents(rows, filters, asOf, { ignorePeriod, since });
}

export { geographyMatches };
