import { describe, test, expect, afterAll } from 'bun:test';
import { createDevtools, type DevtoolsDashboard } from './dashboard';
import { getGlobalLogBuffer, LogBuffer } from '@galaxy-stack/orbit-logger';

function dashboardWithRoutes(): DevtoolsDashboard {
  return createDevtools({
    title: 'Test',
    routes: [
      { method: 'GET', path: '/orders', controller: 'OrdersController', handler: 'list' },
    ],
  } as any);
}

describe('devtools log endpoints', () => {
  test('GET /api/logs returns buffered entries with filters', async () => {
    const buffer = getGlobalLogBuffer();
    buffer.clear();
    buffer.push({ level: 'info', message: 'boot ok', timestamp: new Date().toISOString(), context: 'App' });
    buffer.push({ level: 'error', message: 'boom', timestamp: new Date().toISOString(), context: 'Db', error: { name: 'Error', message: 'conn refused' } });

    const dashboard = dashboardWithRoutes();
    const handler = dashboard.createHandler();

    const all = await handler(new Request('http://localhost/__devtools/api/logs')).then((r) => r.json());
    expect(all.total).toBe(2);

    const errors = await handler(new Request('http://localhost/__devtools/api/logs?level=error')).then((r) => r.json());
    expect(errors.total).toBe(1);
    expect(errors.entries[0].message).toBe('boom');

    const searched = await handler(new Request('http://localhost/__devtools/api/logs?q=boot')).then((r) => r.json());
    expect(searched.entries.map((e: any) => e.message)).toEqual(['boot ok']);

    const traced = await handler(new Request('http://localhost/__devtools/api/logs?requestId=req-9')).then((r) => r.json());
    expect(traced.total).toBe(0);
  });

  test('GET /api/logs/stream is an SSE stream that delivers new entries', async () => {
    const dashboard = dashboardWithRoutes();
    const handler = dashboard.createHandler();
    const server = Bun.serve({ port: 0, fetch: handler });
    try {
      const res = await fetch(`http://localhost:${server.port}/__devtools/api/logs/stream`);
      expect(res.headers.get('content-type')).toBe('text/event-stream');

      // read the first data event in the background
      const reader = (res.body as ReadableStream).getReader();
      const decoder = new TextDecoder();
      let received = '';
      const readPromise = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += new TextDecoder().decode(value);
          if (received.includes('data:')) break;
        }
      })();
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout waiting for SSE data')), 3000));

      // give the connection a beat to subscribe, then log
      await new Promise((r) => setTimeout(r, 50));
      getGlobalLogBuffer().push({
        level: 'warn',
        message: 'live tail entry',
        timestamp: new Date().toISOString(),
      });

      await Promise.race([readPromise, timeout]);
      expect(received).toContain('data:');
      const parsed = JSON.parse(received.split('data: ')[1].split('\n')[0]);
      expect(parsed.message).toBe('live tail entry');
    } finally {
      server.stop(true);
    }
  });

  test('stream heartbeat present (proxy-safe)', async () => {
    const dashboard = dashboardWithRoutes();
    const handler = dashboard.createHandler();
    const server = Bun.serve({ port: 0, fetch: handler });
    try {
      const res = await fetch(`http://localhost:${server.port}/__devtools/api/logs/stream`);
      const reader = (res.body as ReadableStream).getReader();
      const { value } = await reader.read();
      expect(new TextDecoder().decode(value)).toContain(': connected');
      await reader.cancel();
    } finally {
      server.stop();
    }
  });
});
