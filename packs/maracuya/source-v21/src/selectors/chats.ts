import { type Page, type Locator, expect } from '@playwright/test';
import { urls } from '../config';
import { apiGet, apiPost, apiDelete } from '../inPageApi';
import { WebApp } from './web';

/**
 * Page object списка чатов в сайдбаре + API-хелперы к чатам.
 *
 * Раньше этот блок локаторов дословно копировался в chat-copy / chat-delete /
 * chat-pin / chat-rename / chat-search-authed. Волна проверок от тестировщика
 * (2026-08-04) добавила ещё четыре теста на те же строки сайдбара, и шестая
 * копия была бы уже нечестной, поэтому набор локаторов вынесен сюда — по
 * образцу src/selectors/folders.ts.
 *
 * ⚠ Старые спеки (chat-copy, chat-rename, chat-search-authed, chat-long-title)
 * оставлены на своих локальных копиях НАМЕРЕННО: они зелёные, гоняются против
 * живого прода, и переписывать их только ради единообразия — риск без выгоды.
 * Миграция — отдельной волной, когда какой-то из них придётся править по делу.
 *
 * Про область поиска: сайдбар держит смонтированными ВСЕ ТРИ вкладки
 * (Чаты / Агенты / Папки), и строка чата делит класс `.mc-srow` со строками
 * агентов и папок. У панели чатов, в отличие от папок, свой якорь есть —
 * `[data-sidebar-panel="chats"]` (chat-sidebar.tsx), поэтому все локаторы ниже
 * привязаны к нему.
 */

/** Префикс всех чатов, которые создаёт набор, — по нему работает уборка. */
export const CHAT_PREFIX = 'e2e-chat-';

/** Имя чата, с которым не столкнётся ни другой тест, ни живой чат человека. */
export function uniqueChatName(tag: string): string {
  return `${CHAT_PREFIX}${tag}-${Date.now()}`;
}

export interface ConversationItem {
  conversation_id: string;
  topic?: string;
  is_pinned?: boolean;
  pin_order?: number;
}

interface BotListItem {
  id: string;
  name?: unknown;
  image?: string;
  visibility?: string;
}

/** `GET /conversations` в разных сборках отдаёт то массив, то `{conversations: []}`. */
function conversationList(json: unknown): ConversationItem[] {
  if (Array.isArray(json)) return json as ConversationItem[];
  const wrapped = json as { conversations?: ConversationItem[]; items?: ConversationItem[] } | null;
  return wrapped?.conversations ?? wrapped?.items ?? [];
}

/** Чаты аккаунта — через аутентифицированную сессию самой страницы. */
export async function listConversations(page: Page): Promise<ConversationItem[]> {
  const res = await apiGet(page, `${urls.api}/conversations?page=1&page_size=100`);
  return conversationList(res.json);
}

/**
 * Создать чат БЕЗ единой генерации: `POST /conversations` тем же payload'ом,
 * которым это делает продукт (lib/virtualNewChat.ts materializeVirtualNewChat).
 *
 * Зачем: половине новых проверок чат нужен только как строка в списке (порядок
 * закреплённых, удаление, «Удаленный агент»), а платить за них реальным ответом
 * модели — это и деньги, и минуты прогона. Проверено на живом проде 2026-08-04:
 * созданный так чат СРАЗУ даёт видимую строку в сайдбаре и открывается кликом
 * (старая пометка в chat-pin.spec.ts «чат без сообщений не даёт стабильной
 * строки» относилась к чату, заведённому через UI, и на прод-сборке от 03.08
 * больше не воспроизводится).
 *
 * `user_id` читается из localStorage["userStore"] — там же, где его берёт сам
 * продукт; без него бэкенд возвращает 422.
 *
 * ⚠ ОБЯЗАТЕЛЬНО после создания вызвать `refreshChatList(page)`. Чат заведён мимо
 * интерфейса, и открытая страница о нём не знает: список чатов подтягивается
 * запросом при загрузке, а ни вебсокета, ни поллинга у сайдбара нет. Без
 * обновления страницы строка не появится вообще — на этом упали первые версии
 * тестов порядка пинов и удаления чата (2026-08-04).
 *
 * @param page страница с активной сессией пользователя
 * @param topic имя чата (делать через `uniqueChatName`)
 * @param bots чем отвечает чат; по умолчанию — первая модель из `GET /bots/list`
 * @returns conversation_id созданного чата
 */
