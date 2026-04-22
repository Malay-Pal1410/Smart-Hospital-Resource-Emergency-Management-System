const appState = {
  overview: null,
  latestResults: {}
};

function $(selector) {
  return document.querySelector(selector);
}

function createElement(tag, className, html) {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  if (html !== undefined) {
    element.innerHTML = html;
  }
  return element;
}

function showToast(message) {
  const toast = createElement("div", "toast", message);
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 2600);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json"
    },
    ...options
  });

  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || "Request failed");
  }

  return payload;
}

function formatTime(value) {
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function renderHeader(overview) {
  $("#hospitalName").textContent = overview.hospitalName;
  const badge = $("#storageBadge");
  const mode = overview.persistence?.mode === "mongodb" && overview.persistence.connected ? "MongoDB Live" : "Memory Mode";
  badge.textContent = mode;
  $("#storageDetail").textContent =
    overview.persistence?.mode === "mongodb" && overview.persistence.connected
      ? `Connected to MongoDB database "${overview.persistence.dbName}" using collection "${overview.persistence.collectionName}". Last sync at ${formatTime(overview.persistence.lastSyncAt)}.`
      : overview.persistence?.uriConfigured
        ? `MongoDB URI is configured, but the app is currently running in memory fallback. ${overview.persistence.error || "Check the connection string and database access."}`
        : "MongoDB is optional right now. Add MONGODB_URI to persist the live hospital dataset between restarts.";
}

function renderMetrics(overview) {
  const grid = $("#metricsGrid");
  grid.innerHTML = "";

  const metricCards = [
    ["Emergency Queue", overview.metrics.emergencyQueue],
    ["Free Beds", overview.metrics.freeBeds],
    ["Occupied Beds", overview.metrics.occupiedBeds],
    ["Doctors Scheduled", overview.metrics.doctorsScheduled],
    ["ICU Optimized", overview.metrics.criticalPatientsOptimized],
    ["Ambulances Available", overview.metrics.ambulancesAvailable],
    ["Occupancy Rate", `${overview.metrics.occupancyRate}%`],
    ["Avg. Triage Score", overview.metrics.averageTriageScore]
  ];

  metricCards.forEach(([label, value]) => {
    const card = createElement("div", "metric-card");
    card.innerHTML = `<span>${label}</span><strong>${value}</strong>`;
    grid.appendChild(card);
  });
}

function sparklineSvg(series, colors, labels) {
  const width = 420;
  const height = 140;
  const padding = 14;
  const max = Math.max(...series.flat(), 1);
  const min = Math.min(...series.flat(), 0);
  const range = Math.max(max - min, 1);

  const paths = series
    .map((values, seriesIndex) => {
      const points = values.map((value, index) => {
        const x = padding + (index * (width - padding * 2)) / Math.max(values.length - 1, 1);
        const y = height - padding - ((value - min) / range) * (height - padding * 2);
        return `${x},${y}`;
      });

      return `<polyline fill="none" stroke="${colors[seriesIndex]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${points.join(" ")}" />`;
    })
    .join("");

  const circles = series
    .map((values, seriesIndex) => {
      const lastIndex = values.length - 1;
      const x = padding + (lastIndex * (width - padding * 2)) / Math.max(values.length - 1, 1);
      const y = height - padding - ((values[lastIndex] - min) / range) * (height - padding * 2);
      return `<circle cx="${x}" cy="${y}" r="4.5" fill="${colors[seriesIndex]}" />`;
    })
    .join("");

  const legend = labels
    .map((label, index) => `<span class="legend-${index === 0 ? "queue" : index === 1 ? "free" : "occupied"}">${label}</span>`)
    .join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${labels.join(", ")} trend chart">
      <defs>
        <linearGradient id="chart-bg" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stop-color="rgba(255,255,255,0.08)" />
          <stop offset="100%" stop-color="rgba(255,255,255,0.01)" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="${width}" height="${height}" rx="18" fill="url(#chart-bg)"></rect>
      ${paths}
      ${circles}
    </svg>
    <div class="chart-legend">${legend}</div>
  `;
}

function renderCharts(overview) {
  const history = overview.analytics.history.slice(-8);
  const queueSeries = history.map((point) => point.queueLength);
  const freeSeries = history.map((point) => point.freeBeds);
  const occupiedSeries = history.map((point) => point.occupiedBeds);

  $("#queueTrend").innerHTML = sparklineSvg([queueSeries], ["#56e0ff"], ["Queue length"]);
  $("#capacityTrend").innerHTML = sparklineSvg([freeSeries, occupiedSeries], ["#9df19d", "#ff7c66"], ["Free beds", "Occupied beds"]);
}

function renderSeverityMix(overview) {
  const container = $("#severityMix");
  container.innerHTML = "";
  const maxCount = Math.max(...overview.analytics.severityMix.map((item) => item.count), 1);

  overview.analytics.severityMix.forEach((entry) => {
    const card = createElement("div", "bar-card");
    card.innerHTML = `
      <div class="queue-top">
        <strong>Severity ${entry.level}</strong>
        <span>${entry.count} case(s)</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill" style="width:${(entry.count / maxCount) * 100}%"></div>
      </div>
    `;
    container.appendChild(card);
  });
}

function renderWardUtilization(overview) {
  const container = $("#wardUtilization");
  container.innerHTML = "";

  overview.wardSummary.forEach((ward) => {
    const card = createElement("div", "utilization-card");
    card.innerHTML = `
      <div class="queue-top">
        <strong>${ward.wardType}</strong>
        <span>${ward.occupied}/${ward.total}</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill ${ward.occupancyRate >= 75 ? "warning" : "safe"}" style="width:${ward.occupancyRate}%"></div>
      </div>
      <div class="muted">${ward.free} beds free · ${ward.occupancyRate}% occupied</div>
    `;
    container.appendChild(card);
  });
}

function renderDatasetSummary(overview) {
  const container = $("#datasetSummary");
  container.innerHTML = "";
  [
    ["Patients", overview.datasetSummary.patients],
    ["Cases", overview.datasetSummary.emergencyCases],
    ["Beds", overview.datasetSummary.beds],
    ["Doctors", overview.datasetSummary.doctors],
    ["Ambulances", overview.datasetSummary.ambulances],
    ["Events", overview.datasetSummary.events]
  ].forEach(([label, value]) => {
    const card = createElement("div", "dataset-stat");
    card.innerHTML = `<strong>${value}</strong><span class="muted">${label}</span>`;
    container.appendChild(card);
  });
}

function renderInsights(overview) {
  const container = $("#insightList");
  container.innerHTML = "";

  overview.analytics.commandInsights.forEach((insight) => {
    const card = createElement("div", "insight-card");
    card.innerHTML = `<strong>Operational Insight</strong><div class="muted">${insight}</div>`;
    container.appendChild(card);
  });
}

function renderQueue(overview) {
  const container = $("#queueList");
  container.innerHTML = "";
  const filterValue = Number($("#severityFilter").value);
  const queue = overview.queue.filter((item) => item.severityLevel >= filterValue);

  queue.forEach((item, index) => {
    const card = createElement("div", "queue-card");
    card.innerHTML = `
      <div class="queue-top">
        <div>
          <strong>#${index + 1} ${item.patientName}</strong>
          <div class="queue-meta">Case ${item.caseId} · score ${item.triageScore}</div>
        </div>
        <span class="severity-pill">Severity ${item.severityLevel}</span>
      </div>
      <div class="muted">Arrived ${formatTime(item.arrivalTime)}</div>
    `;
    container.appendChild(card);
  });
}

function renderSpecialtyCoverage(overview) {
  const container = $("#specialtyCoverage");
  container.innerHTML = "";

  overview.specialtyCoverage.forEach((entry) => {
    const card = createElement("div", "coverage-card");
    const coverageRate = entry.doctors === 0 ? 0 : Math.min(100, Math.round((entry.scheduled / entry.doctors) * 100));
    card.innerHTML = `
      <div class="queue-top">
        <strong>${entry.specialty}</strong>
        <span>${entry.scheduled}/${entry.doctors}</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width:${coverageRate}%"></div>
      </div>
      <div class="muted">${coverageRate}% of available doctors currently scheduled</div>
    `;
    container.appendChild(card);
  });
}

function renderRoleHighlight(overview) {
  const role = $("#roleSelect").value;
  $("#roleHighlight").textContent = overview.roleHighlights[role] || "No recommendation available.";
}

function renderResourceBoards(overview) {
  const bedBoard = $("#bedBoard");
  const ambulanceBoard = $("#ambulanceBoard");
  const scheduleBoard = $("#scheduleBoard");
  const icuBoard = $("#icuBoard");

  bedBoard.innerHTML = "";
  ambulanceBoard.innerHTML = "";
  scheduleBoard.innerHTML = "";
  icuBoard.innerHTML = "";

  overview.beds.forEach((bed) => {
    const card = createElement("div", "resource-card");
    card.innerHTML = `
      <strong>${bed.bedId}</strong>
      <div class="muted">${bed.wardType} · ${bed.equipmentTags.join(", ")}</div>
      <span class="status-pill ${bed.occupied ? "busy" : "free"}">${bed.occupied ? "Occupied" : "Free"}</span>
    `;
    bedBoard.appendChild(card);
  });

  overview.ambulances.forEach((ambulance) => {
    const card = createElement("div", "resource-card");
    const cls = ambulance.status === "Available" ? "free" : ambulance.status === "Dispatched" ? "busy" : "alert";
    card.innerHTML = `
      <strong>${ambulance.ambulanceId}</strong>
      <div class="muted">${ambulance.driver} · ${ambulance.currentNode}</div>
      <span class="status-pill ${cls}">${ambulance.status}</span>
    `;
    ambulanceBoard.appendChild(card);
  });

  if (overview.schedule.length === 0) {
    scheduleBoard.appendChild(
      createElement("div", "resource-card", "<strong>No generated doctor schedule yet.</strong><div class='muted'>Run the scheduling workflow to populate this board.</div>")
    );
  } else {
    overview.schedule.forEach((assignment) => {
      const card = createElement("div", "resource-card");
      card.innerHTML = `
        <strong>${assignment.doctorName}</strong>
        <div class="muted">${assignment.specialty} · ${assignment.slot}</div>
        <div>${assignment.shiftId}</div>
      `;
      scheduleBoard.appendChild(card);
    });
  }

  if (overview.icuAssignments.length === 0) {
    icuBoard.appendChild(
      createElement("div", "resource-card", "<strong>No ICU optimization result yet.</strong><div class='muted'>Run the ICU workflow to see selected patients.</div>")
    );
  } else {
    overview.icuAssignments.forEach((patient) => {
      const card = createElement("div", "resource-card");
      card.innerHTML = `
        <strong>${patient.patientName}</strong>
        <div class="muted">Patient ${patient.patientId}</div>
        <div>Criticality ${patient.criticalityScore} · Benefit ${patient.survivalBenefit}</div>
      `;
      icuBoard.appendChild(card);
    });
  }
}

function renderLog(containerSelector, items, formatter) {
  const container = $(containerSelector);
  container.innerHTML = "";

  items.slice(0, 8).forEach((item) => {
    const card = createElement("div", "log-card");
    card.innerHTML = formatter(item);
    container.appendChild(card);
  });
}

function renderAlgorithms(overview) {
  const container = $("#algorithmMap");
  container.innerHTML = "";

  overview.algorithmMap.forEach((entry) => {
    const card = createElement("div", "atlas-card");
    card.innerHTML = `
      <strong>${entry.module}</strong>
      <div>${entry.method}</div>
      <div class="muted">${entry.complexity}</div>
    `;
    container.appendChild(card);
  });
}

function renderOverview(overview) {
  appState.overview = overview;
  renderHeader(overview);
  renderMetrics(overview);
  renderCharts(overview);
  renderSeverityMix(overview);
  renderWardUtilization(overview);
  renderDatasetSummary(overview);
  renderInsights(overview);
  renderQueue(overview);
  renderSpecialtyCoverage(overview);
  renderRoleHighlight(overview);
  renderResourceBoards(overview);
  renderAlgorithms(overview);

  renderLog("#recommendationLog", overview.recommendationLog, (item) => `
    <strong>${item.module}</strong>
    <div>${item.algorithm}</div>
    <div class="muted">${item.explanation}</div>
  `);

  renderLog("#eventFeed", overview.recentEvents, (item) => `
    <strong>${item.type.toUpperCase()}</strong>
    <div>${item.message}</div>
    <div class="muted">${formatTime(item.timestamp)}</div>
  `);
}

function showResult(selector, result) {
  const container = $(selector);
  const decision = result.decision ? `<pre>${JSON.stringify(result.decision, null, 2)}</pre>` : "";
  container.innerHTML = `
    <div class="result-card">
      <strong>Decision Explanation</strong>
      <div>${result.explanation}</div>
      ${decision}
    </div>
  `;
}

function formToJson(form) {
  const data = new FormData(form);
  const payload = {};

  for (const [key, value] of data.entries()) {
    if (value === "") {
      continue;
    }

    payload[key] = value;
  }

  form.querySelectorAll('input[type="checkbox"]').forEach((field) => {
    payload[field.name] = field.checked;
  });

  return payload;
}

async function loadOverview() {
  const overview = await requestJson("/api/resources/overview");
  renderOverview(overview);
}

function attachForm(formSelector, endpoint, resultSelector) {
  $(formSelector).addEventListener("submit", async (event) => {
    event.preventDefault();

    try {
      const payload = formToJson(event.currentTarget);
      const result = await requestJson(endpoint, {
        method: "POST",
        body: JSON.stringify(payload)
      });
      renderOverview(result.overview);
      showResult(resultSelector, result);
      showToast("Workflow updated successfully.");
      event.currentTarget.reset();
    } catch (error) {
      showToast(error.message);
    }
  });
}

function attachActions() {
  $("#simulateBtn").addEventListener("click", async () => {
    const result = await requestJson("/api/demo/simulate", {
      method: "POST",
      body: JSON.stringify({ count: 12 })
    });
    renderOverview(result.overview);
    showToast("Emergency wave simulated.");
  });

  $("#resetBtn").addEventListener("click", async () => {
    const result = await requestJson("/api/demo/reset", {
      method: "POST",
      body: JSON.stringify({})
    });
    renderOverview(result.overview);
    clearResults();
    showToast("Runtime reset complete.");
  });

  $("#seedDbBtn").addEventListener("click", async () => {
    const result = await requestJson("/api/database/reseed", {
      method: "POST",
      body: JSON.stringify({})
    });
    renderOverview(result.overview);
    clearResults();
    showToast("Dataset reseeded.");
  });

  $("#roleSelect").addEventListener("change", () => {
    if (appState.overview) {
      renderRoleHighlight(appState.overview);
    }
  });

  $("#severityFilter").addEventListener("change", () => {
    if (appState.overview) {
      renderQueue(appState.overview);
    }
  });
}

function clearResults() {
  ["#emergencyResult", "#bedResult", "#scheduleResult", "#icuResult", "#ambulanceResult"].forEach((selector) => {
    $(selector).innerHTML = "";
  });
}

function attachLiveEvents() {
  if (!window.EventSource) {
    return;
  }

  const eventSource = new EventSource("/api/events/stream");
  eventSource.onmessage = async () => {
    try {
      await loadOverview();
    } catch (error) {
      console.error(error);
    }
  };
}

async function init() {
  attachActions();
  attachForm("#emergencyForm", "/api/emergencies", "#emergencyResult");
  attachForm("#bedForm", "/api/beds/allocate", "#bedResult");
  attachForm("#scheduleForm", "/api/schedules/doctors/generate", "#scheduleResult");
  attachForm("#icuForm", "/api/icu/allocate", "#icuResult");
  attachForm("#ambulanceForm", "/api/ambulances/dispatch", "#ambulanceResult");
  attachLiveEvents();
  await loadOverview();
}

init().catch((error) => {
  showToast(error.message);
});
