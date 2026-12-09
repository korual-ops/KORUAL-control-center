// auth.js — DEPRECATED (#28).
// The old client stored an operator token in localStorage and called
// /api/korual/login, which no longer exists: the automation gateway now rejects
// anonymous callers. Operator sessions are server-side, delivered in an
// HttpOnly cookie, and handled by platform/src/lib/korualApi.js.
// Nothing references this file; it stays only so an old cached page fails
// closed instead of silently "logging in" with a client-side flag.

export const AUTH = {
  deprecated: true,

  getToken() {
    return '';
  },

  getUser() {
    return null;
  },

  setSession() {
    if (typeof console !== 'undefined') console.warn('KORUAL: auth.js is retired. Use the operator BFF session.');
  },

  clearSession() {},

  isLoggedIn() {
    return false;
  }
};
