export function apiBase(value) {
  let url;
  try { url = new URL(value.trim()); }
  catch { throw new Error('请填写完整的 HTTPS API 地址'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('请填写 HTTPS 基础地址，密钥单独填入 API Key');
  }
  let path = url.pathname.replace(/\/+$/, '').replace(/\/images\/generations$/, '');
  if (!path.endsWith('/v1')) path += '/v1';
  return url.origin + path;
}

async function request(provider, path, body) {
  const url = apiBase(provider.base) + path;
  const headers = { Authorization: 'Bearer ' + provider.key.trim() };
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body) });
  } catch {
    throw new Error('无法连接 API，请检查服务地址、网络和网关的跨域设置');
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error('HTTP ' + response.status + ' · ' + (detail?.error?.message || detail?.message || response.statusText));
  }
  return response.json();
}

export async function listModels(provider) {
  const result = await request(provider, '/models');
  if (!Array.isArray(result.data)) throw new Error('网关没有返回模型列表，可手动添加模型 ID');
  return [...new Set(result.data.map(item => item?.id).filter(id => typeof id === 'string' && id))].sort();
}

export function availableModels(providers, mode) {
  return providers.flatMap(provider => provider.models
    .filter(model => model[mode])
    .map(model => ({ provider, model })));
}

async function downloadImage(url) {
  let response;
  try {
    response = await fetch(url, { credentials: 'omit' });
    if (response.ok) return await response.blob();
  } catch {
    // A CDN may serve the image but omit the CORS header needed by WebView2.
    if (!toolsPanel.downloadImage) throw new Error('请升级 Tools Panel 到 0.1.3 或更高版本以使用桌面下载');
    return new Blob([await toolsPanel.downloadImage(url)]);
  }
  throw new Error('HTTP ' + response.status);
}

export async function generate({ provider, model }, prompt, image, size) {
  const body = { model: model.id, prompt };
  if (size) body.size = size;
  if (image) body.image = model.imageFormat === 'string' ? image : [image];
  const response = await request(provider, '/images/generations', body);
  const item = response.data?.[0];
  if (item?.b64_json) {
    const raw = atob(item.b64_json);
    return new Blob([Uint8Array.from(raw, c => c.charCodeAt(0))]);
  }
  if (!item?.url) throw new Error(response.error?.message || '接口未返回图片 URL 或 Base64 数据');
  if (new URL(item.url).protocol !== 'https:') throw new Error('结果图片需要 HTTPS 下载地址');
  try {
    return await downloadImage(item.url);
  } catch (err) {
    throw Object.assign(new Error('图片已生成，下载失败，可复制结果链接。' + err.message), { imageUrl: item.url });
  }
}
