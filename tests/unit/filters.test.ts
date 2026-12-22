import { describe, expect, it } from "vitest";
import {
  DEFAULT_FILTERS,
  filterHeadlines,
  filterIncidents,
  filtersToParams,
  incidentTotals,
  isDefaultFilters,
  parseFilters,
  resolvePeriod,
  type Filters,
} from "../../src/lib/filters";
import type { Row } from "../../src/data/schema";

const rows: Row[] = [
  {
    incident_id: "A",
    date_lagos: "2026-12-19",
    state: "Delta",
    zone: "South-South",
    category_group: "Violence",
    status: "Confirmed",
    confirmed_deaths: 3,
    confirmed_injuries: 2,
  },
  {
    incident_id: "B",
    date_lagos: "2026-11-20",
    state: "Delta",
    zone: "South-South",
    category_group: "Intimidation",
    status: "Corroborated",
    confirmed_deaths: 1,
    confirmed_injuries: 0,
  },
  {
    incident_id: "C",
    date_lagos: "2026-11-19",
    state: "Delta",
    zone: "South-South",
    category_group: "Violence",
    status: "Confirmed",
    confirmed_deaths: 9,
    confirmed_injuries: 9,
  },
  {
    incident_id: "D",
    date_lagos: "2026-12-10",
    state: "Enugu",
    zone: "South-East",
    category_group: "Violence",
    status: "Resolved",
    confirmed_deaths: 0,
    confirmed_injuries: 1,
  },
  {
    incident_id: "E",
    date_lagos: "2026-12-11",
    state: "Rivers",
    zone: "South-South",
    category_group: "Misconduct",
    status: "Pending",
    confirmed_deaths: 0,
    confirmed_injuries: 0,
  },
  {
    incident_id: "F",
    date_lagos: "2026-12-20",
    state: "Enugu",
    zone: "South-East",
    category_group: "Violence",
    status: "Confirmed",
    confirmed_deaths: 100,
    confirmed_injuries: 0,
  },
];

describe("filter URL state", () => {
  it("parses and canonicalises supported query parameters", () => {
    const filters = parseFilters("?period=90d&state=delta&zone=South-East&cat=Violence&status=confirmed");
    expect(filters.period).toBe("90d");
    expect(filters.geography).toEqual({ type: "state", value: "Delta" });
    expect(filters.category).toBe("Violence");
    expect(filters.status).toBe("confirmed");
  });

  it("falls back safely for unknown or missing values", () => {
    const filters = parseFilters("?period=year&cat=Alien&status=maybe&state=NotAState&from=nope");
    expect(filters.period).toBe("since");
    expect(filters.category).toBe("all");
    expect(filters.status).toBe("verified");
    expect(filters.from).toBe("");
    expect(filters.geography).toEqual({ type: "state", value: "NotAState" });
  });

  it("serialises only non-default values and round-trips", () => {
    expect(filtersToParams(DEFAULT_FILTERS).toString()).toBe("");
    const filters: Filters = {
      period: "custom",
      from: "2026-11-01",
      to: "2026-12-15",
      geography: { type: "zone", value: "North-West" },
      category: "Information",
      status: "confirmed",
    };
    const params = filtersToParams(filters);
    expect(params.get("period")).toBe("custom");
    expect(params.get("from")).toBe("2026-11-01");
    expect(params.get("to")).toBe("2026-12-15");
    expect(params.get("zone")).toBe("North-West");
    expect(params.get("cat")).toBe("Information");
    expect(params.get("status")).toBe("confirmed");
    expect(parseFilters(params.toString())).toEqual(filters);
  });

  it("recognises default filters", () => {
    expect(isDefaultFilters(DEFAULT_FILTERS)).toBe(true);
    expect(isDefaultFilters({ ...DEFAULT_FILTERS, category: "Violence" })).toBe(false);
    expect(isDefaultFilters({ ...DEFAULT_FILTERS, period: "30d" })).toBe(false);
    expect(isDefaultFilters({ ...DEFAULT_FILTERS, status: "confirmed" })).toBe(false);
  });
});

