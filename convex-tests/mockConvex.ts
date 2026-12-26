import type { AuthIdentityLike } from "../convex/lib/auth.js";

type Row = Record<string, unknown> & { _id: string };

interface QueryBuilder {
  eq(field: string, value: unknown): QueryBuilder;
  lt(field: string, value: unknown): QueryBuilder;
  order(direction: "asc" | "desc"): QueryBuilder;
  collect(): Promise<Row[]>;
  first(): Promise<Row | null>;
  take(count: number): Promise<Row[]>;
  unique(): Promise<Row | null>;
}

export interface MockQueryInitializer {
  order(direction: "asc" | "desc"): QueryBuilder;
  collect(): Promise<Row[]>;
  first(): Promise<Row | null>;
  take(count: number): Promise<Row[]>;
  withIndex(name: string, fn?: (q: QueryBuilder) => unknown): QueryBuilder;
}

export interface MockConvexCtx {
  db: {
    get(id: string): Promise<Row | null>;
    insert(table: string, doc: Record<string, unknown>): Promise<string>;
    patch(id: string, patch: Record<string, unknown>): Promise<void>;
    delete(id: string): Promise<void>;
    query(table: string): MockQueryInitializer;
  };
  auth: {
    getUserIdentity(): Promise<AuthIdentityLike | null>;
  };
  tables: Record<string, Row[]>;
}

function createBuilder(rows: () => Row[]): QueryBuilder {
  const conditions: Array<(row: Row) => boolean> = [];
  let direction: "asc" | "desc" = "asc";

  const resolve = (): Row[] => {
    const filtered = rows().filter((row) =>
      conditions.every((condition) => condition(row)),
    );
    return direction === "desc" ? [...filtered].reverse() : filtered;
  };

  const builder: QueryBuilder = {
    eq(field, value) {
      conditions.push((row) => row[field] === value);
      return builder;
    },
    lt(field, value) {
      conditions.push(
        (row) =>
          typeof row[field] === "number" &&
          typeof value === "number" &&
          (row[field] as number) < value,
      );
      return builder;
    },
    order(next) {
      direction = next;
      return builder;
    },
    async collect() {
      return resolve();
    },
    async first() {
      return resolve()[0] ?? null;
    },
    async take(count) {
      return resolve().slice(0, count);
    },
    async unique() {
      const result = resolve();
      if (result.length > 1) throw new Error("Expected at most one row.");
      return result[0] ?? null;
    },
  };
  return builder;
}

export function createMockCtx(
  options: { identity?: AuthIdentityLike | null } = {},
): MockConvexCtx {
  let sequence = 0;
  const tables: Record<string, Row[]> = {};
  const identity = options.identity ?? null;

  const findRow = (id: string): Row | undefined => {
    for (const rows of Object.values(tables)) {
      const found = rows.find((row) => row._id === id);
      if (found) return found;
    }
    return undefined;
  };

  return {
    tables,
    auth: {
      async getUserIdentity() {
        return identity;
      },
    },
    db: {
      async get(id) {
        return findRow(id) ?? null;
      },
      async insert(table, doc) {
        const rows = (tables[table] ??= []);
        const row = {
          _id: `${table}_${++sequence}`,
          _creationTime: Date.now(),
          ...doc,
        } as Row;
        rows.push(row);
        return row._id;
      },
      async patch(id, patch) {
        const row = findRow(id);
        if (!row) throw new Error(`No row with id ${id}`);
        Object.assign(row, patch);
      },
      async delete(id) {
        for (const rows of Object.values(tables)) {
          const index = rows.findIndex((row) => row._id === id);
          if (index >= 0) {
            rows.splice(index, 1);
            return;
          }
        }
      },
      query(table) {
        const initial = () => createBuilder(() => tables[table] ?? []);
        return {
          withIndex(_name, fn) {
            const builder = createBuilder(() => tables[table] ?? []);
            fn?.(builder);
            return builder;
          },
          order(direction) {
            return initial().order(direction);
          },
          collect() {
            return initial().collect();
          },
          first() {
            return initial().first();
          },
          take(count) {
            return initial().take(count);
          },
        };
      },
    },
  };
}

type RegisteredFunction = {
  _handler: (ctx: unknown, args: any) => Promise<any>;
};

export function handlerOf<TArgs = any, TResult = any>(
  func: unknown,
): (ctx: MockConvexCtx, args: TArgs) => Promise<TResult> {
  return (func as RegisteredFunction)._handler as (
    ctx: MockConvexCtx,
    args: TArgs,
  ) => Promise<TResult>;
}
