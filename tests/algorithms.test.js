const test = require("node:test");
const assert = require("node:assert/strict");
const {
  allocateBed,
  allocateIcuResources,
  createEmergency,
  dispatchAmbulance,
  generateDoctorSchedule
} = require("../lib/algorithms");
const { getState, resetState } = require("../lib/state");

test.beforeEach(() => {
  resetState();
});

test("emergency queue orders higher severity patients first", () => {
  const state = getState();

  const low = createEmergency(state, {
    patientName: "Low Severity",
    severityLevel: 2,
    requiredSpecialty: "General Medicine"
  });
  const high = createEmergency(state, {
    patientName: "High Severity",
    severityLevel: 5,
    requiredSpecialty: "Critical Care",
    requiredEquipment: ["Ventilator"]
  });

  const queue = state.emergencyQueue.toSortedArray();
  const lowIndex = queue.findIndex((item) => item.caseId === low.decision.caseId);
  const highIndex = queue.findIndex((item) => item.caseId === high.decision.caseId);
  assert.equal(highIndex < lowIndex, true);
});

test("bed allocation chooses a compatible ICU bed", () => {
  const state = getState();
  const caseId = state.emergencyCases[0].caseId;

  const result = allocateBed(state, {
    caseId,
    wardType: "ICU",
    requiredEquipment: ["Ventilator"]
  });

  assert.equal(result.decision.wardType, "ICU");
  assert.match(result.decision.bedId, /^BED-ICU/);
});

test("doctor schedule avoids double booking the same doctor in one slot", () => {
  const state = getState();
  const result = generateDoctorSchedule(state, {
    emergencyOverride: true
  });

  const seen = new Set();
  result.decision.assignments.forEach((assignment) => {
    const key = `${assignment.doctorId}:${assignment.slot}`;
    assert.equal(seen.has(key), false);
    seen.add(key);
  });
});

test("ICU allocator picks the highest-benefit feasible subset", () => {
  const state = getState();
  const result = allocateIcuResources(state, {
    ventilators: 1,
    monitors: 2,
    staffTeams: 2,
    patients: [
      {
        patientId: "P1",
        patientName: "Alpha",
        criticalityScore: 5,
        survivalBenefit: 10,
        resourceNeeds: { ventilators: 1, monitors: 1, staffTeams: 2 }
      },
      {
        patientId: "P2",
        patientName: "Beta",
        criticalityScore: 4,
        survivalBenefit: 9,
        resourceNeeds: { ventilators: 0, monitors: 1, staffTeams: 1 }
      },
      {
        patientId: "P3",
        patientName: "Gamma",
        criticalityScore: 3,
        survivalBenefit: 6,
        resourceNeeds: { ventilators: 0, monitors: 1, staffTeams: 1 }
      }
    ]
  });

  const selectedIds = result.decision.selectedPatients.map((patient) => patient.patientId).sort();
  assert.deepEqual(selectedIds, ["P2", "P3"]);
});

test("ambulance dispatch chooses the shortest total route", () => {
  const state = getState();
  const result = dispatchAmbulance(state, {
    incidentLocation: "Tech Park",
    destinationHospital: "Trauma Center"
  });

  assert.equal(result.decision.ambulanceId, "AMB-03");
  assert.equal(result.decision.totalDistance, 8);
});
