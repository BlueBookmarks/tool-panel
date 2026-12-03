(() => {
  const { port1: port, port2 } = new MessageChannel();
  const requests = new Map();
  const enterListeners = new Set();
  let current;
  let sequence = 0;

  function call(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      requests.set(id, { resolve, reject });
      port.postMessage({ id, method, args });
    });
  }

  port.onmessage = ({ data }) => {
    if (data.event === 'theme') {
      if (current) current.theme = data.theme;
      document.documentElement.dataset.theme = data.theme;
      return;
    }
    if (data.event === 'enter') {
      current = data.input;
      for (const listener of enterListeners) listener(current);
      return;
    }
    const request = requests.get(data.id);
    if (!request) return;
    requests.delete(data.id);
    if (data.error !== undefined) request.reject(new Error(data.error));
    else request.resolve(data.value);
  };

  window.toolsPanel = {
    onEnter(listener) {
      enterListeners.add(listener);
      if (current) listener(current);
      return () => enterListeners.delete(listener);
    },
    onExit(listener) {
      addEventListener('pagehide', listener, { once: true });
      return () => removeEventListener('pagehide', listener);
    },
    copyText: text => call('copyText', text),
    pickScreenColor: () => call('pickScreenColor'),
    openSettings: () => call('openSettings'),
    copyImage: png => call('copyImage', png),
    downloadImage: url => call('downloadImage', url),
    pickFiles: () => call('pickFiles'),
    readFile: file => call('readFile', file.id),
    saveFile: (name, bytes) => call('saveFile', name, bytes),
    storage: {
      get: key => call('get', key),
      set: (key, value) => call('set', key, value),
      remove: key => call('remove', key),
    },
  };
  addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented) port.postMessage({ event: 'back' });
  });
  addEventListener('error', e => {
    const message = e.message || ('资源加载失败：' + (e.target?.src || e.target?.href || ''));
    port.postMessage({ event: 'error', message, file: e.filename, line: e.lineno });
  }, true);
  addEventListener('unhandledrejection', e => {
    port.postMessage({ event: 'error', message: String(e.reason?.stack || e.reason) });
  });
  parent.postMessage({ ready: document.currentScript.dataset.session }, '*', [port2]);
})();

