const { PriorityQueue } = require("./priorityQueue");
const seedDataset = require("../data/hospital-dataset.json");
const { COLLECTION, connectMongo, loadStateSnapshot, saveStateSnapshot } = require("./mongoStore");

function triageComparator(left, right) {
  if (left.triageScore !== right.triageScore) {
    return left.triageScore - right.triageScore;
  }

  return Date.parse(right.arrivalTime) - Date.parse(left.arrivalTime);
}

function buildSeedTriageScore({ severityLevel, arrivalTime }) {
  const waitMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(arrivalTime)) / 60000));
  const recencyBonus = Math.max(0, 30 - waitMinutes);
  return severityLevel * 20 + recencyBonus;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createAllPairsCache(graph) {
  const nodes = Object.keys(graph);
  const dist = {};

  for (const source of nodes) {
    dist[source] = {};

    for (const target of nodes) {
      if (source === target) {
        dist[source][target] = 0;
      } else if (graph[source][target] !== undefined) {
        dist[source][target] = graph[source][target];
      } else {
        dist[source][target] = Number.POSITIVE_INFINITY;
      }
    }
  }

  for (const pivot of nodes) {
    for (const source of nodes) {
      for (const target of nodes) {
        const alternative = dist[source][pivot] + dist[pivot][target];
        if (alternative < dist[source][target]) {
          dist[source][target] = alternative;
        }
      }
    }
  }

  return dist;
}

function buildHistoryPoint(runtimeState, eventLabel = "snapshot") {
  const occupiedBeds = runtimeState.beds.filter((bed) => bed.occupied).length;
  const freeBeds = runtimeState.beds.length - occupiedBeds;
  const availableAmbulances = runtimeState.ambulances.filter((ambulance) => ambulance.status === "Available").length;

  return {
    timestamp: new Date().toISOString(),
    queueLength: runtimeState.emergencyCases.filter((item) => item.status === "Queued").length,
    freeBeds,
    occupiedBeds,
    availableAmbulances,
    eventLabel
  };
}

function createEmergencyQueue(emergencyCases) {
  const emergencyQueue = new PriorityQueue(triageComparator);

  emergencyCases
    .filter((item) => item.status === "Queued")
    .forEach((emergencyCase) => {
      const triageScore = Number.isFinite(emergencyCase.triageScore)
        ? emergencyCase.triageScore
        : buildSeedTriageScore(emergencyCase);
      emergencyCase.triageScore = triageScore;

      emergencyQueue.push({
        caseId: emergencyCase.caseId,
        patientId: emergencyCase.patientId,
        patientName: emergencyCase.patientName,
        severityLevel: emergencyCase.severityLevel,
        arrivalTime: emergencyCase.arrivalTime,
        triageScore
      });
    });

  return emergencyQueue;
}

function createSeedState() {
  const dataset = clone(seedDataset);
  const runtimeState = {
    hospitalName: dataset.hospitalName,
    datasetMeta: dataset.datasetMeta,
    departments: dataset.departments,
    patients: dataset.patients,
    emergencyCases: dataset.emergencyCases,
    beds: dataset.beds,
    doctors: dataset.doctors,
    defaultShiftDemands: dataset.defaultShiftDemands,
    generatedSchedule: [],
    icuInventory: dataset.icuInventory,
    icuAssignments: [],
    ambulances: dataset.ambulances,
    routeGraph: dataset.routeGraph,
    recommendationLog: [],
    events: [
      {
        id: "EV-BOOT-1",
        timestamp: new Date().toISOString(),
        type: "system",
        message: "Smart Hospital dataset loaded and ready for optimization.",
        data: {}
      }
    ],
    historicalMetrics: dataset.historicalMetrics || [],
    nextIds: {
      patient: dataset.patients.length + 1,
      case: dataset.emergencyCases.length + 1,
      decision: 1,
      event: 2
    }
  };

  synchronizeDerivedState(runtimeState);

  if (runtimeState.historicalMetrics.length === 0) {
    runtimeState.historicalMetrics.push(buildHistoryPoint(runtimeState, "boot"));
  }

  return runtimeState;
}

function sanitizeForStorage(runtimeState) {
  const snapshot = clone(runtimeState);
  delete snapshot.emergencyQueue;
  delete snapshot.routingCache;
  return snapshot;
}

