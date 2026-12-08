/**
 * SEC9 Chrome MV3 Service Worker.
 * Configures the action click to open the Side Panel and clears stale badge text.
 * Zero host_permissions, zero content scripts, zero message interception.
 */

async function configureSidePanel(): Promise<void> {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error('[SEC9] Failed to configure sidePanel behavior:', err);
  }
}

function clearBadge(): void {
  try {
    void chrome.action?.setBadgeText?.({ text: '' });
  } catch {
    // Ignore if action API is unavailable
  }
}

chrome.runtime.onInstalled.addListener(() => {
  clearBadge();
  void configureSidePanel();
});

chrome.runtime.onStartup.addListener(() => {
  clearBadge();
  void configureSidePanel();
});

void configureSidePanel();
