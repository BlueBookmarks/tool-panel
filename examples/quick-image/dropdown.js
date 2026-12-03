const CHEVRON_SVG =
  '<svg class="dd-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

const CHECK_SVG =
  '<svg class="dd-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

let activeController = null;

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function enhanceSelect(select, { minMenuWidth = 0 } = {}) {
  if (select._dropdown) {
    select._dropdown.sync();
    return select._dropdown;
  }

  select.hidden = true;
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  const root = createEl('div', 'dd');
  const trigger = createEl('button', 'dd-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');

  const valueWrap = createEl('span', 'dd-value');
  const labelEl = createEl('span', 'dd-label');
  const metaEl = createEl('span', 'dd-meta');
  metaEl.hidden = true;
  valueWrap.append(labelEl, metaEl);
  trigger.append(valueWrap);
  trigger.insertAdjacentHTML('beforeend', CHEVRON_SVG);
  root.append(trigger);
  select.after(root);

  let menu = null;
  let optionNodes = [];
  let highlightedIndex = -1;

  function optionData(opt) {
    return {
      value: opt.value,
      label: opt.dataset.label || opt.textContent || '',
      meta: opt.dataset.sub || '',
      disabled: opt.disabled,
    };
  }

  function sync() {
    const selected = select.selectedOptions[0] || select.options[0];
    if (selected) {
      const data = optionData(selected);
      labelEl.textContent = data.label;
      metaEl.textContent = data.meta;
      metaEl.hidden = !data.meta;
    } else {
      labelEl.textContent = '';
      metaEl.textContent = '';
      metaEl.hidden = true;
    }
    trigger.disabled = select.disabled;
    root.dataset.disabled = String(select.disabled);
    root.dataset.empty = String(!select.value);
    if (menu && select.disabled) close(false);
  }

  function setHighlight(index) {
    if (!optionNodes.length) {
      highlightedIndex = -1;
      return;
    }
    const clamped = Math.max(0, Math.min(optionNodes.length - 1, index));
    highlightedIndex = clamped;
    optionNodes.forEach((node, idx) => {
      node.classList.toggle('is-active', idx === clamped);
    });
    optionNodes[clamped]?.scrollIntoView({ block: 'nearest' });
  }

  function moveHighlight(delta) {
    const opts = Array.from(select.options);
    if (!opts.length) return;
    let next = highlightedIndex;
    for (let step = 0; step < opts.length; step++) {
      next = (next + delta + opts.length) % opts.length;
      if (!opts[next].disabled) {
        setHighlight(next);
        return;
      }
    }
  }

  function positionMenu() {
    if (!menu) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openUp = spaceBelow < 168 && spaceAbove > spaceBelow;
    const maxH = Math.max(96, Math.min(248, openUp ? spaceAbove : spaceBelow));
    const width = Math.min(Math.max(rect.width, minMenuWidth), window.innerWidth - margin * 2);
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, window.innerWidth - width - margin));

    menu.style.maxHeight = `${maxH}px`;
    menu.style.width = `${width}px`;
    menu.style.left = `${left}px`;
    menu.dataset.side = openUp ? 'top' : 'bottom';

    const actualH = Math.min(menu.scrollHeight + 2, maxH);
    const top = openUp
      ? Math.max(margin, rect.top - gap - actualH)
      : Math.min(window.innerHeight - actualH - margin, rect.bottom + gap);
    menu.style.top = `${top}px`;
  }

  function selectIndex(index) {
    const opt = select.options[index];
    if (!opt || opt.disabled) return;
    const changed = select.value !== opt.value;
    select.value = opt.value;
    sync();
    close(true);
    if (changed) {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function onDocumentPointerDown(event) {
    if (!root.contains(event.target) && !menu?.contains(event.target)) {
      close(false);
    }
  }

  function onDocumentKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }

  function onViewportChange(event) {
    if (event.type === 'scroll' && menu && (event.target === menu || menu.contains(event.target))) {
      return;
    }
    close(false);
  }

  function close(restoreFocus = false) {
    if (!menu) return;
    menu.remove();
    menu = null;
    optionNodes = [];
    highlightedIndex = -1;
    root.dataset.open = 'false';
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('resize', onViewportChange);
    document.removeEventListener('scroll', onViewportChange, true);
    if (activeController === controller) activeController = null;
    if (restoreFocus) trigger.focus();
  }

  function open() {
    if (select.disabled || !select.options.length) return;
    if (menu) {
      close(false);
      return;
    }
    if (activeController && activeController !== controller) {
      activeController.close(false);
    }

    menu = createEl('div', 'dd-menu');
    menu.setAttribute('role', 'listbox');

    const opts = Array.from(select.options);
    let selectedIdx = -1;
    optionNodes = opts.map((opt, idx) => {
      const data = optionData(opt);
      const item = createEl('button', 'dd-option');
      item.type = 'button';
      item.setAttribute('role', 'option');
      const isSelected = opt.value === select.value;
      item.setAttribute('aria-selected', String(isSelected));
      if (data.disabled) item.disabled = true;
      if (isSelected) selectedIdx = idx;

      const textGroup = createEl('span', 'dd-opt-text');
      textGroup.append(createEl('span', 'dd-opt-main', data.label));
      if (data.meta) textGroup.append(createEl('span', 'dd-opt-meta', data.meta));
      item.append(textGroup);
      if (isSelected) item.insertAdjacentHTML('beforeend', CHECK_SVG);

      item.addEventListener('pointerenter', () => {
        if (!data.disabled) setHighlight(idx);
      });
      item.addEventListener('pointerdown', event => {
        event.preventDefault();
      });
      item.addEventListener('click', () => selectIndex(idx));
      menu.append(item);
      return item;
    });

    document.body.append(menu);
    root.dataset.open = 'true';
    trigger.setAttribute('aria-expanded', 'true');
    activeController = controller;

    positionMenu();
    const initialIdx = selectedIdx >= 0 ? selectedIdx : opts.findIndex(o => !o.disabled);
    if (initialIdx >= 0) setHighlight(initialIdx);

    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    document.addEventListener('scroll', onViewportChange, true);
  }

  trigger.addEventListener('click', () => {
    if (menu) close(false);
    else open();
  });

  trigger.addEventListener('keydown', event => {
    if (select.disabled) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!menu) open();
      else moveHighlight(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!menu) open();
      else moveHighlight(-1);
    } else if (event.key === 'Home' && menu) {
      event.preventDefault();
      const first = Array.from(select.options).findIndex(o => !o.disabled);
      if (first >= 0) setHighlight(first);
    } else if (event.key === 'End' && menu) {
      event.preventDefault();
      const opts = Array.from(select.options);
      for (let i = opts.length - 1; i >= 0; i--) {
        if (!opts[i].disabled) {
          setHighlight(i);
          break;
        }
      }
    } else if ((event.key === 'Enter' || event.key === ' ') && menu) {
      event.preventDefault();
      if (highlightedIndex >= 0) selectIndex(highlightedIndex);
    } else if (event.key === 'Tab' && menu) {
      close(false);
    }
  });

  const controller = {
    sync,
    open,
    close,
    trigger,
    destroy() {
      close(false);
      root.remove();
      select.hidden = false;
      select.removeAttribute('aria-hidden');
      delete select._dropdown;
    },
  };

  select._dropdown = controller;
  sync();
  return controller;
}
