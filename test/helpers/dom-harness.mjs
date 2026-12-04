// Minimal DOM harness for driving src/app.mjs under Node without a browser.
// It implements only the surface the workbench touches; browser behavior is
// still the authority for rendering.
import {readFileSync} from 'node:fs';

const NativeURL = globalThis.URL;

class ClassList {
  constructor() { this.values = new Set(); }
  add(name) { this.values.add(name); }
  remove(name) { this.values.delete(name); }
  toggle(name, force) {
    const present = this.values.has(name);
    const next = force === undefined ? !present : force;
    this.values[next ? 'add' : 'delete'](name);
    return next;
  }
  has(name) { return this.values.has(name); }
}

export class StubElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.classList = new ClassList();
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.files = [];
    this.textContent = '';
    if (this.tagName === 'INPUT') {
      this.dataset = {};
      this.type = 'text';
      this.min = '0';
      this.step = '1';
    }
  }
  append(...nodes) { nodes.forEach(node => { node.parent = this; this.children.push(node); }); }
  replaceChildren(...nodes) {
    this.children.forEach(child => { child.parent = null; });
    this.children = nodes;
    nodes.forEach(node => { node.parent = this; });
  }
  remove() {
    const parent = this.parent;
    if (parent) parent.children = parent.children.filter(child => child !== this);
  }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  dispatch(type, event = {}) {
    for (const handler of this.listeners[type] ?? []) {
      if (handler(event) === false) return false;
    }
    return true;
  }
  getContext() {
    const noop = () => {};
    return {clearRect:noop, fillRect:noop, beginPath:noop, moveTo:noop, lineTo:noop, stroke:noop,
      set fillStyle(_) {}, set strokeStyle(_) {}};
  }
  matches(selector) {
    if (selector === 'input[name=mode]:checked') {
      return this.tagName === 'INPUT' && this.name === 'mode' && this.checked;
    }
    const attributeMatch = /^input\[name=(\w+)]\[value=(\w+)]$/.exec(selector);
    if (attributeMatch) {
      return this.tagName === 'INPUT' && this.name === attributeMatch[1] &&
        String(this.value) === attributeMatch[2];
    }
    if (selector.startsWith('input[data-field=')) {
      const field = selector.slice('input[data-field='.length, -1);
      return this.tagName === 'INPUT' && this.dataset?.field === field;
    }
    return this.tagName === selector.toUpperCase();
  }
  querySelector(selector) {
    const walk = node => {
      for (const child of node.children) {
        if (child.matches?.(selector)) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.matches?.(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  get rows() {
    return this.querySelectorAll('tr');
  }
  insertRow() {
    const body = this.tBodies[0];
    if (!body) throw new Error('table has no tbody');
    const row = new StubElement('tr');
    body.append(row);
    return row;
  }
  insertCell() {
    const cell = new StubElement('td');
    this.append(cell);
    return cell;
  }
  get tBodies() {
    if (this.tagName === 'TBODY') return [this];
    const find = node => {
      for (const child of node.children) {
        if (child.tagName === 'TBODY') return child;
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const body = find(this);
    return body ? [body] : [];
  }
  removeAttribute() {}
  setAttribute() {}
  pause() {}
  load() {}
  get valueAsNumber() {
    if (this.value === '') return Number.NaN;
    return Number(this.value);
  }
}

const IDS = ['demo','drift-demo','settings','anchor-table','primary-file','backup-file','add-anchor',
  'render','reopen','save','status','analysis','primary-source','backup-source','primary-span','backup-span',
  'primary-wave','backup-wave','rendered-wave','rendered-span','revision','listen','download',
  'ledger-download','sync-download','framemap-download','ledger'];

let mounts = 0;

export async function mountWorkbench({root = process.cwd()} = {}) {
  const registry = new Map();
  const tableTags = new Set(['anchor-table', 'ledger']);
  for (const id of IDS) registry.set(id, new StubElement(tableTags.has(id) ? 'table' : 'div'));
  const form = registry.get('settings');
  for (const name of ['tolerance','start','end','fade']) {
    const input = new StubElement('input');
    input.name = name;
    form.append(input);
  }
  for (const value of ['global','piecewise','single']) {
    const radio = new StubElement('input');
    radio.type = 'radio';
    radio.name = 'mode';
    radio.value = value;
    radio.checked = value === 'global';
    form.append(radio);
  }
  // Mirror RadioNodeList: .value is the checked radio's value, and checking
  // one radio unchecks its siblings.
  const radios = form.children.filter(child => child.name === 'mode');
  for (const radio of radios) {
    Object.defineProperty(radio, 'checked', {
      get() { return this._checked === true; },
      set(next) {
        this._checked = Boolean(next);
        if (next) for (const other of radios) if (other !== this) other._checked = false;
      },
    });
  }
  form.elements = {
    namedItem: name => {
      if (name === 'mode') {
        return {get value() { return radios.find(radio => radio.checked)?.value ?? ''; }};
      }
      return form.children.find(child => child.name === name);
    },
  };
  registry.get('anchor-table').append(new StubElement('tbody'));
  const ledger = registry.get('ledger');
  const ledgerBody = new StubElement('tbody');
  ledger.append(ledgerBody);
  const store = new Map();
  globalThis.document = {
    getElementById: id => registry.get(id),
    createElement: tag => new StubElement(tag),
  };
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => void store.set(key, value),
  };
  globalThis.URL = {createObjectURL: () => 'blob:stub', revokeObjectURL() {}};
  globalThis.Blob = class StubBlob { constructor(parts) { this.parts = parts; } };
  globalThis.fetch = async path => ({
    ok: true,
    arrayBuffer: async () => {
      const relative = path.startsWith('data/') ? path : `data/${path.split('/').pop()}`;
      const bytes = readFileSync(`${root}/${relative}`);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  });
  // A fresh module graph per mount, so startPage() reruns against this DOM.
  const appUrl = new NativeURL('../../src/app.mjs', import.meta.url);
  await import(`${appUrl.href}?mount=${mounts++}`);
  const fire = (id, type, event) => registry.get(id).dispatch(type, event);
  const status = () => registry.get('status').textContent;
  const analysis = () => registry.get('analysis').textContent;
  const anchorBody = () => registry.get('anchor-table').tBodies[0];
  return {registry, form, fire, status, analysis, anchorBody};
}
