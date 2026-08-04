import type { Response } from '@playwright/test';

/**
 * Identity of a just-uploaded file, used to prove it really rode along in the
 * subsequent `ask` request.
 *
 * Do NOT check the shape of the request body (`"files":[{`): the composer may
 * send ids as plain strings, nest them, or rename the field — a shape check then
 * reports "the file never left the browser" while the screenshot clearly shows
 * it attached. Matching the concrete id (or, failing that, the filename) is both
 * stricter (it is THIS file, not a leftover attachment) and format-agnostic.
 */
export interface UploadedFile {
  id: string;
  name: string;
}

/** Pull id/name out of the bulk-upload response, whatever wrapper it uses. */
export async function uploadedFile(response: Response, fallbackName: string): Promise<UploadedFile> {
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  const record = firstRecord(json);
  return {
    id: String(record?.id ?? record?.file_id ?? ''),
    name: String(record?.name ?? fallbackName),
  };
}

function firstRecord(json: unknown): Record<string, unknown> | null {
  if (!json || typeof json !== 'object') return null;
  const withDetails = json as { details?: unknown };
  if (Array.isArray(withDetails.details) && withDetails.details.length > 0) {
    return withDetails.details[0] as Record<string, unknown>;
  }
  if (Array.isArray(json)) return (json[0] as Record<string, unknown> | undefined) ?? null;
  return json as Record<string, unknown>;
}

/**
 * Did the outgoing request body carry this file? Matches the upload id when the
 * backend returned one, otherwise the filename.
 */
export function bodyCarriesFile(body: string, file: UploadedFile): boolean {
  if (file.id && body.includes(file.id)) return true;
  return !!file.name && body.includes(file.name);
}
