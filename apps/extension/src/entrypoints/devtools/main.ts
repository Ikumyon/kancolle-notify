import {
  extractAllowedParams,
  extractApiName,
  isSupportedApi,
  parseKancolleResponse,
} from '../../core/parser.ts';

chrome.devtools.panels.create('観測・送信', '', 'devtools-panel.html');

chrome.runtime.sendMessage({ type: 'collector', active: true }).catch(() => {});

let keepAlivePort = chrome.runtime.connect({ name: 'keep-alive' });
const pingTimer = setInterval(() => {
  try {
    keepAlivePort.postMessage('ping');
  } catch {
    keepAlivePort = chrome.runtime.connect({ name: 'keep-alive' });
  }
}, 20_000);

window.addEventListener('unload', () => {
  clearInterval(pingTimer);
  chrome.runtime.sendMessage({ type: 'collector', active: false }).catch(() => {});
});

function readRequestParams(request: chrome.devtools.network.Request['request']): Record<string, string> {
  const raw: Record<string, string> = {};
  if (request.postData?.params) {
    for (const p of request.postData.params) {
      if (p.name && p.value !== undefined) {
        raw[p.name] = p.value;
      }
    }
  } else if (request.postData?.text) {
    const usp = new URLSearchParams(request.postData.text);
    for (const [k, v] of usp.entries()) {
      raw[k] = v;
    }
  }
  return extractAllowedParams(raw);
}

function getContentWithTimeout(request: chrome.devtools.network.Request): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('getContent timeout')), 10_000);
    request.getContent((content, encoding) => {
      clearTimeout(timer);
      if (!content) {
        resolve('');
        return;
      }
      if (encoding === 'base64') {
        try {
          const bin = atob(content);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          resolve(new TextDecoder('utf-8').decode(bytes));
        } catch (err) {
          reject(err);
        }
      } else {
        resolve(content);
      }
    });
  });
}

let chain = Promise.resolve();

chrome.devtools.network.onRequestFinished.addListener((request) => {
  const api = extractApiName(request.request.url);
  if (!api || !isSupportedApi(api)) {
    return;
  }
  const observedAt = Date.now();
  const dateHeader = request.response.headers.find((h) => h.name.toLowerCase() === 'date')?.value;
  const parsedDate = dateHeader ? Date.parse(dateHeader) : NaN;
  const responseDate = Number.isFinite(parsedDate) ? parsedDate : null;
  const params = readRequestParams(request.request);

  chain = chain
    .then(async () => {
      const body = await getContentWithTimeout(request);
      const observation = parseKancolleResponse(
        api,
        request.response.status,
        body,
        params,
        observedAt,
        responseDate,
      );
      if (!observation) return;
      await chrome.runtime.sendMessage({
        type: 'enqueue',
        tabId: chrome.devtools.inspectedWindow.tabId,
        observation,
      });
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      chrome.runtime.sendMessage({ type: 'collector', active: true, error: msg }).catch(() => {});
    });
});
