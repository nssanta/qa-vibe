/** Managed runs execute one browser profile; a CLI matrix is not implemented. */
export const MANAGED_PLATFORMS_ERROR =
  "Managed runs do not support a platforms matrix. Choose one browser profile or browserState engine/device, or create separate runs.";

export function managedPlatformsError(value: unknown): string | null {
  if (value === undefined || (typeof value === "string" && !value.trim()))
    return null;
  return MANAGED_PLATFORMS_ERROR;
}

export function assertManagedPlatforms(value: unknown): void {
  const error = managedPlatformsError(value);
  if (error) throw new Error(error);
}
