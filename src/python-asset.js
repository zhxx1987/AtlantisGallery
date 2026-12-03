import { PythonLogic } from './python-logic.js';

// Asset operation shares the Gallery's native canvas and renderer.
export function installPythonAsset(viewer, descriptor, modelURL, panel) {
  if (descriptor.schema !== 'atlantis-python-asset/1') throw Error('Unsupported asset runtime');
  const root = viewer.meshAsset.root;
  const resolve = (name, mesh = false) => {
    const matches = [];
    root.traverse(node => { if (node.name === name && Boolean(node.isMesh) === mesh) matches.push(node); });
    if (matches.length !== 1) throw Error('Runtime part must resolve once: ' + name);
    return matches[0];
  };
  const bindings = descriptor.bindings.map(binding => {
    const node = resolve(binding.node, binding.type === 'axial-spring'), axis = binding.axis ?? 1;
    if (![0,1,2].includes(axis)) throw Error('Invalid binding axis');
    if (binding.type === 'translation') {
      const rest = node.matrix.elements[12 + axis];
      return state => { node.matrix.elements[12 + axis] = rest + state[binding.state] * (binding.multiplier ?? 1); node.matrixWorldNeedsUpdate = true; };
    }
    if (binding.type === 'rotation-y') {
      return state => { const a = state[binding.state], e = node.matrix.elements; e[0] = e[10] = Math.cos(a); e[2] = -Math.sin(a); e[8] = Math.sin(a); node.matrixWorldNeedsUpdate = true; };
    }
    if (binding.type === 'axial-spring') {
      const attribute = node.geometry.attributes.position, rest = attribute.array.slice();
      const { start, length, endZone } = binding;
      if (!(length > 2 * endZone && endZone >= 0)) throw Error('Invalid spring envelope');
      return state => {
        const stroke = state[binding.state];
        for (let i = axis; i < rest.length; i += 3) {
          const weight = Math.max(0, Math.min(1, (rest[i] - start - endZone) / (length - 2 * endZone)));
          attribute.array[i] = rest[i] - stroke * weight;
        }
        attribute.needsUpdate = true;
        node.geometry.computeVertexNormals?.();
        if (node.geometry.attributes.normal) node.geometry.attributes.normal.needsUpdate = true;
        node.geometry.boundingBox = node.geometry.boundingSphere = null;
      };
    }
    throw Error('Unsupported state binding: ' + binding.type);
  });
  const section = document.createElement('section'); section.setAttribute('aria-label','Asset Controls');
  const output = document.createElement('output'); output.style.display = 'block'; output.textContent = 'Loading Python controls…';
  const buttons = [];
  let disposed = false, snapshot = null;
  const logic = new PythonLogic({ module: new URL(descriptor.module, modelURL).href,
    dependencies: Object.fromEntries(Object.entries(descriptor.dependencies ?? {}).map(([name,url]) => [name,new URL(url,modelURL).href])),
    config: descriptor.config ?? {},
  }, state => {
    if (disposed) return;
    for (const binding of descriptor.bindings) if (!Number.isFinite(state[binding.state])) throw Error('Invalid runtime state: ' + binding.state);
    for (const apply of bindings) apply(state);
    root.updateMatrixWorld(true); viewer.invalidateObjectTransforms([root]);
    viewer.depthSnapshot = null;
    for (const cascade of viewer.shadows.cascades) cascade.dirty = true;
    snapshot = state; output.textContent = state.display ?? ''; for (const button of buttons) button.disabled = false;
  }, error => { output.textContent = error; for (const button of buttons) button.disabled = true; });
  for (const control of descriptor.buttons ?? []) {
    const button = document.createElement('button'); button.className = 'interaction-button';
    button.textContent = control.label; button.disabled = true;
    button.onclick = () => logic.event(control.event,control.value);
    section.append(button); buttons.push(button);
  }
  let cutaway = false;
  if (descriptor.hideNodes?.length) {
    const nodes = descriptor.hideNodes.map(name => resolve(name)), button = document.createElement('button');
    button.className = 'interaction-button'; button.textContent = 'Show Internals';
    button.onclick = () => { cutaway = !cutaway; for (const node of nodes) node.visible = !cutaway; viewer.invalidateVisibility(); button.textContent = cutaway ? 'Show Exterior' : 'Show Internals'; };
    section.append(button);
  }
  const help = document.createElement('p'); help.textContent = descriptor.disclosure ?? '';
  section.append(output,help); panel.replaceChildren(section);
  const release = () => logic.event('force',0);
  const hidden = () => { if (document.hidden) release(); };
  window.addEventListener('blur',release); document.addEventListener('visibilitychange',hidden);
  return { get snapshot() { return snapshot; }, update() { logic.update(); }, dispose() {
    disposed = true; logic.dispose(); section.remove(); window.removeEventListener('blur',release); document.removeEventListener('visibilitychange',hidden);
  } };
}
