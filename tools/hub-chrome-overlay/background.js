chrome.action.onClicked.addListener(tab => {
  chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_OVERLAY" }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== "captureVisibleTab" || !sender.tab || sender.frameId !== 0) return;
  const { id, windowId } = sender.tab;
  async function verifyTab() {
    const [active] = await chrome.tabs.query({ active: true, windowId });
    if (active?.id !== id || active.url !== sender.url) throw new Error();
  }
  (async () => {
    await verifyTab();
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
    await verifyTab();
    reply({ ok: true, dataUrl });
  })().catch(() => reply({ ok: false, error: "Click the extension toolbar icon, reopen the drawer and retry in this tab." }));
  return true;
});
