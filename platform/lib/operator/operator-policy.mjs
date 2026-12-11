/* KORUAL operator authorization policy.
 * UI visibility is never authorization: the server checks every request here.
 * The role is re-read from `profiles` on every request; the role cached in a
 * session row is only a snapshot for audit purposes.
 */

export const AUTOMATION_ACTIONS = Object.freeze([
  'summary', 'listRecords', 'createRecord', 'updateRecord', 'deleteRecord',
  'syncProducts', 'syncOrders', 'syncShipping', 'dailyReport'
]);

export const ENTITIES = Object.freeze(['products', 'orders', 'suppliers']);

const READ = ['summary', 'listRecords'];
const SYNC_SAFE = ['syncProducts', 'syncShipping', 'dailyReport'];
const WRITE = ['createRecord', 'updateRecord'];

export const ROLE_POLICY = Object.freeze({
  ADMIN: Object.freeze({
    ops: '*',
    entities: '*',
    adminUsers: true,
    sessions: true,
    mask: Object.freeze([])
  }),
  MANAGER: Object.freeze({
    ops: Object.freeze(READ.concat(SYNC_SAFE, WRITE)),
    entities: Object.freeze(['products', 'suppliers']),
    adminUsers: false,
    sessions: false,
    mask: Object.freeze(['orders.고객연락처'])
  }),
  GUEST: Object.freeze({
    ops: Object.freeze(READ),
    entities: Object.freeze(['products']),
    adminUsers: false,
    sessions: false,
    mask: Object.freeze(['orders.고객연락처'])
  })
});

const ENTITY_SCOPED = Object.freeze(['listRecords', 'createRecord', 'updateRecord', 'deleteRecord']);

function policyFor(role) {
  const key = String(role || '').toUpperCase();
  return Object.prototype.hasOwnProperty.call(ROLE_POLICY, key) ? ROLE_POLICY[key] : null;
}

export function isOperatorRole(role) {
  return policyFor(role) !== null;
}

/**
 * @returns {{ok: boolean, code?: string, mask: string[]}}
 */
export function authorize(request) {
  const input = request && typeof request === 'object' ? request : {};
  const policy = policyFor(input.role);
  if (!policy) return { ok: false, code: 'ROLE_UNKNOWN', mask: [] };

  const op = String(input.op || '');
  if (AUTOMATION_ACTIONS.indexOf(op) === -1) return { ok: false, code: 'ACTION_UNKNOWN', mask: [] };

  const opAllowed = policy.ops === '*' || policy.ops.indexOf(op) !== -1;
  if (!opAllowed) return { ok: false, code: 'ACTION_FORBIDDEN', mask: [] };

  if (ENTITY_SCOPED.indexOf(op) !== -1) {
    const entity = String(input.entity || '');
    if (ENTITIES.indexOf(entity) === -1) return { ok: false, code: 'ENTITY_UNKNOWN', mask: [] };
    const entityAllowed = policy.entities === '*' || policy.entities.indexOf(entity) !== -1;
    if (!entityAllowed) return { ok: false, code: 'ENTITY_FORBIDDEN', mask: [] };
  }

  return { ok: true, mask: policy.mask.slice() };
}

/** Admin-user, session and role management are separate from automation. */
export function authorizeAdminArea(role, area) {
  const policy = policyFor(role);
  if (!policy) return { ok: false, code: 'ROLE_UNKNOWN' };
  if (area === 'users' && policy.adminUsers) return { ok: true };
  if (area === 'sessions' && policy.sessions) return { ok: true };
  return { ok: false, code: 'ACTION_FORBIDDEN' };
}

export function capabilitiesFor(role) {
  const policy = policyFor(role);
  if (!policy) return { ok: false, role: String(role || ''), actions: [], entities: {} };
  const actions = policy.ops === '*' ? AUTOMATION_ACTIONS.slice() : policy.ops.slice();
  const entities = {};
  const list = policy.entities === '*' ? ENTITIES.slice() : policy.entities.slice();
  list.forEach(function (entity) {
    entities[entity] = ['read'];
  });
  if (policy.ops === '*' || policy.ops.indexOf('createRecord') !== -1) {
    list.forEach(function (entity) { entities[entity].push('write'); });
  }
  if (policy.ops === '*' || policy.ops.indexOf('deleteRecord') !== -1) {
    list.forEach(function (entity) { entities[entity].push('delete'); });
  }
  return {
    ok: true,
    role: String(role).toUpperCase(),
    actions: actions,
    entities: entities,
    adminUsers: policy.adminUsers,
    sessions: policy.sessions
  };
}

export function maskPhone(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  const digits = text.replace(/[^0-9]/g, '');
  if (digits.length >= 8) return digits.slice(0, 3) + '-****-' + digits.slice(-4);
  if (text.length <= 2) return '***';
  return text.slice(0, 2) + '***';
}

const MASK_PATHS = Object.freeze({
  'orders.고객연락처': function (record) {
    if (record && Object.prototype.hasOwnProperty.call(record, '고객연락처')) {
      return Object.assign({}, record, { '고객연락처': maskPhone(record['고객연락처']) });
    }
    return record;
  }
});

/** Apply the masking rules of the caller's role to one record or a list. */
export function maskRecords(entity, records, mask) {
  const rules = (Array.isArray(mask) ? mask : [])
    .filter(function (path) { return String(path).indexOf(String(entity) + '.') === 0; })
    .map(function (path) { return MASK_PATHS[path]; })
    .filter(Boolean);
  if (!rules.length) return records;
  const apply = function (record) {
    return rules.reduce(function (acc, rule) { return rule(acc); }, record);
  };
  return Array.isArray(records) ? records.map(apply) : apply(records);
}
