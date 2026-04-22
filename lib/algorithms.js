const { addEvent, nextId, recordRecommendation, synchronizeDerivedState } = require("./state");

function clampSeverity(level) {
  return Math.max(1, Math.min(5, Number(level) || 1));
}

function normalizeEquipment(equipment) {
  if (!equipment) {
    return [];
  }

  if (Array.isArray(equipment)) {
    return equipment.map((item) => String(item).trim()).filter(Boolean);
  }

  return String(equipment)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildTriageScore({ severityLevel, arrivalTime, requiredEquipment = [] }) {
  const severityWeight = clampSeverity(severityLevel) * 20;
  const waitMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(arrivalTime)) / 60000));
  const waitBonus = Math.min(25, waitMinutes);
  const equipmentBonus = requiredEquipment.includes("Ventilator") ? 10 : 0;
  return severityWeight + waitBonus + equipmentBonus;
}

function getRequiredWard(severityLevel) {
  if (severityLevel >= 5) {
    return "ICU";
  }

  if (severityLevel >= 3) {
    return "ER";
  }

  return "General Ward";
}

function queueSnapshot(state) {
  return state.emergencyQueue.toSortedArray();
}

function createEmergency(state, payload = {}) {
  const patientId = nextId("patient");
  const caseId = nextId("case");
  const severityLevel = clampSeverity(payload.severityLevel);
  const arrivalTime = payload.arrivalTime || new Date().toISOString();
  const requiredEquipment = normalizeEquipment(payload.requiredEquipment);
  const patient = {
    patientId,
    name: payload.patientName || `Patient ${patientId}`,
    age: Number(payload.age) || 35
  };
  const emergencyCase = {
    caseId,
    patientId,
    patientName: patient.name,
    severityLevel,
    arrivalTime,
    requiredSpecialty: payload.requiredSpecialty || (severityLevel >= 4 ? "Critical Care" : "General Medicine"),
    requiredEquipment,
    triageScore: 0,
    status: "Queued"
  };
  const triageScore = buildTriageScore(emergencyCase);
  emergencyCase.triageScore = triageScore;

  state.patients.unshift(patient);
  state.emergencyCases.unshift(emergencyCase);
  synchronizeDerivedState(state);

  const orderedQueue = queueSnapshot(state);
  const queuePosition = orderedQueue.findIndex((item) => item.caseId === caseId) + 1;
  const nextAction = severityLevel >= 4 ? "Immediate stabilization and bed search" : "ER observation and doctor assignment";
  const decision = {
    caseId,
    patientId,
    triageScore,
    queuePosition,
    nextAction
  };
  const explanation = `Greedy triage score ${triageScore} placed ${patient.name} at queue position ${queuePosition}. Severe cases and long waits gain higher priority in O(log n) queue insertion.`;
  const record = recordRecommendation({
    module: "Emergency Intake",
    algorithm: "Priority Queue + Greedy Scoring",
    score: triageScore,
    explanation,
    input: emergencyCase,
    decision
  });

  addEvent("emergency", `New emergency ${caseId} registered for ${patient.name}.`, { caseId, triageScore });

  return {
    decision,
    explanation,
    emergencyCase,
    patient,
    recommendation: record
  };
}

function calculateBedScore(bed, requiredWard, requiredEquipment) {
  let score = 0;
  score += bed.wardType === requiredWard ? 60 : bed.wardType === "ICU" ? 40 : 10;
  score += requiredEquipment.filter((item) => bed.equipmentTags.includes(item)).length * 20;
  score += bed.occupied ? -30 : 40;

  if (bed.expectedReleaseTime) {
    const minutes = Math.max(0, Math.floor((Date.parse(bed.expectedReleaseTime) - Date.now()) / 60000));
    score -= Math.min(20, minutes / 10);
  }

  return score;
}

