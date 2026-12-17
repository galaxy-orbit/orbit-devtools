import { describe, test, expect, spyOn } from 'bun:test';
import { createDevtools, DevtoolsDashboard } from './dashboard';
import { formatError, formatErrorToString, prettyPrintError, BetterError, ValidationError, NotFoundError, UnauthorizedError, ForbiddenError, ConflictError } from './errors';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('DevtoolsDashboard — API endpoints', () => {
  test('serves modules, topology, event-bus, and graphql schema-graph endpoints', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.setModules([
      { name: 'OrdersModule', controllers: ['OrdersController'], providers: ['OrdersService'], imports: ['DbModule'], exports: ['OrdersService'] },
      { name: 'DbModule', controllers: [], providers: ['DbService'], imports: ['Object'], exports: [] },
    ]);
    dashboard.setEventBusWiring([{ event: 'order.created', handlers: [{ handler: 'Orders.onCreated' }] }]);
    dashboard.setGraphQLSchemaGraph({ nodes: [{ name: 'Query' }], edges: [] });
    const handler = dashboard.createHandler();

    const modules = await handler(new Request('http://localhost/__devtools/api/modules')).then((r) => r.json());
    expect(modules.modules).toHaveLength(2);
    expect(modules.modules[0].name).toBe('OrdersModule');

    const eventBus = await handler(new Request('http://localhost/__devtools/api/event-bus')).then((r) => r.json());
    expect(eventBus).toEqual({ wiring: [{ event: 'order.created', handlers: [{ handler: 'Orders.onCreated' }] }] });

    // setEventWiring({ wiring }) is the legacy wrapper and publishes the same data
    dashboard.setEventWiring({ wiring: [{ event: 'user.deleted', handlers: [{ handler: 'Users.onDeleted' }] }] });
    const legacyEventBus = await handler(new Request('http://localhost/__devtools/api/event-bus')).then((r) => r.json());
    expect(legacyEventBus).toEqual({ wiring: [{ event: 'user.deleted', handlers: [{ handler: 'Users.onDeleted' }] }] });

    const schemaGraph = await handler(new Request('http://localhost/__devtools/api/graphql/schema-graph')).then((r) => r.json());
    expect(schemaGraph).toEqual({ nodes: [{ name: 'Query' }], edges: [] });

    const topology = await handler(new Request('http://localhost/__devtools/api/topology')).then((r) => r.json());
    const ids = topology.nodes.map((n: any) => n.id);
    expect(ids).toContain('module:OrdersModule');
    expect(ids).toContain('provider:OrdersController');
    expect(ids).toContain('provider:OrdersService');
    // Object/undefined imports are filtered from the topology graph
    expect(ids).not.toContain('module:Object');
    expect(topology.edges.some((e: any) => e.from === 'module:OrdersModule' && e.to === 'module:DbModule' && e.kind === 'imports')).toBe(true);
    expect(topology.edges.some((e: any) => e.from === 'module:OrdersModule' && e.to === 'provider:OrdersController' && e.kind === 'controller')).toBe(true);
    expect(topology.edges.some((e: any) => e.from === 'module:OrdersModule' && e.to === 'provider:OrdersService' && e.kind === 'provider')).toBe(true);
  });

  test('graphql schema-graph builds nodes and field edges from a resolvable schema', async () => {
    const { GraphQLSchema, GraphQLObjectType, GraphQLString } = await import('graphql');
    const userType = new GraphQLObjectType({ name: 'User', fields: { id: { type: GraphQLString } } });
    const queryType = new GraphQLObjectType({
      name: 'Query',
      fields: { user: { type: userType, resolve: () => ({ id: '1' }) } },
    });
    const schema = new GraphQLSchema({ query: queryType });
    const fakeHandler = { getSchema: () => schema };
    const container = { resolve: (token: unknown) => (token === 'GraphQLHandler' ? fakeHandler : undefined) };
    const dashboard = createDevtools({ path: '/__devtools' });
    (dashboard as any).setContainer(container);
    const handler = dashboard.createHandler();
    const graph = await handler(new Request('http://localhost/__devtools/api/graphql/schema-graph')).then((r) => r.json());
    expect(graph.nodes).toEqual(expect.arrayContaining([
      { name: 'Query', kind: 'root' },
      { name: 'User', kind: 'type' },
    ]));
    expect(graph.edges).toContainEqual({ from: 'Query', to: 'User', via: 'field' });
    // Introspection types are filtered out
    expect(graph.nodes.some((n: any) => String((n as any).name).startsWith('__'))).toBe(false);
  });

  test('graphql schema-graph falls back to empty graph without container/schema and handles resolve failures', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    const handler = dashboard.createHandler();
    expect(await handler(new Request('http://localhost/__devtools/api/graphql/schema-graph')).then((r) => r.json()))
      .toEqual({ nodes: [], edges: [] });

    (dashboard as any).setContainer({ resolve: () => { throw new Error('missing'); } });
    expect(await handler(new Request('http://localhost/__devtools/api/graphql/schema-graph')).then((r) => r.json()))
      .toEqual({ nodes: [], edges: [] });

    (dashboard as any).setContainer({ resolve: () => ({ getSchema: () => ({}) }) });
    const noTypeMap = await handler(new Request('http://localhost/__devtools/api/graphql/schema-graph')).then((r) => r.json());
    expect(noTypeMap).toEqual({ nodes: [], edges: [] });
  });

  test('setContainer resolves the EventBus when available and tolerates missing container/bus', () => {
    const dashboard = createDevtools();
    expect(() => dashboard.setContainer({ resolve: () => { throw new Error('no bus'); } })).not.toThrow();
    const bus = { listenerCount: () => 0 };
    (dashboard as any).setContainer({ resolve: (token: unknown) => ((token as any)?.name === 'EventBus' ? bus : undefined) });
    expect((dashboard as any).eventBus).toBe(bus);
  });

  test('recordRequest buckets 3xx/4xx/5xx, aggregates latency, sorts by count, and caps the log', async () => {
    const dashboard = createDevtools();
    dashboard.recordRequest({ method: 'GET', path: '/a' }, 302, 5);
    dashboard.recordRequest({ method: 'GET', path: '/a' }, 404, 15);
    dashboard.recordRequest({ method: 'POST', path: '/b' }, 500, 30);
    dashboard.recordRequest({ method: 'POST', path: '/b' }, 503, 50);
    dashboard.recordRequest({ method: 'POST', path: '/b' }, 201, 10);

    expect(dashboard.statusCodes()).toEqual({ '2xx': 1, '3xx': 1, '4xx': 1, '5xx': 2 });
    const data = (dashboard as any).data;
    expect(data.routeStats[0].path).toBe('/b');
    expect(data.routeStats[0].count).toBe(3);
    expect(data.routeStats[0].avgDurationMs).toBe(30);
    expect(data.routeStats[0].errors).toBe(2);
    expect(data.routeStats[0].lastStatus).toBe(201);
    expect(dashboard.requests()).toHaveLength(5);
    expect(dashboard.requests()[0].route).toBe('GET /a');
  });

  test('request log is bounded by maxRequestLog', async () => {
    const dashboard = createDevtools();
    const log = (dashboard as any).requestLog as any[];
    for (let i = 0; i < 2005; i++) {
      dashboard.recordRequest({ method: 'GET', path: '/p' + i }, 200, 1);
    }
    // 2005 entries recorded: only the most recent 2000 remain
    expect(log.length).toBeLessThanOrEqual(2000);
  });

  test('recordError merges stackless duplicates and keeps existing stack', () => {
    const dashboard = createDevtools();
    dashboard.recordError({ name: 'Error', message: 'same', stack: 'stack-1' });
    dashboard.recordError({ name: 'Error', message: 'same' });
    expect(dashboard.requests()).toHaveLength(0);
    const group = (dashboard as any).data.errorGroups[0];
    expect(group.count).toBe(2);
    expect(group.lastStack).toBe('stack-1');
  });

  test('logs query parses numeric bounds and ignores non-numeric values', async () => {
    const { getGlobalLogBuffer } = await import('@galaxy-stack/orbit-logger');
    const buffer = getGlobalLogBuffer();
    buffer.clear();
    const now = Date.now();
    buffer.push({ level: 'info', message: 'old', timestamp: new Date(now - 10_000).toISOString() });
    buffer.push({ level: 'info', message: 'new', timestamp: new Date(now).toISOString() });
    const dashboard = createDevtools({ path: '/__devtools' });
    const handler = dashboard.createHandler();

    const ranged = await handler(new Request(`http://localhost/__devtools/api/logs?from=${now - 1000}&to=${now + 1000}`)).then((r) => r.json());
    expect(ranged.entries.map((e: any) => e.message)).toEqual(['new']);

    const since = await handler(new Request('http://localhost/__devtools/api/logs?sinceMs=5000')).then((r) => r.json());
    expect(since.entries.map((e: any) => e.message)).toEqual(['new']);

    const limited = await handler(new Request('http://localhost/__devtools/api/logs?limit=1')).then((r) => r.json());
    expect(limited.entries).toHaveLength(1);

    const badLimit = await handler(new Request('http://localhost/__devtools/api/logs?from=abc&sinceMs=nope')).then((r) => r.json());
    expect(badLimit.entries.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Error formatter — source context, hints, and formatting', () => {
  test('includes source context with highlighted line when showSource is enabled', async () => {
    async function failsHere() {
      throw new Error('Cannot find module missing-pkg');
    }
    let formatted: any;
    try {
      await failsHere();
    } catch (e) {
      formatted = await formatError(e as Error, { showSource: true, maxStackFrames: 10 });
    }
    expect(formatted.source).toBeDefined();
    expect(formatted.source.lines.some((l: any) => l.highlight)).toBe(true);
    expect(formatted.help).toContain('Check if the module is installed: bun install <module>');
    expect(formatted.help).toContain('Verify the import path is correct');
  });

  test('getSourceContext returns undefined for unreadable files', async () => {
    const error = new Error('ENOENT: nope');
    error.stack = 'Error: ENOENT: nope\n    at fn (/definitely/not/a/real/file.ts:10:5)';
    const formatted = await formatError(error, { showSource: true });
    expect(formatted.source).toBeUndefined();
    expect(formatted.help).toContain('Verify the file or directory exists');
  });

  test('hints are produced for each known error category', async () => {
    const cases: Array<[string, string]> = [
      ['x is not defined', 'Make sure the variable is declared before use'],
      ['Cannot read properties of undefined (reading x)', 'Check if the object exists before accessing properties'],
      ['Cannot read properties of null (reading y)', 'Use optional chaining: obj?.property'],
      ['connect ECONNREFUSED 127.0.0.1:5432', 'Verify the service is running on the expected port'],
      ['SyntaxError: bad json', 'Check for missing brackets, parentheses, or semicolons'],
      ['TypeError: oops', 'Check that the value is the expected type'],
      ['No provider for Foo', 'Make sure the service is added to providers in the module'],
      ['circular dependency detected', 'Use forwardRef() to resolve circular dependencies'],
    ];
    for (const [message, expectedHint] of cases) {
      const formatted = await formatError(new Error(message), { showHelp: true, showSource: false });
      expect(formatted.help).toContain(expectedHint);
    }
    const noHints = await formatError(new Error('unremarkable failure'), { showHelp: true, showSource: false });
    expect(noHints.help).toEqual([]);
  });

  test('formatErrorToString renders source, stack, help, and respects colors/show flags', async () => {
    const error = new Error('Cannot find module x');
    error.stack = 'Error: Cannot find module x\n    at run (/tmp/nonexistent-file-xyz.ts:3:7)';
    const formatted = await formatError(error, { showSource: false });
    const colored = formatErrorToString(formatted, { colors: true });
    expect(colored).toContain('\x1b[31m');
    expect(colored).toContain('Stack trace:');
    expect(colored).toContain('Possible solutions:');
    expect(colored).toContain('at run (/tmp/nonexistent-file-xyz.ts:3:7)');

    const minimal = formatErrorToString(formatted, { colors: false, showStack: false, showHelp: false });
    expect(minimal).not.toContain('Stack trace:');
    expect(minimal).not.toContain('Possible solutions:');
    expect(minimal).toContain('Error: Cannot find module x');

    const withSource = { ...formatted, source: { file: '/tmp/x.ts', line: 2, column: 0, lines: [
      { number: 1, content: 'const a = 1;', highlight: false },
      { number: 2, content: 'throw new Error();', highlight: true },
    ] } };
    const rendered = formatErrorToString(withSource, { colors: false, showSource: true });
    expect(rendered).toContain('>   2 | throw new Error();');
    expect(rendered).toContain('    1 | const a = 1;');
    expect(rendered).toContain('/tmp/x.ts');
  });

  test('prettyPrintError writes formatted output to console', async () => {
    const spy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await prettyPrintError(new Error('print me'), { showSource: false, showHelp: false, colors: false });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(String(spy.mock.calls[0][0])).toContain('Error: print me');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('BetterError subclasses', () => {
  test('carry code, context, statusCode, and serialization', () => {
    const conflict = new ConflictError('already exists', 'order');
    expect(conflict).toBeInstanceOf(BetterError);
    expect(conflict.code).toBe('CONFLICT');
    expect(conflict.statusCode).toBe(409);
    expect(conflict.context).toEqual({ resource: 'order' });
    expect(conflict.toJSON()).toEqual({
      name: 'ConflictError',
      message: 'already exists',
      code: 'CONFLICT',
      context: { resource: 'order' },
    });

    const validation = new ValidationError('invalid', { email: ['required'] });
    expect(validation.statusCode).toBe(400);
    expect(validation.toJSON().context).toEqual({ fields: { email: ['required'] } });

    expect(new NotFoundError('item').message).toBe('item not found');
    expect(new NotFoundError('item', '9').statusCode).toBe(404);
    expect(new UnauthorizedError().message).toBe('Unauthorized');
    expect(new UnauthorizedError().statusCode).toBe(401);
    expect(new ForbiddenError().statusCode).toBe(403);
  });
});
