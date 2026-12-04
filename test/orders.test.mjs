import assert from 'node:assert/strict';
import test from 'node:test';
import {cacheKey, createRevision, reopenOrder, reopenRepairOrder, saveOrder, saveRepairOrder} from '../src/revisions.mjs';

const primary = {sha256:'primary-sha'};
const backup = {sha256:'backup-sha'};
const legacySettings = {primaryAnchor:2400, backupAnchor:2528, start:4980, end:7680, fade:128};
const repairSettings = {
  anchors:[{primary:768, backup:901}, {primary:2400, backup:2528}, {primary:6400, backup:6540}],
  mode:'piecewise', tolerance:2, start:4980, end:7680, fade:128,
};

function memory() {
  const storage = new Map();
  return {getItem:key => storage.get(key), setItem:(key, value) => storage.set(key, value)};
}

test('a version 2 order stores the full anchor table and restores a copy', () => {
  const store = memory();
  saveRepairOrder(store, primary, backup, repairSettings, {revision:4});
  const reopened = reopenRepairOrder(store, primary, backup);
  assert.equal(reopened.version, 2);
  assert.deepEqual(reopened.settings.anchors, repairSettings.anchors);
  assert.equal(reopened.settings.mode, 'piecewise');
  reopened.settings.anchors[0].primary = 5;
  assert.deepEqual(reopenRepairOrder(store, primary, backup).settings.anchors, repairSettings.anchors);
});

test('a version 2 order without a valid anchor table cannot reopen', () => {
  const store = memory();
  store.setItem(cacheKey, JSON.stringify({version:2, primary:primary.sha256, backup:backup.sha256,
    settings:{anchors:[{primary:1}]}}));
  assert.throws(() => reopenRepairOrder(store, primary, backup), /format is invalid/);
});

test('version 1 orders still reopen through both the legacy and the new entry point', () => {
  const store = memory();
  saveOrder(store, primary, backup, legacySettings, {revision:1});
  assert.deepEqual(reopenOrder(store, primary, backup), legacySettings);
  const migrated = reopenRepairOrder(store, primary, backup);
  assert.equal(migrated.version, 1);
  assert.deepEqual(migrated.settings, legacySettings);
});

test('checksum mismatch still blocks the version 2 order', () => {
  const store = memory();
  saveRepairOrder(store, primary, backup, repairSettings, {revision:2});
  assert.throws(() => reopenRepairOrder(store, primary, {sha256:'other'}), /source checksums/);
});

test('a repair order cannot save without rendered output or valid anchors', () => {
  const store = memory();
  assert.throws(() => saveRepairOrder(store, primary, backup, repairSettings, null), /valid repair/);
  assert.throws(() => saveRepairOrder(store, primary, backup, {...repairSettings, anchors:[]}, {revision:1}), /synchronization pair/);
});

test('revisions still retire stale publishes', () => {
  const revisions = createRevision();
  const first = revisions.begin();
  assert.equal(revisions.publish(first, {revision:first}), true);
  const next = revisions.begin();
  assert.equal(revisions.publish(first, {revision:first}), false);
  assert.equal(revisions.publish(next, {revision:first}), false);
  assert.equal(revisions.output(), null);
});
