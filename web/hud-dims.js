// Fusion-style heads-up dimension fields shown next to the geometry while drawing.

export function createHudDims(host) {
  const root = document.createElement('div');
  root.id = 'hud-dim-fields';
  root.className = 'hud-dim-fields hidden';
  host.appendChild(root);

  const state = {
    kind: null,
    fields: [],
    index: 0,
    onChange: null,
  };

  function render() {
    root.innerHTML = '';
    if (!state.kind || !state.fields.length) {
      root.classList.add('hidden');
      return;
    }
    root.classList.remove('hidden');
    state.fields.forEach((field, i) => {
      const wrap = document.createElement('label');
      wrap.className = 'hud-dim-field' + (i === state.index ? ' active' : '') + (field.locked ? ' locked' : '');
      const name = document.createElement('span');
      name.textContent = field.label;
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = field.text;
      inp.dataset.hudField = field.id;
      inp.setAttribute('aria-label', field.label);
      if (field.locked) inp.title = 'Locked';
      inp.addEventListener('pointerdown', (e) => e.stopPropagation());
      inp.addEventListener('focus', () => { state.index = i; });
      inp.addEventListener('input', () => {
        field.text = inp.value;
        field.locked = false;
        field.dirty = true;
        if (state.onChange) state.onChange(field);
      });
      wrap.append(name, inp);
      if (field.locked) {
        const lock = document.createElement('span');
        lock.className = 'hud-dim-lock';
        lock.textContent = 'Lock';
        wrap.appendChild(lock);
      }
      root.appendChild(wrap);
    });
  }

  function focusActive() {
    const inp = root.querySelector('.hud-dim-field.active input');
    if (inp) {
      inp.focus({ preventScroll: true });
      try { inp.select(); } catch (_) {}
    }
  }

  function place(x, y) {
    const hostRect = host.getBoundingClientRect();
    root.style.left = Math.max(8, Math.min(hostRect.width - 220, x)) + 'px';
    root.style.top = Math.max(8, Math.min(hostRect.height - 48, y)) + 'px';
  }

  return {
    isActive: () => !!state.kind,
    kind: () => state.kind,
    fields: () => state.fields.map((f) => ({ id: f.id, text: f.text, locked: !!f.locked, dirty: !!f.dirty, value: f.value })),
    activeField: () => state.fields[state.index] || null,
    show(kind, fields, x, y, onChange) {
      const same = state.kind === kind && state.fields.length === fields.length;
      state.kind = kind;
      state.onChange = onChange || null;
      if (!same) {
        state.fields = fields.map((f) => ({ id: f.id, label: f.label, text: f.text, locked: false, dirty: false, value: f.value }));
        state.index = 0;
      } else {
        fields.forEach((f, i) => {
          if (state.fields[i].locked || state.fields[i].dirty) {
            state.fields[i].value = f.value;
            return;
          }
          if (document.activeElement !== root.querySelectorAll('input')[i]) {
            state.fields[i].text = f.text;
            state.fields[i].value = f.value;
          } else {
            state.fields[i].value = f.value;
          }
        });
      }
      render();
      place(x, y);
    },
    hide() {
      state.kind = null;
      state.fields = [];
      state.index = 0;
      render();
    },
    typeChar(ch) {
      const field = state.fields[state.index];
      if (!field) return;
      if (field.locked || !field.dirty) {
        field.locked = false;
        field.text = '';
      }
      field.dirty = true;
      field.text += ch;
      const inp = root.querySelector('.hud-dim-field.active input');
      if (inp) inp.value = field.text;
      else { render(); focusActive(); }
    },
    backspace() {
      const field = state.fields[state.index];
      if (!field) return;
      field.locked = false;
      field.text = field.text.slice(0, -1);
      const inp = root.querySelector('.hud-dim-field.active input');
      if (inp) inp.value = field.text;
      else { render(); focusActive(); }
    },
    lockAndMove(dir) {
      const field = state.fields[state.index];
      if (field && field.text.trim()) field.locked = true;
      const n = state.fields.length;
      state.index = (state.index + dir + n) % n;
      render();
      focusActive();
    },
    lockedText(id) {
      const field = state.fields.find((f) => f.id === id);
      return field && field.locked ? field.text : null;
    },
    typedText(id) {
      const field = state.fields.find((f) => f.id === id);
      return field ? field.text : '';
    },
    contains(node) {
      return !!(node && root.contains(node));
    },
  };
}
