type ToastKind = 'info' | 'success' | 'error';

interface DialogOptions {
  title: string;
  message: string;
  kicker?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  field?: {
    label: string;
    type?: 'text' | 'number';
    value?: string | number;
    min?: number;
    max?: number;
  };
}

let activeDialog: { resolve: (confirmed: boolean) => void } | null = null;

const dialog = document.querySelector<HTMLDialogElement>('#appDialog')!;
const dialogKicker = dialog.querySelector<HTMLElement>('[data-dialog-kicker]')!;
const dialogTitle = dialog.querySelector<HTMLElement>('[data-dialog-title]')!;
const dialogMessage = dialog.querySelector<HTMLElement>('[data-dialog-message]')!;
const dialogField = dialog.querySelector<HTMLElement>('[data-dialog-field]')!;
const dialogLabel = dialog.querySelector<HTMLElement>('[data-dialog-label]')!;
const dialogInput = dialog.querySelector<HTMLInputElement>('[data-dialog-input]')!;
const confirmButton = dialog.querySelector<HTMLButtonElement>('[data-dialog-confirm]')!;
const cancelButton = dialog.querySelector<HTMLButtonElement>('[data-dialog-cancel]')!;
const toastStack = document.querySelector<HTMLElement>('#toastStack')!;

dialog.addEventListener('close', () => {
  const current = activeDialog;
  activeDialog = null;
  if (!current) return;
  current.resolve(dialog.returnValue === 'confirm');
});

dialog.addEventListener('cancel', () => {
  // Native dialog cancellation resolves through the close event.
  dialog.returnValue = 'cancel';
});

cancelButton.addEventListener('click', () => {
  dialog.close('cancel');
});

function openDialog(options: DialogOptions): Promise<boolean> {
  if (activeDialog) dialog.close('cancel');

  dialogKicker.textContent = options.kicker ?? '';
  dialogKicker.hidden = !options.kicker;
  dialogTitle.textContent = options.title;
  dialogMessage.textContent = options.message;
  confirmButton.textContent = options.confirmLabel ?? 'Confirm';
  cancelButton.textContent = options.cancelLabel ?? 'Cancel';
  confirmButton.classList.toggle('btn-danger', options.tone === 'danger');
  confirmButton.classList.toggle('btn-primary', options.tone !== 'danger');

  const field = options.field;
  dialogField.hidden = !field;
  if (field) {
    dialogLabel.textContent = field.label;
    dialogInput.type = field.type ?? 'text';
    dialogInput.value = String(field.value ?? '');
    dialogInput.min = field.min == null ? '' : String(field.min);
    dialogInput.max = field.max == null ? '' : String(field.max);
    dialogInput.required = true;
    dialogInput.setAttribute('inputmode', field.type === 'number' ? 'numeric' : 'text');
  } else {
    dialogInput.value = '';
    dialogInput.required = false;
    dialogInput.type = 'text';
    dialogInput.min = '';
    dialogInput.max = '';
  }

  dialog.returnValue = '';
  return new Promise<boolean>((resolve) => {
    activeDialog = { resolve };
    dialog.showModal();
    if (field) {
      dialogInput.focus();
      dialogInput.select();
    } else {
      cancelButton.focus();
    }
  });
}

export async function confirmDialog(options: DialogOptions): Promise<boolean> {
  return openDialog(options);
}

export async function promptDialog(
  options: DialogOptions & { field: NonNullable<DialogOptions['field']> },
): Promise<string | null> {
  const confirmed = await openDialog(options);
  if (!confirmed) return null;
  return dialogInput.value.trim();
}

export function showToast(message: string, kind: ToastKind = 'info', timeoutMs?: number): void {
  const toast = document.createElement('div');
  toast.className = `toast toast-${kind}`;
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  toastStack.append(toast);

  while (toastStack.children.length > 4) toastStack.firstElementChild?.remove();

  requestAnimationFrame(() => toast.classList.add('is-visible'));
  const timeout = timeoutMs ?? (kind === 'error' ? 7000 : 4500);
  window.setTimeout(() => {
    toast.classList.remove('is-visible');
    window.setTimeout(() => toast.remove(), 220);
  }, timeout);
}
