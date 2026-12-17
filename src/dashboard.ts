import { getGlobalLogBuffer } from '@galaxy-stack/orbit-logger';
import { onRequestTelemetry } from '@galaxy-stack/orbit-core';
import { EventBus } from '@galaxy-stack/orbit-event-bus';

export interface DashboardConfig {
  title?: string;
  port?: number;
  path?: string;
  theme?: 'light' | 'dark' | 'auto';
  auth?: {
    enabled: boolean;
    username?: string;
    password?: string;
  };
  refreshInterval?: number;
}

export interface RouteInfo {
  method: string;
  path: string;
  controller: string;
  handler: string;
  guards?: string[];
  pipes?: string[];
  interceptors?: string[];
}

export interface ProviderInfo {
  name: string;
  scope: 'singleton' | 'request' | 'transient';
  dependencies: string[];
  module: string;
}

export interface ModuleInfo {
  name: string;
  controllers: string[];
  providers: string[];
  imports: string[];
  exports: string[];
}

export interface MetricsSnapshot {
  timestamp: number;
  requestsPerSecond: number;
  avgLatency: number;
  errorRate: number;
  activeConnections: number;
  memoryUsage: number;
  cpuUsage: number;
}

export interface RouteStat {
  method: string;
  path: string;
  count: number;
  totalDurationMs: number;
  avgDurationMs: number;
  errors: number;
  lastStatus: number;
  lastSeen: number;
}

export interface ErrorGroup {
  key: string;
  type: string;
  message: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  lastStack?: string;
}

export interface StatusCounts {
  '2xx': number;
  '3xx': number;
  '4xx': number;
  '5xx': number;
}

export interface TopologyNode {
  id: string;
  type: 'module' | 'controller' | 'provider';
  module: string;
}

export interface TopologyEdge {
  from: string;
  to: string;
  kind: 'imports' | 'exports' | 'controller' | 'provider';
}

export interface Topology {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
}

export interface DashboardData {
  routes: RouteInfo[];
  providers: ProviderInfo[];
  modules: ModuleInfo[];
  metrics: MetricsSnapshot[];
  routeStats: RouteStat[];
  statusCodes: StatusCounts;
  errorGroups: ErrorGroup[];
  topology: Topology;
}

const DEFAULT_CONFIG: Required<DashboardConfig> = {
  title: 'Orbit Devtools',
  port: 9229,
  path: '/__devtools',
  theme: 'auto',
  auth: { enabled: false },
  refreshInterval: 1000,
};

export class DevtoolsDashboard {
  private config: Required<DashboardConfig>;
  private data: DashboardData = {
    routes: [],
    providers: [],
    modules: [],
    metrics: [],
    routeStats: [],
    statusCodes: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
    errorGroups: [],
    topology: { nodes: [], edges: [] },
  };

  private requestLog: Array<{ time: number; route: string; status: number; durationMs: number }> = [];
  private maxRequestLog = 2000;
  private metricsHistory: MetricsSnapshot[] = [];
  private maxHistorySize = 60;

  private unsubscribeTelemetry?: () => void;
  private container?: unknown;
  private eventBus?: { listenerCount?(event: string): number };

  /** Optional container access for the GraphQL schema explorer + event-bus wiring. */
  setContainer(container: unknown): void {
    this.container = container;
    try {
      const c = container as { resolve(token: unknown): unknown };
      const bus = c.resolve(EventBus);
      this.eventBus = bus as any;
    } catch {
      // event-bus not installed
    }
  }

  /** Publish event-bus wiring (called by the bus on registration when available). */
  setEventWiring(wiring: { wiring: Array<{ event: string; handlers: Array<{ handler: string }> }> }): void {
    this.eventBusWiring = wiring.wiring;
  }

  private findGraphQLSchema(): unknown {
    if (!this.container) return undefined;
    const c = this.container as { resolve(token: unknown): unknown };
    try {
      const handler = c.resolve('GraphQLHandler');
      return (handler as { getSchema?(): unknown })?.getSchema?.() ?? undefined;
    } catch {
      return undefined;
    }
  }

