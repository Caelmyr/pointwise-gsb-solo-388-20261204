export const cacheKey = 'splice-mark/review-v1';
export const seekKey = 'splice-mark/search-v1';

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
    number() { return number; },
  };
}

function readOrder(store) {
  const raw = store.getItem(cacheKey);
  if (!raw) return null;
  try { return JSON.parse(raw); }
  catch { throw new Error('The saved repair format is invalid.'); }
}

function sameSources(order, primary, backup) {
  return order?.primary === primary.sha256 && order?.backup === backup.sha256;
}

export function saveSearch(store, primary, backup, query, result) {
  if (!result?.drafts?.length) throw new Error('Search for drafts before saving them.');
  const order = {
    version:1,
    primary:primary.sha256,
    backup:backup.sha256,
    query:{...query},
    bad:{...result.bad},
    search:{...result.search},
    fade:result.fade,
    identical:result.identical,
    drafts:result.drafts.map(draft => ({
      kind:draft.kind, label:draft.label, start:draft.start, end:draft.end,
      healthyFrames:draft.healthyFrames,
      readings:JSON.parse(JSON.stringify(draft.readings)),
    })),
  };
  store.setItem(seekKey, JSON.stringify(order));
  return order;
}

export function reopenSearch(store, primary, backup) {
  const raw = store.getItem(seekKey);
  if (!raw) throw new Error('No saved search is available. Search the pair first.');
  let order;
  try { order = JSON.parse(raw); }
  catch { throw new Error('The saved search format is invalid.'); }
  if (order?.version !== 1 || !Array.isArray(order.drafts) || !order.drafts.length ||
      typeof order.query !== 'object' || order.query === null || !sameSources(order, primary, backup)) {
    throw new Error('The saved search does not match the loaded sources.');
  }
  return order;
}

export function saveOrder(store, primary, backup, settings, result) {
  if (!result) throw new Error('Render a valid repair before saving.');
  let prior = null;
  try { prior = readOrder(store); } catch { prior = null; }
  const order = {version:1, primary:primary.sha256, backup:backup.sha256,
    settings:{...settings}, savedRevision:result.revision};
  // Keep a previously approved draft record alongside its manual order.
  if (prior?.approved && sameSources(prior, primary, backup)) order.approved = prior.approved;
  store.setItem(cacheKey, JSON.stringify(order));
  return order;
}

export function reopenOrder(store, primary, backup) {
  const order = readOrder(store);
  if (!order) throw new Error('No saved order is available.');
  if (order?.version !== 1 || typeof order.settings !== 'object' || order.settings === null) {
    throw new Error('The saved order format is invalid.');
  }
  if (order.primary !== primary.sha256 || order.backup !== backup.sha256) {
    throw new Error('The loaded audio does not match the two saved source checksums.');
  }
  return {...order.settings};
}

export function saveApproved(store, primary, backup, record) {
  if (!record?.draft || !record?.settings || !record?.plan || !record?.readings ||
      typeof record?.wavBase64 !== 'string' || !record.wavBase64) {
    throw new Error('Approve a rendered draft before saving its repair.');
  }
  const order = {
    version:1,
    primary:primary.sha256,
    backup:backup.sha256,
    settings:{...record.settings},
    savedRevision:record.revision,
    approved:{
      draft:record.draft,
      label:record.label,
      plan:{...record.plan},
      readings:JSON.parse(JSON.stringify(record.readings)),
      revision:record.revision,
      wavBase64:record.wavBase64,
    },
  };
  store.setItem(cacheKey, JSON.stringify(order));
  return order;
}

export function reopenApproved(store, primary, backup) {
  const order = readOrder(store);
  if (!order) throw new Error('No saved repair is available.');
  if (order?.version !== 1 || !sameSources(order, primary, backup) ||
      typeof order.approved !== 'object' || order.approved === null ||
      typeof order.approved.plan !== 'object' || order.approved.plan === null ||
      typeof order.approved.readings !== 'object' ||
      typeof order.approved.wavBase64 !== 'string' || !order.approved.wavBase64) {
    throw new Error('The saved repair does not match the loaded sources.');
  }
  return order.approved;
}
