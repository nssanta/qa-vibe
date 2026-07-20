/**
 * Page-object слой (ООП): страницы агрегируют переиспользуемые компоненты.
 *
 * Использование в новых тестах:
 *   const chat = new ChatPage(page);
 *   await chat.open();
 *   await chat.composer.send("Привет");
 *   await expect(chat.messages.last()).toContainText(...);
 *
 * Легаси-фасад `WebApp` (src/selectors/web.ts) делегирует сюда и сохранён для
 * старых тестов; новые тесты пишем на страницах/компонентах напрямую.
 */
export { BasePage } from "./BasePage";
export { ChatPage } from "./ChatPage";
export { LoginPage, SOCIAL_PROVIDERS } from "./LoginPage";
export { SettingsPage } from "./SettingsPage";
export { Composer } from "./components/Composer";
export { AttachmentPicker } from "./components/AttachmentPicker";
export { Sidebar } from "./components/Sidebar";
export { MessageList } from "./components/MessageList";
export { ModelSwitcher } from "./components/ModelSwitcher";
export { AgentsPanel } from "./components/AgentsPanel";
export { BillingPanel } from "./components/BillingPanel";