function allocateBed(state, payload = {}) {
  const emergencyCase =
    state.emergencyCases.find((item) => item.caseId === payload.caseId) ||
    state.emergencyCases.find((item) => item.status === "Queued") ||
    null;

  if (!emergencyCase) {
    return {
      decision: null,
      explanation: "No queued emergency case is available for bed allocation."
    };
  }

  const requiredWard = payload.wardType || getRequiredWard(emergencyCase.severityLevel);
  const requiredEquipment = normalizeEquipment(payload.requiredEquipment || emergencyCase.requiredEquipment);
  const compatibleBeds = state.beds
    .filter((bed) => bed.wardType === requiredWard || (requiredWard === "ER" && bed.wardType === "ICU"))
    .filter((bed) => requiredEquipment.every((item) => bed.equipmentTags.includes(item)) || requiredEquipment.length === 0)
    .map((bed) => ({ ...bed, fitScore: calculateBedScore(bed, requiredWard, requiredEquipment) }))
    .sort((left, right) => right.fitScore - left.fitScore);

  if (compatibleBeds.length === 0) {
    const explanation = `No compatible ${requiredWard} bed currently satisfies ${requiredEquipment.join(", ") || "the requested equipment profile"}.`;
    return {
      decision: { caseId: emergencyCase.caseId, status: "Waitlisted" },
      explanation
    };
  }

  const selectedBed = compatibleBeds[0];
  const liveBed = state.beds.find((bed) => bed.bedId === selectedBed.bedId);
  const status = liveBed.occupied ? "Recommended waiting bed" : "Assigned";

  if (!liveBed.occupied) {
    liveBed.occupied = true;
    liveBed.patientId = emergencyCase.patientId;
    liveBed.expectedReleaseTime = null;
    emergencyCase.status = "Bed Assigned";
  } else {
    emergencyCase.status = "Waitlisted";
  }
  synchronizeDerivedState(state);

  const decision = {
    caseId: emergencyCase.caseId,
    patientId: emergencyCase.patientId,
    bedId: liveBed.bedId,
    wardType: liveBed.wardType,
    status,
    fitScore: selectedBed.fitScore
  };
  const explanation = `Best-fit allocation chose ${liveBed.bedId} with score ${selectedBed.fitScore.toFixed(1)} by matching ward ${requiredWard} and equipment needs ${requiredEquipment.join(", ") || "none"}.`;
  const record = recordRecommendation({
    module: "Bed Allocation",
    algorithm: "Greedy Best-Fit Allocation",
    score: selectedBed.fitScore,
    explanation,
    input: { caseId: emergencyCase.caseId, requiredWard, requiredEquipment },
    decision
  });

  addEvent("bed", `${status} for ${emergencyCase.patientName}: ${liveBed.bedId}.`, { caseId: emergencyCase.caseId, bedId: liveBed.bedId });

  return {
    decision,
    explanation,
    recommendation: record
  };
}

function expandShiftTasks(demands) {
  return demands
    .flatMap((demand) =>
      Array.from({ length: demand.doctorsNeeded }, (_, index) => ({
        taskId: `${demand.shiftId}-${index + 1}`,
        shiftId: demand.shiftId,
        specialty: demand.specialty,
        slot: demand.slot,
        priority: demand.priority
      }))
    )
    .sort((left, right) => {
      if (right.priority !== left.priority) {
        return right.priority - left.priority;
      }

      return left.specialty.localeCompare(right.specialty);
    });
}

function canAssignDoctor(doctor, task, hoursByDoctor, usedDoctorSlots) {
  const projectedHours = (hoursByDoctor.get(doctor.doctorId) || 0) + 4;
  return (
    doctor.specialty === task.specialty &&
    doctor.availableSlots.includes(task.slot) &&
    projectedHours <= doctor.maxHours &&
    !usedDoctorSlots.has(`${doctor.doctorId}:${task.slot}`)
  );
}

function scoreDoctorChoice(doctor, hoursByDoctor) {
  return doctor.priority * 10 - (hoursByDoctor.get(doctor.doctorId) || 0);
}

function runGreedySchedule(doctors, tasks) {
  const assignments = [];
  const hoursByDoctor = new Map();
  const usedDoctorSlots = new Set();

  for (const task of tasks) {
    const choice = doctors
      .filter((doctor) => canAssignDoctor(doctor, task, hoursByDoctor, usedDoctorSlots))
      .sort((left, right) => scoreDoctorChoice(right, hoursByDoctor) - scoreDoctorChoice(left, hoursByDoctor))[0];

    if (!choice) {
      continue;
    }

    assignments.push({
      taskId: task.taskId,
      shiftId: task.shiftId,
      slot: task.slot,
      specialty: task.specialty,
      doctorId: choice.doctorId,
      doctorName: choice.name
    });
    hoursByDoctor.set(choice.doctorId, (hoursByDoctor.get(choice.doctorId) || 0) + 4);
    usedDoctorSlots.add(`${choice.doctorId}:${task.slot}`);
  }

  return { assignments, hoursByDoctor, usedDoctorSlots };
}

