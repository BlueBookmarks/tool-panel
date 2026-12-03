import { availableModels, generate } from './api.js';
import { enhanceSelect } from './dropdown.js';

const field = id => document.getElementById(id);
let providers = [];
let remembered = {};
let choices = [];
let reference = '';
let busy = false;
let loadingReference = false;
let missingImageUrl = '';
const history = [];
let selectedResult;

const modelDropdown = enhanceSelect(field('model'), { minMenuWidth: 230 });
const sizeDropdown = enhanceSelect(field('size'), { minMenuWidth: 132 });

function status(message, type = '') {
  const el = field('status');
  el.textContent = message;
  el.classList.toggle('error', type === 'error' || type === true);
  el.classList.toggle('ok', type === 'ok');
}

function updateSubmit() {
  const btn = field('generate');
  btn.disabled = busy || loadingReference || !field('model').value || !field('prompt').value.trim();
  btn.classList.toggle('is-busy', busy);
  field('generate-label').textContent = busy ? '生成中…' : '生成图片';
}

function updateSizes() {
  const selected = choices.find(({ model }) => model.uid === field('model').value);
  const size = field('size');
  const previous = size.value;
  const values = (selected?.model.sizes || '').split(/[\s,，]+/).filter(Boolean);
  const autoOpt = new Option('自动', '');
  autoOpt.dataset.label = '自动';
  size.replaceChildren(autoOpt, ...[...new Set(values)].map(value => {
    const opt = new Option(value, value);
    opt.dataset.label = value;
    return opt;
  }));
  if (values.includes(previous)) size.value = previous;
  sizeDropdown.sync();
  updateSubmit();
}

function renderModels() {
  const select = field('model');
  const previous = select.value;
  const mode = reference ? 'image' : 'text';
  const label = reference ? '图生图' : '文生图';
  field('mode').textContent = label;
  field('mode-pill').classList.toggle('is-image', mode === 'image');
  choices = availableModels(providers, mode);
  select.replaceChildren(...choices.map(({ provider, model }) => {
    const title = model.name || model.id;
    const opt = new Option(provider.name + ' · ' + title, model.uid);
    opt.dataset.label = title;
    opt.dataset.sub = provider.name;
    return opt;
  }));
  for (const candidate of [previous, remembered[mode]]) {
    if (choices.some(({ model }) => model.uid === candidate)) { select.value = candidate; break; }
  }
  if (!choices.length) {
    const emptyOpt = new Option('暂无可用模型', '');
    emptyOpt.dataset.label = '暂无可用模型';
    select.add(emptyOpt);
  }
  select.disabled = !choices.length;
  modelDropdown.sync();
  field('setup').hidden = !!choices.length;
  field('setup').textContent = '未配置支持' + label + '的模型，点击前往管理 →';
  updateSizes();
}

function showReference(url) {
  reference = url;
  const preview = field('ref-preview');
  const card = field('reference-card');
  preview.hidden = !url;
  card.classList.toggle('has-ref', !!url);
  if (url) preview.src = url;
  else preview.removeAttribute('src');
  field('ref-title').textContent = url ? '参考图已添加' : '参考图（可选）';
  field('paste-hint').textContent = url ? '已切换至图生图模式' : '支持 Ctrl+V 粘贴截图或拖入图片';
  field('pick-label').textContent = url ? '更换' : '添加参考图';
  field('remove').hidden = !url;
  renderModels();
}

// API results may omit their media type. Read the signature before saving or copying.
async function rasterBlob(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  let type;
  if (bytes[0] === 0x89 && bytes[1] === 0x50) type = 'image/png';
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) type = 'image/jpeg';
  else if (String.fromCharCode(...bytes.slice(8)) === 'WEBP') type = 'image/webp';
  else throw new Error('支持 PNG、JPEG 和 WebP 图片');
  return blob.slice(0, blob.size, type);
}

async function setReference(blob) {
  const reader = new FileReader();
  const url = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  showReference(url);
  field('prompt').focus();
}

async function loadReference(source) {
  if (loadingReference) return;
  loadingReference = true;
  updateSubmit();
  try {
    const blob = await source();
    if (blob) { await setReference(await rasterBlob(blob)); status(''); }
  } catch (err) { status(err.message, 'error'); }
  finally { loadingReference = false; updateSubmit(); }
}

async function fromFiles(files) {
  if (files.length > 1) throw new Error('每次可使用一张参考图，请选择一个文件');
  if (files.length) return new Blob([await toolsPanel.readFile(files[0])]);
}

