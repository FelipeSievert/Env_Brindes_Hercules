import { cleanSpacing, recipientDocumentKey } from "../../supabase/functions/_shared/recipient-format.ts";
export {
  EMPTY_RECIPIENT_FIELD, recipientAddress, recipientDocument, recipientDocumentKey,
  recipientLocation, recipientPostalCode, recipientText, recipientUf,
} from "../../supabase/functions/_shared/recipient-format.ts";
import type { Destinatario } from "../types";
import { mapAuthorship } from "./authorship";

type RecipientFields = Pick<Destinatario, "nome" | "cpfCnpj" | "cep" | "endereco" | "numero" | "complemento" | "bairro" | "cidade" | "uf" | "categorias">;
export type RecipientImportRow = Pick<RecipientFields, "nome"> & Partial<RecipientFields> & { id?: string };

const alphabetic = new Intl.Collator("pt-BR", { sensitivity: "base" });

export function searchKey(value?: string | null): string {
  return cleanSpacing(value).normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

export function sortRecipients<T extends { nome: string; id?: string }>(recipients: T[]): T[] {
  return [...recipients].sort((a, b) =>
    alphabetic.compare(cleanSpacing(a.nome), cleanSpacing(b.nome)) || (a.id ?? "").localeCompare(b.id ?? "")
  );
}

export function mergeRecipients(current: Destinatario[], saved: Destinatario[]): Destinatario[] {
  const byId = new Map(current.map(recipient => [recipient.id, recipient]));
  for (const recipient of saved) byId.set(recipient.id, recipient);
  return sortRecipients([...byId.values()]);
}

export function recipientCategories(categories: string[]): string[] {
  return [...new Set(categories.map(cleanSpacing).filter(Boolean))];
}

export function listRecipientCategories(recipients: Destinatario[]): string[] {
  return recipientCategories(recipients.flatMap(recipient => recipient.categorias)).sort(alphabetic.compare);
}

export function recipientMatchesSearch(recipient: Destinatario, query: string): boolean {
  const term = searchKey(query);
  const document = recipientDocumentKey(term);
  return searchKey(recipient.nome).includes(term) || searchKey(recipient.cidade).includes(term)
    || (document.length > 0 && /[0-9]/.test(document) && recipientDocumentKey(recipient.cpfCnpj).includes(document));
}

export function toDbDestinatario(d: Partial<RecipientFields>) {
  return {
    nome: d.nome === undefined ? undefined : cleanSpacing(d.nome),
    cpf_cnpj: d.cpfCnpj?.trim(),
    cep: d.cep?.trim(),
    endereco: d.endereco === undefined ? undefined : cleanSpacing(d.endereco),
    numero: d.numero === undefined ? undefined : cleanSpacing(d.numero),
    complemento: d.complemento === undefined ? undefined : cleanSpacing(d.complemento),
    bairro: d.bairro === undefined ? undefined : cleanSpacing(d.bairro),
    cidade: d.cidade === undefined ? undefined : cleanSpacing(d.cidade),
    uf: d.uf === undefined ? undefined : d.uf.trim().replace(/^[a-z]{2}$/i, uf => uf.toUpperCase()),
    categorias: d.categorias === undefined ? undefined : recipientCategories(d.categorias),
  };
}

export function changedRecipientFields(draft: RecipientFields, original: RecipientFields): Partial<RecipientFields> {
  const { categorias, ...text } = draft;
  const changes: Partial<RecipientFields> = {};
  for (const key of Object.keys(text) as (keyof typeof text)[]) {
    if (text[key] !== original[key]) changes[key] = text[key];
  }
  if (categorias.length !== original.categorias.length || categorias.some((category, index) => category !== original.categorias[index])) {
    changes.categorias = categorias;
  }
  return changes;
}

export function mapDestinatario(row: Record<string, unknown>): Destinatario {
  const raw = row.categorias;
  const categorias = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string")
    : typeof raw === "string" && raw ? raw.replace(/^\{|\}$/g, "").split(",").map(s => s.trim().replace(/^"|"$/g, "")).filter(Boolean) : [];
  return {
    id: String(row.id ?? ""), nome: String(row.nome ?? ""), cpfCnpj: String(row.cpf_cnpj ?? ""),
    cep: String(row.cep ?? ""), endereco: String(row.endereco ?? ""), numero: String(row.numero ?? ""),
    complemento: String(row.complemento ?? ""), bairro: String(row.bairro ?? ""),
    cidade: String(row.cidade ?? ""), uf: String(row.uf ?? ""), categorias,
    aosCuidados: String(row.aos_cuidados ?? ""),
    ...mapAuthorship(row),
  };
}

export function declarationRecipient(row: Record<string, unknown>): Destinatario {
  const current = (row.destinatario as Record<string, unknown>) ?? {};
  const snapshot = row.destinatario_snapshot;
  if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) {
    const saved = snapshot as Record<string, unknown>;
    return mapDestinatario({ ...current, ...saved, id: row.destinatario_id ?? saved.id ?? current.id, aos_cuidados: saved.aos_cuidados ?? "" });
  }
  // Older documents without a snapshot must not acquire a newly edited A/C.
  return mapDestinatario({ ...current, aos_cuidados: "" });
}

/** A/C is filled separately for each new declaration, never inherited from a client. */
export function recipientForDeclaration(recipient: Destinatario): Destinatario {
  return { ...recipient, aosCuidados: "" };
}
