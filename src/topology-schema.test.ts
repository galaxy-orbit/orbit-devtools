import { describe, test, expect } from 'bun:test';
import 'reflect-metadata';
import { Module } from '@galaxy-stack/orbit-core';
import { createDevtools } from './dashboard';
import { GRAPHQL_SCHEMA } from '@galaxy-stack/orbit-graphql';
import { GraphQLHandler } from '@galaxy-stack/orbit-graphql';

@Module({
  controllers: [],
  providers: [],
})
class RootModule {}

describe('module topology', () => {
  test('setModules builds nodes and edges', () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.setModules([
      {
        name: 'UserModule',
        controllers: ['UserController'],
        providers: ['UserService'],
        imports: ['DatabaseModule'],
        exports: ['UserService'],
      },
      {
        name: 'DatabaseModule',
        controllers: [],
        providers: ['DatabaseService'],
        imports: [],
        exports: ['DatabaseService'],
      },
    ]);
    const { topology } = (dashboard as any).data;
    const ids = topology.nodes.map((n: any) => n.id);
    expect(ids).toContain('module:UserModule');
    expect(ids).toContain('module:DatabaseModule');
    expect(ids).toContain('provider:UserController');
    expect(ids).toContain('provider:UserService');
    const importEdge = topology.edges.find((e: any) => e.kind === 'imports');
    expect(importEdge.from).toBe('module:UserModule');
    expect(importEdge.to).toBe('module:DatabaseModule');
  });

  test('nodes deduplicate across modules', () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    dashboard.setModules([
      { name: 'AModule', controllers: [], providers: ['SharedService'], imports: [], exports: [] },
      { name: 'BModule', controllers: [], providers: [], imports: ['AModule'], exports: [] },
    ]);
    const { topology } = (dashboard as any).data;
    const count = topology.nodes.filter((n: any) => n.id === 'module:AModule').length;
    expect(count).toBe(1);
  });
});

describe('graphql schema explorer endpoint', () => {
  test('returns 404 with message when GraphQL is not installed', async () => {
    const dashboard = createDevtools({ path: '/__devtools' });
    const handler = dashboard.createHandler();
    const res = await handler(new Request('http://localhost/__devtools/api/schema'));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.sdl).toBeNull();
  });

  test('returns SDL when a GraphQLHandler is resolvable', async () => {
    // build a minimal fake container resolving GRAPHQL_SCHEMA via GraphQLHandler.getSchema
    const { GraphQLSchema, GraphQLObjectType, GraphQLString } = await import('graphql');
    const queryType = new GraphQLObjectType({ name: 'Query', fields: { hello: { type: GraphQLString, resolve: () => 'x' } } });
    const schema = new GraphQLSchema({ query: queryType });
    const fakeHandler = new GraphQLHandler(schema, {});
    const fakeContainer = { resolve: (token: unknown) => (token === 'GraphQLHandler' ? fakeHandler : undefined) };

    const dashboard = createDevtools({ path: '/__devtools' });
    (dashboard as any).setContainer(fakeContainer);
    const handler = dashboard.createHandler();
    const res = await handler(new Request('http://localhost/__devtools/api/schema'));
    const body = await res.json();
    expect(body.sdl).toContain('type Query');
    expect(body.sdl).toContain('hello');
    void GRAPHQL_SCHEMA;
  });
});