field('pick').onclick = () => loadReference(async () => fromFiles(await toolsPanel.pickFiles()));
field('remove').onclick = () => showReference('');

const refCard = field('reference-card');
refCard.addEventListener('dragover', event => {
  if (event.dataTransfer?.types?.includes('Files')) {
    event.preventDefault();
    refCard.classList.add('is-dragover');
  }
});
refCard.addEventListener('dragleave', event => {
  if (!refCard.contains(event.relatedTarget)) refCard.classList.remove('is-dragover');
});
refCard.addEventListener('drop', event => {
  refCard.classList.remove('is-dragover');
  const file = Array.from(event.dataTransfer?.files || []).find(item => item.type.startsWith('image/'));
  if (file) {
    event.preventDefault();
    void loadReference(() => file);
  }
});

document.addEventListener('paste', event => {
  const file = Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'));
  if (file) {
    event.preventDefault();
    void loadReference(() => file);
  }
});

async function openSettings() {
  field('settings').disabled = field('setup').disabled = true;
  try {
    await toolsPanel.openSettings();
    providers = await toolsPanel.storage.get('providers') ?? [];
    renderModels();
    field('prompt').focus();
  } catch (err) { status(err.message, 'error'); }
  finally { field('settings').disabled = field('setup').disabled = false; }
}
field('settings').onclick = field('setup').onclick = openSettings;
field('model').onchange = async () => {
  remembered[reference ? 'image' : 'text'] = field('model').value;
  updateSizes();
  await toolsPanel.storage.set('last-models', remembered);
};
field('prompt').oninput = updateSubmit;

function selectResult(entry) {
  selectedResult = entry;
  field('empty').hidden = true;
  field('result').hidden = false;
  field('result').src = entry.url;
  field('actions').hidden = false;
  for (const item of history) item.button.setAttribute('aria-pressed', String(item === entry));
}

async function submit() {
  if (field('generate').disabled) return;
  const selected = choices.find(({ model }) => model.uid === field('model').value);
  busy = true;
  updateSubmit();
  status('正在生成图片…');
  field('copy-link').hidden = true;
  try {
    const blob = await rasterBlob(await generate(selected, field('prompt').value.trim(), reference, field('size').value));
    const entry = { blob, url: URL.createObjectURL(blob), button: document.createElement('button') };
    entry.button.type = 'button';
    const thumb = new Image();
    thumb.src = entry.url;
    thumb.alt = '第 ' + (history.length + 1) + ' 张 · ' + (selected.model.name || selected.model.id);
    entry.button.append(thumb);
    entry.button.onclick = () => selectResult(entry);
    field('history').append(entry.button);
    history.push(entry);
    selectResult(entry);
    status('已生成', 'ok');
  } catch (err) {
    status(err.message, 'error');
    missingImageUrl = err.imageUrl || '';
    field('copy-link').hidden = !missingImageUrl;
  } finally { busy = false; updateSubmit(); }
}
field('generate').onclick = submit;
document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    void submit();
  }
});

field('copy-link').onclick = () => toolsPanel.copyText(missingImageUrl);
field('reuse').onclick = () => loadReference(() => selectedResult.blob);
field('save').onclick = async () => {
  try {
    const { blob } = selectedResult;
    const extension = blob.type === 'image/jpeg' ? 'jpg' : blob.type.split('/')[1];
    if (await toolsPanel.saveFile('generated-' + Date.now() + '.' + extension, new Uint8Array(await blob.arrayBuffer()))) status('图片已保存', 'ok');
  } catch (err) { status(err.message, 'error'); }
};
field('copy').onclick = async () => {
  try {
    let { blob } = selectedResult;
    if (blob.type !== 'image/png') {
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      blob = await canvas.convertToBlob({ type: 'image/png' });
    }
    await toolsPanel.copyImage(new Uint8Array(await blob.arrayBuffer()));
    status('图片已复制', 'ok');
  } catch (err) { status(err.message, 'error'); }
};

toolsPanel.onEnter(async ({ theme, text, image, files }) => {
  document.documentElement.dataset.theme = theme;
  field('prompt').value = text;
  [providers, remembered] = await Promise.all([
    toolsPanel.storage.get('providers'), toolsPanel.storage.get('last-models'),
  ]);
  providers ??= [];
  remembered ??= {};
  if (image || files.length) await loadReference(() => image ? new Blob([image]) : fromFiles(files));
  renderModels();
  document.querySelector('.compose').inert = false;
  requestAnimationFrame(() => { document.documentElement.dataset.ready = 'true'; });
  field('prompt').focus();
});