function runBacktrackingSchedule(doctors, tasks) {
  let best = [];
  let bestPriority = -1;
  const current = [];
  const hoursByDoctor = new Map();
  const usedDoctorSlots = new Set();

  function search(index, totalPriority) {
    if (index === tasks.length) {
      if (current.length > best.length || (current.length === best.length && totalPriority > bestPriority)) {
        best = current.map((item) => ({ ...item }));
        bestPriority = totalPriority;
      }
      return;
    }

    const remaining = tasks.length - index;
    if (current.length + remaining < best.length) {
      return;
    }

    const task = tasks[index];
    const candidates = doctors
      .filter((doctor) => canAssignDoctor(doctor, task, hoursByDoctor, usedDoctorSlots))
      .sort((left, right) => right.priority - left.priority);

    for (const doctor of candidates) {
      current.push({
        taskId: task.taskId,
        shiftId: task.shiftId,
        slot: task.slot,
        specialty: task.specialty,
        doctorId: doctor.doctorId,
        doctorName: doctor.name
      });
      hoursByDoctor.set(doctor.doctorId, (hoursByDoctor.get(doctor.doctorId) || 0) + 4);
      usedDoctorSlots.add(`${doctor.doctorId}:${task.slot}`);
      search(index + 1, totalPriority + task.priority);
      current.pop();
      hoursByDoctor.set(doctor.doctorId, hoursByDoctor.get(doctor.doctorId) - 4);
      usedDoctorSlots.delete(`${doctor.doctorId}:${task.slot}`);
    }

    search(index + 1, totalPriority);
  }

  search(0, 0);
  return best;
}

function generateDoctorSchedule(state, payload = {}) {
  const demands = payload.demands && payload.demands.length > 0 ? payload.demands : state.defaultShiftDemands;
  const normalizedDemands = [...demands];

  if (payload.emergencyOverride) {
    normalizedDemands.push({
      shiftId: "SHIFT-ER-OVERRIDE",
      specialty: "Emergency Medicine",
      slot: "16:00-20:00",
      doctorsNeeded: 1,
      priority: 6
    });
  }

  const tasks = expandShiftTasks(normalizedDemands);
  const greedy = runGreedySchedule(state.doctors, tasks);
  let assignments = greedy.assignments;
  let algorithm = "Greedy Interval Assignment";

  if (assignments.length < tasks.length) {
    assignments = runBacktrackingSchedule(state.doctors, tasks);
    algorithm = "Greedy + Backtracking Recovery";
  }

  state.generatedSchedule = assignments;

  const assignedTaskIds = new Set(assignments.map((item) => item.taskId));
  const unfilled = tasks.filter((task) => !assignedTaskIds.has(task.taskId));
  const decision = {
    assignedCount: assignments.length,
    requiredCount: tasks.length,
    assignments,
    unfilled
  };
  const explanation = `${algorithm} filled ${assignments.length} of ${tasks.length} doctor slots while preventing overlap and respecting max shift hours.`;
  const record = recordRecommendation({
    module: "Doctor Scheduling",
    algorithm,
    score: assignments.length,
    explanation,
    input: { demands: normalizedDemands },
    decision
  });

  addEvent("schedule", "Doctor schedule regenerated for the current hospital demand set.", {
    assignedCount: assignments.length,
    requiredCount: tasks.length
  });

  return {
    decision,
    explanation,
    recommendation: record
  };
}

function optimizeIcuDynamicProgramming(patients, capacities) {
  let states = new Map();
  states.set("0|0|0", {
    ventilators: 0,
    monitors: 0,
    staffTeams: 0,
    benefit: 0,
    chosen: []
  });

  for (const patient of patients) {
    const nextStates = new Map(states);

    for (const stateEntry of states.values()) {
      const nextVentilators = stateEntry.ventilators + patient.resourceNeeds.ventilators;
      const nextMonitors = stateEntry.monitors + patient.resourceNeeds.monitors;
      const nextStaffTeams = stateEntry.staffTeams + patient.resourceNeeds.staffTeams;

      if (
        nextVentilators > capacities.ventilators ||
        nextMonitors > capacities.monitors ||
        nextStaffTeams > capacities.staffTeams
      ) {
        continue;
      }

      const benefit = stateEntry.benefit + patient.survivalBenefit + patient.criticalityScore * 2;
      const key = `${nextVentilators}|${nextMonitors}|${nextStaffTeams}`;
      const existing = nextStates.get(key);

      if (!existing || benefit > existing.benefit) {
        nextStates.set(key, {
          ventilators: nextVentilators,
          monitors: nextMonitors,
          staffTeams: nextStaffTeams,
          benefit,
          chosen: [...stateEntry.chosen, patient]
        });
      }
    }

    states = nextStates;
  }

  return [...states.values()].sort((left, right) => {
    if (right.benefit !== left.benefit) {
      return right.benefit - left.benefit;
    }

    return right.chosen.length - left.chosen.length;
  })[0];
}