  constructor(config: DashboardConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.unsubscribeTelemetry = onRequestTelemetry((t) => {
      this.recordRequest({ method: t.method, path: t.path }, t.status, t.durationMs);
      if (t.error) this.recordError(t.error);
    });
  }

  setRoutes(routes: RouteInfo[]): void {
    this.data.routes = routes;
  }

  setProviders(providers: ProviderInfo[]): void {
    this.data.providers = providers;
  }

  setModules(modules: ModuleInfo[]): void {
    this.data.modules = modules;
    this.rebuildTopology();
  }

  /** Module topology: nodes for modules/controllers/providers, edges for wiring. */
  private rebuildTopology(): void {
    const nodes: TopologyNode[] = [];
    const edges: TopologyEdge[] = [];
    const seenNodes = new Set<string>();

    const addNode = (id: string, type: TopologyNode['type'], module: string): void => {
      if (seenNodes.has(id)) return;
      seenNodes.add(id);
      nodes.push({ id, type, module });
    };

    for (const mod of this.data.modules) {
      const name = mod.name;
      addNode(`module:${name}`, 'module', name);
      for (const controller of mod.controllers ?? []) {
        addNode(`provider:${controller}`, 'controller', name);
        edges.push({ from: `module:${name}`, to: `provider:${controller}`, kind: 'controller' });
      }
      for (const provider of mod.providers ?? []) {
        addNode(`provider:${provider}`, 'provider', name);
        edges.push({ from: `module:${name}`, to: `provider:${provider}`, kind: 'provider' });
      }
      for (const imported of mod.imports ?? []) {
        if (imported.startsWith('Object') || imported === 'undefined') continue;
        addNode(`module:${imported}`, 'module', imported);
        edges.push({ from: `module:${name}`, to: `module:${imported}`, kind: 'imports' });
      }
    }
    this.data.topology = { nodes, edges };
  }

  pushMetrics(metrics: Omit<MetricsSnapshot, 'timestamp'>): void {
    const snapshot: MetricsSnapshot = {
      ...metrics,
      timestamp: Date.now(),
    };
    
    this.metricsHistory.push(snapshot);
    
    if (this.metricsHistory.length > this.maxHistorySize) {
      this.metricsHistory.shift();
    }
    
    this.data.metrics = this.metricsHistory;
  }

  private eventBusWiring: Array<{ event: string; handlers: Array<{ handler: string }> }> = [];

  setEventBusWiring(wiring: Array<{ event: string; handlers: Array<{ handler: string }> }>): void {
    this.eventBusWiring = wiring;
  }

  setGraphQLSchemaGraph(graph: { nodes: unknown[]; edges: unknown[] }): void {
    this.graphqlSchemaGraph = graph;
  }

  private graphqlSchemaGraph?: { nodes: unknown[]; edges: unknown[] };

  /** Record a completed request: status bucket + per-route stats. */
  recordRequest(route: { method: string; path: string }, status: number, durationMs: number): void {
    const bucket = status >= 500 ? '5xx' : status >= 400 ? '4xx' : status >= 300 ? '3xx' : '2xx';
    this.data.statusCodes[bucket] += 1;

    let stat = this.data.routeStats.find(
      (s) => s.method === route.method && s.path === route.path
    );
    if (!stat) {
      stat = {
        method: route.method,
        path: route.path,
        count: 0,
        totalDurationMs: 0,
        avgDurationMs: 0,
        errors: 0,
        lastStatus: status,
        lastSeen: Date.now(),
      };
      this.data.routeStats.push(stat);
    }
    stat.count += 1;
    stat.totalDurationMs += durationMs;
    stat.avgDurationMs = stat.totalDurationMs / stat.count;
    stat.lastStatus = status;
    stat.lastSeen = Date.now();
    if (status >= 400) stat.errors += 1;
    this.data.routeStats.sort((a, b) => b.count - a.count);

    this.requestLog.push({ time: Date.now(), route: `${route.method} ${route.path}`, status, durationMs });
    if (this.requestLog.length > this.maxRequestLog) {
      this.requestLog.splice(0, this.requestLog.length - this.maxRequestLog);
    }
  }

