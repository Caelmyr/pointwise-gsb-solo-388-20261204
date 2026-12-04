export const cacheKey = 'splice-mark/review-v2';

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

export function saveOrder(store, primary, backup, settings, result, reports, decision) {
  if (!result) throw new Error('Render a valid repair before saving.');
  if (!Array.isArray(reports) || reports.length !== 2 || !decision) {
    throw new Error('The wiring windows and the applied wiring decision are required.');
  }
  const order = {
    version: 2,
    primary: primary.sha256,
    backup: backup.sha256,
    settings: {...settings},
    savedRevision: result.revision,
    decision: {...decision},
    reports: reports.map(report => ({
      from: report.from,
      to: report.to,
      status: report.status,
      reason: report.reason,
      bestId: report.best?.id ?? null,
      secondId: report.second?.id ?? null,
      rows: report.rows.map(row => ({id: row.id, score: row.score, correlations: [...row.correlations]})),
    })),
  };
  store.setItem(cacheKey, JSON.stringify(order));
  return order;
}

function readOrder(store) {
  const raw = store.getItem(cacheKey);
  if (!raw) throw new Error('No saved order is available.');
  const order = JSON.parse(raw);
  if (order?.version !== 2 || typeof order.settings !== 'object' || order.settings === null ||
      !Array.isArray(order.reports) || order.reports.length !== 2 ||
      typeof order.decision !== 'object' || order.decision === null) {
    throw new Error('The saved order format is invalid or predates wiring verification.');
  }
  return order;
}

export function reopenOrder(store, primary, backup) {
  const order = readOrder(store);
  if (order.primary !== primary.sha256 || order.backup !== backup.sha256) {
    throw new Error('The loaded audio does not match the two saved source checksums.');
  }
  return {...order.settings, savedOrder: order};
}

export function verifySavedOrder(order, reports, decision) {
  if (!Array.isArray(reports) || reports.length !== 2) throw new Error('Wiring verification could not be repeated.');
  if (order.reports.length !== reports.length) throw new Error('The saved window count does not match the current analysis.');
  reports.forEach((report, index) => {
    const saved = order.reports[index];
    if (saved.from !== report.from || saved.to !== report.to ||
        saved.status !== report.status || saved.bestId !== (report.best?.id ?? null)) {
      throw new Error(`Recomputed window ${index + 1} no longer matches the saved evidence; the prior repair is invalid.`);
    }
    saved.rows.forEach((savedRow, rowIndex) => {
      const row = report.rows[rowIndex];
      if (!row || savedRow.id !== row.id ||
          savedRow.correlations.length !== row.correlations.length ||
          savedRow.correlations.some((value, channel) =>
            value === null || row.correlations[channel] === null ||
            Math.abs(value - row.correlations[channel]) > 1e-12)) {
        throw new Error(`Recomputed correlations in window ${index + 1} no longer match the saved evidence.`);
      }
    });
  });
  const same = (a, b) => {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b);
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(key => key in b && (Array.isArray(a[key])
      ? Array.isArray(b[key]) && a[key].length === b[key].length &&
        a[key].every((value, index) => same(value, b[key][index]))
      : same(a[key], b[key])));
  };
  if (!same(order.decision, decision)) {
    throw new Error('The recomputed wiring decision no longer matches the saved repair.');
  }
  return true;
}
