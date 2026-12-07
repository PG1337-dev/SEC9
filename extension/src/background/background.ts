/**
 * SEC9 Chrome MV3 Service Worker.
 * Configures the action click to open the Side Panel.
 * Zero host_permissions, zero content scripts, zero message interception.
 */

async function configureSidePanel(): Promise<void> {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error('[SEC9] Failed to configure sidePanel behavior:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void configureSidePanel();
});

chrome.runtime.onStartup.addListener(() => {
  void configureSidePanel();
});

void configureSidePanel();