  /** Group an error by type+message for the errors panel. */
  recordError(error: { name: string; message: string; stack?: string }): void {
    const key = `${error.name}:${error.message}`;
    let group = this.data.errorGroups.find((g) => g.key === key);
    if (!group) {
      group = { key, type: error.name, message: error.message, count: 0, firstSeen: Date.now(), lastSeen: Date.now(), lastStack: error.stack };
      this.data.errorGroups.push(group);
    }
    group.count += 1;
    group.lastSeen = Date.now();
    group.lastStack = error.stack ?? group.lastStack;
    this.data.errorGroups.sort((a, b) => b.count - a.count);
  }

  /** Aggregated request log entries (time, route, status, duration). */
  requests(): Array<{ time: number; route: string; status: number; durationMs: number }> {
    return this.requestLog;
  }

  statusCodes(): StatusCounts {
    return this.data.statusCodes;
  }

  generateHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${this.config.title}</title>
  <style>
    ${this.getStyles()}
  </style>
</head>
<body class="${this.config.theme}">
  <div class="dashboard">
    <header class="header">
      <h1>${this.config.title}</h1>
      <div class="status">
        <span class="status-dot"></span>
        <span>Connected</span>
      </div>
    </header>
    
    <div class="tabs">
      <button class="tab active" data-tab="overview">Overview</button>
      <button class="tab" data-tab="routes">Routes</button>
      <button class="tab" data-tab="di">DI Graph</button>
      <button class="tab" data-tab="modules">Modules</button>
      <button class="tab" data-tab="metrics">Metrics</button>
    </div>
    
    <main class="content">
      <section id="overview" class="panel active">
        ${this.renderOverview()}
      </section>
      
      <section id="routes" class="panel">
        ${this.renderRoutes()}
      </section>
      
      <section id="di" class="panel">
        ${this.renderDiGraph()}
      </section>
      
      <section id="modules" class="panel">
        ${this.renderModules()}
      </section>
      
      <section id="metrics" class="panel">
        ${this.renderMetrics()}
      </section>
    </main>
  </div>
  
