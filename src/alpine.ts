import Alpine from 'alpinejs';

let started = false;

/** Start Alpine once. Returns true when this call started it. */
export function ensureAlpine(): boolean {
  if (started) return false;
  started = true;
  Alpine.start();
  return true;
}

export { Alpine };

/** Mount a static .html template with an Alpine store. */
export function mountAlpinePage(
  container: HTMLElement,
  storeName: string,
  view: object,
  template: string,
): void {
  Alpine.store(storeName, view);
  container.innerHTML = template;
  ensureAlpine();
  Alpine.initTree(container);
}
