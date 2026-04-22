const { MongoClient } = require("mongodb");

const COLLECTION = "hospital_runtime";
const SNAPSHOT_ID = "smart-hospital-demo";

let client = null;
let db = null;

async function connectMongo() {
  if (db) {
    return {
      dbName: db.databaseName,
      collectionName: COLLECTION
    };
  }

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not configured");
  }

  client = new MongoClient(uri, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 5000
  });

  await client.connect();
  db = client.db(process.env.MONGODB_DB_NAME || "smart_hospital_demo");

  return {
    dbName: db.databaseName,
    collectionName: COLLECTION
  };
}

async function loadStateSnapshot() {
  if (!db) {
    throw new Error("MongoDB connection has not been initialized");
  }

  const document = await db.collection(COLLECTION).findOne({ _id: SNAPSHOT_ID });
  return document?.state || null;
}

async function saveStateSnapshot(state) {
  if (!db) {
    throw new Error("MongoDB connection has not been initialized");
  }

  await db.collection(COLLECTION).updateOne(
    { _id: SNAPSHOT_ID },
    {
      $set: {
        state,
        hospitalName: state.hospitalName,
        updatedAt: new Date(),
        stats: {
          patients: state.patients.length,
          emergencyCases: state.emergencyCases.length,
          beds: state.beds.length,
          doctors: state.doctors.length,
          ambulances: state.ambulances.length
        }
      }
    },
    { upsert: true }
  );
}

module.exports = {
  COLLECTION,
  connectMongo,
  loadStateSnapshot,
  saveStateSnapshot
};
