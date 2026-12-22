import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";

const E2E_TABS = [
  { key: "readme", gid: 1001, file: "readme.csv" },
  { key: "meta", gid: 1002, file: "pub_meta.csv" },
  { key: "incidents", gid: 1003, file: "election_data.csv" },
  { key: "states", gid: 1004, file: "dim_states.csv" },
  { key: "kpis", gid: 1005, file: "agg_kpis.csv" },
  { key: "stateAgg", gid: 1006, file: "agg_state.csv" },
  { key: "lgaAgg", gid: 1007, file: "agg_lga.csv" },
  { key: "weekly", gid: 1008, file: "agg_weekly.csv" },
  { key: "categoryMonth", gid: 1009, file: "agg_category_month.csv" },
  { key: "zoneCategory", gid: 1010, file: "agg_zone_category.csv" },
  { key: "riskHistory", gid: 1011, file: "pub_state_risk_history.csv" },
  { key: "bulletins", gid: 1012, file: "pub_bulletins.csv" },
  { key: "headlines", gid: 1013, file: "txt_headlines.csv" },
  { key: "terms", gid: 1014, file: "txt_terms.csv" },
  { key: "themesWeekly", gid: 1015, file: "txt_themes_weekly.csv" },
  { key: "outletThemes", gid: 1016, file: "txt_outlet_themes.csv" },
  { key: "refThemes", gid: 1017, file: "ref_themes.csv" },
  { key: "histKpis", gid: 1018, file: "hist_kpis_daily.csv" },
  { key: "histState", gid: 1019, file: "hist_state_daily.csv" },
  { key: "dictionary", gid: 1020, file: "dictionary.csv" },
] as const;

const ROUTES = [
  { route: "/overview", heading: "National overview", title: "National overview" },
  { route: "/states", heading: "States and local government areas", title: "States and LGAs" },
  { route: "/states/Delta", heading: "States and local government areas", title: "States and LGAs" },
  { route: "/patterns", heading: "Patterns", title: "Patterns" },
  { route: "/trends", heading: "Trends", title: "Trends" },
  { route: "/media", heading: "Media and narratives", title: "Media and narratives" },
  { route: "/method", heading: "Bulletins and method", title: "Bulletins and method" },
];

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  return errors;
}

