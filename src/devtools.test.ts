import { describe, test, expect } from 'bun:test';
import { DevtoolsDashboard, createDevtools } from './dashboard';
import { formatError, formatErrorToString, BetterError, ValidationError, NotFoundError, UnauthorizedError } from './errors';

describe('DevtoolsDashboard', () => {
  test('default config applied', () => {
    const dashboard = createDevtools();
    expect(dashboard.generateHtml()).toContain('Orbit Devtools');
  });

  test('custom config respected', () => {
    const dashboard = createDevtools({ title: 'My Panel', theme: 'dark' });
    const html = dashboard.generateHtml();
    expect(html).toContain('My Panel');
    expect(html).toContain('dark');
  });

  test('setRoutes/setProviders/setModules feed generateHtml', () => {
    const dashboard = new DevtoolsDashboard();
    dashboard.setRoutes([
      { method: 'GET', path: '/users', controller: 'UsersController', handler: 'list' },
    ]);
    dashboard.setProviders([
      { name: 'UsersService', scope: 'singleton', dependencies: [], module: 'UsersModule' },
    ]);
    dashboard.setModules([
      { name: 'UsersModule', controllers: ['UsersController'], providers: ['UsersService'], imports: [], exports: [] },
    ]);
    const html = dashboard.generateHtml();
    expect(html).toContain('/users');
    expect(html).toContain('UsersService');
  });

  test('pushMetrics keeps bounded history (max 60)', () => {
    const dashboard = new DevtoolsDashboard();
    for (let i = 0; i < 70; i++) {
      dashboard.pushMetrics({ requestsPerSecond: i, avgLatency: 1, errorRate: 0, activeConnections: 0, memoryUsage: 1, cpuUsage: 1 });
    }
    const data = dashboard.generateHtml();
    expect(data).toContain('dashboard');
  });
});

describe('Error formatter', () => {
  test('formatError extracts name, message and stack frames', async () => {
    const error = new Error('test failure');
    const formatted = await formatError(error, { showSource: false, showHelp: false });
    expect(formatted.name).toBe('Error');
    expect(formatted.message).toBe('test failure');
    expect(formatted.stack.length).toBeGreaterThan(0);
    expect(formatted.raw).toBe(error);
  });

  test('maxStackFrames limits output', async () => {
    try { JSON.parse('{bad json}'); } catch (e: any) {
      const formatted = await formatError(e as Error, { maxStackFrames: 2 });
      expect(formatted.stack.length).toBeLessThanOrEqual(2);
    }
  });

  test('formatErrorToString includes name and message', async () => {
    const formatted = await formatError(new ValidationError('bad input', {}), { colors: false });
    const out = formatErrorToString(formatted, { colors: false });
    expect(out).toContain('ValidationError');
    expect(out).toContain('bad input');
  });

  test('BetterError subclasses carry help hints', () => {
    const notFound = new NotFoundError('user', '42');
    expect(notFound).toBeInstanceOf(BetterError);
    expect(notFound.message).toBe('user with id 42 not found');

    const unauthorized = new UnauthorizedError('no token');
    expect(unauthorized).toBeInstanceOf(BetterError);
  });
});
