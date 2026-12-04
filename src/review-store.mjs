export const reviewKey = 'splice-mark/review-packages/v1';

// Imported review packages live in their own namespace. Saving or importing one never
// touches splice-mark/review-v1, so the stored order's source provenance cannot be
// overwritten by a package received from someone else.
function readAll(store) {
  const raw = store.getItem(reviewKey);
  if (!raw) return {version: 1, packages: []};
  const data = JSON.parse(raw);
  if (data?.version !== 1 || !Array.isArray(data.packages)) {
    throw new Error('The stored review package index is invalid.');
  }
  return data;
}

export function importReviewPackage(store, manifestJson, now = () => new Date().toISOString()) {
  const manifest = typeof manifestJson === 'string' ? JSON.parse(manifestJson) : manifestJson;
  if (manifest?.schema !== 'splice-mark/review-package/v1') {
    throw new Error('The file is not a SpliceMark review package.');
  }
  const data = readAll(store);
  const id = `${manifest.tier}-r${manifest.revision}-${manifest.sources.primary.sha256.slice(0, 12)}`;
  const record = {id, importedAt: now(), manifest};
  const existing = data.packages.findIndex(entry => entry.id === id);
  if (existing >= 0) data.packages[existing] = record;
  else data.packages.push(record);
  store.setItem(reviewKey, JSON.stringify(data));
  return record;
}

export function listReviewPackages(store) {
  return readAll(store).packages.map(({manifest, ...entry}) => ({
    ...entry,
    tier: manifest.tier,
    revision: manifest.revision,
    primarySha256: manifest.sources.primary.sha256,
    backupSha256: manifest.sources.backup.sha256,
  }));
}
