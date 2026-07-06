/* ============================================================================
   GitHub Traffic Dashboard — front-end.
   Loads config.json + data/index.json, lazy-loads per-repo series, and renders an
   interactive Chart.js line chart with metric switch, From/To range (two-way bound
   to drag-zoom), quick presets, an all-repos-total overlay, KPI tiles, a table
   twin, and light/dark theming. No hardcoded repo/user names — everything is
   driven by the archived data. All external text (repo names) is inserted with
   textContent, never innerHTML.
   ========================================================================== */
(function () {
  "use strict";

  var Chart = window.Chart;
  if (window.ChartZoom) Chart.register(window.ChartZoom);

  // ── Validated data-viz palette (colorblind-safe; light + dark selected) ─────
  var PALETTE = {
    light: {
      categorical: ["#2a78d6", "#1baf7a", "#eda100", "#008300", "#4a3aa7", "#e34948", "#e87ba4", "#eb6834"],
      aggregate: "#0b0b0b",
      surface: "#fcfcfb", grid: "#e1e0d9", baseline: "#c3c2b7",
      textPrimary: "#0b0b0b", textSecondary: "#52514e", muted: "#898781",
    },
    dark: {
      categorical: ["#3987e5", "#199e70", "#c98500", "#008300", "#9085e9", "#e66767", "#d55181", "#d95926"],
      aggregate: "#ffffff",
      surface: "#1a1a19", grid: "#2c2c2a", baseline: "#383835",
      textPrimary: "#ffffff", textSecondary: "#c3c2b7", muted: "#898781",
    },
  };

  var METRICS = [
    { key: "views", label: "Views", noun: "views", cumulative: true },
    { key: "unique_views", label: "Unique visitors", noun: "unique visitors", cumulative: false },
    { key: "clones", label: "Clones", noun: "clones", cumulative: true },
    { key: "unique_clones", label: "Unique cloners", noun: "unique cloners", cumulative: false },
  ];
  function metricDef(key) { return METRICS.find(function (m) { return m.key === key; }) || METRICS[0]; }

  var AGG_ID = "__aggregate__";

  // ── Formatting (thousands separators + localized dates) ─────────────────────
  var nf = new Intl.NumberFormat();
  var cf = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
  var dtfLong = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
  var dtfDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function fmtInt(n) { return nf.format(Math.round(n)); }
  function fmtCompact(n) { return Math.abs(n) >= 100000 ? cf.format(n) : nf.format(Math.round(n)); }
  // Parse "YYYY-MM-DD" as LOCAL midnight so the calendar day shown always matches
  // the stored date regardless of the viewer's timezone (avoids UTC off-by-one).
  function parseLocal(iso) { var p = iso.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function isoOf(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
  function msOf(iso) { return parseLocal(iso).getTime(); }
  function isoFromMs(ms) { return isoOf(new Date(ms)); }
  function fmtDate(iso) { return dtfLong.format(parseLocal(iso)); }
  function todayISO() { return isoOf(new Date()); }
  function addDays(iso, n) { var d = parseLocal(iso); d.setDate(d.getDate() + n); return isoOf(d); }
  function clampISO(iso, lo, hi) { return iso < lo ? lo : iso > hi ? hi : iso; }

  // ── State ───────────────────────────────────────────────────────────────────
  var state = {
    config: null,
    index: null,
    cache: new Map(),      // id -> series[]
    slotOf: new Map(),     // id -> categorical slot index
    selected: new Set(),   // selected repo ids (may include AGG_ID)
    hidden: new Set(),     // ids toggled off via legend (view-only)
    metric: "views",
    from: null, to: null,
    dataMin: null, dataMax: null,
    themeChoice: "auto",
    chart: null,
    showTable: false,
    repoFilter: "",
  };

  var el = {}; // cached DOM refs

  // ── Theme ─────────────────────────────────────────────────────────────────
  function systemDark() { return window.matchMedia("(prefers-color-scheme: dark)").matches; }
  function resolvedTheme() {
    return state.themeChoice === "dark" || (state.themeChoice === "auto" && systemDark()) ? "dark" : "light";
  }
  function pal() { return PALETTE[resolvedTheme()]; }
  function colorFor(id) {
    if (id === AGG_ID) return pal().aggregate;
    return pal().categorical[(state.slotOf.get(id) || 0) % 8];
  }
  function applyThemeChoice(choice) {
    state.themeChoice = choice;
    try { localStorage.setItem("theme-choice", choice); } catch (e) {}
    document.documentElement.dataset.theme = resolvedTheme();
    if (el.themeToggle) {
      el.themeToggle.querySelectorAll("button").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.dataset.themeChoice === choice));
      });
    }
    restyleChart();
    renderLegend();
    renderKpis();
    renderRepoPicker();
    if (state.showTable) renderTable();
  }

  // ── Data loading ────────────────────────────────────────────────────────────
  function fetchJson(url) {
    return fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error(url + " → " + r.status);
      return r.json();
    });
  }
  function repoById(id) { return state.index.repos.find(function (r) { return r.id === id; }); }

  function getSeries(id) {
    if (state.cache.has(id)) return Promise.resolve(state.cache.get(id));
    var url = id === AGG_ID ? "data/aggregate.json" : "data/" + repoById(id).path;
    return fetchJson(url)
      .then(function (j) {
        var s = Array.isArray(j.series) ? j.series : [];
        state.cache.set(id, s);
        return s;
      })
      .catch(function (e) {
        console.warn("Failed to load", id, e);
        state.cache.set(id, []);
        return [];
      });
  }
  function ensureLoaded(ids) {
    var missing = ids.filter(function (id) { return !state.cache.has(id); });
    if (!missing.length) return Promise.resolve();
    el.chartWrap.classList.add("loading");
    return Promise.all(missing.map(getSeries)).then(function () {
      el.chartWrap.classList.remove("loading");
    });
  }

  // ── Transforms ──────────────────────────────────────────────────────────────
  function selectedRepoIds() {
    // repos in index order, then aggregate last (drawn last = on top)
    var ids = state.index.repos
      .filter(function (r) { return state.selected.has(r.id); })
      .map(function (r) { return r.id; });
    if (state.selected.has(AGG_ID)) ids.push(AGG_ID);
    return ids;
  }
  function inRange(date) { return date >= state.from && date <= state.to; }

  /** Sum selected repo series (excluding the aggregate line) by date → Map. */
  function combinedSourceSeries() {
    var repoIds = selectedRepoIds().filter(function (id) { return id !== AGG_ID; });
    if (repoIds.length) {
      var byDate = new Map();
      repoIds.forEach(function (id) {
        (state.cache.get(id) || []).forEach(function (row) {
          var acc = byDate.get(row.date) || { date: row.date, views: 0, unique_views: 0, clones: 0, unique_clones: 0 };
          acc.views += row.views; acc.unique_views += row.unique_views;
          acc.clones += row.clones; acc.unique_clones += row.unique_clones;
          byDate.set(row.date, acc);
        });
      });
      return Array.from(byDate.values()).sort(byDateAsc);
    }
    if (state.selected.has(AGG_ID)) return (state.cache.get(AGG_ID) || []).slice();
    return [];
  }
  function byDateAsc(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }

  /** Total of one metric for a repo over [from,to] — used to rank "Top 5". */
  function repoMetricTotal(id, metric, from, to) {
    var s = state.cache.get(id) || [];
    var total = 0;
    for (var i = 0; i < s.length; i++) {
      if (s[i].date >= from && s[i].date <= to) total += s[i][metric] || 0;
    }
    return total;
  }

  // ── Chart ─────────────────────────────────────────────────────────────────
  function buildDatasets() {
    var m = state.metric;
    return selectedRepoIds().map(function (id) {
      var series = state.cache.get(id) || [];
      var isAgg = id === AGG_ID;
      var color = colorFor(id);
      return {
        repoId: id,
        label: isAgg ? "All repos (total)" : id.replace("__", "/"),
        data: series.map(function (row) { return { x: msOf(row.date), y: row[m] }; }),
        borderColor: color,
        backgroundColor: color,
        borderWidth: isAgg ? 3 : 2,
        pointRadius: pointRadius,
        pointHoverRadius: 5,
        pointBackgroundColor: color,
        pointBorderColor: pal().surface,
        pointBorderWidth: 2,
        cubicInterpolationMode: "monotone",
        tension: 0.35,
        hidden: state.hidden.has(id),
        order: isAgg ? 0 : 1,
        _agg: isAgg,
      };
    });
  }
  // Show a dot only for tiny series (so a 1-day repo is visible) and at the line end.
  function pointRadius(ctx) {
    var n = ctx.dataset.data.length;
    if (n <= 3) return 3.5;
    return ctx.dataIndex === n - 1 ? 3 : 0;
  }
  function visibleSelectedIds() {
    return selectedRepoIds().filter(function (id) { return !state.hidden.has(id); });
  }
  // Reserve right margin for end-labels only when 1–4 series are visible.
  function endLabelPadding() {
    var n = visibleSelectedIds().length;
    return n >= 1 && n <= 4 ? 92 : 16;
  }
  function applyEndLabelPadding() {
    // Set only the leaf — never reassign chart.options.layout/padding (they are
    // Chart.js option proxies; assigning one onto itself creates a circular
    // reference and blows the stack on the next resolve).
    if (!state.chart) return;
    var pad = state.chart.options.layout && state.chart.options.layout.padding;
    if (pad) pad.right = endLabelPadding();
  }

  function chartOptions() {
    var p = pal();
    var m = metricDef(state.metric);
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 220 },
      interaction: { mode: "index", intersect: false, axis: "x" },
      layout: { padding: { top: 8, right: endLabelPadding(), bottom: 0, left: 0 } },
      scales: {
        x: {
          type: "time",
          time: { round: "day", displayFormats: { day: "MMM d", week: "MMM d", month: "MMM yyyy", year: "yyyy" } },
          min: state.from ? msOf(state.from) : undefined,
          max: state.to ? msOf(state.to) + 86399999 : undefined,
          grid: { color: p.grid, drawTicks: false },
          border: { color: p.baseline },
          ticks: { color: p.muted, maxRotation: 0, autoSkip: true, autoSkipPadding: 24, padding: 8, font: { size: 11 } },
        },
        y: {
          beginAtZero: true,
          grid: { color: p.grid, drawTicks: false },
          border: { display: false },
          title: { display: true, text: m.label, color: p.textSecondary, font: { size: 12, weight: "600" } },
          ticks: { color: p.muted, padding: 8, font: { size: 11 }, callback: function (v) { return fmtCompact(v); } },
        },
      },
      plugins: {
        legend: { display: false }, // custom HTML legend
        tooltip: { enabled: false, external: externalTooltip },
        zoom: {
          // Interactive zoom/pan is OFF by design: the wheel must scroll the PAGE,
          // never the chart (scroll-hijacking is a well-known annoyance). Focus a
          // period with the From/To inputs and the 7d/30d/90d/All presets instead.
          pan: { enabled: false },
          zoom: { wheel: { enabled: false }, pinch: { enabled: false }, drag: { enabled: false } },
        },
      },
    };
  }

  // Vertical crosshair at the active tooltip position.
  var crosshairPlugin = {
    id: "crosshair",
    afterDatasetsDraw: function (chart) {
      var t = chart.tooltip;
      if (!t || !t.getActiveElements || !t.getActiveElements().length) return;
      var x = t.getActiveElements()[0].element.x;
      var top = chart.chartArea.top, bottom = chart.chartArea.bottom;
      var ctx = chart.ctx;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, top); ctx.lineTo(x, bottom);
      ctx.lineWidth = 1; ctx.strokeStyle = pal().baseline;
      ctx.stroke();
      ctx.restore();
    },
  };

  // Selective direct end-labels (only when 1–4 visible series; else legend carries it).
  var endLabelPlugin = {
    id: "endLabels",
    afterDatasetsDraw: function (chart) {
      try {
        var vis = chart.data.datasets
          .map(function (ds, i) { return { ds: ds, i: i }; })
          .filter(function (o) { return !chart.getDatasetMeta(o.i).hidden && o.ds.data.length; });
        if (vis.length < 1 || vis.length > 4) return;
        var area = chart.chartArea, ctx = chart.ctx;
        var labels = [];
        vis.forEach(function (o) {
          var meta = chart.getDatasetMeta(o.i);
          // last point whose x is within the visible area
          var pt = null;
          for (var k = meta.data.length - 1; k >= 0; k--) {
            var el2 = meta.data[k];
            if (el2.x >= area.left - 0.5 && el2.x <= area.right + 0.5) { pt = el2; break; }
          }
          if (!pt) return;
          var short = o.ds._agg ? "Total" : String(o.ds.label).split("/").pop();
          labels.push({ y: pt.y, color: o.ds.borderColor, text: short });
        });
        if (!labels.length) return;
        labels.sort(function (a, b) { return a.y - b.y; });
        for (var j = 1; j < labels.length; j++) {
          if (labels[j].y - labels[j - 1].y < 14) labels[j].y = labels[j - 1].y + 14;
        }
        ctx.save();
        ctx.font = "600 11px " + getComputedStyle(document.body).fontFamily;
        ctx.textBaseline = "middle";
        var p = pal();
        var maxTextW = Math.max(24, chart.width - area.right - 16); // fits inside reserved margin
        labels.forEach(function (L) {
          var y = Math.min(Math.max(L.y, area.top + 7), area.bottom - 7);
          var x = area.right + 6;
          var text = truncateToWidth(ctx, L.text, maxTextW);
          ctx.beginPath(); ctx.arc(x, y, 3, 0, 2 * Math.PI); ctx.fillStyle = L.color; ctx.fill();
          ctx.lineWidth = 3; ctx.strokeStyle = p.surface;
          ctx.strokeText(text, x + 7, y);
          ctx.fillStyle = p.textPrimary;
          ctx.fillText(text, x + 7, y);
        });
        ctx.restore();
      } catch (e) { /* never let a label break the chart */ }
    },
  };

  function truncateToWidth(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    var t = text;
    while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
    return t + "…";
  }

  function createChart() {
    var ctx = el.chart.getContext("2d");
    state.chart = new Chart(ctx, { type: "line", data: { datasets: buildDatasets() }, options: chartOptions(), plugins: [crosshairPlugin, endLabelPlugin] });
  }
  function updateChartData() {
    if (!state.chart) return;
    state.chart.data.datasets = buildDatasets();
    var o = state.chart.options;
    o.scales.y.title.text = metricDef(state.metric).label;
    o.scales.x.min = state.from ? msOf(state.from) : undefined;
    o.scales.x.max = state.to ? msOf(state.to) + 86399999 : undefined;
    applyEndLabelPadding();
    state.chart.update();
  }
  function restyleChart() {
    if (!state.chart) return;
    var p = pal(), o = state.chart.options;
    o.scales.x.grid.color = p.grid; o.scales.x.border.color = p.baseline; o.scales.x.ticks.color = p.muted;
    o.scales.y.grid.color = p.grid; o.scales.y.ticks.color = p.muted; o.scales.y.title.color = p.textSecondary;
    state.chart.data.datasets.forEach(function (ds) {
      var c = colorFor(ds.repoId);
      ds.borderColor = c; ds.backgroundColor = c; ds.pointBackgroundColor = c; ds.pointBorderColor = p.surface;
    });
    state.chart.update("none");
  }

  // ── External tooltip (crosshair readout listing every series) ───────────────
  function externalTooltip(context) {
    var tt = context.tooltip;
    var box = el.tooltip;
    if (!tt || tt.opacity === 0) { box.style.opacity = 0; box.setAttribute("aria-hidden", "true"); return; }

    if (tt.body && tt.dataPoints && tt.dataPoints.length) {
      var iso = isoFromMs(tt.dataPoints[0].parsed.x);
      // Clear + rebuild with textContent (repo names are untrusted).
      box.textContent = "";
      var head = document.createElement("div");
      head.className = "tt-date";
      head.textContent = fmtDate(iso);
      box.appendChild(head);

      var rows = tt.dataPoints.slice().sort(function (a, b) { return b.parsed.y - a.parsed.y; });
      rows.forEach(function (dp) {
        var ds = dp.dataset;
        var row = document.createElement("div"); row.className = "tt-row";
        var key = document.createElement("span"); key.className = "tt-key"; key.style.background = ds.borderColor;
        var name = document.createElement("span"); name.className = "tt-name"; name.textContent = ds.label;
        var val = document.createElement("span"); val.className = "tt-val"; val.textContent = fmtInt(dp.parsed.y);
        row.appendChild(key); row.appendChild(name); row.appendChild(val);
        box.appendChild(row);
      });
    }

    // Position: fixed, follow caret, flip near right edge.
    var canvasRect = context.chart.canvas.getBoundingClientRect();
    var x = canvasRect.left + tt.caretX;
    var y = canvasRect.top + tt.caretY;
    box.style.opacity = 1;
    box.setAttribute("aria-hidden", "false");
    var w = box.offsetWidth, h = box.offsetHeight;
    var left = x + 14; if (left + w > window.innerWidth - 8) left = x - w - 14;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    var top = y - h / 2; top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    box.style.left = left + "px";
    box.style.top = top + "px";
  }

  // ── KPIs ────────────────────────────────────────────────────────────────────
  function aggregateOver(series, from, to) {
    var out = { views: 0, unique_views: 0, clones: 0, unique_clones: 0, uvDays: 0, ucDays: 0, days: 0 };
    series.forEach(function (r) {
      if (r.date < from || r.date > to) return;
      out.days++;
      out.views += r.views; out.clones += r.clones;
      out.unique_views += r.unique_views; if (r.unique_views > 0) out.uvDays++;
      out.unique_clones += r.unique_clones; if (r.unique_clones > 0) out.ucDays++;
    });
    return out;
  }
  function renderKpis() {
    var src = combinedSourceSeries();
    var cur = aggregateOver(src, state.from, state.to);
    var len = Math.max(1, Math.round((msOf(state.to) - msOf(state.from)) / 86400000) + 1);
    var prevTo = addDays(state.from, -1);
    var prevFrom = addDays(prevTo, -(len - 1));
    var prev = aggregateOver(src, prevFrom, prevTo);

    // uniques shown as daily AVERAGE — never summed across days (SPEC §8).
    var curAvgUV = cur.uvDays ? cur.unique_views / cur.uvDays : 0;
    var prevAvgUV = prev.uvDays ? prev.unique_views / prev.uvDays : 0;
    var curAvgUC = cur.ucDays ? cur.unique_clones / cur.ucDays : 0;
    var prevAvgUC = prev.ucDays ? prev.unique_clones / prev.ucDays : 0;

    var tiles = [
      { key: "views", label: "Total views", sub: "in range", value: cur.views, prev: prev.views, fmt: fmtCompact, color: pal().categorical[0] },
      { key: "unique_views", label: "Unique visitors", sub: "avg / day", value: curAvgUV, prev: prevAvgUV, fmt: fmtInt, color: pal().categorical[1] },
      { key: "clones", label: "Total clones", sub: "in range", value: cur.clones, prev: prev.clones, fmt: fmtCompact, color: pal().categorical[7] },
      { key: "unique_clones", label: "Unique cloners", sub: "avg / day", value: curAvgUC, prev: prevAvgUC, fmt: fmtInt, color: pal().categorical[4] },
    ];

    el.kpiRow.textContent = "";
    tiles.forEach(function (t) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "kpi" + (t.key === state.metric ? " is-active" : "");
      card.setAttribute("aria-pressed", String(t.key === state.metric));
      card.title = "Show " + t.label + " on the chart";
      card.addEventListener("click", function () { setMetric(t.key); });

      var lab = document.createElement("div"); lab.className = "kpi-label";
      var dot = document.createElement("span"); dot.className = "kpi-dot"; dot.style.background = t.color;
      var labText = document.createElement("span"); labText.textContent = t.label;
      lab.appendChild(dot); lab.appendChild(labText);

      var val = document.createElement("div"); val.className = "kpi-value"; val.textContent = t.fmt(t.value);

      var sub = document.createElement("div"); sub.className = "kpi-sub";
      var subText = document.createElement("span"); subText.textContent = t.sub;
      sub.appendChild(subText);
      if (prev.days > 0 && t.prev > 0) {
        var pct = ((t.value - t.prev) / t.prev) * 100;
        var d = document.createElement("span");
        var dir = pct > 0.5 ? "up" : pct < -0.5 ? "down" : "flat";
        d.className = "kpi-delta " + dir;
        d.textContent = (pct > 0 ? "▲ " : pct < 0 ? "▼ " : "· ") + Math.abs(pct).toFixed(0) + "%";
        d.title = "vs previous " + len + " days";
        sub.appendChild(d);
      }

      card.appendChild(lab); card.appendChild(val); card.appendChild(sub);
      el.kpiRow.appendChild(card);
    });
  }

  // ── Legend (custom, line keys, click-to-toggle) ─────────────────────────────
  function renderLegend() {
    if (!state.chart) return;
    el.legend.textContent = "";
    var ids = selectedRepoIds();
    if (ids.length < 1) return;
    ids.forEach(function (id) {
      var series = state.cache.get(id) || [];
      var last = null;
      for (var i = series.length - 1; i >= 0; i--) { if (inRange(series[i].date)) { last = series[i]; break; } }
      var item = document.createElement("button");
      item.type = "button";
      item.className = "legend-item" + (state.hidden.has(id) ? " is-hidden" : "");
      var key = document.createElement("span");
      key.className = "legend-key" + (id === AGG_ID ? " agg" : "");
      key.style.background = colorFor(id);
      var label = document.createElement("span"); label.className = "legend-label";
      label.textContent = id === AGG_ID ? "All repos (total)" : id.replace("__", "/");
      item.appendChild(key); item.appendChild(label);
      if (last) {
        var v = document.createElement("span"); v.className = "legend-val";
        v.textContent = fmtInt(last[state.metric]);
        item.appendChild(v);
      }
      item.addEventListener("click", function () { toggleHidden(id); });
      el.legend.appendChild(item);
    });
  }
  function toggleHidden(id) {
    if (state.hidden.has(id)) state.hidden.delete(id); else state.hidden.add(id);
    var idx = state.chart.data.datasets.findIndex(function (d) { return d.repoId === id; });
    if (idx >= 0) { state.chart.setDatasetVisibility(idx, !state.hidden.has(id)); applyEndLabelPadding(); state.chart.update(); }
    renderLegend();
    el.chartSub.textContent = summarizeSub();
  }

  // ── Table twin ──────────────────────────────────────────────────────────────
  function renderTable() {
    var ids = selectedRepoIds();
    var m = metricDef(state.metric);
    var table = el.dataTable;
    table.textContent = "";

    var caption = document.createElement("caption");
    caption.textContent = m.label + " · " + fmtDate(state.from) + " – " + fmtDate(state.to);
    table.appendChild(caption);

    if (!ids.length) {
      var em = document.createElement("tbody");
      var tr = document.createElement("tr"); var td = document.createElement("td");
      td.textContent = "Select one or more repositories to see the data table.";
      td.style.textAlign = "left"; td.colSpan = 2; tr.appendChild(td); em.appendChild(tr); table.appendChild(em);
      return;
    }

    // union of in-range dates
    var dateSet = new Set();
    ids.forEach(function (id) { (state.cache.get(id) || []).forEach(function (r) { if (inRange(r.date)) dateSet.add(r.date); }); });
    var dates = Array.from(dateSet).sort();

    var thead = document.createElement("thead");
    var htr = document.createElement("tr");
    var hd = document.createElement("th"); hd.textContent = "Date"; htr.appendChild(hd);
    ids.forEach(function (id) {
      var th = document.createElement("th");
      var sw = document.createElement("span"); sw.className = "th-key"; sw.style.background = colorFor(id);
      var nm = document.createElement("span"); nm.textContent = id === AGG_ID ? "Total" : id.replace("__", "/");
      th.appendChild(sw); th.appendChild(nm); htr.appendChild(th);
    });
    thead.appendChild(htr); table.appendChild(thead);

    var lookups = ids.map(function (id) {
      var map = new Map(); (state.cache.get(id) || []).forEach(function (r) { map.set(r.date, r[m.key]); }); return map;
    });

    var tbody = document.createElement("tbody");
    dates.forEach(function (date) {
      var tr = document.createElement("tr");
      var dtd = document.createElement("td"); dtd.textContent = fmtDate(date); tr.appendChild(dtd);
      lookups.forEach(function (map) {
        var td = document.createElement("td");
        td.textContent = map.has(date) ? fmtInt(map.get(date)) : "—";
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    // footer: sum for cumulative metrics, avg/day for uniques
    var tfoot = document.createElement("tfoot");
    var ftr = document.createElement("tr");
    var flabel = document.createElement("th"); flabel.textContent = m.cumulative ? "Total" : "Avg / day"; ftr.appendChild(flabel);
    ids.forEach(function (id) {
      var series = (state.cache.get(id) || []).filter(function (r) { return inRange(r.date); });
      var td = document.createElement("td");
      if (m.cumulative) {
        td.textContent = fmtInt(series.reduce(function (s, r) { return s + r[m.key]; }, 0));
      } else {
        var days = series.filter(function (r) { return r[m.key] > 0; }).length;
        var sum = series.reduce(function (s, r) { return s + r[m.key]; }, 0);
        td.textContent = days ? fmtInt(sum / days) : "—";
      }
      ftr.appendChild(td);
    });
    tfoot.appendChild(ftr); table.appendChild(tfoot);
  }

  // ── Overlay (loading / empty states) ────────────────────────────────────────
  function setOverlay(mode, msg, sub) {
    var o = el.overlay;
    o.textContent = "";
    if (!mode) { o.classList.remove("show"); return; }
    o.classList.add("show");
    if (mode === "loading") { var sp = document.createElement("div"); sp.className = "spinner"; o.appendChild(sp); }
    var m = document.createElement("div"); m.className = "msg"; m.textContent = msg || "";
    if (sub) { var s = document.createElement("small"); s.textContent = sub; m.appendChild(s); }
    o.appendChild(m);
  }
  function refreshOverlay() {
    var ids = selectedRepoIds();
    if (!state.index.repos.length) { setOverlay("empty", "No repositories yet.", "Run the archiver (Actions → archive-traffic) to seed data/."); return; }
    if (!ids.length) { setOverlay("empty", "Select a repository", "Pick one or more repos on the left, or toggle “All repos (total)”."); return; }
    var anyInRange = ids.some(function (id) { return (state.cache.get(id) || []).some(function (r) { return inRange(r.date); }); });
    if (!anyInRange) { setOverlay("empty", "No data in this date range", "Widen the range or press All."); return; }
    setOverlay(null);
  }

  // ── Range wiring ────────────────────────────────────────────────────────────
  function syncRangeInputs() { el.from.value = state.from; el.to.value = state.to; }
  function applyRange(from, to, opts) {
    opts = opts || {};
    from = clampISO(from, state.dataMin, state.dataMax);
    to = clampISO(to, state.dataMin, state.dataMax);
    if (from > to) { var t = from; from = to; to = t; }
    state.from = from; state.to = to;
    syncRangeInputs();
    if (opts.preset !== undefined) setActivePreset(opts.preset);
    updateChartData();
    postRangeRefresh();
  }
  function postRangeRefresh() {
    el.chartSub.textContent = summarizeSub();
    renderKpis();
    renderLegend();
    refreshOverlay();
    if (state.showTable) renderTable();
  }
  function summarizeSub() {
    var ids = selectedRepoIds();
    var n = ids.filter(function (id) { return !state.hidden.has(id); }).length;
    return n + (n === 1 ? " series" : " series") + " · " + fmtDate(state.from) + " – " + fmtDate(state.to);
  }
  function setActivePreset(days) {
    el.presets.querySelectorAll("button").forEach(function (b) {
      b.classList.toggle("is-active", String(b.dataset.days) === String(days));
    });
  }

  // ── Selection wiring ────────────────────────────────────────────────────────
  function toggleRepo(id, on) {
    if (on) state.selected.add(id); else { state.selected.delete(id); state.hidden.delete(id); }
    var ids = selectedRepoIds();
    ensureLoaded(ids).then(function () {
      updateChartData();
      renderRepoPicker();
      postRangeRefresh();
    });
  }

  // ── Repo picker ─────────────────────────────────────────────────────────────
  function repoDaysLabel(r) {
    if (!r.first_date) return "no data";
    var d = Math.round((msOf(r.last_date) - msOf(r.first_date)) / 86400000) + 1;
    return d + (d === 1 ? " day" : " days");
  }
  function makeRepoItem(id, name, ownerName, sub, isAgg) {
    var selected = state.selected.has(id);
    var label = document.createElement("label");
    label.className = "repo-item" + (selected ? " is-selected" : "") + (isAgg ? " pinned" : "");
    label.dataset.id = id;
    // Full name on hover-pause (names are often truncated in the list).
    label.title = isAgg ? "All repositories combined" : (ownerName ? ownerName + "/" + name : name);
    var cb = document.createElement("input");
    cb.type = "checkbox"; cb.className = "visually-hidden"; cb.checked = selected;
    cb.addEventListener("change", function () { toggleRepo(id, cb.checked); });
    var sw = document.createElement("span");
    sw.className = "repo-swatch" + (isAgg ? " line" : "");
    sw.style.background = colorFor(id);
    var meta = document.createElement("span"); meta.className = "repo-meta";
    var nm = document.createElement("span"); nm.className = "repo-name";
    if (ownerName) { var o = document.createElement("span"); o.className = "repo-owner"; o.textContent = ownerName + "/"; nm.appendChild(o); }
    nm.appendChild(document.createTextNode(name));
    var dd = document.createElement("span"); dd.className = "repo-days"; dd.textContent = sub;
    meta.appendChild(nm); meta.appendChild(dd);
    label.appendChild(cb); label.appendChild(sw); label.appendChild(meta);
    return label;
  }
  function renderRepoPicker() {
    var list = el.repoList;
    list.textContent = "";
    var filter = state.repoFilter.toLowerCase();

    // pinned aggregate (only if there is any aggregate data)
    if (state.aggregateHasData) {
      list.appendChild(makeRepoItem(AGG_ID, "All repos (total)", "", state.index.repos.length + " repos", true));
    }

    var shown = 0;
    state.index.repos.forEach(function (r) {
      if (filter && r.id.toLowerCase().indexOf(filter) === -1) return;
      shown++;
      list.appendChild(makeRepoItem(r.id, r.repo, r.owner, repoDaysLabel(r), false));
    });
    if (!shown && filter) {
      var none = document.createElement("p"); none.className = "note"; none.textContent = "No repositories match “" + state.repoFilter + "”.";
      list.appendChild(none);
    }

    var selCount = state.index.repos.filter(function (r) { return state.selected.has(r.id); }).length;
    el.repoCount.textContent = selCount + " / " + state.index.repos.length + " selected";
    el.colorNote.hidden = state.index.repos.length <= 8;
    if (state.index.repos.length > 8) {
      el.colorNote.textContent = "With more than 8 repositories, some line colors repeat — the legend and end labels keep them distinguishable.";
    }
  }

  // ── Metric control ──────────────────────────────────────────────────────────
  // Single entry point for switching the active metric — used by the top segmented
  // control AND the clickable KPI tiles, so both stay in sync.
  function setMetric(key) {
    if (state.metric === key) return;
    state.metric = key;
    el.chartTitle.textContent = metricDef(key).label;
    renderMetricControl();
    updateChartData();
    postRangeRefresh();
  }
  function renderMetricControl() {
    el.metricControl.textContent = "";
    METRICS.forEach(function (m) {
      var b = document.createElement("button");
      b.type = "button"; b.textContent = m.label;
      b.setAttribute("aria-pressed", String(m.key === state.metric));
      b.addEventListener("click", function () { setMetric(m.key); });
      el.metricControl.appendChild(b);
    });
  }

  // ── Boot ────────────────────────────────────────────────────────────────────
  function pickDefaults() {
    var withData = state.index.repos.filter(function (r) { return r.first_date; });
    withData.sort(function (a, b) {
      var sa = msOf(a.last_date) - msOf(a.first_date);
      var sb = msOf(b.last_date) - msOf(b.first_date);
      return sb - sa;
    });
    withData.slice(0, 3).forEach(function (r) { state.selected.add(r.id); });
    if (!state.selected.size && state.aggregateHasData) state.selected.add(AGG_ID);
  }

  function mountShell() {
    var tpl = document.getElementById("app-template");
    el.app = document.getElementById("app");
    el.app.textContent = "";
    el.app.appendChild(tpl.content.cloneNode(true));

    el.layout = document.getElementById("layout");
    el.sidebar = document.getElementById("sidebar");
    el.sidebarResize = document.getElementById("sidebar-resize");
    el.themeToggle = document.getElementById("theme-toggle");
    el.metricControl = document.getElementById("metric-control");
    el.from = document.getElementById("from");
    el.to = document.getElementById("to");
    el.presets = document.getElementById("presets");
    el.reset = document.getElementById("reset");
    el.toggleTable = document.getElementById("toggle-table");
    el.repoList = document.getElementById("repo-list");
    el.repoSearch = document.getElementById("repo-search");
    el.repoCount = document.getElementById("repo-count");
    el.colorNote = document.getElementById("color-note");
    el.selectNone = document.getElementById("select-none");
    el.selectTop = document.getElementById("select-top");
    el.kpiRow = document.getElementById("kpi-row");
    el.chart = document.getElementById("chart");
    el.chartWrap = document.getElementById("chart-wrap");
    el.overlay = document.getElementById("chart-overlay");
    el.legend = document.getElementById("legend");
    el.tableCard = document.getElementById("table-card");
    el.dataTable = document.getElementById("data-table");
    el.chartTitle = document.getElementById("chart-title");
    el.chartSub = document.getElementById("chart-sub");
    el.siteTitle = document.getElementById("site-title");
    el.footerGenerated = document.getElementById("footer-generated");
    el.tooltip = document.createElement("div");
    el.tooltip.className = "chart-tooltip"; el.tooltip.setAttribute("aria-hidden", "true");
    document.body.appendChild(el.tooltip);
  }

  function wireEvents() {
    el.themeToggle.querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () { applyThemeChoice(b.dataset.themeChoice); });
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () {
      if (state.themeChoice === "auto") applyThemeChoice("auto");
    });
    el.from.addEventListener("change", function () { if (el.from.value) applyRange(el.from.value, state.to, { preset: null }); });
    el.to.addEventListener("change", function () { if (el.to.value) applyRange(state.from, el.to.value, { preset: null }); });
    el.presets.querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () {
        var d = b.dataset.days;
        if (d === "all") { applyRange(state.dataMin, state.dataMax, { preset: "all" }); }
        else { var days = +d; applyRange(addDays(state.dataMax, -(days - 1)), state.dataMax, { preset: days }); }
      });
    });
    el.reset.addEventListener("click", function () {
      if (state.chart && state.chart.resetZoom) { try { state.chart.resetZoom("none"); } catch (e) {} }
      applyRange(defaultFrom(), state.dataMax, { preset: defaultPreset() });
    });
    el.toggleTable.addEventListener("click", function () {
      state.showTable = !state.showTable;
      el.toggleTable.setAttribute("aria-pressed", String(state.showTable));
      el.tableCard.hidden = !state.showTable;
      if (state.showTable) renderTable();
    });
    wireSidebarResize();
    el.repoSearch.addEventListener("input", function () { state.repoFilter = el.repoSearch.value.trim(); renderRepoPicker(); });
    el.selectNone.addEventListener("click", function () {
      state.selected.clear(); state.hidden.clear();
      updateChartData(); renderRepoPicker(); postRangeRefresh();
    });
    el.selectTop.addEventListener("click", function () {
      // Rank by the CURRENTLY-selected metric over the current date range. This
      // needs every repo's series, so load them all first (then they're cached).
      var withData = state.index.repos.filter(function (r) { return r.first_date; }).map(function (r) { return r.id; });
      ensureLoaded(withData).then(function () {
        var ranked = withData
          .map(function (id) { return { id: id, val: repoMetricTotal(id, state.metric, state.from, state.to) }; })
          .sort(function (a, b) { return b.val - a.val; });
        state.selected.clear(); state.hidden.clear();
        ranked.slice(0, 5).forEach(function (x) { state.selected.add(x.id); });
        updateChartData(); renderRepoPicker(); postRangeRefresh();
      });
    });
  }

  // Draggable sidebar width. Clamped left-biased (min 220 / max 400px) so the
  // panel can widen a bit to show long repo names, but never crowd out the chart.
  var SIDEBAR_MIN = 220, SIDEBAR_MAX = 400;
  function setSidebarWidth(px, persist) {
    var w = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, px));
    el.layout.style.setProperty("--sidebar-w", w + "px");
    if (persist) { try { localStorage.setItem("sidebar-w", String(w)); } catch (e) {} }
    return w;
  }
  function restoreSidebarWidth() {
    try {
      var saved = parseFloat(localStorage.getItem("sidebar-w"));
      if (saved) setSidebarWidth(saved, false);
    } catch (e) {}
  }
  function wireSidebarResize() {
    var handle = el.sidebarResize;
    if (!handle) return;
    handle.addEventListener("pointerdown", function (e) {
      e.preventDefault();
      var startX = e.clientX;
      var startW = el.sidebar.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);
      handle.classList.add("dragging");
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";
      function move(ev) { setSidebarWidth(startW + (ev.clientX - startX), false); }
      function up(ev) {
        handle.classList.remove("dragging");
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
        setSidebarWidth(el.sidebar.getBoundingClientRect().width, true);
        if (state.chart) state.chart.resize();
      }
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
    // double-click resets to default width
    handle.addEventListener("dblclick", function () {
      el.layout.style.removeProperty("--sidebar-w");
      try { localStorage.removeItem("sidebar-w"); } catch (e) {}
      if (state.chart) state.chart.resize();
    });
  }

  function defaultFrom() {
    var days = (state.config && state.config.default_range_days) || 90;
    return clampISO(addDays(state.dataMax, -(days - 1)), state.dataMin, state.dataMax);
  }
  function defaultPreset() {
    var days = (state.config && state.config.default_range_days) || 90;
    return [7, 30, 90].indexOf(days) >= 0 ? days : null;
  }

  function computeExtent() {
    var mins = [], maxs = [];
    state.index.repos.forEach(function (r) { if (r.first_date) { mins.push(r.first_date); maxs.push(r.last_date); } });
    state.dataMin = mins.length ? mins.reduce(function (a, b) { return a < b ? a : b; }) : todayISO();
    state.dataMax = maxs.length ? maxs.reduce(function (a, b) { return a > b ? a : b; }) : todayISO();
  }

  function init() {
    Promise.all([
      fetchJson("config.json").catch(function () { return {}; }),
      fetchJson("data/index.json").catch(function () { return { generated_at: null, repos: [] }; }),
      fetchJson("data/aggregate.json").catch(function () { return { series: [] }; }),
    ]).then(function (res) {
      state.config = res[0] || {};
      state.index = res[1] || { repos: [] };
      if (!Array.isArray(state.index.repos)) state.index.repos = [];
      state.index.repos.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
      state.index.repos.forEach(function (r, i) { state.slotOf.set(r.id, i % 8); });
      state.aggregateHasData = Array.isArray(res[2].series) && res[2].series.length > 0;
      if (state.aggregateHasData) state.cache.set(AGG_ID, res[2].series);

      state.metric = metricDef(state.config.default_metric || "views").key;
      try { state.themeChoice = localStorage.getItem("theme-choice") || "auto"; } catch (e) { state.themeChoice = "auto"; }

      computeExtent();
      state.to = state.dataMax;
      state.from = defaultFrom();

      pickDefaults();

      mountShell();
      restoreSidebarWidth();
      // titles
      el.siteTitle.textContent = state.config.site_title || "GitHub Traffic Dashboard";
      document.title = state.config.site_title || "GitHub Traffic Dashboard";
      el.chartTitle.textContent = metricDef(state.metric).label;
      if (state.index.generated_at) {
        el.footerGenerated.textContent = "Data updated " + dtfDateTime.format(new Date(state.index.generated_at));
      } else { el.footerGenerated.textContent = "No data yet"; }

      // theme buttons state
      el.themeToggle.querySelectorAll("button").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.dataset.themeChoice === state.themeChoice));
      });

      renderMetricControl();
      renderRepoPicker();
      wireEvents();
      syncRangeInputs();
      setActivePreset(defaultPreset());

      ensureLoaded(selectedRepoIds()).then(function () {
        createChart();
        postRangeRefresh();
      });
    }).catch(function (err) {
      var app = document.getElementById("app");
      app.textContent = "";
      var box = document.createElement("div"); box.className = "boot";
      box.textContent = "Failed to load dashboard data. See console for details.";
      app.appendChild(box);
      console.error(err);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
