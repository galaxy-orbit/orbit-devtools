/**
 * LIVE INTEGRATION — devtools dashboard endpoints on a real server
 * Boots an Orbit app with devtools + logger, generates logs through the HTTP
 * surface, then verifies /api/data, /api/logs (filters) and /api/logs/stream (SSE).
 */
import { describe, test, expect } from 'bun:test';
import 'reflect-metadata';
import { OrbitFactory, Module, Controller, Get, Injectable } from '@galaxy-stack/orbit-core';
import { createDevtools } from '@galaxy-stack/orbit-devtools';
import { LoggerService, LoggerModule } from '@galaxy-stack/orbit-logger';

@Injectable()
class LogEmitter {
  constructor(public logger: LoggerService) {}
  emit() {
    this.logger.info('order placed', { orderId: 'o-1' });
    this.logger.warn('low stock', { sku: 'sku-9' });
    this.logger.error('payment failed', new Error('gateway timeout'), { attempt: 1 });
  }
}

@Controller('shop')
class ShopController {
  constructor(private emitter: LogEmitter) {}
  @Get('buy')
  buy() {
    this.emitter.emit();
    return { ok: true };
  }
}

@Module({
  imports: [LoggerModule.forRoot({ level: 'info' })],
  controllers: [ShopController],
  providers: [LogEmitter],
})
class AppModule {}

describe('devtools dashboard LIVE', () => {
  test('api/data returns routes; api/logs filters; logs/stream delivers live', async () => {
    const app = await OrbitFactory.create(AppModule);

    // devtools runs its own server (standard Orbit pattern) on an ephemeral port
    const devtools = createDevtools({ path: '/__devtools' });
    // feed the discovered routes from the app into the dashboard
    devtools.setRoutes(app.getRoutes().map((r) => ({
      method: r.method,
      path: r.path,
      controller: String(r.controller?.name ?? r.controller),
      handler: String(r.handler),
    })));
    // feed module graph data from the app
    devtools.setModules((app as any).modules);
    const devtoolsServer = Bun.serve({
      port: 0,
      fetch: devtools.createHandler(),
    });
    await app.listen(0);
    const base = `http://localhost:${app.port}`;
    const devBase = `http://localhost:${devtoolsServer.port}`;

    try {
      // generate traffic + logs through the real HTTP surface
      const res = await fetch(`${base}/shop/buy`);
      expect(res.status).toBe(200);

      // 1. /api/data — routes + live request tracking (telemetry hook)
      const data = await (await fetch(`${devBase}/__devtools/api/data`)).json();
      expect(Array.isArray(data.routes)).toBe(true);
      expect(data.routes.length).toBeGreaterThan(0);
      expect(Array.isArray(data.metrics)).toBe(true);
      expect(data.statusCodes['2xx']).toBeGreaterThanOrEqual(1);
      const buyStat = data.routeStats.find((s: any) => s.path === '/shop/buy');
      expect(buyStat).toBeDefined();
      expect(buyStat.count).toBeGreaterThanOrEqual(1);
      expect(buyStat.lastStatus).toBe(200);

      // 2. /api/requests
      const requests = await (await fetch(`${devBase}/__devtools/api/requests`)).json();
      expect(requests.requests.length).toBeGreaterThanOrEqual(1);

      // 3. /api/errors grouped
      const errorsGrouped = await (await fetch(`${devBase}/__devtools/api/errors`)).json();
      expect(Array.isArray(errorsGrouped.groups)).toBe(true);

      // 3b. /api/topology — module graph with edges
      const topology = await (await fetch(`${devBase}/__devtools/api/topology`)).json();
      expect(Array.isArray(topology.nodes)).toBe(true);
      expect(topology.nodes.some((n: any) => n.id === 'module:AppModule')).toBe(true);

      // 3b. /api/modules — module graph data
      const modData = await (await fetch(`${devBase}/__devtools/api/modules`)).json();
      expect(modData.modules.length).toBeGreaterThanOrEqual(1);
      const appModule = modData.modules.find((m: any) => m.name === 'AppModule');
      expect(appModule).toBeDefined();
      expect(Array.isArray(appModule.imports)).toBe(true);

      // 3c. /api/event-bus — wiring data (empty until an EventBus is registered)
      const busData = await (await fetch(`${devBase}/__devtools/api/event-bus`)).json();
      expect(Array.isArray(busData.wiring)).toBe(true);

      // 4. /api/logs with level filter
      const errors = await (await fetch(`${devBase}/__devtools/api/logs?level=error`)).json();
      expect(errors.total).toBeGreaterThanOrEqual(1);
      expect(errors.entries[0].message).toBe('payment failed');

      // 5. /api/logs text search
      const searched = await (await fetch(`${devBase}/__devtools/api/logs?q=stock`)).json();
      expect(searched.total).toBe(1);

      // 6. SSE stream delivers the next entry live
      const streamRes = await fetch(`${devBase}/__devtools/api/logs/stream`);
      expect(streamRes.headers.get('content-type')).toBe('text/event-stream');
      const reader = (streamRes.body as ReadableStream).getReader();
      const decoder = new TextDecoder();

      const collected = (async () => {
        let text = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
          if (text.includes('data:')) return text;
        }
        return text;
      })();

      await new Promise((r) => setTimeout(r, 50));
      const logger: LoggerService = await app.getContainer().resolve(LoggerService);
      logger.warn('stream me now', { trace: true });

      const text = await Promise.race([
        collected,
        new Promise<string>((resolve) => setTimeout(() => resolve(''), 3000)),
      ]);
      expect(text).toContain('data:');
      const entry = JSON.parse(text.split('data: ')[1].split('\n')[0]);
      expect(entry.message).toBe('stream me now');
      try {
        await reader.cancel();
      } catch {
        // stream may already be closing
      }
    } finally {
      devtoolsServer.stop(true);
      await app.close();
    }
  });
});
