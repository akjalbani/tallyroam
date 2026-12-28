// Data kept in this browser, for use without an account. cloud.js handles accounts.
import { validate } from './model.js';

const KEY = 'tallyroam.v1';

export const store = {
  /** Returns { state } or, when saved data can't be read, { problem }. */
  load() {
    let raw = null;
    try {
      raw = localStorage.getItem(KEY);
      return { state: raw ? validate(JSON.parse(raw)) : null };
    } catch (error) {
      try { if (raw) localStorage.setItem(`${KEY}.damaged`, raw); } catch { /* storage is unavailable */ }
      return { state: null, problem: error.message };
    }
  },
  save(state) {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  },
  clear() {
    try { localStorage.removeItem(KEY); } catch { /* storage is unavailable */ }
  },
  /** Puts local data aside once it has been copied into an account. */
  retire() {
    localStorage.setItem(`${KEY}.moved`, localStorage.getItem(KEY));
    localStorage.removeItem(KEY);
  },
  /** Calls back when another tab saves. */
  subscribe(callback) {
    addEventListener('storage', (event) => {
      if (event.key !== KEY && event.key !== null) return;
      const { state } = store.load();
      if (state) callback(state);
    });
  },
};
