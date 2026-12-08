import { searchKey, recipientCategories, sortRecipients } from "./recipient";
import type { Destinatario } from "../types";

const aliases = {
  nome: ["nome", "name", "razao social", "nome completo", "nome completo / razao social"],
  cpfCnpj: ["cpf/cnpj", "cpf / cnpj", "cpf_cnpj", "cpf cnpj", "cpf", "cnpj", "documento"],
  cep: ["cep"],
  endereco: ["endereco", "address", "rua", "logradouro"],
  numero: ["numero", "num", "nº"],
  complemento: ["complemento", "comp"],
  bairro: ["bairro", "district"],
  cidade: ["cidade", "city"],
  uf: ["uf", "estado", "state"],
  categorias: ["categorias", "categoria", "category", "tipo"],
};

export function parseRecipientCategories(text: string): string[] {
  return recipientCategories(text.split(/[,;|\n]/));
}

export async function readRecipientFile(file: File): Promise<Omit<Destinatario, "id">[]> {
  let rows: (string | number | boolean | Date | null)[][];
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    rows = await readSheet(file, 1);
  } else if (/\.(csv|txt)$/i.test(file.name)) {
    const { default: Papa } = await import("papaparse");
    const bytes = await file.arrayBuffer();
    let text = new TextDecoder("utf-8").decode(bytes);
    if (text.includes("\uFFFD")) text = new TextDecoder("windows-1252").decode(bytes);
    const csv = Papa.parse<string[]>(text, { skipEmptyLines: "greedy", delimitersToGuess: [",", ";", "\t"] });
    if (csv.errors.some(error => error.code !== "UndetectableDelimiter")) {
      throw new Error("O CSV contém linhas com aspas inválidas. Confira o arquivo e tente novamente.");
    }
    rows = csv.data;
  } else {
    throw new Error("Selecione um arquivo CSV ou Excel (.xlsx).");
  }

  const [first, ...data] = rows.filter(row => row.some(cell => cell !== null && String(cell).trim()));
  if (!first || !data.length) throw new Error("Arquivo sem dados.");
  const headers = first.map(cell => searchKey(String(cell ?? "")));
  const column = (field: keyof typeof aliases) => headers.findIndex(header => aliases[field].includes(header));
  if (column("nome") === -1) throw new Error('Coluna "nome" não encontrada.');

  const columns = Object.fromEntries(Object.keys(aliases).map(field => [field, column(field as keyof typeof aliases)])) as Record<keyof typeof aliases, number>;
  const recipients = data.map((row, index) => {
    const cell = (field: keyof typeof aliases) => row[columns[field]];
    const get = (field: keyof typeof aliases) => String(cell(field) ?? "").trim();
    if (row.length > headers.length && row.slice(headers.length).some(cell => String(cell ?? "").trim())) {
      throw new Error(`A linha ${index + 2} contém mais campos que o cabeçalho.`);
    }
    const documentColumn = headers.findIndex((header, position) =>
      aliases.cpfCnpj.includes(header) && String(row[position] ?? "").trim()
    );
    const documentCell = row[documentColumn];
    const identifiers = [documentCell, cell("cep")];
    if (identifiers.some(value => value instanceof Date || typeof value === "boolean" ||
        (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)))) {
      throw new Error(`CPF/CNPJ ou CEP inválido na linha ${index + 2}. Formate a célula como texto.`);
    }
    const nome = get("nome");
    if (!nome) throw new Error(`Preencha o nome na linha ${index + 2} antes de importar.`);
    const documentHeader = headers[documentColumn];
    const documentLength = documentHeader === "cpf" ? 11 : documentHeader === "cnpj" ? 14 : 0;
    const document = String(documentCell ?? "").trim();
    if (typeof documentCell === "number" && !documentLength && ![11, 14].includes(document.length)) {
      throw new Error(`Formate o CPF/CNPJ da linha ${index + 2} como texto, incluindo os zeros à esquerda.`);
    }
    return {
      nome,
      cpfCnpj: typeof documentCell === "number" ? document.padStart(documentLength, "0") : document,
      cep: typeof cell("cep") === "number" ? get("cep").padStart(8, "0") : get("cep"),
      endereco: get("endereco"),
      numero: get("numero"),
      complemento: get("complemento"),
      bairro: get("bairro"),
      cidade: get("cidade"),
      uf: get("uf"),
      categorias: parseRecipientCategories(get("categorias")),
    };
  });
  return sortRecipients(recipients);
}
