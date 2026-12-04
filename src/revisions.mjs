export const cacheKey = 'splice-mark/review-v1';

export function createRevision() {
  let number = 0;
  let current = null;
  return {
    begin() { current = null; return ++number; },
    publish(revision, output) {
      if (revision !== number || output.revision !== revision) return false;
      current = output;
      return true;
    },
    output() { return current; },
  };
}

export function saveOrder(store, primary, backup, settings, result, mode = 'legacy') {
  if (!result) throw new Error('Render a valid repair before saving.');
  if (!['legacy', 'tempo'].includes(mode)) throw new Error('Unknown repair mode.');
  const order = {
    version: 2,
    mode,
    primary: primary.sha256,
    backup: backup.sha256,
    settings: {...settings},
    savedRevision: result.revision,
  };
  store.setItem(cacheKey, JSON.stringify(order));
  return order;
}

function requireChecksums(order, primary, backup) {
  if (order.primary !== primary.sha256 || order.backup !== backup.sha256) {
    throw new Error('The loaded audio does not match the two saved source checksums.');
  }
}

// Returns {mode, settings} for v2 orders. Legacy v1 orders reopen as the
// original single-offset repair.
export function reopenOrder(store, primary, backup) {
  const raw = store.getItem(cacheKey);
  if (!raw) throw new Error('No saved order is available.');
  const order = JSON.parse(raw);
  if (typeof order?.settings !== 'object' || order.settings === null) {
    throw new Error('The saved order format is invalid.');
  }
  if (order.version === 1) {
    requireChecksums(order, primary, backup);
    return {mode: 'legacy', settings: {...order.settings}};
  }
  if (order.version !== 2 || !['legacy', 'tempo'].includes(order.mode)) {
    throw new Error('The saved order format is invalid.');
  }
  requireChecksums(order, primary, backup);
  return {mode: order.mode, settings: {...order.settings}};
}