function buildIcuCandidateList(state) {
  const cases = state.emergencyCases.filter((item) => item.severityLevel >= 4);

  return cases.map((emergencyCase) => ({
    patientId: emergencyCase.patientId,
    patientName: emergencyCase.patientName,
    criticalityScore: emergencyCase.severityLevel,
    survivalBenefit: emergencyCase.severityLevel >= 5 ? 12 : 9,
    resourceNeeds: {
      ventilators: emergencyCase.requiredEquipment.includes("Ventilator") ? 1 : 0,
      monitors: emergencyCase.requiredEquipment.includes("Cardiac Monitor") ? 1 : 1,
      staffTeams: emergencyCase.severityLevel >= 5 ? 2 : 1
    }
  }));
}

function allocateIcuResources(state, payload = {}) {
  const capacities = {
    ventilators: Number(payload.ventilators ?? state.icuInventory.ventilators),
    monitors: Number(payload.monitors ?? state.icuInventory.monitors),
    staffTeams: Number(payload.staffTeams ?? state.icuInventory.staffTeams)
  };
  const patients = (payload.patients && payload.patients.length > 0 ? payload.patients : buildIcuCandidateList(state)).map((patient) => ({
    ...patient,
    resourceNeeds: {
      ventilators: Number(patient.resourceNeeds.ventilators) || 0,
      monitors: Number(patient.resourceNeeds.monitors) || 0,
      staffTeams: Number(patient.resourceNeeds.staffTeams) || 0
    }
  }));

  if (patients.length === 0) {
    return {
      decision: { selectedPatients: [], capacities },
      explanation: "No critical patients are waiting for ICU optimization right now."
    };
  }

  const optimal = optimizeIcuDynamicProgramming(patients, capacities);
  state.icuAssignments = optimal.chosen;
  const decision = {
    selectedPatients: optimal.chosen,
    totalBenefit: optimal.benefit,
    utilization: {
      ventilators: `${optimal.ventilators}/${capacities.ventilators}`,
      monitors: `${optimal.monitors}/${capacities.monitors}`,
      staffTeams: `${optimal.staffTeams}/${capacities.staffTeams}`
    }
  };
  const explanation = `Dynamic programming selected ${optimal.chosen.length} patient(s) with total benefit ${optimal.benefit}, maximizing critical-care value under ventilator, monitor, and staff constraints.`;
  const record = recordRecommendation({
    module: "ICU Allocation",
    algorithm: "Dynamic Programming Knapsack",
    score: optimal.benefit,
    explanation,
    input: { capacities, patients },
    decision
  });

  addEvent("icu", "ICU optimization completed for the current critical-care waitlist.", {
    chosenPatients: optimal.chosen.map((item) => item.patientId)
  });

  return {
    decision,
    explanation,
    recommendation: record
  };
}

function dijkstra(graph, start, goal) {
  const distances = {};
  const previous = {};
  const unvisited = new Set(Object.keys(graph));

  for (const node of unvisited) {
    distances[node] = Number.POSITIVE_INFINITY;
  }

  distances[start] = 0;

  while (unvisited.size > 0) {
    let current = null;

    for (const node of unvisited) {
      if (current === null || distances[node] < distances[current]) {
        current = node;
      }
    }

    if (current === null || distances[current] === Number.POSITIVE_INFINITY) {
      break;
    }

    unvisited.delete(current);

    if (current === goal) {
      break;
    }

    for (const [neighbor, weight] of Object.entries(graph[current])) {
      const tentative = distances[current] + weight;
      if (tentative < distances[neighbor]) {
        distances[neighbor] = tentative;
        previous[neighbor] = current;
      }
    }
  }

  const path = [];
  let cursor = goal;

  if (distances[goal] === Number.POSITIVE_INFINITY) {
    return { distance: Number.POSITIVE_INFINITY, path: [] };
  }

  while (cursor) {
    path.unshift(cursor);
    cursor = previous[cursor];
  }

  return {
    distance: distances[goal],
    path
  };
}

