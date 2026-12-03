const input = document.querySelector('#text');
const result = document.querySelector('#result');
const copy = document.querySelector('#copy');
let feature;

function render() {
  result.value = feature === 'count'
    ? Array.from(input.value).length + ' 个字符'
    : [...new Set(input.value.split(/\r\n|\r|\n/))].join('\n');
  copy.textContent = '复制结果';
}

toolsPanel.onEnter(({ featureId, theme, text }) => {
  feature = featureId;
  document.documentElement.dataset.theme = theme;
  input.value = text;
  render();
});

input.addEventListener('input', render);
copy.addEventListener('click', async () => {
  await toolsPanel.copyText(result.value);
  copy.textContent = '已复制';
});

