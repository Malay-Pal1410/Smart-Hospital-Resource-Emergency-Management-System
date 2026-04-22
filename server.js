const fs = require("fs");
const http = require("http");
const path = require("path");
const {
  allocateBed,
  allocateIcuResources,
  computeOverview,
  createEmergency,
  dispatchAmbulance,
  generateDoctorSchedule,
  simulateEmergencyWave
} = require("./lib/algorithms");
const {
  addEvent,
  getPersistenceMeta,
  getState,
  initializePersistence,
  persistState,
  resetStateToSeed
} = require("./lib/state");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const sseClients = new Set();

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function getContentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml"
  };

  return types[extension] || "application/octet-stream";
}

function buildOverviewPayload() {
  return {
    ...computeOverview(getState()),
    persistence: getPersistenceMeta(),
    generatedAt: new Date().toISOString()
  };
}

function publishEvent(event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) {
    client.write(payload);
  }
}

async function notifyAndRespond(response, result, shouldPersist = true) {
  if (shouldPersist) {
    await persistState();
  }

  const state = getState();
  const overview = buildOverviewPayload();
  const latestEvent = state.events[0];

  if (latestEvent) {
    publishEvent(latestEvent);
  }

  sendJson(response, 200, { ...result, overview });
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";

    request.on("data", (chunk) => {
      body += chunk;

      if (body.length > 1_000_000) {
        reject(new Error("Request body too large"));
      }
    });

    request.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }

      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error("Invalid JSON payload"));
      }
    });

    request.on("error", reject);
  });
}

function serveStatic(request, response) {
  const requestPath = request.url === "/" ? "/index.html" : request.url;
  const normalized = path.normalize(requestPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, normalized);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendJson(response, 404, { error: "Not found" });
      return;
    }

    response.writeHead(200, { "Content-Type": getContentType(filePath) });
    response.end(data);
  });
}

async function handleApi(request, response) {
  const state = getState();

  if (request.method === "GET" && request.url === "/api/resources/overview") {
    sendJson(response, 200, buildOverviewPayload());
    return;
  }

  if (request.method === "GET" && request.url === "/api/system/status") {
    sendJson(response, 200, getPersistenceMeta());
    return;
  }

  if (request.method === "GET" && request.url === "/api/events/stream") {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    response.write("retry: 1500\n\n");
    sseClients.add(response);
    request.on("close", () => {
      sseClients.delete(response);
    });
    return;
  }

  if (request.method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed" });
    return;
  }

  let payload = {};

  try {
    payload = await readRequestBody(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }

  if (request.url === "/api/emergencies") {
    await notifyAndRespond(response, createEmergency(state, payload));
    return;
  }

  if (request.url === "/api/beds/allocate") {
    await notifyAndRespond(response, allocateBed(state, payload));
    return;
  }

  if (request.url === "/api/schedules/doctors/generate") {
    await notifyAndRespond(response, generateDoctorSchedule(state, payload));
    return;
  }

  if (request.url === "/api/icu/allocate") {
    await notifyAndRespond(response, allocateIcuResources(state, payload));
    return;
  }

  if (request.url === "/api/ambulances/dispatch") {
    await notifyAndRespond(response, dispatchAmbulance(state, payload));
    return;
  }

  if (request.url === "/api/demo/simulate") {
    const count = Math.max(1, Math.min(20, Number(payload.count) || 10));
    const created = simulateEmergencyWave(state, count);
    await notifyAndRespond(response, {
      decision: { count: created.length },
      explanation: `Simulated ${created.length} emergency arrivals.`,
      created: created.map((item) => item.decision)
    });
    return;
  }

  if (request.url === "/api/demo/reset" || request.url === "/api/database/reseed") {
    await resetStateToSeed();
    addEvent("system", "Hospital runtime reloaded from the seed dataset.", {});
    await notifyAndRespond(
      response,
      {
        decision: { reset: true },
        explanation: "Runtime state reseeded from the local hospital dataset and synced to MongoDB when configured."
      },
      true
    );
    return;
  }

  sendJson(response, 404, { error: "Unknown API route" });
}

function createAppServer() {
  return http.createServer((request, response) => {
    if (request.url.startsWith("/api/")) {
      handleApi(request, response).catch((error) => {
        sendJson(response, 500, { error: error.message });
      });
      return;
    }

    serveStatic(request, response);
  });
}

if (require.main === module) {
  initializePersistence()
    .catch(() => undefined)
    .finally(() => {
      createAppServer().listen(PORT, () => {
        console.log(`Smart Hospital demo running at http://localhost:${PORT}`);
      });
    });
}

module.exports = {
  createAppServer
};
