import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { CatalogResult, Pm3Event } from "./types";

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauri()) {
    throw new Error(
      "Это окно открыто в обычном браузере. Запустите приложение через `npm run tauri dev`.",
    );
  }
  return invoke<T>(command, args);
}

export async function onPm3Event(
  handler: (event: Pm3Event) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<Pm3Event>("pm3-event", (event) => handler(event.payload));
}

export async function onOperationsUpdated(
  handler: () => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen("operations-updated", () => handler());
}

export async function onCatalogUpdated(
  handler: (catalog: CatalogResult) => void,
): Promise<UnlistenFn> {
  if (!isTauri()) return () => undefined;
  return listen<CatalogResult>("catalog-updated", (event) =>
    handler(event.payload),
  );
}
