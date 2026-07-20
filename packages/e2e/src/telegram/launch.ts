// Fabricated Telegram Mini App launch parameters. The signature is NOT valid, so
// the backend will reject POST /users/miniapp/auth — that is expected. These params
// exist only to satisfy the client-side "am I inside Telegram?" check so the app
// boots its landing UI instead of redirecting to t.me/<bot>.

export interface FakeLaunch {
  initDataRaw: string;
  initDataUnsafe: Record<string, unknown>;
  hash: string;
}

export function buildFakeLaunch(): FakeLaunch {
  const user = {
    id: 99_000_001,
    first_name: "E2E",
    last_name: "Tester",
    username: "e2e_tester",
    language_code: "ru",
    is_premium: false,
  };
  const authDate = Math.floor(Date.now() / 1000);
  const params = new URLSearchParams();
  params.set("user", JSON.stringify(user));
  params.set("auth_date", String(authDate));
  params.set("signature", "e2e-invalid-signature");
  params.set("hash", "0".repeat(64));
  const initDataRaw = params.toString();

  const hash =
    `tgWebAppData=${encodeURIComponent(initDataRaw)}` +
    `&tgWebAppVersion=7.10&tgWebAppPlatform=web&tgWebAppThemeParams=%7B%7D`;

  return {
    initDataRaw,
    initDataUnsafe: { user, auth_date: authDate, hash: "0".repeat(64) },
    hash,
  };
}

/**
 * Init script (runs before any page script) that plants a no-op window.Telegram.WebApp
 * stub. `telegram-web-app.js` from telegram.org may overwrite parts of this, but the
 * URL-hash launch params remain the authoritative source the app reads.
 */
export function telegramStubScript(launch: FakeLaunch): string {
  return `
    (() => {
      const noop = () => {};
      const wa = {
        initData: ${JSON.stringify(launch.initDataRaw)},
        initDataUnsafe: ${JSON.stringify(launch.initDataUnsafe)},
        version: '7.10',
        platform: 'web',
        colorScheme: 'light',
        themeParams: {},
        isExpanded: true,
        viewportHeight: 800,
        viewportStableHeight: 800,
        safeAreaInset: { top: 0, right: 0, bottom: 0, left: 0 },
        contentSafeAreaInset: { top: 0, right: 0, bottom: 0, left: 0 },
        ready: noop, expand: noop, close: noop,
        requestFullscreen: noop, lockOrientation: noop,
        disableVerticalSwipes: noop, enableVerticalSwipes: noop,
        disableClosingConfirmation: noop, enableClosingConfirmation: noop,
        setHeaderColor: noop, setBackgroundColor: noop,
        isVersionAtLeast: () => true,
        onEvent: noop, offEvent: noop, sendData: noop,
        BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
        MainButton: { show: noop, hide: noop, onClick: noop, offClick: noop, setText: noop, setParams: noop },
        HapticFeedback: { impactOccurred: noop, notificationOccurred: noop, selectionChanged: noop },
      };
      try { Object.defineProperty(window, 'Telegram', { value: { WebApp: wa }, configurable: true, writable: true }); }
      catch { window.Telegram = { WebApp: wa }; }
      window.TelegramWebviewProxy = { postEvent: noop };
    })();
  `;
}
