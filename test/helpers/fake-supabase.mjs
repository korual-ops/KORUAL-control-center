/* Minimal in-memory stand-in for the Supabase JS client.
 * Implements only the chain used by lib/operator-*.mjs:
 *   from(t).insert(row).select(cols).single()
 *   from(t).select(cols).eq().is().gt().neq().in().order().limit().maybeSingle()/.single()
 *   from(t).update(patch).eq().is().neq().in()
 *   from(t).delete().eq().is().neq().in().select()  (returns the removed rows)
 * Rows are plain objects; filters compare values loosely enough for these tests.
 */

let sequence = 0;
function nextId() {
  sequence += 1;
  return '00000000-0000-4000-8000-' + String(sequence).padStart(12, '0');
}

function matches(row, filter) {
  const value = row[filter.column];
  if (filter.op === 'eq') return value === filter.value;
  if (filter.op === 'neq') return value !== filter.value;
  if (filter.op === 'is') return filter.value === null ? value === null || value === undefined : value === filter.value;
  if (filter.op === 'gt') return String(value) > String(filter.value);
  if (filter.op === 'in') return Array.isArray(filter.value) && filter.value.indexOf(value) !== -1;
  return true;
}

class Query {
  constructor(tables, table) {
    this.tables = tables;
    this.table = table;
    this.operation = 'select';
    this.filters = [];
    this.orderBy = null;
    this.limitValue = null;
    this.mode = 'many';
    this.rows = null;
    this.patch = null;
  }

  insert(rows) {
    this.operation = 'insert';
    this.rows = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  update(patch) {
    this.operation = 'update';
    this.patch = patch;
    return this;
  }

  delete() {
    this.operation = 'delete';
    return this;
  }

  select() {
    return this;
  }

  eq(column, value) { this.filters.push({ op: 'eq', column, value }); return this; }
  neq(column, value) { this.filters.push({ op: 'neq', column, value }); return this; }
  is(column, value) { this.filters.push({ op: 'is', column, value }); return this; }
  gt(column, value) { this.filters.push({ op: 'gt', column, value }); return this; }
  in(column, value) { this.filters.push({ op: 'in', column, value }); return this; }

  order(column, options) {
    this.orderBy = { column, ascending: !(options && options.ascending === false) };
    return this;
  }

  limit(value) {
    this.limitValue = value;
    return this;
  }

  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }

  rowsFor(table) {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table);
  }

  run() {
    const table = this.rowsFor(this.table);
    if (this.operation === 'insert') {
      const inserted = this.rows.map((row) => {
        const record = Object.assign({}, row);
        if (!record.id) record.id = nextId();
        if (!record.created_at) record.created_at = new Date().toISOString();
        table.push(record);
        return record;
      });
      const data = this.mode === 'many' ? inserted : inserted[0];
      return { data, error: null };
    }

    const selected = table.filter((row) => this.filters.every((filter) => matches(row, filter)));

    if (this.operation === 'update') {
      selected.forEach((row) => Object.assign(row, this.patch));
      return { data: this.mode === 'many' ? selected : (selected.length ? selected[0] : null), error: null };
    }

    if (this.operation === 'delete') {
      const removed = selected.slice();
      removed.forEach((row) => {
        const at = table.indexOf(row);
        if (at !== -1) table.splice(at, 1);
      });
      return { data: this.mode === 'many' ? removed : (removed.length ? removed[0] : null), error: null };
    }

    let data = selected;
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      data = data.slice().sort((a, b) => {
        const left = String(a[column] === undefined ? '' : a[column]);
        const right = String(b[column] === undefined ? '' : b[column]);
        if (left === right) return 0;
        return (left < right ? -1 : 1) * (ascending ? 1 : -1);
      });
    }
    if (Number.isFinite(this.limitValue)) data = data.slice(0, this.limitValue);
    if (this.mode === 'single') return { data: data.length ? data[0] : null, error: data.length ? null : { message: 'no rows' } };
    if (this.mode === 'maybe') return { data: data.length ? data[0] : null, error: null };
    return { data, error: null };
  }

  then(resolve, reject) {
    try {
      resolve(this.run());
    } catch (error) {
      reject(error);
    }
  }
}

export function createFakeSupabase(options) {
  const config = options || {};
  const tables = new Map();
  Object.entries(config.seed || {}).forEach(([name, rows]) => {
    tables.set(name, rows.map((row) => Object.assign({}, row)));
  });

  const client = {
    tables,
    insertCalls: [],
    from(name) {
      const query = new Query(tables, name);
      const originalInsert = query.insert.bind(query);
      query.insert = function (rows) {
        client.insertCalls.push({ table: name, rows });
        return originalInsert(rows);
      };
      return query;
    },
    rows(name) {
      return tables.get(name) || [];
    },
    failNext: null
  };

  // A single-shot failure hook: the next query throws (network-style error).
  const originalFrom = client.from.bind(client);
  client.from = function (name) {
    if (client.failNext) {
      const failure = client.failNext;
      client.failNext = null;
      throw new Error(failure);
    }
    return originalFrom(name);
  };

  return client;
}
