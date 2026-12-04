import assert from 'node:assert/strict';
import test from 'node:test';
import {mountWorkbench} from './helpers/dom-harness.mjs';

const prevent = {preventDefault() {}};

test('drifting practice loads five anchors, analyzes the clock, and renders a piecewise repair', async () => {
  const bench = await mountWorkbench({root:process.cwd()});
  const {fire, status, analysis, anchorBody, registry, form} = bench;
  fire('drift-demo', 'click');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(anchorBody().children.length, 5);
  assert.match(analysis(), /REJECTED/);
  assert.match(analysis(), /Largest rate change crosses primary frame 2400/);
  assert.equal(form.elements.namedItem('tolerance').value, 2);

  fire('settings', 'submit', prevent);
  assert.match(status(), /Outside repair unchanged, integer frame for frame/);
  assert.equal(registry.get('ledger').tBodies[0].children.length, 5);
  for (const id of ['download','ledger-download','sync-download','framemap-download']) {
    assert.equal(registry.get(id).hidden, false);
  }
  assert.match(registry.get('revision').textContent, /Revision \d+/);
});

test('the whole-take method is blocked by the tight tolerance and names the worst pair', async () => {
  const bench = await mountWorkbench({root:process.cwd()});
  const {fire, status, form} = bench;
  fire('drift-demo', 'click');
  await new Promise(resolve => setTimeout(resolve, 50));
  form.children.find(child => child.name === 'mode' && child.value === 'global').checked = true;
  fire('settings', 'change');
  fire('settings', 'submit', prevent);
  assert.match(status(), /whole-take rate cannot hold every pair/);
  assert.match(status(), /pair 3/);
});

test('editing an anchor invalidates the previous render and an out-of-order table is refused', async () => {
  const bench = await mountWorkbench({root:process.cwd()});
  const {fire, status, anchorBody, registry} = bench;
  fire('drift-demo', 'click');
  await new Promise(resolve => setTimeout(resolve, 50));
  fire('settings', 'submit', prevent);
  assert.equal(registry.get('download').hidden, false);
  const firstPrimary = anchorBody().children[0].querySelector('input[data-field=primary]');
  firstPrimary.value = '5000';
  fire('settings', 'input');
  assert.equal(registry.get('download').hidden, true);
  fire('settings', 'submit', prevent);
  assert.match(status(), /primary frames must advance/);
});

test('an order saves with the anchor table and reopens into a re-audit state', async () => {
  const bench = await mountWorkbench({root:process.cwd()});
  const {fire, status, anchorBody} = bench;
  fire('drift-demo', 'click');
  await new Promise(resolve => setTimeout(resolve, 50));
  fire('settings', 'submit', prevent);
  fire('save', 'click');
  assert.match(status(), /Saved revision/);
  fire('reopen', 'click');
  assert.match(status(), /Re-audit the anchors/);
  assert.equal(anchorBody().children.length, 5);
});

test('the legacy teaching pair still renders through the single sync point path', async () => {
  const bench = await mountWorkbench({root:process.cwd()});
  const {fire, status, anchorBody, registry} = bench;
  fire('demo', 'click');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(anchorBody().children.length, 1);
  fire('settings', 'submit', prevent);
  assert.match(status(), /Outside repair unchanged, integer frame for frame/);
  assert.equal(registry.get('sync-download').hidden, true);
  assert.equal(registry.get('ledger-download').hidden, false);
});
