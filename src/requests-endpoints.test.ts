import { describe, test, expect } from 'bun:test';
import { createDevtools } from './dashboard';

describe('devtools request tracking endpoints', () => {
  test('recordRequest updates status buckets + per-route stats', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.recordRequest({ method: 'GET', path: '/orders' }, 200, 12);
    dashboard.recordRequest({ method: 'GET', path: '/orders' }, 200, 8);
    dashboard.recordRequest({ method: 'POST', path: '/orders' }, 500, 40);

    const handler = dashboard.createHandler();
    const data = await handler(new Request('http://localhost/__devtools/api/data')).then((r) => r.json());

    expect(data.statusCodes).toEqual({ '2xx': 2, '3xx': 0, '4xx': 0, '5xx': 1 });

    const getStat = data.routeStats.find((s: any) => s.path === '/orders' && s.method === 'GET');
    expect(getStat.count).toBe(2);
    expect(getStat.avgDurationMs).toBe(10);
    expect(getStat.errors).toBe(0);

    const postStat = data.routeStats.find((s: any) => s.path === '/orders' && s.method === 'POST');
    expect(postStat.errors).toBe(1);
  });

  test('recordError groups by type+message and counts', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.recordError({ name: 'Error', message: 'kaput', stack: 's1' });
    dashboard.recordError({ name: 'Error', message: 'kaput', stack: 's2' });
    dashboard.recordError({ name: 'ValidationError', message: 'bad input' });

    const handler = dashboard.createHandler();
    const res = await handler(new Request('http://localhost/__devtools/api/errors'));
    const body = await res.json();
    expect(body.groups.length).toBe(2);
    const kaput = body.groups.find((g: any) => g.message === 'kaput');
    expect(kaput.count).toBe(2);
    expect(kaput.lastStack).toBe('s2');
  });

  test('GET /api/requests returns the request log', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.recordRequest({ method: 'GET', path: '/ping' }, 200, 3);
    const handler = dashboard.createHandler();
    const res = await handler(new Request('http://localhost/__devtools/api/requests'));
    const body = await res.json();
    expect(body.requests.length).toBe(1);
    expect(body.requests[0].route).toBe('GET /ping');
  });

  test('live HTTP flow: recordRequest reflected in /api/data', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.setRoutes([
      { method: 'GET', path: '/orders', controller: 'OrdersController', handler: 'list' },
    ]);
    dashboard.recordRequest({ method: 'GET', path: '/orders' }, 201, 5);
    const handler = dashboard.createHandler();
    const server = Bun.serve({ port: 0, fetch: handler });
    try {
      const data = await (await fetch(`http://localhost:${server.port}/__devtools/api/data`)).json();
      expect(data.routes.length).toBe(1);
      expect(data.statusCodes['2xx']).toBe(1);
    } finally {
      server.stop(true);
    }
  });
});
