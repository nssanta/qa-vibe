import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
// Самохостинг шрифтов (без CDN, всё в бандл): JetBrains Mono — единственный
// шрифт всего интерфейса (арт-дирекция «Фосфор»). Обязательно cyrillic-subset
// на всех начертаниях, иначе кириллица падает в фолбэк и характер рассыпается.
import "@fontsource/jetbrains-mono/cyrillic-400.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/cyrillic-500.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/cyrillic-700.css";
import "@fontsource/jetbrains-mono/latin-700.css";
// augmented-ui (MIT, чистый CSS) — «дорогие» терминальные фаски-рамки на
// ключевых поверхностях. Подключаем ДО styles.css, чтобы наш слой мог
// переопределять его токены (--aug-*) и цвета рамок под темы. Рамка рисуется
// на ::after элемента, инлей — на ::before; мы используем только border(::after),
// поэтому наши собственные ::before-акценты (кромка стат-карточки) не конфликтуют.
import "augmented-ui/augmented-ui.min.css";
import "./styles.css";
import "./styles/product-polish.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("#root не найден в index.html");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