describe("period windows", () => {
  it("resolves inclusive 7, 30 and 90 day windows ending at asOf", () => {
    expect(resolvePeriod({ ...DEFAULT_FILTERS, period: "7d" }, "2026-12-19")).toMatchObject({
      from: "2026-12-13",
      to: "2026-12-19",
    });
    expect(resolvePeriod({ ...DEFAULT_FILTERS, period: "30d" }, "2026-12-19")).toMatchObject({
      from: "2026-11-20",
      to: "2026-12-19",
    });
    expect(resolvePeriod({ ...DEFAULT_FILTERS, period: "90d" }, "2026-12-19")).toMatchObject({
      from: "2026-09-21",
      to: "2026-12-19",
    });
    expect(resolvePeriod({ ...DEFAULT_FILTERS, period: "since" }, "2026-12-19")).toMatchObject({
      from: "2026-07-01",
      to: "2026-12-19",
    });
  });

  it("swaps a reversed or partial custom range", () => {
    expect(
      resolvePeriod({ ...DEFAULT_FILTERS, period: "custom", from: "2026-12-10", to: "2026-12-01" }, "2026-12-19"),
    ).toMatchObject({ from: "2026-12-01", to: "2026-12-10" });
    expect(resolvePeriod({ ...DEFAULT_FILTERS, period: "custom", from: "", to: "" }, "2026-12-19")).toMatchObject({
      from: "2026-11-20",
      to: "2026-12-19",
    });
  });
});

describe("incident and headline filtering", () => {
  it("filters by inclusive period, geography, category and status choice", () => {
    const base = filterIncidents(rows, { ...DEFAULT_FILTERS, period: "30d" }, "2026-12-19");
    expect(base.map((row) => row.incident_id)).toEqual(["A", "B", "D", "E"]);
    expect(incidentTotals(base)).toEqual({ incidents: 4, deaths: 4, injuries: 3, states: 3 });

    const confirmed = filterIncidents(
      rows,
      { ...DEFAULT_FILTERS, period: "30d", status: "confirmed" },
      "2026-12-19",
    );
    expect(confirmed.map((row) => row.incident_id)).toEqual(["A", "D"]);

    const deltaViolence = filterIncidents(
      rows,
      { ...DEFAULT_FILTERS, geography: { type: "state", value: "Delta" }, category: "Violence" },
      "2026-12-19",
      { ignorePeriod: true },
    );
    expect(deltaViolence.map((row) => row.incident_id)).toEqual(["A", "C"]);

    const southEast = filterIncidents(
      rows,
      { ...DEFAULT_FILTERS, geography: { type: "zone", value: "South-East" } },
      "2026-12-19",
    );
    expect(southEast.map((row) => row.incident_id)).toEqual(["D"]);
  });

  it("supports since-scoped aggregates", () => {
    const since = filterIncidents(rows, DEFAULT_FILTERS, "2026-12-19", {
      ignorePeriod: true,
      since: "2026-07-01",
    });
    expect(since).toHaveLength(5);
    expect(since.map((row) => row.incident_id)).not.toContain("F");
  });

  it("Verified means all already-verified rows; Confirmed only means Confirmed or Resolved", () => {
    const options = { ignorePeriod: true, since: "2026-07-01" } as const;
    const verified = filterIncidents(rows, DEFAULT_FILTERS, "2026-12-19", options);
    expect(verified.map((row) => row.incident_id)).toEqual(["A", "B", "C", "D", "E"]);
    const confirmed = filterIncidents(
      rows,
      { ...DEFAULT_FILTERS, status: "confirmed" },
      "2026-12-19",
      options,
    );
    expect(confirmed.map((row) => row.incident_id)).toEqual(["A", "C", "D"]);
    expect(verified.length).toBeGreaterThan(confirmed.length);
  });

  it("filters headlines by period and state/zone, and keeps Nigeria-wide headlines for national", () => {
    const headlines: Row[] = [
      { outlet: "A", published_date: "2026-12-15", state: "Delta", title: "One" },
      { outlet: "B", published_date: "2026-12-10", state: "Enugu", title: "Two" },
      { outlet: "C", published_date: "2026-12-12", state: "", title: "National" },
      { outlet: "D", published_date: "2026-11-01", state: "Delta", title: "Old" },
    ];
    const national = filterHeadlines(
      headlines,
      { ...DEFAULT_FILTERS, period: "30d" },
      "2026-12-19",
    );
    expect(national.map((row) => row.title)).toEqual(["One", "Two", "National"]);
    const delta = filterHeadlines(
      headlines,
      { ...DEFAULT_FILTERS, period: "30d", geography: { type: "state", value: "Delta" } },
      "2026-12-19",
    );
    expect(delta.map((row) => row.title)).toEqual(["One"]);
    const southSouth = filterHeadlines(
      headlines,
      { ...DEFAULT_FILTERS, geography: { type: "zone", value: "South-South" } },
      "2026-12-19",
      { ignorePeriod: true, since: "2026-07-01" },
    );
    expect(southSouth.map((row) => row.title)).toEqual(["One", "Old"]);
  });
});
