const { getPersistenceMeta, initializePersistence, resetStateToSeed } = require("../lib/state");

async function main() {
  await initializePersistence();
  const meta = getPersistenceMeta();

  if (meta.mode !== "mongodb" || !meta.connected) {
    throw new Error("MongoDB is not connected. Set MONGODB_URI before running this script.");
  }

  await resetStateToSeed();
  const finalMeta = getPersistenceMeta();
  console.log(`Seeded MongoDB dataset into ${finalMeta.dbName} at ${finalMeta.lastSyncAt}.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
