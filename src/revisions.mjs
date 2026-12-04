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
  const order = readOrder(store);
  checkChecksums(order, primary, backup);
  return {...order.settings};
}

function readOrder(store) {
  const raw = store.getItem(cacheKey);
  if (!raw) throw new Error('No saved order is available.');
  const order = JSON.parse(raw);
  if (![1, 2].includes(order?.version) || typeof order.settings !== 'object' || order.settings === null) {
    throw new Error('The saved order format is invalid.');
  }
  if (order.version === 2 && (!Array.isArray(order.settings.anchors) ||
      order.settings.anchors.length < 1 ||
      !order.settings.anchors.every(anchor => anchor &&
        Number.isSafeInteger(anchor.primary) && Number.isSafeInteger(anchor.backup)))) {
    throw new Error('The saved order format is invalid.');
  }
  return order;
}

function checkChecksums(order, primary, backup) {
  if (order.primary !== primary.sha256 || order.backup !== backup.sha256) {
    throw new Error('The loaded audio does not match the two saved source checksums.');
  }
}

function validAnchor(anchor) {
  return anchor && Number.isSafeInteger(anchor.primary) && Number.isSafeInteger(anchor.backup);
}

// Version 2 orders carry the full heard anchor table, the chosen method and
// the tolerance. A changed anchor invalidates any prior render on reopen.
export function saveRepairOrder(store, primary, backup, settings, result) {
  if (!result) throw new Error('Render a valid repair before saving.');
  const {anchors, mode, tolerance, start, end, fade} = settings ?? {};
  if (!Array.isArray(anchors) || anchors.length < 1 || !anchors.every(validAnchor)) {
    throw new Error('The order needs at least one valid synchronization pair.');
  }
  if (!['single', 'piecewise', 'global'].includes(mode)) {
    throw new Error('The saved method is invalid.');
  }
  const order = {version:2, primary:primary.sha256, backup:backup.sha256,
    settings:{anchors:anchors.map(anchor => ({...anchor})), mode, tolerance, start, end, fade},
    savedRevision:result.revision};
  store.setItem(cacheKey, JSON.stringify(order));
  return order;
}

export function reopenRepairOrder(store, primary, backup) {
  const order = readOrder(store);
  checkChecksums(order, primary, backup);
  const {settings} = order;
  if (order.version === 1) {
    // Original single-anchor orders reopen unchanged through the legacy path.
    return {version:1, settings:{...settings}};
  }
  if (!Array.isArray(settings.anchors) || settings.anchors.length < 1 || !settings.anchors.every(validAnchor)) {
    throw new Error('The saved anchor table is invalid.');
  }
  return {version:2, settings:{
    anchors:settings.anchors.map(anchor => ({...anchor})),
    mode:settings.mode,
    tolerance:settings.tolerance,
    start:settings.start, end:settings.end, fade:settings.fade,
  }};
}
