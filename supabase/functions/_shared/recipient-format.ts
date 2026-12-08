export const EMPTY_RECIPIENT_FIELD = "—";

export function cleanSpacing(value?: string | null): string {
  return value?.trim().replace(/\s+/gu, " ") ?? "";
}

export function recipientDocumentKey(value: string): string {
  return value.replace(/[.\s/-]/g, "").toUpperCase();
}

export function recipientText(value?: string | null): string {
  return cleanSpacing(value) || EMPTY_RECIPIENT_FIELD;
}

export function recipientUf(value?: string): string {
  const uf = recipientText(value);
  return /^[a-z]{2}$/i.test(uf) ? uf.toUpperCase() : uf;
}

export function recipientLocation(city?: string, state?: string): string {
  return [cleanSpacing(city), cleanSpacing(state) ? recipientUf(state) : ""].filter(Boolean).join("/") || EMPTY_RECIPIENT_FIELD;
}

function addressPart(value?: string | null): string {
  const text = cleanSpacing(value);
  return /^[,;./\s–—-]+$/u.test(text) ? "" : text;
}

export function recipientAddress(street?: string | null, number?: string | null, complement?: string | null): string {
  const line = [addressPart(street), addressPart(number)].filter(Boolean).join(", ");
  return [line, addressPart(complement)].filter(Boolean).join(" – ") || EMPTY_RECIPIENT_FIELD;
}

export function recipientDocument(value?: string): string {
  const text = recipientText(value);
  const document = recipientDocumentKey(text);
  if (/^\d{11}$/.test(document)) return document.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  if (/^[A-Z0-9]{12}\d{2}$/.test(document)) {
    return document.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, "$1.$2.$3/$4-$5");
  }
  return text;
}

export function recipientPostalCode(value?: string): string {
  const text = recipientText(value);
  return text.replace(/^(\d{5})[ -]?(\d{3})$/, "$1-$2");
}
