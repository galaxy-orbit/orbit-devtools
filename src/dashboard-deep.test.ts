import { describe, test, expect, afterAll } from 'bun:test';
import { DevtoolsDashboard, createDevtools } from './dashboard';

const servers: any[] = [];
afterAll(() => {
  for (const s of servers) s.stop(true);
});

describe('DevtoolsDashboard — data pipeline', () => {
  test('pushMetrics stamps timestamps and keeps the last 60 entries', () => {
    const dashboard = new DevtoolsDashboard();
    for (let i = 0; i < 70; i++) {
      dashboard.pushMetrics({
        requestsPerSecond: i, avgLatency: i, errorRate: 0,
        activeConnections: 0, memoryUsage: 1024, cpuUsage: 1,
      });
    }

    dashboard.setRoutes([]);
    const handler = dashboard.createHandler();
    // reach into data via the API handler
    return handler(new Request(`http://localhost/__devtools/api/data`)).then(async (res: Response) => {
      const data = await res.json();
      expect(data.metrics).toHaveLength(60);
      // first entry is the 10th pushed (0..9 evicted)
      expect(data.metrics[0].requestsPerSecond).toBe(10);
      expect(data.metrics[59].requestsPerSecond).toBe(69);
      // every snapshot has a numeric timestamp
      expect(typeof data.metrics[0].timestamp).toBe('number');
    });
  });

  test('metrics render shows at most the last 10 snapshots', () => {
    const dashboard = new DevtoolsDashboard();
    for (let i = 0; i < 25; i++) {
      dashboard.pushMetrics({
        requestsPerSecond: i, avgLatency: 1, errorRate: 0,
        activeConnections: 0, memoryUsage: 1024, cpuUsage: 1,
      });
    }
    const html = dashboard.generateHtml();
    // rows render in reverse order, most recent first
    expect(html).toContain('24');
    expect(html).not.toContain('<td>14</td>');
  });

  test('script embeds the API path and refresh interval', () => {
    const dashboard = new DevtoolsDashboard({ path: '/panel', refreshInterval: 2500 });
    const html = dashboard.generateHtml();
    expect(html).toContain(`/panel/api/data`);
    expect(html).toContain('250');
  });

  test('guards/pipes/interceptors render in the routes table', () => {
    const dashboard = new DevtoolsDashboard();
    dashboard.setRoutes([
      {
        method: 'GET', path: '/admin', controller: 'AdminController', handler: 'panel',
        guards: ['AuthGuard'], pipes: ['ParseIntPipe'], interceptors: ['LoggingInterceptor'],
      },
    ]);
    const html = dashboard.generateHtml();
    expect(html).toContain('AuthGuard');
    expect(html).toContain('ParseIntPipe');
    expect(html).toContain('LoggingInterceptor');
  });
});

describe('DevtoolsDashboard — createHandler over HTTP', () => {
  test('serves HTML on the dashboard path and JSON on the data path', async () => {
    const dashboard = createDevtools({
      title: 'Fleet Panel',
      path: '/__devtools',
    });
    dashboard.setRoutes([
      { method: 'POST', path: '/orders', controller: 'OrdersController', handler: 'create' },
    ]);
    dashboard.setProviders([
      { name: 'OrdersService', scope: 'request', dependencies: ['DbService'], module: 'OrdersModule' },
    ]);
    dashboard.setModules([
      {
        name: 'OrdersModule',
        controllers: ['OrdersController'],
        providers: ['OrdersService'],
        imports: ['DatabaseModule'],
        exports: ['OrdersService'],
      },
    ]);

    const handler = dashboard.createHandler();
    const server = Bun.serve({ port: 0, fetch: handler });
    servers.push(server);

    const htmlRes = await fetch(`http://localhost:${server.port}/__devtools`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    const html = await htmlRes.text();
    expect(html).toContain('Fleet Panel');
    expect(html).toContain('/orders');

    const dataRes = await fetch(`http://localhost:${server.port}/__devtools/api/data`);
    expect(dataRes.headers.get('content-type')).toContain('application/json');
    const data = await dataRes.json();
    expect(data.routes[0].path).toBe('/orders');
    expect(data.providers[0].scope).toBe('request');
    expect(data.modules[0].imports).toEqual(['DatabaseModule']);
  });

  test('custom dashboard path changes both routes', async () => {
    const dashboard = createDevtools({ path: '/panel' });
    const handler = dashboard.createHandler();
    const server = Bun.serve({ port: 0, fetch: handler });
    servers.push(server);

    const htmlRes = await fetch(`http://localhost:${server.port}/panel`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('/panel/api/data');

    const dataRes = await fetch(`http://localhost:${server.port}/panel/api/data`);
    const data = await dataRes.json();
    expect(data).toHaveProperty('metrics');
  });

  test('overview panel renders route/provider/module counts', () => {
    const dashboard = new DevtoolsDashboard();
    dashboard.setRoutes([
      { method: 'GET', path: '/a', controller: 'A', handler: 'a' },
      { method: 'POST', path: '/b', controller: 'B', handler: 'b' },
      { method: 'DELETE', path: '/c', controller: 'C', handler: 'c' },
    ]);
    dashboard.setProviders([
      { name: 'S1', scope: 'singleton', dependencies: [], module: 'M' },
      { name: 'S2', scope: 'transient', dependencies: ['S1'], module: 'M' },
    ]);

    const html = dashboard.generateHtml();
    expect(html).toContain('3');
    expect(html).toContain('S1');
    expect(html).toContain('S2');
  });

  test('empty state renders the empty placeholder', () => {
    const dashboard = new DevtoolsDashboard();
    const html = dashboard.generateHtml();
    expect(html).toContain('empty');
  });
});


describe('DevtoolsDashboard basic auth', () => {
  test('basic auth protects the dashboard handler when auth.enabled', async () => {
    const dashboard = createDevtools({
      path: '/__devtools',
      auth: { enabled: true, username: 'admin', password: 'secret' },
    });
    const handler = dashboard.createHandler();
    const unauth = await handler(new Request('http://localhost/__devtools'));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain('Basic');

    const bad = await handler(new Request('http://localhost/__devtools', {
      headers: { Authorization: 'Basic ' + btoa('admin:wrong') },
    }));
    expect(bad.status).toBe(401);

    const ok = await handler(new Request('http://localhost/__devtools', {
      headers: { Authorization: 'Basic ' + btoa('admin:secret') },
    }));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('Orbit Devtools');

    // API endpoints are protected too
    const apiUnauth = await handler(new Request('http://localhost/__devtools/api/data'));
    expect(apiUnauth.status).toBe(401);
  });

  test('auth disabled by default leaves the handler open', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    const res = await dashboard.createHandler()(new Request('http://localhost/__devtools/api/data'));
    expect(res.status).toBe(200);
  });
});
