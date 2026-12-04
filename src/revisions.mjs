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

export function saveOrder(store, primary, backup, settings, result) {
  if (!result) throw new Error('Render a valid repair before saving.');
  const order = {version:1, primary:primary.sha256, backup:backup.sha256,
    settings:{...settings}, savedRevision:result.revision};
  store.setItem(cacheKey, JSON.stringify(order));
  return order;
}

export function reopenOrder(store, primary, backup) {
  const raw = store.getItem(cacheKey);
  if (!raw) throw new Error('No saved order is available.');
  const order = JSON.parse(raw);
  if (order?.version !== 1 || typeof order.settings !== 'object' || order.settings === null) {
    throw new Error('The saved order format is invalid.');
  }
  if (order.primary !== primary.sha256 || order.backup !== backup.sha256) {
    throw new Error('The loaded audio does not match the two saved source checksums.');
  }
  return {...order.settings};
}
