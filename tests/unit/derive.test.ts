import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FILTERS, type Filters } from "../../src/lib/filters";
import {
  biggestIncreases,
  categoryCounts,
  categoryGroupCounts,
  categoryMixByMonth,
  computeKpis,
  concentration,
  countTerms,
  cumulativeSeries,
  deathsByCategory,
  deathsByCategoryGroup,
  lgaSeries,
  pollBuckets,
  risingTerms,
  stateRanking,
  themeWeeklySeries,
  topStates,
  weeklySeries,
  weeklyTrend,
  weekStarts,
} from "../../src/lib/derive";
import type { Row } from "../../src/data/schema";
import { loadSampleTabs } from "./sample";

const tabs = loadSampleTabs();
const rows = (key: keyof typeof tabs): Row[] => tabs[key] ?? [];

describe("sample dataset consistency", () => {
  it("matches agg_kpis when the period is Last 30 days and filters are unfiltered", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const filters = { ...DEFAULT_FILTERS, period: "30d" } as Filters;
    const kpis = computeKpis({
      incidents: rows("incidents"),
      stateAgg: rows("stateAgg"),
      riskHistory: rows("riskHistory"),
      histKpis: rows("histKpis"),
      aggKpis: rows("kpis"),
      filters,
      asOf: "2026-12-19",
    });
    expect(kpis.incidents).toEqual({ value: 32, change: -1 });
    expect(kpis.deaths).toEqual({ value: 14, change: -1 });
    expect(kpis.injuries).toEqual({ value: 38, change: 1 });
    expect(kpis.states).toEqual({ value: 16, change: -1 });
    expect(kpis.highCritical).toEqual({ value: 5, change: 1 });
    expect(kpis.official).toBe(false);
    expect(kpis.mismatch).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("falls back to official KPI figures and warns when browser totals disagree", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const official = rows("kpis").map((row) => (row.metric === "verified_incidents" ? { ...row, value: 999 } : row));
    const kpis = computeKpis({
      incidents: rows("incidents"),
      stateAgg: rows("stateAgg"),
      riskHistory: rows("riskHistory"),
      histKpis: rows("histKpis"),
      aggKpis: official,
      filters: { ...DEFAULT_FILTERS, period: "30d" } as Filters,
      asOf: "2026-12-19",
    });
    expect(kpis.official).toBe(true);
    expect(kpis.mismatch).toBe(true);
    expect(kpis.incidents.value).toBe(999);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("recomputes filtered KPIs from incidents for state and category selections", () => {
    const filters: Filters = {
      ...DEFAULT_FILTERS,
      geography: { type: "state", value: "Delta" },
      category: "Violence",
    };
    const kpis = computeKpis({
      incidents: rows("incidents"),
      stateAgg: rows("stateAgg"),
      riskHistory: rows("riskHistory"),
      histKpis: rows("histKpis"),
      aggKpis: rows("kpis"),
      filters,
      asOf: "2026-12-19",
    });
    const deltaViolence = rows("incidents").filter(
      (row) =>
        row.state === "Delta" &&
        row.category_group === "Violence" &&
        String(row.date_lagos) >= "2026-07-01" &&
        String(row.date_lagos) <= "2026-12-19",
    );
    expect(kpis.incidents.value).toBe(deltaViolence.length);
    expect(kpis.official).toBe(false);
    expect(kpis.sparklines.incidents).toHaveLength(14);
    expect(kpis.sparklines.deaths.every((value) => value >= 0)).toBe(true);
  });

  it("returns a 14-day sparkline set for the default unfiltered view", () => {
    const kpis = computeKpis({
      incidents: rows("incidents"),
      stateAgg: rows("stateAgg"),
      riskHistory: rows("riskHistory"),
      histKpis: rows("histKpis"),
      aggKpis: rows("kpis"),
      filters: DEFAULT_FILTERS,
      asOf: "2026-12-19",
    });
    expect(kpis.sparklines.incidents).toHaveLength(14);
    expect(kpis.sparklines.deaths).toHaveLength(14);
    expect(kpis.sparklines.injuries).toHaveLength(14);
    expect(kpis.sparklines.states).toHaveLength(14);
    expect(kpis.sparklines.highCritical).toHaveLength(14);
  });
});

describe("weekly and category derivations", () => {
  it("builds Monday week starts and zero-filled weekly/MA4 and cumulative series", () => {
    expect(weekStarts("2026-07-01", "2026-07-20")).toEqual(["2026-06-29", "2026-07-06", "2026-07-13", "2026-07-20"]);
    const incidentRows: Row[] = [
      { date_lagos: "2026-07-01", week_start: "2026-06-29", confirmed_deaths: 2 },
      { date_lagos: "2026-07-07", week_start: "2026-07-06", confirmed_deaths: 1 },
      { date_lagos: "2026-07-08", week_start: "2026-07-06", confirmed_deaths: 3 },
    ];
    const weekly = weeklySeries(incidentRows, "2026-07-01", "2026-07-20");
    expect(weekly.map((point) => point.incidents)).toEqual([1, 2, 0, 0]);
    expect(weekly[0]?.ma4).toBe(1);
    expect(weekly[1]?.ma4).toBe(1.5);
    expect(weekly[2]?.ma4).toBe(1);
    expect(weekly[3]?.ma4).toBe(0.75);
    const cumulative = cumulativeSeries(incidentRows, "2026-07-01", "2026-07-20");
    expect(cumulative.map((point) => [point.incidents, point.deaths])).toEqual([
      [1, 2],
      [3, 6],
      [3, 6],
      [3, 6],
    ]);
  });

  it("counts categories and deaths separately, removes zero-death categories from deaths chart", () => {
    const sample: Row[] = [
      { category: "Attack on rally", category_group: "Violence", confirmed_deaths: 3 },
      { category: "Attack on rally", category_group: "Violence", confirmed_deaths: 0 },
      { category: "Thuggery or cult", category_group: "Violence", confirmed_deaths: 1 },
      { category: "Vote buying", category_group: "Misconduct", confirmed_deaths: 0 },
    ];
    expect(categoryCounts(sample)).toEqual([
      { category: "Attack on rally", count: 2, deaths: 3 },
      { category: "Thuggery or cult", count: 1, deaths: 1 },
      { category: "Vote buying", count: 1, deaths: 0 },
    ]);
    expect(deathsByCategory(sample)).toEqual([
      { category: "Attack on rally", count: 2, deaths: 3 },
      { category: "Thuggery or cult", count: 1, deaths: 1 },
    ]);
    expect(categoryGroupCounts(sample)).toEqual([
      { category: "Violence", count: 3, deaths: 4 },
      { category: "Misconduct", count: 1, deaths: 0 },
    ]);
    expect(deathsByCategoryGroup(sample)).toEqual([{ category: "Violence", count: 3, deaths: 4 }]);
  });

  it("builds category mix by month with zero-filled months", () => {
    const mix = categoryMixByMonth(
      [
        { date_lagos: "2026-07-05", category_group: "Violence" },
        { date_lagos: "2026-07-06", category_group: "Violence" },
        { date_lagos: "2026-07-07", category_group: "Information" },
      ],
      "2026-07-01",
      "2026-08-31",
      "2026-08-31",
    );
    expect(mix.map((row) => [row.month, row.total, row.toDate])).toEqual([
      ["2026-07", 3, false],
      ["2026-08", 0, true],
    ]);
    expect(mix[0]?.values.Violence).toBe(2);
    expect(mix[0]?.values.Information).toBe(1);
  });

  it("computes concentration, top states, and limited biggest increases", () => {
    const sample: Row[] = [
      { state: "Delta", category_group: "Violence", confirmed_deaths: 4 },
      { state: "Delta", category_group: "Violence", confirmed_deaths: 0 },
      { state: "Enugu", category_group: "Misconduct", confirmed_deaths: 0 },
    ];
    expect(concentration(sample)).toEqual({ top5Share: 1, violentShare: 2 / 3, deathsPerIncident: 4 / 3, total: 3 });
    expect(concentration([])).toEqual({ top5Share: 0, violentShare: 0, deathsPerIncident: 0, total: 0 });
    expect(topStates(sample, 1)).toEqual([{ state: "Delta", count: 2 }]);
    const increases = biggestIncreases(
      [
        { state: "Delta", date_lagos: "2026-12-10" },
        { state: "Delta", date_lagos: "2026-12-11" },
        { state: "Delta", date_lagos: "2026-11-10" },
        { state: "Enugu", date_lagos: "2026-12-10" },
        { state: "Enugu", date_lagos: "2026-11-10" },
        { state: "Enugu", date_lagos: "2026-11-12" },
      ],
      "2026-12-19",
    );
    expect(increases[0]).toMatchObject({ state: "Delta", current: 2, prior: 1, change: 1 });
    expect(increases[1]).toMatchObject({ state: "Enugu", current: 1, prior: 2, change: -1 });
  });
});

describe("trend, buckets and poll dates", () => {
  it("hides the trend with fewer than 8 weeks or fewer than 8 weeks with data", () => {
    const points = Array.from({ length: 8 }, (_, index) => ({
      week_start: `2026-01-${String(index + 1).padStart(2, "0")}`,
      incidents: index + 1,
      deaths: 0,
      ma4: 0,
    }));
    expect(weeklyTrend(points.slice(0, 7))).toBeNull();
    const sparse = points.map((point, index) => ({ ...point, incidents: index === 0 ? 0 : point.incidents }));
    expect(weeklyTrend(sparse)).toBeNull();
    const trend = weeklyTrend(points);
    expect(trend?.result.slope).toBeCloseTo(1, 10);
    expect(trend?.result.intercept).toBeCloseTo(1, 10);
    expect(trend?.weeksWithData).toBe(8);
  });

  it("computes days-before-poll buckets including edge values", () => {
    const pollDate = "2027-01-16";
    const buckets = pollBuckets(
      [
        { date_lagos: "2027-01-16" },
        { date_lagos: "2027-01-17" },
        { date_lagos: "2026-08-18" },
        { date_lagos: "2026-08-19" },
        { date_lagos: "2026-09-18" },
        { date_lagos: "2026-10-18" },
        { date_lagos: "2026-11-17" },
        { date_lagos: "2026-12-17" },
      ],
      pollDate,
    );
    expect(buckets.map((bucket) => [bucket.label, bucket.count])).toEqual([
      ["150+", 1],
      ["121–150", 1],
      ["91–120", 1],
      ["61–90", 1],
      ["31–60", 1],
      ["0–30", 2],
      ["After poll", 1],
    ]);
  });
});

describe("LGA and state derivations", () => {
  it("matches LGA names after normalisation and keeps Not recorded last", () => {
    const series = lgaSeries(
      [
        { lga: "Port Harcourt", confirmed_deaths: 2 },
        { lga: "Obio/Akpor", confirmed_deaths: 0 },
        { lga: "not-recorded", confirmed_deaths: 1 },
        { lga: "Port-Harcourt", confirmed_deaths: 1 },
      ],
      ["Port-Harcourt", "Obio Akpor", "Warri South"],
    );
    expect(series.rows.map((row) => [row.lga, row.incidents, row.recorded])).toEqual([
      ["Port-Harcourt", 2, true],
      ["Obio Akpor", 1, true],
      ["Not recorded", 1, false],
    ]);
    expect(series.affected).toBe(2);
    expect(series.total).toBe(3);
    expect(series.unmatched).toEqual([]);
  });

  it("reports unmatched LGA names without dropping them", () => {
    const series = lgaSeries([{ lga: "Unknown Ward" }], ["Warri South"]);
    expect(series.rows[0]).toMatchObject({ lga: "Unknown Ward", incidents: 1, recorded: false });
    expect(series.unmatched).toEqual(["Unknown Ward"]);
  });

  it("takes risk levels only from agg_state and sorts by the chosen key", () => {
    const agg: Row[] = [
      { state: "Delta", risk_level: "High", risk_approved_date: "2026-12-15" },
      { state: "Enugu", risk_level: "Low", risk_approved_date: "2026-12-01" },
    ];
    const ranking = stateRanking(
      [
        { state: "Delta", date_lagos: "2026-12-10", confirmed_deaths: 3 },
        { state: "Delta", date_lagos: "2026-10-01", confirmed_deaths: 0 },
        { state: "Enugu", date_lagos: "2026-12-01", confirmed_deaths: 1 },
      ],
      agg,
      "2026-12-19",
      ["Delta", "Enugu", "Abia"],
    );
    expect(ranking[0]).toMatchObject({ state: "Delta", risk: "High", verified: 2, last30: 1, deaths: 3 });
    expect(ranking[1]).toMatchObject({ state: "Enugu", risk: "Low", verified: 1, last30: 1, deaths: 1 });
    expect(ranking[2]).toMatchObject({ state: "Abia", risk: "Not assessed", verified: 0 });
  });
});

describe("media derivations", () => {
  it("counts whole-term mentions and ranks rising terms versus the prior 28 days", () => {
    const ref: Row[] = [
      { theme: "Violence", term: "attack" },
      { theme: "INEC", term: "inec" },
      { theme: "Disinformation", term: "rigging" },
    ];
    expect(countTerms([{ title: "Attack after attack; INEC responds" }, { title: "No match" }], ref)).toEqual([
      { term: "attack", theme: "Violence", mentions: 2 },
      { term: "inec", theme: "INEC", mentions: 1 },
    ]);
    const rising = risingTerms(
      [
        { title: "Attack and rigging", published_date: "2026-12-18" },
        { title: "Attack again", published_date: "2026-12-19" },
        { title: "Attack", published_date: "2026-11-01" },
        { title: "Attack", published_date: "2026-11-02" },
        { title: "Attack", published_date: "2026-11-03" },
      ],
      ref,
      "2026-12-19",
    );
    expect(rising[0]).toEqual({ term: "rigging", theme: "Disinformation", mentions: 1, change: 1 });
    expect(rising).toHaveLength(1);
  });

  it("zero-fills theme weekly series and keeps weekly totals", () => {
    const series = themeWeeklySeries(
      [
        { published_date: "2026-07-01", theme: "Violence" },
        { published_date: "2026-07-07", theme: "Violence" },
        { published_date: "2026-07-08", theme: "INEC" },
      ],
      "2026-07-01",
      "2026-07-19",
      ["Violence", "INEC"],
    );
    expect(series.map((row) => [row.week_start, row.theme, row.headlines])).toEqual([
      ["2026-06-29", "Violence", 1],
      ["2026-06-29", "INEC", 0],
      ["2026-07-06", "Violence", 1],
      ["2026-07-06", "INEC", 1],
      ["2026-07-13", "Violence", 0],
      ["2026-07-13", "INEC", 0],
    ]);
  });
});
