import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { auth } from "../config";
import { HitlClient, HitlTimeoutError } from "../hitl/client";
import { fetchLoginCodeFromGrafana } from "../domains/maracuya/grafanaCode";

const run = promisify(execFile);

/**
 * Obtain the emailed verification code for `email` using the configured strategy.
 * Returns null when no code can be obtained (login tier then self-skips).
 * `grafana` reads the code from gateway logs via Grafana/Loki (see
 * ../domains/maracuya/grafanaCode.ts — maracuya-domain, not core) —
 * useful on stands without direct Mongo access (e.g. prod).
 */
export async function retrieveVerificationCode(
  email: string,
): Promise<string | null> {
  switch (auth.codeStrategy) {
    case "env":
      return auth.verificationCode || null;
    case "mongo":
      return retrieveFromMongo(email);
    case "hitl":
      return retrieveViaHitl(email);
    case "grafana":
      return fetchLoginCodeFromGrafana(email);
    case "none":
    default:
      return null;
  }
}

/**
 * Human-in-the-loop получение кода: создаёт HITL-промпт в control-plane и ждёт,
 * пока оператор введёт код с реального письма (через панель/бота). Нужен
 * `QA_CONTROL_URL` + внутренний секрет (`QA_INTERNAL_SECRET`/`INTERNAL_SECRET`) —
 * их прокидывает раннер в env прогона. Если они не заданы (локальный `playwright
 * test` без control-plane) — возвращаем null (тир self-skip), а не висим.
 */
async function retrieveViaHitl(email: string): Promise<string | null> {
  const controlUrl = (
    process.env.QA_CONTROL_URL ??
    process.env.CONTROL_URL ??
    ""
  ).trim();
  const secret = (
    process.env.QA_INTERNAL_SECRET ??
    process.env.INTERNAL_SECRET ??
    ""
  ).trim();
  if (controlUrl === "") return null;
  const runSeqRaw = (process.env.QA_RUN_SEQ ?? "").trim();
  const runSeq = runSeqRaw === "" ? undefined : Number(runSeqRaw);
  const hitl = new HitlClient(controlUrl, secret);
  try {
    const code = await hitl.request(
      "otp-email",
      `Введите код из письма для входа: ${email}`,
      { ...(runSeq !== undefined && !Number.isNaN(runSeq) ? { runSeq } : {}) },
    );
    return code.trim() || null;
  } catch (err) {
    if (err instanceof HitlTimeoutError) return null;
    throw err;
  }
}

/**
 * Read `verification_code` for the user from MongoDB via `mongosh`.
 * E2E_MONGO_URI must point at a reachable mongo (e.g. an SSH-tunnelled prod, or a
 * local dev mongo). Requires `mongosh` on PATH.
 */
async function retrieveFromMongo(email: string): Promise<string | null> {
  if (!auth.mongoUri)
    throw new Error("E2E_CODE_STRATEGY=mongo but E2E_MONGO_URI is empty");
  const script =
    `const u = db.getSiblingDB('users_db').users.findOne(` +
    `{ email: ${JSON.stringify(email)} }, { verification_code: 1 });` +
    `print(u && u.verification_code ? u.verification_code : '');`;
  try {
    const { stdout } = await run(
      "mongosh",
      [auth.mongoUri, "--quiet", "--eval", script],
      {
        timeout: 15_000,
      },
    );
    const code = stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
    return code || null;
  } catch (err) {
    throw new Error(`mongo code retrieval failed: ${(err as Error).message}`);
  }
}
