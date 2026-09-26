# @galaxy-stack/orbit-devtools

[![npm version](https://img.shields.io/npm/v/@galaxy-stack/orbit-devtools.svg)](https://www.npmjs.com/package/@galaxy-stack/orbit-devtools)
[![docs](https://img.shields.io/badge/docs-galaxy--orbit--framework.vercel.app-blue)](https://galaxy-orbit-framework.vercel.app)

Part of the [Orbit framework](https://github.com/galaxy-orbit/packages) — a NestJS-style backend framework for [Bun](https://bun.sh).

## Installation

```bash
bun add @galaxy-stack/orbit-devtools
```

# @galaxy-stack/orbit-devtools

Developer dashboard for the Orbit framework — live routes, DI graph, module map and request metrics in a browser panel.

## Installation

```bash
bun add @galaxy-stack/orbit-devtools
```

## Usage

```typescript
import { createDevtools } from '@galaxy-stack/orbit-devtools';
import { DevtoolsDashboard } from '@galaxy-stack/orbit-devtools';

const dashboard = createDevtools({
  title: 'My App Devtools',
  port: 9229,
  path: '/__devtools',
  theme: 'dark',
  auth: { enabled: true, username: 'dev', password: 'secret' },
  refreshInterval: 1000,
});

// feed it live data from your app
dashboard.setRoutes(routes);      // method, path, controller, handler
dashboard.setProviders(providers); // name, scope, dependencies, module
dashboard.setModules(modules);     // controllers, providers, imports, exports
dashboard.pushMetrics({
  requestsPerSecond: 120,
  avgLatency: 2.5,
  errorRate: 0,
  activeConnections: 8,
  memoryUsage: process.memoryUsage().heapUsed,
  cpuUsage: 0.1,
});

// serve over HTTP — HTML dashboard + JSON data endpoint
Bun.serve({
  port: 9229,
  fetch: dashboard.createHandler(),
});
```

## Features

- **Overview panel** — live route/provider/module counts and request metrics
- **Routes table** — methods, paths, handlers, guards, pipes, interceptors
- **DI graph** — providers grouped by scope (singleton / request / transient) with dependency links
- **Modules map** — controllers, providers, imports, exports per module
- **Metrics timeline** — RPS, latency, error rate, connections, memory (last 10 snapshots)
- **JSON API** — `GET /__devtools/api/data` returns the full dashboard data for external tooling
- **Auth** — optional basic auth on the dashboard

## Notes

- Metrics history is bounded to 60 snapshots; the render shows the last 10.
- The dashboard script polls `${path}/api/data` every `refreshInterval` ms.
