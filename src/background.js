// The toolbar button opens Aergia for the Google account of the current tab.
const api = globalThis.browser ?? globalThis.chrome;
(api.action ?? api.browserAction).onClicked.addListener(async tab => {
  const page = api.runtime.getURL('app.html'), from = (tab.url || '').startsWith('https://photos.google.com/') ? '?tab=' + tab.id : '';
  const open = (await api.tabs.query({})).find(t => (t.url || '').startsWith(page));
  if (open) {
    await api.tabs.update(open.id, from ? {active: true, url: page + from} : {active: true});
    await api.windows.update(open.windowId, {focused: true});
  } else await api.tabs.create({url: page + from});
});
