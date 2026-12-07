import { mountAlpinePage } from '../alpine';
import messageTemplate from './message.html?raw';

export function renderMessagePage(
  container: HTMLElement,
  title: string,
  body: string,
  back = false,
): void {
  mountAlpinePage(container, 'message', { title, body, back }, messageTemplate);
}