function dispatchAmbulance(state, payload = {}) {
  const incidentLocation = payload.incidentLocation || "City Center";
  const destinationHospital = payload.destinationHospital || "General Hospital";
  const availableIds = payload.availableAmbulances || [];
  const candidates = state.ambulances.filter((ambulance) => {
    if (ambulance.status !== "Available") {
      return false;
    }

    return availableIds.length === 0 || availableIds.includes(ambulance.ambulanceId);
  });

  if (candidates.length === 0) {
    return {
      decision: null,
      explanation: "No ambulances are currently available for dispatch."
    };
  }

  const ranked = candidates
    .map((ambulance) => {
      const toIncident = dijkstra(state.routeGraph, ambulance.currentNode, incidentLocation);
      const toHospital = dijkstra(state.routeGraph, incidentLocation, destinationHospital);
      return {
        ambulance,
        toIncident,
        toHospital,
        totalDistance: toIncident.distance + toHospital.distance,
        fallbackDistance: state.routingCache[ambulance.currentNode]?.[destinationHospital] ?? Number.POSITIVE_INFINITY
      };
    })
    .sort((left, right) => left.totalDistance - right.totalDistance);

  const winner = ranked[0];
  winner.ambulance.status = "Dispatched";
  winner.ambulance.currentNode = destinationHospital;

  const decision = {
    ambulanceId: winner.ambulance.ambulanceId,
    driver: winner.ambulance.driver,
    totalDistance: winner.totalDistance,
    pathToIncident: winner.toIncident.path,
    pathToHospital: winner.toHospital.path,
    fallbackDistance: winner.fallbackDistance
  };
  const explanation = `Dijkstra routing selected ${winner.ambulance.ambulanceId} with total travel distance ${winner.totalDistance}. Floyd-Warshall precomputed fallback from current location to hospital is ${winner.fallbackDistance}.`;
  const record = recordRecommendation({
    module: "Ambulance Dispatch",
    algorithm: "Dijkstra + Floyd-Warshall Support",
    score: -winner.totalDistance,
    explanation,
    input: payload,
    decision
  });

  addEvent("ambulance", `${winner.ambulance.ambulanceId} dispatched from ${winner.toIncident.path[0]} to ${destinationHospital}.`, {
    ambulanceId: winner.ambulance.ambulanceId,
    incidentLocation,
    destinationHospital
  });

  return {
    decision,
    explanation,
    recommendation: record
  };
}

function buildRoleHighlights(state) {
  const queue = queueSnapshot(state);
  return {
    "Reception/Triage Staff": queue[0]
      ? `Prioritize ${queue[0].patientName} with triage score ${queue[0].triageScore}.`
      : "No emergency cases waiting.",
    Admin: `${state.beds.filter((item) => !item.occupied).length} beds and ${state.ambulances.filter((item) => item.status === "Available").length} ambulances are currently free.`,
    Doctor: state.generatedSchedule.length > 0
      ? `Schedule generated with ${state.generatedSchedule.length} active assignments.`
      : "Generate the doctor roster to view current assignments.",
    Dispatcher: state.ambulances.some((item) => item.status === "Dispatched")
      ? "At least one ambulance is on an active route."
      : "All ambulance units are available for dispatch."
  };
}

