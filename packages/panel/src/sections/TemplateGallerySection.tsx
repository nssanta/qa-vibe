import { useMemo, useState } from "react";
import { ApiError, getScenarioTemplates, takeScenarioTemplate } from "../api";
import { ApiErrorBanner } from "../components/Banner";
import { SkeletonRows } from "../components/Skeleton";
import { pushErrorToast, pushSuccessToast } from "../components/Toast";
import { useFetch, type Route } from "../hooks";
import { stepGlyph, stepTypeLabel } from "../steps";
import type { ScenarioTemplate } from "../types";
import "../styles/gallery.css";

/**
 * Секция «Галерея заготовок»: готовые ЦЕЛЫЕ тест-сценарии, сгруппированные по
 * категориям. Кнопка «Взять как свой» создаёт редактируемую custom-копию
 * (POST /scenario-templates/take) и открывает её в конструкторе.
 *
 * @param navigate Навигация панели (для перехода в конструктор после «взять»).
 */
export function TemplateGallerySection({
  navigate,
}: {
  navigate: (route: Route) => void;
}): JSX.Element {
  const { data, error, loading } = useFetch((signal) =>
    getScenarioTemplates(signal),
  );
  const [query, setQuery] = useState("");
  // id заготовки, которую сейчас «берём» — чтобы заблокировать её кнопку.
  const [taking, setTaking] = useState<string | null>(null);

  const templates = data?.templates ?? [];

  // Фильтр по названию/описанию/категории (регистронезависимо).
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return templates;
    return templates.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q),
    );
  }, [templates, query]);

  // Группировка по категории с сохранением порядка первого появления.
  const grouped = useMemo(() => {
    const map = new Map<string, ScenarioTemplate[]>();
    for (const t of filtered) {
      const list = map.get(t.category);
      if (list) list.push(t);
      else map.set(t.category, [t]);
    }
    return [...map.entries()];
  }, [filtered]);

  const take = async (tpl: ScenarioTemplate): Promise<void> => {
    setTaking(tpl.id);
    try {
      const res = await takeScenarioTemplate(tpl.id);
      pushSuccessToast("Заготовка добавлена в «Мои тесты» — открываю редактор");
      navigate({ name: "create", editId: res.scenario.id });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err);
      pushErrorToast(`Не удалось взять заготовку: ${msg}`);
    } finally {
      setTaking(null);
    }
  };

  return (
    <div className="page">
      <section
        className="panel-block"
        data-augmented-ui="tl-clip br-clip border"
      >
        <div className="panel-block__header">
          <h2>Галерея заготовок</h2>
          <span className="hint">
            универсальные — для любого сайта; domain-шаблоны — только для своего pack
          </span>
        </div>

        <input
          type="text"
          className="gallery__search"
          placeholder="Поиск заготовок по названию/категории…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {error !== null && <ApiErrorBanner error={error} />}

        {loading && <SkeletonRows rows={4} />}

        {!loading && error === null && grouped.length === 0 && (
          <div className="empty-state">
            <div className="empty-state__title">▸ Ничего не найдено</div>
            <div className="empty-state__hint">
              Измени запрос или очисти поиск.
            </div>
          </div>
        )}

        {grouped.map(([category, items]) => (
          <div className="gallery__group" key={category}>
            <div className="gallery__group-title">{category}</div>
            <div className="gallery__grid">
              {items.map((tpl) => (
                <article
                  className="gallery-card"
                  data-augmented-ui="tl-clip br-clip border"
                  key={tpl.id}
                >
                  <div className="gallery-card__head">
                    <h3 className="gallery-card__title">{tpl.title}</h3>
                    <span
                      className="gallery-card__badge"
                      title={
                        tpl.packId === "generic-web"
                          ? "Стартовая заготовка для любого web-проекта"
                          : `Шаблон подключённого pack: ${tpl.packId}`
                      }
                    >
                      {tpl.packId === "generic-web"
                        ? "◌ универсальный"
                        : `⌁ ${tpl.packId}`}
                    </span>
                    {tpl.requiresAuth && (
                      <span
                        className="gallery-card__badge"
                        title="Требует входа под аккаунтом"
                      >
                        🔒 логин
                      </span>
                    )}
                  </div>
                  <p className="gallery-card__desc">{tpl.description}</p>
                  {tpl.needsCustomization && (
                    <p className="gallery-card__notice">
                      Сначала открой как свой и замени пример пути, текста или
                      селектора под этот сайт.
                    </p>
                  )}
                  <div
                    className="gallery-card__steps"
                    title={tpl.steps.map((s) => stepTypeLabel(s.type)).join(" → ")}
                  >
                    {tpl.steps.map((s, i) => (
                      <span
                        className="gallery-card__glyph"
                        aria-hidden="true"
                        key={i}
                      >
                        {stepGlyph(s.type)}
                      </span>
                    ))}
                    <span className="gallery-card__count">
                      {tpl.steps.length} шаг(ов)
                    </span>
                  </div>
                  <div className="gallery-card__actions">
                    <button
                      type="button"
                      onClick={() => void take(tpl)}
                      disabled={taking !== null}
                    >
                      {taking === tpl.id ? "Беру…" : "Взять как свой →"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