async function open(page: Page, route: string): Promise<void> {
  await page.goto(`/?source=sample#${route}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("main#main-content .page-heading");
}

async function kpiIncidents(page: Page): Promise<string> {
  return (await page.getByTestId("kpi-verified-incidents").locator(".kpi-value").innerText()).trim();
}

async function expectIncidents(page: Page, value: string): Promise<void> {
  await expect(page.getByTestId("kpi-verified-incidents").locator(".kpi-value")).toHaveText(value);
}

function sampleCsv(tabKey: string): string {
  const tab = E2E_TABS.find((item) => item.key === tabKey);
  if (!tab) throw new Error(`Unknown tab ${tabKey}`);
  return fs.readFileSync(path.join(process.cwd(), "public", "sample", tab.file), "utf8");
}

function tweakCsv(csv: string, key: string, value: string): string {
  return csv
    .split(/\r?\n/)
    .map((line) => (line.startsWith(`${key},`) ? `${key},${value}` : line))
    .join("\n");
}

async function installLiveV6Routes(
  page: Page,
  options: {
    meta?: (csv: string) => string;
    overrideTab?: (tabKey: string, csv: string) => string;
  } = {},
): Promise<void> {
  await page.route("https://docs.google.com/spreadsheets/**", async (route) => {
    const url = new URL(route.request().url());
    const gid = Number(url.searchParams.get("gid"));
    const tab = E2E_TABS.find((item) => item.gid === gid);
    if (!tab) {
      await route.fulfill({ status: 404, body: "not found" });
      return;
    }
    let csv = sampleCsv(tab.key);
    if (tab.key === "meta" && options.meta) csv = options.meta(csv);
    if (options.overrideTab) csv = options.overrideTab(tab.key, csv);
    await route.fulfill({
      status: 200,
      contentType: "text/csv",
      headers: { "access-control-allow-origin": "*" },
      body: csv,
    });
  });
}

test.describe("sample-mode smoke tests", () => {
  test("every route loads without console errors", async ({ page }) => {
    const errors = collectErrors(page);
    for (const item of ROUTES) {
      await open(page, item.route);
      await expect(page.locator(".page-title")).toHaveText(item.heading);
      await expect(page.getByTestId("status-pill")).toHaveText("Sample data");
      await expect(page).toHaveTitle(new RegExp(`${item.title}.*EGRI Election Security Monitor`));
      if (item.route !== "/method") {
        await expect(page.locator(".chart-card canvas").first()).toBeVisible();
      }
      await page.waitForTimeout(150);
    }
    expect(errors).toEqual([]);
  });

  test("live mode shows Data not available yet for a mismatched sheet instead of unverified figures", async ({ page }) => {
    await page.route("https://docs.google.com/spreadsheets/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/csv",
        headers: { "access-control-allow-origin": "*" },
        body: "incident_ref,state,lga\nEG-001,Abia,Aba",
      });
    });
    await page.goto("/?source=live#/overview", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".gate-title")).toHaveText("Data not available yet");
    await expect(page.locator(".gate-text")).toContainText("pub_meta");
    await expect(page.locator(".gate-text")).toContainText("No charts or numbers");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(page.locator(".header-updated")).toHaveCount(0);
    await expect(page.locator(".site-header")).toHaveCount(0);
    await expect(page.locator(".filter-bar")).toHaveCount(0);
    await expect(page.locator("main#main-content")).toHaveCount(0);
    await expect(page.locator(".chart-card, .kpi-card")).toHaveCount(0);
  });

  test("live mode reads pub_meta first by gid, rejects raw workbook headers and clears legacy cache", async ({ page }) => {
    const errors = collectErrors(page);
    const requestedGids: string[] = [];
    page.on("request", (request) => {
      if (!request.url().includes("docs.google.com/spreadsheets")) return;
      const url = new URL(request.url());
      const gid = url.searchParams.get("gid");
      if (gid) requestedGids.push(gid);
    });
    await page.route("https://docs.google.com/spreadsheets/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/csv",
        headers: { "access-control-allow-origin": "*" },
        body: "incident_ref,state,lga\nEG-001,Abia,Aba",
      });
    });
    await page.addInitScript(() => {
      localStorage.setItem(
        "egri-dashboard-cache-v2:live",
        JSON.stringify({ savedAt: Number(new Date()), rows: { incidents: [{ incident_ref: "OLD" }] } }),
      );
      localStorage.setItem(
        "egri-dashboard-cache-v3:live",
        JSON.stringify({ savedAt: Number(new Date()), rows: { incidents: [{ incident_ref: "OLD" }] } }),
      );
    });

    await page.goto("/?source=live#/overview", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".gate-title")).toHaveText("Data not available yet");
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(page.locator(".header-updated")).toHaveCount(0);
    await expect(page.locator(".site-header")).toHaveCount(0);
    await expect(page.locator(".filter-bar")).toHaveCount(0);
    await expect(page.locator("main#main-content")).toHaveCount(0);
    await expect(page.locator(".chart-card, .kpi-card")).toHaveCount(0);
    expect(requestedGids).toEqual(["1002"]);
    expect(await page.evaluate(() => localStorage.getItem("egri-dashboard-cache-v2:live"))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("egri-dashboard-cache-v3:live"))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("egri-dashboard-cache-v4:last:live"))).toBeNull();
    expect(errors.filter((entry) => !entry.includes("accounts.google.com"))).toEqual([]);
  });

  test("live mode renders a validated schema 6.0 sheet and handles empty, stale and pending-comparison states", async ({ page }) => {
    await installLiveV6Routes(page, {
      meta: (csv) =>
        (
          [
            ["news_feed_stale", "yes"],
            ["headline_data_start", "2026-12-08"],
            ["last_news_collected_lagos", "2026-12-19 16:13"],
            ["rows_pub_state_risk_history", "0"],
            ["rows_pub_bulletins", "0"],
          ] as [string, string][]
        ).reduce((acc, [key, value]) => tweakCsv(acc, key, value), csv),
      overrideTab: (tabKey, csv) => {
        if (tabKey === "riskHistory") return "state,risk_level,approved_date\n";
        if (tabKey === "bulletins") return "bulletin_id,date,title,summary,status,withdrawn_reason\n";
        if (tabKey === "kpis") {
          return csv
            .split(/\r?\n/)
            .map((line, index) => {
              if (index === 0 || !line) return line;
              const cells = line.split(",");
              cells[2] = "";
              return cells.join(",");
            })
            .join("\n");
        }
        return csv;
      },
    });
    await page.goto("/?source=live#/overview", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".page-title")).toHaveText("National overview");
    await expect(page.locator(".kpi-card")).toHaveCount(5);
    await expect(page.locator(".kpi-change")).toHaveCount(0);
    await expect(page.getByTestId("overview-risk-map")).toContainText("No approved risk levels yet");
    await expect(page.getByTestId("latest-bulletins")).toContainText("No bulletins yet");
    await expect(page.locator(".scope-bar")).toContainText("Data as of");

    await page.getByRole("link", { name: "Media", exact: true }).click();
    await expect(page.locator(".page-title")).toHaveText("Media and narratives");
    await expect(page.locator(".media-stale")).toContainText("News last updated 2026-12-19 16:13");
    await expect(page.locator(".media-rising")).toContainText("Comparison available from 5 Jan 2027");
    await expect(page.locator(".rising-change")).toHaveCount(0);
  });

  test("live mode stops with Dashboard needs updating for a non-6.x schema major", async ({ page }) => {
    await installLiveV6Routes(page, {
      meta: (csv) => tweakCsv(csv, "schema_version", "7.0"),
    });
    await page.goto("/?source=live#/overview", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".gate-title")).toHaveText("Dashboard needs updating");
    await expect(page.locator(".gate-text")).toContainText("newer schema version");
    await expect(page.locator(".gate-detail")).toContainText("schema_version 7.0");
    await expect(page.locator(".site-header")).toHaveCount(0);
    await expect(page.locator(".chart-card, .kpi-card")).toHaveCount(0);
  });

  test("live mode keeps earlier cached data for a non-OK run and shows section 11 wording", async ({ page }) => {
    let metaStatus = "OK";
    await page.route("https://docs.google.com/spreadsheets/**", async (route) => {
      const url = new URL(route.request().url());
      const gid = Number(url.searchParams.get("gid"));
      const tab = E2E_TABS.find((item) => item.gid === gid);
      if (!tab) {
        await route.fulfill({ status: 404, body: "not found" });
        return;
      }
      let csv = sampleCsv(tab.key);
      if (tab.key === "meta") csv = tweakCsv(csv, "status", metaStatus);
      await route.fulfill({
        status: 200,
        contentType: "text/csv",
        headers: { "access-control-allow-origin": "*" },
        body: csv,
      });
    });
    await page.goto("/?source=live#/overview", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".page-title")).toHaveText("National overview");
    metaStatus = "HELD";
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator(".notice")).toContainText("ALLOW DROP was not given");
    await expect(page.locator(".page-title")).toHaveText("National overview");
  });

  test("each filter changes the KPI figures and writes shareable URL state", async ({ page }) => {
    await open(page, "/overview");
    await expect(page.locator(".kpi-grid")).toBeVisible();
    const baseline = await kpiIncidents(page);
    expect(baseline).toBe("120");

    const period = page.getByLabel("Period", { exact: true });
    await period.selectOption("7d");
    await expect.poll(() => kpiIncidents(page)).not.toBe(baseline);
    expect(page.url()).toContain("period=7d");
    await page.getByRole("button", { name: "Reset" }).click();
    await expectIncidents(page, baseline);

    const geography = page.getByLabel("Geography", { exact: true });
    await geography.selectOption("zone:South-South");
    await expect.poll(() => kpiIncidents(page)).not.toBe(baseline);
    expect(page.url()).toContain("zone=South-South");
    await page.getByRole("button", { name: "Reset" }).click();
    await expectIncidents(page, baseline);

    const category = page.getByLabel("Category", { exact: true });
    await category.selectOption("Violence");
    await expect.poll(() => kpiIncidents(page)).not.toBe(baseline);
    expect(page.url()).toContain("cat=Violence");
    await page.getByRole("button", { name: "Reset" }).click();
    await expectIncidents(page, baseline);

    const status = page.getByLabel("Status", { exact: true });
    await status.selectOption("confirmed");
    await expect.poll(() => kpiIncidents(page)).not.toBe(baseline);
    expect(page.url()).toContain("status=confirmed");
    await page.getByRole("button", { name: "Reset" }).click();
    await expectIncidents(page, baseline);

    await period.selectOption("custom");
    await expect(page.getByLabel("From", { exact: true })).toBeVisible();
    await page.getByLabel("From", { exact: true }).fill("2026-12-10");
    await expect.poll(() => kpiIncidents(page)).not.toBe(baseline);
    expect(page.url()).toContain("period=custom");
    expect(page.url()).toContain("from=2026-12-10");
    await page.getByRole("button", { name: "Reset" }).click();
    await expectIncidents(page, baseline);
  });

  test("media headlines and word cloud update when filters change", async ({ page }) => {
    await open(page, "/media");
    await expect(page.locator(".headline-item").first()).toBeVisible();
    const allCount = await page.locator(".headline-item").count();
    expect(allCount).toBeGreaterThan(0);
    const allTitles = await page.locator(".headline-title").allInnerTexts();

    await page.getByLabel("Geography", { exact: true }).selectOption("state:Delta");
    await expect(page.locator(".page-sub")).toContainText("Last 30 days");
    expect(page.url()).toContain("state=Delta");
    await expect
      .poll(async () => (await page.locator(".headline-title").allInnerTexts()).join("|"))
      .not.toBe(allTitles.join("|"));
    const deltaTitles = await page.locator(".headline-title").allInnerTexts();
    expect(deltaTitles.length).toBeLessThanOrEqual(allCount);
    await expect(page.locator(".table-toggle").first()).toBeVisible();
  });

  test("clicking a state on the map drills down to its LGA boundaries", async ({ page }) => {
    await open(page, "/states");
    const map = page.getByTestId("states-national-map");
    const canvas = map.locator("canvas").first();
    await expect(canvas).toBeVisible();
    await page.waitForTimeout(600);

    const container = map.locator(".echart");
    const pixel = await container.evaluate((element) => {
      const chart = (element as unknown as { __egriChart?: any }).__egriChart;
      if (!chart) return null;
      const bySeries = chart.convertToPixel({ seriesIndex: 0 }, [5.9, 5.6]);
      if (Array.isArray(bySeries) && Number.isFinite(bySeries[0]) && Number.isFinite(bySeries[1])) return bySeries;
      const byGeo = chart.convertToPixel({ geoIndex: 0 }, [5.9, 5.6]);
      return Array.isArray(byGeo) ? byGeo : null;
    });
    const box = await container.boundingBox();
    expect(pixel).not.toBeNull();
    expect(box).not.toBeNull();
    await page.mouse.click((box?.x ?? 0) + Number(pixel?.[0]), (box?.y ?? 0) + Number(pixel?.[1]));

    await expect(page).toHaveURL(/#\/states\/Delta/);
    const panel = page.getByTestId("state-panel");
    await expect(panel.locator(".state-name")).toHaveText("Delta");
    await expect(panel.locator(".risk-pill")).toHaveText("High");
    await expect(panel).toContainText("25 LGAs");
    const lgaMap = page.getByTestId("lga-map");
    await expect(lgaMap.locator("canvas").first()).toBeVisible();
    await expect(lgaMap.locator(".lga-caption")).toHaveText("Verified incidents since 1 Jul");
    await expect(panel).toContainText("8 of 25");
  });

  test("map measure toggles and View as table toggles work", async ({ page }) => {
    await open(page, "/states");
    await expect(page.getByTestId("states-national-map").locator("canvas").first()).toBeVisible();
    const mapCard = page.getByTestId("states-national-map");
    await expect(mapCard.locator(".card-sub")).toContainText("Risk level by state");

    await page.getByRole("button", { name: /^Incidents, 30 days$/ }).click();
    await expect(mapCard.locator(".card-sub")).toContainText("Verified incidents by state · Last 30 days");
    await page.getByRole("button", { name: "Confirmed deaths", exact: true }).click();
    await expect(mapCard.locator(".card-sub")).toContainText("Confirmed deaths by state · Last 30 days");

    await mapCard.getByRole("button", { name: "View as table" }).click();
    await expect(mapCard.locator("table.data-table")).toBeVisible();
    await expect(mapCard.locator("table.data-table thead")).toContainText("Last 30 days incidents");
    await expect(mapCard.locator("table.data-table thead")).toContainText("Last 30 days deaths");
    await mapCard.getByRole("button", { name: "View as chart" }).click();
    await expect(mapCard.locator("canvas").first()).toBeVisible();

    await open(page, "/overview");
    const weekly = page.locator(".overview-weekly");
    await expect(weekly.locator("canvas").first()).toBeVisible();
    await weekly.getByRole("button", { name: "View as table" }).click();
    await expect(weekly.locator("table.data-table")).toBeVisible();
    await expect(weekly.locator("table.data-table thead")).toContainText("Week starting");
    await weekly.getByRole("button", { name: "View as chart" }).click();
    await expect(weekly.locator("canvas").first()).toBeVisible();
  });

  test("no horizontal overflow at 360, 390, 768, 1024, 1280, 1440, 1920 and 2560", async ({ page }) => {
    test.setTimeout(240_000);
    for (const width of [360, 390, 768, 1024, 1280, 1440, 1920, 2560]) {
      await page.setViewportSize({ width, height: 900 });
      for (const item of ROUTES) {
        await open(page, item.route);
        if (item.route !== "/method") {
          await expect(page.locator(".chart-card canvas").first()).toBeVisible();
        }
        await page.waitForTimeout(120);
        const audit = await page.evaluate(() => {
          const viewport = window.innerWidth;
          const allowed = ".table-scroll, .tabs-inner";
          const offenders: string[] = [];
          for (const element of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
            if (element.closest(allowed) || element.closest(".sr-only") || element.classList.contains("sr-only")) continue;
            const style = getComputedStyle(element);
            if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed") continue;
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (rect.right > viewport + 1 || rect.left < -1) {
              offenders.push(`${element.tagName.toLowerCase()}.${element.className || "(no class)"} [${Math.round(rect.left)}..${Math.round(rect.right)}]`);
              if (offenders.length >= 4) break;
            }
          }
          return {
            viewport,
            docWidth: document.documentElement.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            offenders,
          };
        });
        expect(audit.docWidth, `${item.route} at ${width}px document overflow`).toBeLessThanOrEqual(audit.viewport);
        expect(audit.bodyWidth, `${item.route} at ${width}px body overflow`).toBeLessThanOrEqual(audit.viewport);
        expect(audit.offenders, `${item.route} at ${width}px element overflow`).toEqual([]);
      }
    }
  });
});
