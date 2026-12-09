/** How much room a volume has, in bytes. */
export interface DiskSpace {
  used: number;
  free: number;
  capacity: number;
}

/** Whether an error is the browser saying its storage is full. */
export function isDiskFull(error: unknown): boolean {
  // By name rather than instanceof: an error from another frame has another DOMException
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

/** The site's real storage, as far as it can be read where this runs. */
export function browserStorage(): StorageManager | undefined {
  try {
    return typeof navigator !== "undefined" ? navigator.storage : undefined;
  } catch {
    return undefined;
  }
}

/** The whole site's usage and quota, as the browser reports them; null if it won't say. */
export async function estimateSpace(storage: Partial<Pick<StorageManager, "estimate">> | undefined): Promise<DiskSpace | null> {
  if (typeof storage?.estimate !== "function") return null;
  const { usage, quota } = await storage.estimate();
  if (typeof usage !== "number" || typeof quota !== "number") return null;
  return { used: usage, free: Math.max(0, quota - usage), capacity: quota };
}

/**
 * Asks the browser to keep the site's storage when the computer runs low on
 * space, rather than clearing it without asking. Chrome decides by itself
 * (sites people come back to get it); Firefox may ask the visitor. True when it's kept.
 */
export async function persistStorage(storage: Partial<Pick<StorageManager, "persisted" | "persist">> | undefined = browserStorage()): Promise<boolean> {
  try {
    if (typeof storage?.persisted !== "function" || typeof storage.persist !== "function") return false;
    return (await storage.persisted()) || (await storage.persist());
  } catch {
    return false;
  }
}