function computeOverview(state) {
  synchronizeDerivedState(state);
  const queue = queueSnapshot(state);
  const occupiedBeds = state.beds.filter((bed) => bed.occupied).length;
  const freeBeds = state.beds.length - occupiedBeds;
  const ambulanceSummary = {
    available: state.ambulances.filter((item) => item.status === "Available").length,
    dispatched: state.ambulances.filter((item) => item.status === "Dispatched").length
  };
  const occupancyRate = state.beds.length === 0 ? 0 : Math.round((occupiedBeds / state.beds.length) * 100);
  const averageTriageScore = queue.length === 0 ? 0 : Math.round(queue.reduce((sum, item) => sum + item.triageScore, 0) / queue.length);
  const severityMix = [5, 4, 3, 2, 1].map((level) => ({
    level,
    count: queue.filter((item) => item.severityLevel === level).length
  }));
  const wardSummary = Array.from(new Set(state.beds.map((bed) => bed.wardType))).map((wardType) => {
    const beds = state.beds.filter((bed) => bed.wardType === wardType);
    const occupied = beds.filter((bed) => bed.occupied).length;
    return {
      wardType,
      total: beds.length,
      occupied,
      free: beds.length - occupied,
      occupancyRate: beds.length === 0 ? 0 : Math.round((occupied / beds.length) * 100)
    };
  });
  const specialtyCoverage = Object.values(
    state.doctors.reduce((accumulator, doctor) => {
      if (!accumulator[doctor.specialty]) {
        accumulator[doctor.specialty] = {
          specialty: doctor.specialty,
          doctors: 0,
          scheduled: 0
        };
      }

      accumulator[doctor.specialty].doctors += 1;
      return accumulator;
    }, {})
  ).map((entry) => ({
    ...entry,
    scheduled: state.generatedSchedule.filter((assignment) => assignment.specialty === entry.specialty).length
  }));
  const pendingCritical = queue.filter((item) => item.severityLevel >= 4).length;
  const commandInsights = [
    pendingCritical > 0
      ? `${pendingCritical} high-priority cases still need active attention.`
      : "No high-priority cases are stuck in the triage queue.",
    occupancyRate >= 75
      ? `Bed occupancy is ${occupancyRate}%, so ICU and ER assignments are under pressure.`
      : `Bed occupancy is ${occupancyRate}%, leaving room for new admissions.`,
    ambulanceSummary.available === 0
      ? "No ambulances are free right now. Delay risk is elevated."
      : `${ambulanceSummary.available} ambulance unit(s) remain available for fresh dispatches.`
  ];

  return {
    hospitalName: state.hospitalName,
    datasetMeta: state.datasetMeta,
    metrics: {
      emergencyQueue: queue.length,
      freeBeds,
      occupiedBeds,
      doctorsScheduled: state.generatedSchedule.length,
      criticalPatientsOptimized: state.icuAssignments.length,
      ambulancesAvailable: ambulanceSummary.available,
      occupancyRate,
      averageTriageScore,
      pendingCritical
    },
    queue,
    beds: state.beds,
    ambulances: state.ambulances,
    schedule: state.generatedSchedule,
    icuAssignments: state.icuAssignments,
    recommendationLog: state.recommendationLog,
    recentEvents: state.events,
    departments: state.departments,
    roleHighlights: buildRoleHighlights(state),
    wardSummary,
    specialtyCoverage,
    datasetSummary: {
      patients: state.patients.length,
      emergencyCases: state.emergencyCases.length,
      beds: state.beds.length,
      doctors: state.doctors.length,
      ambulances: state.ambulances.length,
      events: state.events.length
    },
    analytics: {
      history: state.historicalMetrics,
      severityMix,
      commandInsights
    },
    algorithmMap: [
      { module: "Emergency Intake", method: "Priority Queue + Greedy Scoring", complexity: "O(log n)" },
      { module: "Bed Allocation", method: "Greedy Best-Fit", complexity: "O(n)" },
      { module: "Doctor Scheduling", method: "Greedy + Backtracking", complexity: "Exponential in worst case, optimized for small shift sets" },
      { module: "ICU Allocation", method: "Dynamic Programming", complexity: "O(p * V * M * S)" },
      { module: "Ambulance Dispatch", method: "Dijkstra / Floyd-Warshall", complexity: "O(E log V) / O(V^3)" }
    ]
  };
}

function simulateEmergencyWave(state, count = 12) {
  const names = ["Ishaan", "Priyanka", "Naveen", "Sara", "Karthik", "Aditi", "Mahesh", "Neha"];
  const specialties = ["Critical Care", "Cardiology", "Emergency Medicine", "General Medicine"];
  const equipmentOptions = [["Ventilator"], ["Cardiac Monitor"], ["Oxygen"], ["Isolation"]];
  const created = [];

  for (let index = 0; index < count; index += 1) {
    created.push(
      createEmergency(state, {
        patientName: `${names[index % names.length]} ${index + 1}`,
        age: 20 + ((index * 7) % 55),
        severityLevel: 1 + (index % 5),
        requiredSpecialty: specialties[index % specialties.length],
        requiredEquipment: equipmentOptions[index % equipmentOptions.length]
      })
    );
  }

  addEvent("simulation", `Simulated ${count} emergency arrivals for dashboard stress testing.`, { count });
  return created;
}

module.exports = {
  allocateBed,
  allocateIcuResources,
  buildTriageScore,
  computeOverview,
  createEmergency,
  dijkstra,
  dispatchAmbulance,
  generateDoctorSchedule,
  simulateEmergencyWave
};