  <script>
    ${this.getScript()}
  </script>
</body>
</html>`;
  }

  private renderOverview(): string {
    const latest = this.metricsHistory[this.metricsHistory.length - 1];
    
    return `
      <div class="stats-grid">
        <div class="stat-card">
          <h3>Routes</h3>
          <div class="stat-value">${this.data.routes.length}</div>
        </div>
        <div class="stat-card">
          <h3>Providers</h3>
          <div class="stat-value">${this.data.providers.length}</div>
        </div>
        <div class="stat-card">
          <h3>Modules</h3>
          <div class="stat-value">${this.data.modules.length}</div>
        </div>
        <div class="stat-card">
          <h3>Requests/sec</h3>
          <div class="stat-value">${latest?.requestsPerSecond || 0}</div>
        </div>
        <div class="stat-card">
          <h3>Avg Latency</h3>
          <div class="stat-value">${latest?.avgLatency?.toFixed(1) || 0}ms</div>
        </div>
        <div class="stat-card">
          <h3>Error Rate</h3>
          <div class="stat-value">${((latest?.errorRate || 0) * 100).toFixed(1)}%</div>
        </div>
      </div>
    `;
  }

  private renderRoutes(): string {
    if (this.data.routes.length === 0) {
      return '<p class="empty">No routes registered</p>';
    }

    return `
      <table class="data-table">
        <thead>
          <tr>
            <th>Method</th>
            <th>Path</th>
            <th>Handler</th>
            <th>Guards</th>
            <th>Pipes</th>
            <th>Interceptors</th>
          </tr>
        </thead>
        <tbody>
          ${this.data.routes.map((route) => `
            <tr>
              <td><span class="method method-${route.method.toLowerCase()}">${route.method}</span></td>
              <td><code>${route.path}</code></td>
              <td>${route.controller}.${route.handler}</td>
              <td>${route.guards?.join(', ') || '-'}</td>
              <td>${route.pipes?.join(', ') || '-'}</td>
              <td>${route.interceptors?.join(', ') || '-'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  private renderDiGraph(): string {
    if (this.data.providers.length === 0) {
      return '<p class="empty">No providers registered</p>';
    }

    return `
      <div class="di-graph">
        <div class="di-legend">
          <span class="legend-item"><span class="dot singleton"></span> Singleton</span>
          <span class="legend-item"><span class="dot request"></span> Request</span>
          <span class="legend-item"><span class="dot transient"></span> Transient</span>
        </div>
        <div class="di-nodes">
          ${this.data.providers.map((provider) => `
            <div class="di-node scope-${provider.scope}">
              <div class="node-name">${provider.name}</div>
              <div class="node-module">${provider.module}</div>
              ${provider.dependencies.length > 0 ? `
                <div class="node-deps">
                  <small>Dependencies:</small>
                  <ul>${provider.dependencies.map((d) => `<li>${d}</li>`).join('')}</ul>
                </div>
              ` : ''}
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  private renderModules(): string {
    if (this.data.modules.length === 0) {
      return '<p class="empty">No modules registered</p>';
    }

    return `
      <div class="modules-grid">
        ${this.data.modules.map((mod) => `
          <div class="module-card">
            <h3>${mod.name}</h3>
            <div class="module-section">
              <strong>Controllers:</strong>
              <span>${mod.controllers.join(', ') || 'None'}</span>
            </div>
            <div class="module-section">
              <strong>Providers:</strong>
              <span>${mod.providers.join(', ') || 'None'}</span>
            </div>
            <div class="module-section">
              <strong>Imports:</strong>
              <span>${mod.imports.join(', ') || 'None'}</span>
            </div>
            <div class="module-section">
              <strong>Exports:</strong>
              <span>${mod.exports.join(', ') || 'None'}</span>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  private renderMetrics(): string {
    return `
      <div class="metrics-container">
        <div class="chart-placeholder">
          <canvas id="metrics-chart"></canvas>
        </div>
        <div class="metrics-table">
          <table class="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>RPS</th>
                <th>Latency</th>
                <th>Errors</th>
                <th>Connections</th>
                <th>Memory</th>
              </tr>
            </thead>
            <tbody>
              ${this.metricsHistory.slice(-10).reverse().map((m) => `
                <tr>
                  <td>${new Date(m.timestamp).toLocaleTimeString()}</td>
                  <td>${m.requestsPerSecond}</td>
                  <td>${m.avgLatency.toFixed(1)}ms</td>
                  <td>${(m.errorRate * 100).toFixed(1)}%</td>
                  <td>${m.activeConnections}</td>
                  <td>${(m.memoryUsage / 1024 / 1024).toFixed(1)}MB</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  private getStyles(): string {
    return `
      :root {
        --bg: #ffffff;
        --text: #1a1a1a;
        --border: #e5e5e5;
        --primary: #3b82f6;
        --success: #22c55e;
        --warning: #f59e0b;
        --danger: #ef4444;
        --card-bg: #f9fafb;
      }
      
      .dark {
        --bg: #0f0f0f;
        --text: #ffffff;
        --border: #333333;
        --card-bg: #1a1a1a;
      }
      
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: system-ui, sans-serif; background: var(--bg); color: var(--text); }
      
      .dashboard { max-width: 1400px; margin: 0 auto; padding: 20px; }
      .header { display: flex; justify-content: space-between; align-items: center; padding: 20px 0; border-bottom: 1px solid var(--border); }
      .status { display: flex; align-items: center; gap: 8px; }
      .status-dot { width: 8px; height: 8px; background: var(--success); border-radius: 50%; }
      
      .tabs { display: flex; gap: 4px; margin: 20px 0; border-bottom: 1px solid var(--border); }
      .tab { padding: 12px 24px; background: none; border: none; cursor: pointer; color: var(--text); opacity: 0.7; border-bottom: 2px solid transparent; }
      .tab:hover { opacity: 1; }
      .tab.active { opacity: 1; border-bottom-color: var(--primary); }
      
      .panel { display: none; padding: 20px 0; }
      .panel.active { display: block; }
      
      .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 20px; }
      .stat-card { background: var(--card-bg); padding: 20px; border-radius: 8px; border: 1px solid var(--border); }
      .stat-card h3 { font-size: 14px; opacity: 0.7; margin-bottom: 8px; }
      .stat-value { font-size: 32px; font-weight: bold; }
      
      .data-table { width: 100%; border-collapse: collapse; }
      .data-table th, .data-table td { padding: 12px; text-align: left; border-bottom: 1px solid var(--border); }
      .data-table th { font-weight: 600; opacity: 0.7; }
      
      .method { padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: bold; }
      .method-get { background: #dcfce7; color: #166534; }
      .method-post { background: #dbeafe; color: #1e40af; }
      .method-put { background: #fef3c7; color: #92400e; }
      .method-patch { background: #fef3c7; color: #92400e; }
      .method-delete { background: #fee2e2; color: #991b1b; }
      
      .di-graph { padding: 20px; }
      .di-legend { display: flex; gap: 20px; margin-bottom: 20px; }
      .legend-item { display: flex; align-items: center; gap: 8px; }
      .dot { width: 12px; height: 12px; border-radius: 50%; }
      .dot.singleton { background: var(--primary); }
      .dot.request { background: var(--warning); }
      .dot.transient { background: var(--success); }
      
      .di-nodes { display: flex; flex-wrap: wrap; gap: 20px; }
      .di-node { background: var(--card-bg); padding: 16px; border-radius: 8px; border: 2px solid var(--border); min-width: 200px; }
      .di-node.scope-singleton { border-color: var(--primary); }
      .di-node.scope-request { border-color: var(--warning); }
      .di-node.scope-transient { border-color: var(--success); }
      .node-name { font-weight: bold; margin-bottom: 4px; }
      .node-module { font-size: 12px; opacity: 0.7; }
      .node-deps { margin-top: 12px; font-size: 12px; }
      .node-deps ul { margin-top: 4px; padding-left: 16px; }
      
      .modules-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; }
      .module-card { background: var(--card-bg); padding: 20px; border-radius: 8px; border: 1px solid var(--border); }
      .module-card h3 { margin-bottom: 16px; color: var(--primary); }
      .module-section { margin-bottom: 8px; font-size: 14px; }
      .module-section strong { margin-right: 8px; }
      
      .empty { text-align: center; padding: 40px; opacity: 0.7; }
      code { background: var(--card-bg); padding: 2px 6px; border-radius: 4px; font-family: monospace; }
    `;
  }

  private getScript(): string {
    return `
      document.querySelectorAll('.tab').forEach(tab => {
        tab.addEventListener('click', () => {
          document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
          document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
          
          tab.classList.add('active');
          document.getElementById(tab.dataset.tab).classList.add('active');
        });
      });
      
      setInterval(async () => {
        try {
          const response = await fetch('${this.config.path}/api/data');
          const data = await response.json();
          console.log('Dashboard data updated', data);
        } catch (e) {
          console.log('Failed to fetch dashboard data');
        }
      }, ${this.config.refreshInterval});
    `;
  }

  /** True when basic auth is configured and the request carries valid credentials. */
  private isAuthorized(request: Request): boolean {
    const auth = this.config.auth;
    if (!auth?.enabled) return true;
    const header = request.headers.get('authorization') || '';
    if (!header.startsWith('Basic ')) return false;
    try {
      const decoded = atob(header.slice(6).trim());
      const sep = decoded.indexOf(':');
      if (sep === -1) return false;
      const username = decoded.slice(0, sep);
      const password = decoded.slice(sep + 1);
      return username === (auth.username ?? '') && password === (auth.password ?? '');
    } catch {
      return false;
    }
  }

  createHandler(): (request: Request) => Promise<Response> {
    return async (request: Request) => {
      if (!this.isAuthorized(request)) {
        return new Response(JSON.stringify({ statusCode: 401, message: 'Unauthorized' }), {
          status: 401,
          headers: {
            'Content-Type': 'application/json',
            'WWW-Authenticate': 'Basic realm="Orbit Devtools"',
          },
        });
      }

      const url = new URL(request.url);
      
      if (url.pathname === `${this.config.path}/api/data`) {
        return new Response(JSON.stringify(this.data), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      
      if (url.pathname === `${this.config.path}/api/modules`) {
        return new Response(JSON.stringify({ modules: this.data.modules }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === `${this.config.path}/api/event-bus`) {
        return new Response(JSON.stringify({ wiring: this.eventBusWiring }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === `${this.config.path}/api/graphql/schema-graph`) {
        if (this.graphqlSchemaGraph) {
          return new Response(JSON.stringify(this.graphqlSchemaGraph), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const schema = this.findGraphQLSchema() as {
          getQueryType?(): unknown;
          getTypeMap?(): Record<string, { name: string; toString(): string }>;
        } | undefined;
        if (!schema) {
          return new Response(JSON.stringify({ nodes: [], edges: [] }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const typeMap = schema.getTypeMap?.() ?? {};
        const nodes: Array<{ name: string; kind: string }> = [];
        const edges: Array<{ from: string; to: string; via: string }> = [];
        for (const [name, type] of Object.entries(typeMap)) {
          if (name.startsWith('__')) continue;
          const kind = ['Query', 'Mutation', 'Subscription'].includes(name) ? 'root' : 'type';
          nodes.push({ name, kind });
          const fields = (type as any).getFields?.() ?? {};
          for (const [, field] of Object.entries(fields as Record<string, any>)) {
            const fieldType = field?.type?.toString?.() ?? '';
            const named = fieldType.replace(/[\[\]!]/g, '');
            if (typeMap[named] && named !== name) {
              edges.push({ from: name, to: named, via: 'field' });
            }
          }
        }
        return new Response(JSON.stringify({ nodes, edges }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === `${this.config.path}/api/topology`) {
        return new Response(JSON.stringify(this.data.topology), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === `${this.config.path}/api/schema`) {
        const schema = this.findGraphQLSchema();
        if (!schema) {
          return new Response(JSON.stringify({ sdl: null, message: 'GraphQLModule is not installed' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const { printSchema } = require('graphql');
        return new Response(JSON.stringify({ sdl: printSchema(schema) }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.pathname === `${this.config.path}/api/requests`) {
        return new Response(JSON.stringify({ requests: this.requestLog }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      
      if (url.pathname === `${this.config.path}/api/errors`) {
        return new Response(JSON.stringify({ groups: this.data.errorGroups }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      
      if (url.pathname === `${this.config.path}/api/logs`) {
        return this.handleLogsQuery(url);
      }
      
      if (url.pathname === `${this.config.path}/api/logs/stream`) {
        return this.handleLogsStream(request);
      }
      
      return new Response(this.generateHtml(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    };
  }

  private handleLogsQuery(url: URL): Response {
    const buffer = getGlobalLogBuffer();
    const q = url.searchParams;
    const num = (key: string): number | undefined => {
      const v = q.get(key);
      if (v === null || v.trim() === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    // Malformed numeric filters are ignored rather than coerced to NaN, which
    // would otherwise cause LogBuffer to filter out every entry.
    const limit = num('limit');
    const entries = buffer.entries({
      level: q.get('level') ?? undefined,
      q: q.get('q') ?? undefined,
      requestId: q.get('requestId') ?? undefined,
      from: num('from'),
      to: num('to'),
      sinceMs: num('sinceMs'),
      limit: limit !== undefined ? Math.max(0, Math.floor(limit)) : undefined,
    });
    return new Response(JSON.stringify({ entries, total: entries.length }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  private handleLogsStream(request: Request): Response {
    const buffer = getGlobalLogBuffer();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      start: (controller) => {
        controller.enqueue(encoder.encode(': connected\n\n'));
        const unsubscribe = buffer.subscribe((entry) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(entry)}\n\n`));
          } catch {
            unsubscribe();
          }
        });
        // heartbeat keeps proxies from closing idle streams
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': heartbeat\n\n'));
          } catch {
            clearInterval(heartbeat);
          }
        }, 15000);

        const cleanup = () => {
          clearInterval(heartbeat);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        request.signal.addEventListener('abort', cleanup);
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }
}

export function createDevtools(config?: DashboardConfig): DevtoolsDashboard {
  return new DevtoolsDashboard(config);
}
