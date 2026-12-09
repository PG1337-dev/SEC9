import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve(process.cwd());
const RELAY_BIN = path.join(ROOT, 'relay/bin/relay');
const EXT_DIST = path.join(ROOT, 'apps/extension/dist');
const PWA_DIST = path.join(ROOT, 'apps/pwa/dist');

const RELAY_PORT = 18080;
const EXT_PORT = 14175;
const PWA_PORT = 14176;
const RELAY_WS_URL = `ws://localhost:${RELAY_PORT}/ws`;
const EXT_ORIGIN = `http://127.0.0.1:${EXT_PORT}`;
const PWA_ORIGIN = `http://localhost:${PWA_PORT}`;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function startStaticServer(rootDir: string, host: string, port: number): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(rootDir, safeRel === '/' ? 'index.html' : safeRel);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

async function waitForHealth(url: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Relay health check timed out at ${url}`);
}

function attachErrorCollector(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Ignore expected connection error when built bundles briefly dial default relay before switching to ephemeral E2E relay
      if (text.includes('wss://relay.sec9.app/ws') || text.includes('ws://localhost:8080/ws')) {
        return;
      }
      errors.push(`console.error: ${text}`);
    }
  });
  return errors;
}

async function createVault(
  page: Page,
  passphrase: string,
  expectedHeader: RegExp = /CHANNELS/i,
): Promise<void> {
  await page.locator('#vault-passphrase').fill(passphrase);
  await page.locator('#vault-passphrase-confirm').fill(passphrase);
  await page.getByRole('button', { name: /CREATE & UNLOCK VAULT/i }).click();
  await expect(page.locator('.top-bar-title')).toContainText(expectedHeader);
}

async function configureLocalRelay(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('#relay-url').fill(RELAY_WS_URL);
  await page.getByRole('button', { name: /APPLY RELAY URL/i }).click();
  await expect(page.getByRole('button', { name: /SAVED/i })).toBeVisible();
  await page.getByRole('button', { name: 'Back to channels' }).click();
  await expect(page.getByText('RELAY: CONNECTED')).toBeVisible();
}

let relayProc: ChildProcess | null = null;
let extServer: http.Server | null = null;
let pwaServer: http.Server | null = null;

test.beforeAll(async () => {
  if (!fs.existsSync(RELAY_BIN)) {
    throw new Error(`Missing Go relay binary at ${RELAY_BIN}. Run "make relay" first.`);
  }
  if (!fs.existsSync(path.join(EXT_DIST, 'sidepanel.html'))) {
    throw new Error(`Missing Extension dist at ${EXT_DIST}. Run "make extension" first.`);
  }
  if (!fs.existsSync(path.join(PWA_DIST, 'index.html'))) {
    throw new Error(`Missing PWA dist at ${PWA_DIST}. Run "make pwa" first.`);
  }

  relayProc = spawn(RELAY_BIN, [], {
    env: {
      ...process.env,
      PORT: String(RELAY_PORT),
      ALLOWED_ORIGINS: `${EXT_ORIGIN},${PWA_ORIGIN}`,
    },
    stdio: 'pipe',
  });

  [extServer, pwaServer] = await Promise.all([
    startStaticServer(EXT_DIST, '127.0.0.1', EXT_PORT),
    startStaticServer(PWA_DIST, 'localhost', PWA_PORT),
    waitForHealth(`http://localhost:${RELAY_PORT}/healthz`),
  ]);
});

test.afterAll(async () => {
  if (relayProc) {
    relayProc.kill('SIGTERM');
    relayProc = null;
  }
  await Promise.all([
    extServer ? new Promise<void>((r) => extServer!.close(() => r())) : Promise.resolve(),
    pwaServer ? new Promise<void>((r) => pwaServer!.close(() => r())) : Promise.resolve(),
  ]);
});