export async function createChatViaApi(
  page: Page,
  topic: string,
  bots?: { id: string; image?: string; name?: unknown }[],
): Promise<string> {
  const userId = await page.evaluate(() => {
    try {
      const raw = localStorage.getItem('userStore');
      return raw ? ((JSON.parse(raw)?.state?.user?.id as string | undefined) ?? null) : null;
    } catch {
      return null;
    }
  });
  expect(userId, 'user_id должен читаться из localStorage["userStore"] — без него POST /conversations даёт 422').toBeTruthy();

  let chatBots = bots;
  if (!chatBots?.length) {
    const res = await apiGet(page, `${urls.api}/bots/list?page=1&page_size=50`);
    const all = (Array.isArray(res.json) ? res.json : ((res.json as { bots?: BotListItem[] })?.bots ?? [])) as BotListItem[];
    const model: BotListItem | undefined = all.find((b) => b.visibility === 'model') ?? all[0];
    if (!model) throw new Error('в аккаунте нет ни одной модели — новый чат создать нечем');
    chatBots = [{ id: model.id, image: model.image ?? '', name: model.name }];
  }

  const created = await apiPost<{ conversation_id?: string }>(page, `${urls.api}/conversations`, {
    avatar_url: chatBots[0]?.image ?? '',
    bots: chatBots.map((b) => ({ id: b.id, image: b.image ?? '', name: b.name })),
    invited_users: [],
    is_pinned: false,
    user_id: userId,
    topic,
  });
  expect(created.ok, `POST /conversations должен создать чат, а вернул ${created.status}`).toBeTruthy();
  const id = created.json?.conversation_id;
  expect(id, 'ответ POST /conversations должен содержать conversation_id').toBeTruthy();
  return id as string;
}

/**
 * Показать в сайдбаре чаты, заведённые через API.
 *
 * Продукт подтягивает список чатов запросом при загрузке страницы и сам его не
 * переспрашивает, поэтому чат, созданный мимо интерфейса (`createChatViaApi`),
 * в уже открытом сайдбаре не появляется. Перезагрузка — единственный честный
 * способ увидеть его так, как увидел бы человек, открывший приложение.
 * Проверено на живом проде 2026-08-04.
 */
export async function refreshChatList(page: Page): Promise<void> {
  const app = new WebApp(page);
  await app.robustGoto('/chat?tab=chats');
  await app.waitForChatReady();
  await app.ensureChatsTab();
}

/** Удалить чат по id. Best-effort: уборка не должна валить тест. */
export async function deleteChatViaApi(page: Page, conversationId: string): Promise<boolean> {
  const res = await apiDelete(page, `${urls.api}/conversations/${conversationId}`).catch(() => null);
  return Boolean(res?.ok);
}

/**
 * Подмести чаты, оставшиеся от ПРЕРВАННОГО прогона (Ctrl-C, падение), чтобы
 * прод не зарастал мусором.
 *
 * Ограничение по возрасту — то же, что у `deleteStaleFolders`: имя из
 * `uniqueChatName()` кончается штампом `Date.now()`, поэтому чат моложе
 * `maxAgeMs` считается принадлежащим тесту, который идёт ПРЯМО СЕЙЧАС (возможно,
 * в другом воркере — `fullyParallel`, один и тот же аккаунт), и его не трогаем.
 * @returns сколько чатов удалено
 */
