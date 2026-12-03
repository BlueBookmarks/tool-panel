import { buttonInk, groups, normalizeHex, recommend, rgb } from './colors.js';

const $ = selector => document.querySelector(selector);
const roles = [['primary', '主色'], ['background', '背景'], ['text', '正文'], ['accent', '搭配']];
let primary = '#B85C45';
let tab = 'library';
let recent = [];
let saved = [];

function notice(text) {
  $('#notice').textContent = text;
}

function formatted(hex) {
  return $('#format').value === 'RGB' ? 'rgb(' + rgb(hex).join(', ') + ')' : hex;
}

async function copy(text, feedback) {
  try {
    await toolsPanel.copyText(text);
    notice(feedback);
  } catch (error) {
    notice('复制失败，' + error.message);
  }
}

function renderLibrary() {
  const library = $('#library');
  library.replaceChildren();
  const personal = tab === 'recent' ? recent : saved;
  const sections = tab === 'library' ? groups : [[tab === 'recent' ? '最近取色' : '收藏的主色', personal.map(hex => [hex, hex])]];
  for (const [title, entries] of sections) {
    const heading = document.createElement('h3');
    heading.textContent = title;
    const list = document.createElement('div');
    list.className = 'swatches';
    for (const [name, hex] of entries) {
      const button = document.createElement('button');
      button.className = 'swatch';
      button.title = name === hex ? hex : name + ' ' + hex;
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', String(hex === primary));
      button.style.setProperty('--swatch', hex);
      button.onclick = () => selectColor(hex);
      list.append(button);
    }
    library.append(heading, list);
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = tab === 'recent' ? '屏幕取到的颜色会出现在这里。' : '点「收藏主色」保存当前颜色。';
      library.append(empty);
    }
  }
}

function renderSchemes() {
  const container = $('#schemes');
  container.replaceChildren();
  for (const scheme of recommend(primary)) {
    const card = $('#scheme').content.firstElementChild.cloneNode(true);
    const preview = card.querySelector('.preview');
    for (const [key, value] of Object.entries({
      '--primary': primary, '--on-primary': buttonInk(primary), '--bg': scheme.background,
      '--text': scheme.text, '--accent': scheme.accent,
    })) preview.style.setProperty(key, value);
    card.querySelector('h2').textContent = scheme.name;
    card.querySelector('.copy-all').onclick = () => copy(
      roles.map(([key, name]) => name + ' ' + formatted(scheme[key])).join('\n'),
      '已复制「' + scheme.name + '」的四个颜色',
    );
    for (const [key, name] of roles) {
      const hex = scheme[key];
      const button = document.createElement('button');
      button.className = 'role';
      button.style.setProperty('--swatch', hex);
      const value = document.createElement('code');
      value.textContent = hex;
      button.append(document.createElement('i'), name, value);
      button.title = '复制' + name + ' ' + formatted(hex);
      button.onclick = () => copy(formatted(hex), '已复制 ' + formatted(hex));
      card.querySelector('.roles').append(button);
    }
    container.append(card);
  }
}

function selectColor(hex) {
  primary = hex;
  $('#hex').value = hex;
  $('#primary-chip').style.backgroundColor = hex;
  $('#save').textContent = saved.includes(hex) ? '取消收藏' : '收藏主色';
  notice('');
  renderLibrary();
  renderSchemes();
}

function applyHex() {
  const hex = normalizeHex($('#hex').value);
  if (hex) selectColor(hex);
  else notice('请输入 3 位或 6 位 HEX，例如 #B85C45');
}

$('#primary-form').onsubmit = event => { event.preventDefault(); applyHex(); };
$('#hex').onchange = applyHex;
$('#format').onchange = renderSchemes;
$('#copy-primary').onclick = () => copy(formatted(primary), '已复制 ' + formatted(primary));
$('#tabs').onclick = event => {
  const target = event.target.closest('[data-tab]');
  if (!target) return;
  tab = target.dataset.tab;
  for (const button of $('#tabs').children) button.setAttribute('aria-pressed', String(button === target));
  renderLibrary();
};
$('#save').onclick = async () => {
  saved = saved.includes(primary) ? saved.filter(hex => hex !== primary) : [primary, ...saved];
  selectColor(primary);
  await toolsPanel.storage.set('saved', saved);
};

async function usePickedColor(picked) {
  recent = [picked, ...recent.filter(hex => hex !== picked)].slice(0, 36);
  selectColor(picked);
  await toolsPanel.storage.set('recent', recent);
  await copy(picked, '已复制 ' + picked + '，已生成三组配色');
}

async function pick() {
  const button = $('#pick');
  if (button.disabled) return;
  if (!toolsPanel.pickScreenColor) {
    notice('屏幕取色需要 Tools Panel 0.1.4 或更高版本');
    return;
  }
  button.disabled = true;
  try {
    const picked = await toolsPanel.pickScreenColor();
    if (!picked) { notice('已取消取色'); return; }
    await usePickedColor(picked);
  } catch (error) {
    notice(error.message);
  } finally {
    button.disabled = false;
  }
}
$('#pick').onclick = pick;

toolsPanel.onEnter(async ({ featureId, text, theme }) => {
  document.documentElement.dataset.theme = theme;
  const [recentColors, savedColors] = await Promise.all(['recent', 'saved'].map(key => toolsPanel.storage.get(key)));
  recent = recentColors ?? [];
  saved = savedColors ?? [];
  const inputColor = normalizeHex(text);
  if (featureId === 'picker' && inputColor) {
    await usePickedColor(inputColor);
  } else {
    selectColor(inputColor ?? recent[0] ?? primary);
    if (featureId === 'picker') await pick();
  }
});