function hydrateState(snapshot) {
  const runtimeState = clone(snapshot);
  runtimeState.datasetMeta = runtimeState.datasetMeta || seedDataset.datasetMeta;
  runtimeState.departments = runtimeState.departments || seedDataset.departments;
  runtimeState.generatedSchedule = runtimeState.generatedSchedule || [];
  runtimeState.icuAssignments = runtimeState.icuAssignments || [];
  runtimeState.recommendationLog = runtimeState.recommendationLog || [];
  runtimeState.events = runtimeState.events || [];
  runtimeState.historicalMetrics = runtimeState.historicalMetrics || [];
  runtimeState.nextIds = runtimeState.nextIds || { patient: 10, case: 10, decision: 1, event: 1 };
  synchronizeDerivedState(runtimeState);
  if (runtimeState.historicalMetrics.length === 0) {
    runtimeState.historicalMetrics.push(buildHistoryPoint(runtimeState, "hydrate"));
  }
  return runtimeState;
}

function synchronizeDerivedState(runtimeState = state) {
  runtimeState.routingCache = createAllPairsCache(runtimeState.routeGraph);
  runtimeState.emergencyQueue = createEmergencyQueue(runtimeState.emergencyCases);
  return runtimeState;
}

let state = createSeedState();
let persistenceMeta = {
  mode: "memory",
  connected: false,
  uriConfigured: Boolean(process.env.MONGODB_URI),
  dbName: null,
  collectionName: null,
  lastSyncAt: null,
  error: null
};

function getState() {
  return state;
}

function getPersistenceMeta() {
  return clone(persistenceMeta);
}

function resetState() {
  state = createSeedState();
  persistenceMeta.error = null;
  return state;
}

async function resetStateToSeed() {
  resetState();
  await persistState();
  return state;
}

function nextId(prefix) {
  const nextNumber = state.nextIds[prefix];
  state.nextIds[prefix] += 1;
  const labelMap = {
    patient: "PAT",
    case: "CASE"
  };
  const label = labelMap[prefix] || prefix.toUpperCase();
  return `${label}-${String(nextNumber).padStart(3, "0")}`;
}

function pushHistoryPoint(eventLabel) {
  state.historicalMetrics.push(buildHistoryPoint(state, eventLabel));
  state.historicalMetrics = state.historicalMetrics.slice(-18);
}

function addEvent(type, message, data = {}) {
  const event = {
    id: `EV-${String(state.nextIds.event).padStart(3, "0")}`,
    timestamp: new Date().toISOString(),
    type,
    message,
    data
  };

  state.nextIds.event += 1;
  state.events.unshift(event);
  state.events = state.events.slice(0, 40);
  synchronizeDerivedState(state);
  pushHistoryPoint(type);
  return event;
}

function recordRecommendation({ module, algorithm, score, explanation, input, decision }) {
  const record = {
    recommendationId: `DEC-${String(state.nextIds.decision).padStart(3, "0")}`,
    timestamp: new Date().toISOString(),
    module,
    algorithm,
    score,
    explanation,
    input,
    decision
  };

  state.nextIds.decision += 1;
  state.recommendationLog.unshift(record);
  state.recommendationLog = state.recommendationLog.slice(0, 30);
  return record;
}

async function initializePersistence() {
  persistenceMeta = {
    ...persistenceMeta,
    uriConfigured: Boolean(process.env.MONGODB_URI),
    error: null
  };

  if (!process.env.MONGODB_URI) {
    return persistenceMeta;
  }

  try {
    const connection = await connectMongo();
    const snapshot = await loadStateSnapshot();
    if (snapshot) {
      state = hydrateState(snapshot);
    } else {
      await saveStateSnapshot(sanitizeForStorage(state));
    }

    persistenceMeta = {
      mode: "mongodb",
      connected: true,
      uriConfigured: true,
      dbName: connection.dbName,
      collectionName: connection.collectionName || COLLECTION,
      lastSyncAt: new Date().toISOString(),
      error: null
    };
  } catch (error) {
    persistenceMeta = {
      mode: "memory",
      connected: false,
      uriConfigured: true,
      dbName: null,
      collectionName: null,
      lastSyncAt: null,
      error: error.message
    };
  }

  return persistenceMeta;
}

async function persistState() {
  if (persistenceMeta.mode !== "mongodb" || !persistenceMeta.connected) {
    return persistenceMeta;
  }

  try {
    synchronizeDerivedState(state);
    await saveStateSnapshot(sanitizeForStorage(state));
    persistenceMeta.lastSyncAt = new Date().toISOString();
    persistenceMeta.error = null;
  } catch (error) {
    persistenceMeta.error = error.message;
  }

  return persistenceMeta;
}

module.exports = {
  addEvent,
  createSeedState,
  getPersistenceMeta,
  getState,
  initializePersistence,
  nextId,
  persistState,
  recordRecommendation,
  resetState,
  resetStateToSeed,
  synchronizeDerivedState
};