export async function deleteStaleChats(page: Page, maxAgeMs = 30 * 60 * 1000): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  let deleted = 0;
  for (const chat of (await listConversations(page).catch(() => [])).filter((c) =>
    (c.topic ?? '').startsWith(CHAT_PREFIX),
  )) {
    const stamp = Number((chat.topic ?? '').split('-').pop());
    if (!Number.isFinite(stamp) || stamp >= cutoff) continue;
    if (await deleteChatViaApi(page, chat.conversation_id)) deleted += 1;
  }
  return deleted;
}

export class ChatList {
  constructor(private readonly page: Page) {}

  /** Все строки списка чатов, сверху вниз. */
  rows(): Locator {
    return this.page.locator('[data-sidebar-panel="chats"] .mc-srow');
  }

  row(title: string | RegExp): Locator {
    return this.rows().filter({ hasText: title });
  }

  /** Строка открытого чата (`.mc-srow.is-active`, ChatItem.tsx). */
  activeRow(): Locator {
    return this.page.locator('[data-sidebar-panel="chats"] .mc-srow.is-active');
  }

  /**
   * Имена строк в том порядке, в котором они отрисованы — единственный
   * проверенный способ смотреть ПОРЯДОК списка (тот же приём, что в
   * FoldersPanel.visibleRowNames). Закреплённые и обычные чаты продукт рендерит
   * двумя списками внутри одной панели, поэтому DOM-порядок и есть порядок,
   * который видит человек.
   */
  async visibleRowNames(): Promise<string[]> {
    const titles = this.page.locator('[data-sidebar-panel="chats"] .mc-srow:visible .mc-srow-title');
    return (await titles.allInnerTexts()).map((t) => t.trim());
  }

  /** Открыть чат кликом по строке (прямой переход по /chat/<id> чат не открывает). */
  async open(title: string | RegExp): Promise<void> {
    const row = this.row(title).first();
    await expect(row, `чат "${title}" должен быть в списке`).toBeVisible({ timeout: 20_000 });
    await row.click();
    await expect(
      this.activeRow().filter({ hasText: title }).first(),
      `чат "${title}" должен стать активным после клика`,
    ).toBeVisible({ timeout: 20_000 });
  }

  /**
   * Открыть меню строки. `aria-label="Menu"` в продукте — жёстко английский
   * (ChatItem.tsx), от языка интерфейса не зависит. Hover перед кликом нужен:
   * на десктопе кнопка «…» появляется по наведению.
   */
  async openMenu(title: string | RegExp): Promise<void> {
    const row = this.row(title).first();
    await expect(row, `чат "${title}" должен быть в списке`).toBeVisible({ timeout: 20_000 });
    await row.hover();
    await row.getByRole('button', { name: 'Menu' }).click();
  }

  menuItem(label: string | RegExp): Locator {
    return this.page.locator('.mc-menu-item').filter({ hasText: label }).filter({ visible: true }).first();
  }

  /** Подтверждение удаления в модалке (последняя «Удалить» на странице). */
  deleteConfirmButton(): Locator {
    return this.page.getByRole('button', { name: 'Удалить', exact: true }).last();
  }

  async deleteChat(title: string | RegExp): Promise<void> {
    await this.openMenu(title);
    await this.menuItem('Удалить').click();
    await this.deleteConfirmButton().click();
  }

  /**
   * Закреплён ли чат — по иконке в строке: `svg.lucide-pin` рендерится только
   * при `chat.is_pinned` (ChatItem.tsx), открывать меню ради этого не нужно.
   */
  async isPinned(title: string | RegExp): Promise<boolean> {
    return (await this.row(title).locator('svg.lucide-pin').count()) > 0;
  }

  /** Переключить закрепление через меню строки (метка пункта флипается). */
  async togglePin(title: string | RegExp): Promise<void> {
    await this.openMenu(title);
    const pin = this.menuItem('Закрепить этот чат');
    if (await pin.isVisible().catch(() => false)) {
      await pin.click();
    } else {
      await this.menuItem('Открепить этот чат').click();
    }
  }
}
