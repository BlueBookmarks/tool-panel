import { apiBase, listModels } from './api.js';
import { enhanceSelect } from './dropdown.js';

const field = id => document.getElementById(id);
let providers = [];
let current;
let discoveryRequest = 0;

function status(message, type = '') {
  const el = field('status');
  el.textContent = message;
  el.classList.toggle('error', type === 'error' || type === true);
  el.classList.toggle('ok', type === 'ok');
}

function changed() {
  field('save').disabled = false;
  status('有未保存的更改');
}

function addModel(id = '') {
  current.models.push({ uid: crypto.randomUUID(), id, name: '', text: true, image: false, imageFormat: 'array' });
}

function renderModels() {
  const list = field('models');
  list.replaceChildren();
  field('no-model').hidden = current.models.length > 0;
  for (const model of current.models) {
    const row = field('model-row').content.firstElementChild.cloneNode(true);
    for (const [selector, key] of [['.model-id', 'id'], ['.alias', 'name'], ['.sizes', 'sizes'], ['.format select', 'imageFormat']]) {
      const input = row.querySelector(selector);
      input.value = model[key] ?? (selector === '.format select' ? 'array' : '');
      input.oninput = () => { model[key] = input.value; changed(); };
    }
    const format = row.querySelector('.format');
    format.hidden = !model.image;
    const formatSelect = format.querySelector('select');
    enhanceSelect(formatSelect);
    for (const [selector, key] of [['.text-mode', 'text'], ['.image-mode', 'image']]) {
      const input = row.querySelector(selector);
      input.checked = model[key];
      input.onchange = () => {
        model[key] = input.checked;
        format.hidden = !model.image;
        changed();
      };
    }
    row.querySelector('.remove').onclick = () => {
      current.models = current.models.filter(item => item !== model);
      renderModels();
      changed();
    };
    list.append(row);
  }
}

function showEndpoint() {
  const output = field('endpoint');
  try { output.textContent = apiBase(current.base) + '/images/generations'; }
  catch { output.textContent = ''; }
}

function clearDiscovery() {
  discoveryRequest++;
  field('discovery').hidden = true;
  field('discovery').replaceChildren();
  field('discover').disabled = false;
}

function render() {
  clearDiscovery();
  const nav = field('providers');
  nav.replaceChildren(...providers.map(provider => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = provider.name || '新服务商';
    button.setAttribute('aria-pressed', String(provider === current));
    button.onclick = () => {
      current = provider;
      render();
      nav.querySelector('[aria-pressed="true"]').focus();
    };
    return button;
  }));
  field('editor').hidden = !current;
  field('no-provider').hidden = !!current;
  if (!current) return;
  for (const key of ['name', 'base', 'key']) field(key).value = current[key];
  field('key').type = 'password';
  field('toggle-key').querySelector('.eye-open').hidden = false;
  field('toggle-key').querySelector('.eye-closed').hidden = true;
  field('toggle-key').title = '显示密钥';
  showEndpoint();
  renderModels();
}

field('toggle-key').onclick = () => {
  const input = field('key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  field('toggle-key').querySelector('.eye-open').hidden = show;
  field('toggle-key').querySelector('.eye-closed').hidden = !show;
  field('toggle-key').title = show ? '隐藏密钥' : '显示密钥';
  field('toggle-key').setAttribute('aria-label', show ? '隐藏密钥' : '显示密钥');
};

field('add-provider').onclick = () => {
  current = { uid: crypto.randomUUID(), name: '', base: '', key: '', models: [] };
  providers.push(current);
  render();
  changed();
  field('name').focus();
};
field('remove-provider').onclick = () => {
  providers = providers.filter(p => p !== current);
  current = providers[0];
  render();
  changed();
};
for (const key of ['name', 'base', 'key']) {
  field(key).oninput = event => {
    current[key] = event.target.value;
    if (key === 'name') field('providers').querySelector('[aria-pressed="true"]').textContent = current.name || '新服务商';
    else clearDiscovery();
    if (key === 'base') showEndpoint();
    changed();
  };
}

field('add-model').onclick = () => {
  addModel();
  renderModels();
  changed();
  field('models').lastElementChild.querySelector('input').focus();
};
field('discover').onclick = async () => {
  clearDiscovery();
  const request = discoveryRequest;
  field('discover').disabled = true;
  try {
    if (!current.key.trim()) throw new Error('请先填写 API Key');
    const ids = await listModels(current);
    if (request !== discoveryRequest) return;
    const box = field('discovery');
    const unused = ids.filter(id => !current.models.some(model => model.id.trim() === id));
    box.hidden = false;
    if (!unused.length) {
      const msg = document.createElement('p');
      msg.className = 'discovery-empty';
      msg.textContent = '没有可添加的新模型';
      box.append(msg);
      return;
    }
    const choices = document.createElement('div');
    choices.className = 'choices';
    for (const id of unused) {
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.value = id;
      const text = document.createElement('span');
      text.textContent = id;
      label.append(check, text);
      choices.append(label);
    }
    const actions = document.createElement('div');
    actions.className = 'discovery-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'primary';
    button.textContent = '添加选中的模型';
    button.onclick = () => {
      const selected = choices.querySelectorAll(':checked');
      if (!selected.length) return;
      for (const check of selected) {
        if (!current.models.some(model => model.id.trim() === check.value)) addModel(check.value);
      }
      clearDiscovery();
      renderModels();
      changed();
    };
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ghost-btn';
    cancel.textContent = '取消';
    cancel.onclick = () => clearDiscovery();
    actions.append(button, cancel);
    box.append(choices, actions);
  } catch (err) {
    if (request === discoveryRequest) status(err.message, 'error');
  } finally {
    if (request === discoveryRequest) field('discover').disabled = false;
  }
};

field('save').onclick = async () => {
  try {
    for (const provider of providers) {
      try {
        if (!provider.name.trim() || !provider.key.trim()) throw new Error('请填写服务商名称和 API Key');
        provider.base = apiBase(provider.base);
        const ids = new Set();
        for (const model of provider.models) {
          model.id = model.id.trim();
          if (!model.id) throw new Error('请填写模型 ID');
          if (ids.has(model.id)) throw new Error('模型 ID 重复：' + model.id);
          ids.add(model.id);
          if (!model.text && !model.image) throw new Error(model.id + ' 需要至少勾选一项能力');
        }
      } catch (err) {
        current = provider;
        render();
        throw err;
      }
    }
    field('save').disabled = true;
    await toolsPanel.storage.set('providers', providers);
    if (field('save').disabled) status('设置已保存', 'ok');
  } catch (err) {
    field('save').disabled = false;
    status(err.message, 'error');
  }
};

toolsPanel.onEnter(async ({ theme }) => {
  document.documentElement.dataset.theme = theme;
  providers = await toolsPanel.storage.get('providers') ?? [];
  current = providers[0];
  render();
  document.body.inert = false;
  requestAnimationFrame(() => { document.documentElement.dataset.ready = 'true'; });
});
