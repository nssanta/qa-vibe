import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { LlmConnection, LlmModel, LlmRoute } from "../api/llm";

export interface LlmModelOption {
  connectionId: string;
  model: LlmModel;
}

function optionKey(option: LlmModelOption): string {
  return `${option.connectionId}:${option.model.modelId}`;
}

export function LlmModelPickerModal({
  options,
  connections,
  selected,
  title = "Выберите модель",
  onClose,
  onSelect,
  onManual,
}: {
  options: LlmModelOption[];
  connections: LlmConnection[];
  selected?: LlmRoute;
  title?: string;
  onClose: () => void;
  onSelect: (route: LlmRoute) => void;
  onManual: (connectionId: string, modelId: string) => Promise<void>;
}): JSX.Element {
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualId, setManualId] = useState("");
  const [manualConnectionId, setManualConnectionId] = useState(
    connections.find((connection) => connection.enabled)?.id ?? "",
  );
  const [addingManual, setAddingManual] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const connectionNames = useMemo(
    () =>
      new Map(
        connections.map((connection) => [connection.id, connection.name]),
      ),
    [connections],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return options
      .filter(({ connectionId, model }) => {
        if (freeOnly && model.free !== true) return false;
        const connectionName = connectionNames.get(connectionId) ?? "";
        return (
          needle === "" ||
          model.name.toLocaleLowerCase().includes(needle) ||
          model.modelId.toLocaleLowerCase().includes(needle) ||
          connectionName.toLocaleLowerCase().includes(needle)
        );
      })
      .sort((a, b) => {
        if (a.model.free !== b.model.free) return a.model.free ? -1 : 1;
        return a.model.name.localeCompare(b.model.name);
      });
  }, [connectionNames, freeOnly, options, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, freeOnly]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const choose = (option: LlmModelOption | undefined): void => {
    if (option === undefined) return;
    onSelect({
      connectionId: option.connectionId,
      modelId: option.model.modelId,
    });
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(filtered.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(filtered[activeIndex]);
    }
  };

  const addManual = async (): Promise<void> => {
    if (!manualConnectionId || !manualId.trim() || addingManual) return;
    setAddingManual(true);
    try {
      await onManual(manualConnectionId, manualId.trim());
      onSelect({
        connectionId: manualConnectionId,
        modelId: manualId.trim(),
      });
    } finally {
      setAddingManual(false);
    }
  };

  return createPortal(
    <div
      className="modal-scrim llm-catalog-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="modal llm-catalog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="llm-catalog-title"
        data-augmented-ui="tl-clip br-clip border"
      >
        <header className="llm-catalog__header">
          <div>
            <h2 id="llm-catalog-title">{title}</h2>
            <p>
              Бесплатные модели показаны первыми. Поиск работает по всему
              каталогу.
            </p>
          </div>
          <button
            type="button"
            className="modal__btn-ghost"
            aria-label="Закрыть каталог"
            onClick={onClose}
          >
            Закрыть
          </button>
        </header>

        <div className="llm-catalog__toolbar">
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={
              filtered[activeIndex] !== undefined
                ? `${listId}-${activeIndex}`
                : undefined
            }
            value={query}
            placeholder="Например: openrouter/free, Gemini или Qwen"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
          />
          <label className="llm-catalog__free">
            <input
              type="checkbox"
              checked={freeOnly}
              onChange={(event) => setFreeOnly(event.target.checked)}
            />
            Только FREE
          </label>
        </div>

        <div className="llm-catalog__meta">
          Найдено {filtered.length} из {options.length}
        </div>
        <div id={listId} className="llm-catalog__list" role="listbox">
          {filtered.length === 0 ? (
            <div className="llm-catalog__empty">
              Ничего не найдено. Измените запрос или добавьте точный ID вручную.
            </div>
          ) : (
            filtered.map((option, index) => {
              const isSelected =
                selected?.connectionId === option.connectionId &&
                selected.modelId === option.model.modelId;
              return (
                <button
                  id={`${listId}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`llm-catalog__option${
                    index === activeIndex ? " is-active" : ""
                  }${isSelected ? " is-selected" : ""}`}
                  key={optionKey(option)}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(option)}
                >
                  <span className="llm-catalog__model">
                    <strong>{option.model.name}</strong>
                    <code>{option.model.modelId}</code>
                  </span>
                  <span className="llm-catalog__badges">
                    <small>{connectionNames.get(option.connectionId)}</small>
                    {option.model.modelId === "openrouter/free" && (
                      <em>AUTO</em>
                    )}
                    {option.model.free === true && <em>FREE</em>}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <footer className="llm-catalog__footer">
          {manualOpen ? (
            <div className="llm-catalog__manual">
              {connections.filter((connection) => connection.enabled).length >
                1 && (
                <select
                  aria-label="Подключение для ручной модели"
                  value={manualConnectionId}
                  onChange={(event) =>
                    setManualConnectionId(event.target.value)
                  }
                >
                  {connections
                    .filter((connection) => connection.enabled)
                    .map((connection) => (
                      <option key={connection.id} value={connection.id}>
                        {connection.name}
                      </option>
                    ))}
                </select>
              )}
              <input
                value={manualId}
                placeholder="Точный ID модели"
                onChange={(event) => setManualId(event.target.value)}
              />
              <button
                type="button"
                className="btn btn--primary"
                disabled={
                  !manualConnectionId || !manualId.trim() || addingManual
                }
                onClick={() => void addManual()}
              >
                {addingManual ? "Добавляю…" : "Добавить"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="link-button"
              onClick={() => setManualOpen(true)}
            >
              Не нашли модель? Добавить точный ID
            </button>
          )}
        </footer>
      </section>
    </div>,
    document.body,
  );
}
