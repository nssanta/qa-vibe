/** Instructions only: the CLI opens a browser locally and never uploads to Vault. */
export function LocalSessionCaptureGuide(): JSX.Element {
  return (
    <div className="acc-wizard-stage">
      <p className="modal__body">
        На машине с установленным браузером запусти из корня репозитория,
        заменив адрес на страницу входа своей тестовой цели:
      </p>
      <pre className="acc-guide__cmd">
        {
          'QA_CAPTURE_URL="https://your-app.example/login" QA_CAPTURE_OUT=".auth/session.json" npm run auth:capture --workspace @qa/e2e'
        }
      </pre>
      <ol className="acc-guide__steps">
        <li>
          В открывшемся видимом браузере войди вручную обычным способом сайта.
        </li>
        <li>
          Проверь, что выбран нужный тестовый аккаунт, затем введи SAVE и нажми
          Enter в терминале для сохранения.
        </li>
        <li>
          Локальный файл storageState импортируй через «Импорт cookie /
          storageState», выбрав нужные проект, окружение и аккаунт.
        </li>
      </ol>
      <p className="hint">
        CLI сохраняет только локальный файл; автоматической отправки в Vault
        нет. Храни файл как секрет и не добавляй его в Git. Для отмены используй
        Ctrl+C.
      </p>
      <p className="hint">
        Адрес: QA_CAPTURE_URL, затем E2E_BASE_URL или WEB_URL. Путь:
        QA_CAPTURE_OUT, по умолчанию .auth/session.json. Необязательные
        QA_CAPTURE_READY_SELECTOR и QA_CAPTURE_TIMEOUT_MS задают ожидание
        видимого элемента перед ручным подтверждением.
      </p>
    </div>
  );
}
