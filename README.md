# Smart Hospital Resource & Emergency Management System

An academic-but-practical MVP that demonstrates how Design and Analysis of Algorithms concepts solve hospital operations problems in a richer web dashboard.

## What changed

- Added advanced HTML, CSS, and JavaScript for a control-room style dashboard
- Added MongoDB runtime persistence with graceful in-memory fallback
- Moved seed data into a reusable dataset file at [data/hospital-dataset.json](/Users/malaypal/Library/Mobile%20Documents/com~apple~CloudDocs/Downloads/DAA_RealWorldProblem/data/hospital-dataset.json)
- Added MongoDB seed script for loading the dataset into the runtime snapshot

## Algorithms in the app

- `Emergency patient handling`: priority queue with greedy triage scoring
- `Bed allocation`: greedy best-fit allocation
- `Doctor scheduling`: greedy assignment with backtracking recovery
- `ICU allocation`: dynamic programming knapsack
- `Ambulance dispatch`: Dijkstra with Floyd-Warshall fallback distance

## Run

```bash
node server.js
```

Open [http://localhost:3000](http://localhost:3000).

## MongoDB setup

1. Copy [.env.example](/Users/malaypal/Library/Mobile%20Documents/com~apple~CloudDocs/Downloads/DAA_RealWorldProblem/.env.example) values into your shell environment.
2. Set `MONGODB_URI` and optionally `MONGODB_DB_NAME`.
3. Start the server or run the seed command below.

```bash
corepack yarn seed:mongodb
```

If MongoDB is not configured or unavailable, the app automatically falls back to in-memory mode.

## Commands

```bash
corepack yarn start
corepack yarn test
corepack yarn seed:mongodb
```

## API

- `GET /api/resources/overview`
- `GET /api/system/status`
- `POST /api/emergencies`
- `POST /api/beds/allocate`
- `POST /api/schedules/doctors/generate`
- `POST /api/icu/allocate`
- `POST /api/ambulances/dispatch`
- `POST /api/demo/simulate`
- `POST /api/demo/reset`
- `POST /api/database/reseed`
- `GET /api/events/stream`
