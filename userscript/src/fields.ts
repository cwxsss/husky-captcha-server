export type TextField = HTMLInputElement | HTMLTextAreaElement;

export function usableField(node: EventTarget | null): node is TextField {
  return (
    (node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement &&
        ['text', 'search', 'tel', 'url', 'email', 'number'].includes(node.type))) &&
    node.isConnected &&
    node.ownerDocument === document &&
    !node.readOnly &&
    !node.matches(':disabled')
  );
}

export function fillField(field: TextField, value: string, focus = true) {
  if (!value || !usableField(field)) return false;
  try {
    // Use the native setter so controlled fields detect the subsequent input event.
    const prototype =
      field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (!setValue) return false;
    const previous = field.value;
    setValue.call(field, value);
    if (field.value !== value) {
      setValue.call(field, previous);
      return false;
    }
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    if (!usableField(field) || field.value !== value) return false;
    if (focus) field.focus();
    return true;
  } catch {
    return false;
  }
}
