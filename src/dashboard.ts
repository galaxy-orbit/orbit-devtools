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

export interface DashboardData {
  routes: RouteInfo[];
  providers: ProviderInfo[];
  modules: ModuleInfo[];
  metrics: MetricsSnapshot[];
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
  };
  private metricsHistory: MetricsSnapshot[] = [];
  private maxHistorySize = 60;

  constructor(config: DashboardConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  setRoutes(routes: RouteInfo[]): void {
    this.data.routes = routes;
  }

  setProviders(providers: ProviderInfo[]): void {
    this.data.providers = providers;
  }

  setModules(modules: ModuleInfo[]): void {
    this.data.modules = modules;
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

  createHandler(): (request: Request) => Promise<Response> {
    return async (request: Request) => {
      const url = new URL(request.url);
      
      if (url.pathname === `${this.config.path}/api/data`) {
        return new Response(JSON.stringify(this.data), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      
      return new Response(this.generateHtml(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    };
  }
}

export function createDevtools(config?: DashboardConfig): DevtoolsDashboard {
  return new DevtoolsDashboard(config);
}