test('Extension <-> Mobile PWA full PQ E2E: handshake, Safety Number, reply/quote, auto-scroll & burn', async ({
  browser,
}) => {
  const aliceCtx = await browser.newContext({
    viewport: { width: 400, height: 720 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const bobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const alice = await aliceCtx.newPage();
  const bob = await bobCtx.newPage();

  const aliceErrors = attachErrorCollector(alice);
  const bobErrors = attachErrorCollector(bob);

  try {
    // 1. Alice (Extension) initializes vault and connects to local relay
    await alice.goto(`${EXT_ORIGIN}/sidepanel.html`);
    await createVault(alice, 'alice-e2e-pass');
    await alice.getByRole('button', { name: 'Settings' }).click();
    await expect(alice.getByText(/SEC9 v0\.3\.1/)).toBeVisible();
    await expect(alice.getByText(/BIOMETRIC UNLOCK/i)).toHaveCount(0);
    await alice.getByRole('button', { name: 'Back to channels' }).click();
    await configureLocalRelay(alice);

    // 2. Alice creates PQ invite token
    await alice.getByRole('button', { name: '+ INVITE', exact: true }).click();
    await alice.locator('#create-alias').fill('BOB_MOBILE');
    await alice.getByRole('button', { name: /GENERATE INVITE TOKEN/i }).click();
    await alice.getByRole('button', { name: /COPY TOKEN/i }).click();
    const tokenText = (await alice.evaluate(() => navigator.clipboard.readText())).trim();
    expect(tokenText.startsWith('s9://')).toBe(true);
    expect(tokenText.length).toBeGreaterThan(1500);
    await alice.getByRole('button', { name: 'Back to channels' }).click();

    // 3. Bob (Mobile PWA) opens deep link with #s9://... -> hash scrubbed immediately
    await bob.goto(`${PWA_ORIGIN}/#${tokenText}`);
    expect(await bob.evaluate(() => window.location.hash)).toBe('');
    await createVault(bob, 'bob-e2e-pass', /INVITE/i);

    // Configure Bob's local relay, then accept Alice's invite
    await bob.getByRole('button', { name: 'Back to channels' }).click();
    await configureLocalRelay(bob);
    await bob.getByRole('button', { name: '+ INVITE', exact: true }).click();
    await bob.getByRole('tab', { name: /ACCEPT INVITE/i }).click();
    await bob.locator('#accept-token').fill(tokenText);
    await bob.locator('#accept-alias').fill('ALICE_EXT');
    await bob.getByRole('button', { name: /ACCEPT & OPEN CHANNEL/i }).click();
    await expect(bob.locator('.chat-input')).toBeVisible();

    // 4. Compare 60-digit Safety Numbers on both sides
    await bob.getByRole('button', { name: /UNVERIFIED|VERIFIED/i }).click();
    const bobSafety = (await bob.locator('.safety-grid').innerText()).replace(/\s+/g, '');
    expect(bobSafety.length).toBe(60);
    await bob.keyboard.press('Escape');

    await expect(alice.getByRole('button', { name: /BOB_MOBILE/i })).toBeVisible();
    await alice.getByRole('button', { name: /BOB_MOBILE/i }).click();
    await alice.getByRole('button', { name: /UNVERIFIED|VERIFIED/i }).click();
    const aliceSafety = (await alice.locator('.safety-grid').innerText()).replace(/\s+/g, '');
    expect(aliceSafety).toBe(bobSafety);

    // Rename & verify channel on Alice
    await expect(alice.locator('#local-callsign')).toHaveValue('BOB_MOBILE');
    await alice.locator('#local-callsign').fill('BOB_E2E');
    await expect(alice.getByRole('button', { name: /^SAVE$/i })).toBeEnabled();
    await alice.getByRole('button', { name: /^SAVE$/i }).click();
    await alice.getByRole('button', { name: /MARK AS VERIFIED/i }).click();
    await alice.keyboard.press('Escape');
    await expect(alice.getByText('BOB_E2E')).toBeVisible();

    // 5. Bidirectional encrypted chat + Reply/Quote (dblclick + button) + click-to-jump highlight
    await alice.locator('.chat-input').fill('Hello from Extension E2E!');
    await alice.locator('.chat-input').press('Enter');
    await expect(bob.getByText('Hello from Extension E2E!')).toBeVisible();

    // Verify double-click opens reply bar and Esc cancels it cleanly
    await bob.locator('.msg-item').first().dblclick();
    await expect(bob.locator('.reply-bar')).toBeVisible();
    await bob.keyboard.press('Escape');
    await expect(bob.locator('.reply-bar')).toHaveCount(0);

    // Verify right-click context menu on desktop (Alice): COPY MESSAGE + Esc dismiss + REPLY
    await alice.locator('.msg-item').first().click({ button: 'right' });
    await expect(alice.locator('.msg-context-menu')).toBeVisible();
    await alice.getByRole('menuitem', { name: /COPY MESSAGE/i }).click();
    await expect(alice.locator('.msg-context-menu')).toHaveCount(0);
    expect(await alice.evaluate(() => navigator.clipboard.readText())).toBe(
      'Hello from Extension E2E!',
    );

    await alice.locator('.msg-item').first().click({ button: 'right' });
    await expect(alice.locator('.msg-context-menu')).toBeVisible();
    await alice.keyboard.press('Escape');
    await expect(alice.locator('.msg-context-menu')).toHaveCount(0);
    await expect(alice.locator('.chat-input')).toBeVisible();

    await bob.locator('.msg-reply-btn').first().click();
    await expect(bob.locator('.reply-bar')).toBeVisible();
    await bob.locator('.chat-input').fill('Reply from Mobile PWA!');
    await bob.locator('.chat-input').press('Enter');

    await expect(alice.locator('.msg-quote')).toBeVisible();
    await expect(alice.getByText('Reply from Mobile PWA!')).toBeVisible();
    await alice.locator('.msg-quote').click();
    await expect(alice.locator('.msg-highlight')).toBeVisible();

    // 6. Overflow Bob's mobile viewport and verify auto-scroll to latest message on re-open
    for (let i = 1; i <= 12; i++) {
      await alice.locator('.chat-input').fill(`Overflow message #${i}`);
      await alice.locator('.chat-input').press('Enter');
    }
    await expect(bob.getByText('Overflow message #12')).toBeVisible();
    await bob.getByRole('button', { name: 'Back to channels' }).click();
    await bob.getByRole('button', { name: /ALICE_EXT/i }).click();
    await expect(bob.getByText('Overflow message #12')).toBeVisible();

    const distFromBottom = await bob.locator('.messages-list').evaluate((el) => {
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    });
    expect(distFromBottom).toBeLessThanOrEqual(24);

    // 7. Burn channel in 2 clicks on Alice
    await alice.getByRole('button', { name: /UNVERIFIED|VERIFIED/i }).click();
    await alice.getByRole('button', { name: /BURN CHANNEL/i }).click();
    await alice.getByRole('button', { name: /CONFIRM BURN/i }).click();
    await expect(alice.getByText('NO ACTIVE CHANNELS')).toBeVisible();

    expect(aliceErrors).toEqual([]);
    expect(bobErrors).toEqual([]);
  } finally {
    await aliceCtx.close();
    await bobCtx.close();
  }
});

test('PWA v0.3.1: Biometrics UI, beforeinstallprompt, Lock/Unlock & security edge-cases', async ({
  browser,
}) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = attachErrorCollector(page);
  let dialogFired = false;
  page.on('dialog', () => {
    dialogFired = true;
  });

  try {
    await page.goto(PWA_ORIGIN);

    // Responsive check: no horizontal overflow on 390px viewport
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);

    // Short passphrase rejected
    await page.locator('#vault-passphrase').fill('short');
    await page.locator('#vault-passphrase-confirm').fill('short');
    await page.getByRole('button', { name: /CREATE & UNLOCK VAULT/i }).click();
    await expect(page.getByText(/at least 8 characters/i)).toBeVisible();

    // Create vault cleanly
    await createVault(page, 'pwa-edge-pass');

    // Settings: Biometric PRF section + Install fallback hint + version + invalid relay rejection
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText(/BIOMETRIC UNLOCK \(WEBAUTHN PRF\)/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /^ENABLE$/i })).toBeVisible();
    await expect(page.getByText(/Menu \(⋮\) → Install app/i)).toBeVisible();
    await expect(page.getByText(/SEC9 v0\.3\.1/)).toBeVisible();

    await page.locator('#relay-url').fill('ws://evil.example/ws');
    await page.getByRole('button', { name: /APPLY RELAY URL/i }).click();
    await expect(page.getByText(/Plaintext ws:\/\/ is only allowed for localhost/i)).toBeVisible();

    // Synthetic beforeinstallprompt -> Install button appears in Settings and LockScreen
    await page.evaluate(() => {
      const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'dismissed' }>;
      };
      ev.prompt = async () => {};
      ev.userChoice = Promise.resolve({ outcome: 'dismissed' });
      window.dispatchEvent(ev);
    });
    await expect(page.getByRole('button', { name: /INSTALL SEC9 APP/i })).toBeVisible();

    // Hotkey lock -> Install button visible on LockScreen, wrong passphrase rejected, right unlocks
    await page.keyboard.press('Control+Shift+L');
    await expect(page.getByText(/VAULT LOCKED/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /INSTALL SEC9 APP/i })).toBeVisible();

    await page.locator('#vault-passphrase').fill('wrong-passphrase');
    await page.getByRole('button', { name: /UNLOCK VAULT/i }).click();
    await expect(page.locator('.error-banner')).toBeVisible();

    await page.locator('#vault-passphrase').fill('pwa-edge-pass');
    await page.getByRole('button', { name: /UNLOCK VAULT/i }).click();
    await expect(page.locator('.top-bar-title')).toContainText(/CHANNELS/i);

    // Security edge-case: javascript: URL rejected without executing script
    await page.getByRole('button', { name: '+ INVITE', exact: true }).click();
    await page.getByRole('tab', { name: /ACCEPT INVITE/i }).click();
    await page.locator('#accept-token').fill('javascript:alert(1)#s9://fake');
    await page.getByRole('button', { name: /ACCEPT & OPEN CHANNEL/i }).click();
    await expect(page.locator('.error-banner')).toBeVisible();
    expect(dialogFired).toBe(false);

    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
