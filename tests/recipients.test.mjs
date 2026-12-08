import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import JSZip from "jszip";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./supabase" && context.parentURL?.endsWith("/lib/db.ts")) {
      return { url: "data:text/javascript,export const supabase = globalThis.recipientDbTest", shortCircuit: true };
    }
    if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier)) {
      for (const extension of [".ts", ".tsx"]) {
        try { return next(specifier + extension, context); } catch {}
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".tsx")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return { format: "module", shortCircuit: true, source: ts.transpileModule(source, {
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
      }).outputText };
    }
    return next(url, context);
  },
});

const {
  changedRecipientFields, listRecipientCategories, mapDestinatario, mergeRecipients,
  recipientAddress, recipientDocument, recipientLocation, recipientMatchesSearch,
  recipientPostalCode, recipientText, sortRecipients, toDbDestinatario,
} = await import("../src/lib/recipient.ts");
const { readRecipientFile } = await import("../src/lib/recipientImport.ts");
const { default: AuthorInfo } = await import("../src/components/AuthorInfo.tsx");

test("ordem A–Z e desempate persistem ao inserir, renomear, importar e filtrar", () => {
  const a = mapDestinatario({ id: "3", nome: " Ágata", categorias: ["VIP ", "   ", null] });
  const b = mapDestinatario({ id: "2", nome: "ábaco" });
  const c = mapDestinatario({ id: "1", nome: "ABACO", categorias: ["VIP", "Ágil"] });
  const z = mapDestinatario({ id: "4", nome: "Zélia" });
  const current = sortRecipients([z, a, b]);
  assert.deepEqual(current.map(r => r.id), ["2", "3", "4"]);
  const merged = mergeRecipients(current, [c, { ...z, nome: "Aardvark" }]);
  assert.deepEqual(merged.map(r => r.id), ["4", "1", "2", "3"]);
  assert.deepEqual(merged.filter(r => recipientMatchesSearch(r, " ABA ")).map(r => r.id), ["1", "2"]);
  assert.deepEqual(listRecipientCategories(merged), ["Ágil", "VIP"]);
});

test("campos vazios, documentos, endereço parcial e caixa comercial usam a formatação comum", () => {
  assert.equal(recipientText("  "), "—");
  assert.equal(recipientAddress("", "   "), "—");
  assert.equal(recipientAddress(null, "-", " — "), "—");
  assert.equal(recipientAddress("", "12"), "12");
  assert.equal(recipientAddress(" Rua A ", "", " Sala 2 "), "Rua A – Sala 2");
  assert.equal(recipientLocation("", " sc "), "SC");
  assert.equal(recipientLocation("Timbó", ""), "Timbó");
  assert.equal(recipientDocument("01234567890"), "012.345.678-90");
  assert.equal(recipientDocument("12abc34501de35"), "12.ABC.345/01DE-35");
  assert.equal(recipientDocument("cpf antigo"), "cpf antigo");
  assert.equal(recipientPostalCode("01234567"), "01234-567");
  const row = mapDestinatario({ nome: " ACME e Filhos ", cidade: "São Luís", cpf_cnpj: "012.345.678-90", uf: " sc " });
  assert.equal(recipientText(row.nome), "ACME e Filhos");
  assert.equal(recipientText("  ACME   e  Filhos  "), "ACME e Filhos");
  assert.ok(recipientMatchesSearch(row, "SAO LUIS"));
  assert.ok(recipientMatchesSearch(row, "0123456"));
  assert.ok(recipientMatchesSearch(row, "345.678-9"));
  assert.deepEqual(changedRecipientFields({ ...row, cidade: "Recife" }, row), { cidade: "Recife" });
  assert.deepEqual(JSON.parse(JSON.stringify(toDbDestinatario({ ...row, categorias: [" Varejo ", "Varejo", " "] }))),
    { nome: "ACME e Filhos", cidade: "São Luís", cpf_cnpj: "012.345.678-90", uf: "SC",
      endereco: "", cep: "", numero: "", complemento: "", bairro: "", categorias: ["Varejo"] });
});

test("o CSV aceita separador, acentos, quebras de linha e campos entre aspas", async () => {
  const file = new File(['\ufeffRazão Social;Endereço;CPF;CNPJ;Categorias\r\nZélia;"Rua A, 2; bloco B";01234567890;;"VIP|Parceiro"\r\nÁlvaro;"Rua B\nfundos";;12345678000100;\r\n'], "destinatarios.csv");
  const [a, z] = await readRecipientFile(file);
  assert.equal(a.nome, "Álvaro");
  assert.equal(a.endereco, "Rua B\nfundos");
  assert.equal(a.cpfCnpj, "12345678000100");
  assert.equal(z.endereco, "Rua A, 2; bloco B");
  assert.equal(z.cpfCnpj, "01234567890");
  assert.deepEqual(z.categorias, ["VIP", "Parceiro"]);
  assert.equal((await readRecipientFile(new File(["Nome\nÉrica\n"], "simples.csv")))[0].nome, "Érica");
  await assert.rejects(readRecipientFile(new File(['Nome;Cidade\nJoão;"Recife'], "falha.csv")), /aspas inválidas/);
  await assert.rejects(readRecipientFile(new File(["Nome;Cidade\n;Recife"], "falha.csv")), /Preencha o nome/);
});

test("a primeira aba .xlsx importa células numéricas com zeros em CPF e CEP", async () => {
  const workbook = new JSZip();
  workbook.file("xl/workbook.xml", '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Importar" sheetId="1" r:id="rId1"/></sheets></workbook>');
  workbook.file("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  const text = (cell, value) => `<c r="${cell}" t="inlineStr"><is><t>${value}</t></is></c>`;
  workbook.file("xl/worksheets/sheet1.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    `<row r="1">${text("A1", "Nome")}${text("B1", "CPF")}${text("C1", "CEP")}</row>` +
    `<row r="2">${text("A2", "Régis")}<c r="B2"><v>1234567890</v></c><c r="C2"><v>1234567</v></c></row>` +
    '</sheetData></worksheet>');
  const [record] = await readRecipientFile(new File([await workbook.generateAsync({ type: "uint8array" })], "teste.xlsx"));
  assert.equal(record.nome, "Régis");
  assert.equal(record.cpfCnpj, "01234567890");
  assert.equal(record.cep, "01234567");
});

test("data do último UPDATE é mostrada em São Paulo, sem marcar INSERT antigo como edição", () => {
  const created = mapDestinatario({ created_at: "2026-12-01T03:10:00Z", created_by: "creator", created_by_name: "Criadora",
    updated_at: "2026-12-02T02:55:00Z", last_edited_at: null });
  const render = record => renderToStaticMarkup(React.createElement(AuthorInfo, { record }));
  assert.match(render(created), /Criadora/);
  assert.doesNotMatch(render(created), /Última alteração/);
  assert.match(render({ ...created, lastEditedAt: "2026-12-02T02:55:00Z", updatedByName: "Editor" }),
    /Última alteração: Editor.*01\/12\/2026, 23:55/);
  assert.match(render({ ...created, lastEditedAt: "2026-12-02T02:55:00Z" }), /Autor não identificado/);
});

test("o serviço consulta todas as páginas, envia a importação uma vez e relata vínculo protegido", async () => {
  const calls = [];
  const rows = [{ id: "1", nome: "zulu" }, { id: "2", nome: "Érica" }, { id: "3", nome: "ANA" }];
  globalThis.recipientDbTest = {
    from(table) {
      assert.equal(table, "destinatarios");
      const page = cursor => Promise.resolve({ data: rows.filter(row => row.id > cursor).slice(0, 2) });
      return {
        select: () => ({ order: key => {
          assert.equal(key, "id");
          return { limit: () => Object.assign(page(""), { gt: (_column, cursor) => page(cursor) }) };
        } }),
        delete: () => ({ eq: () => ({ select: async () => ({ error: { code: "23503" } }) }) }),
      };
    },
    async rpc(name, params) {
      calls.push({ name, params });
      return { error: { message: "Falha de rede" } };
    },
  };
  const db = await import("../src/lib/db.ts");
  assert.deepEqual((await db.fetchDestinatarios()).map(row => row.id), ["3", "2", "1"]);
  await assert.rejects(db.deleteDestinatario("3"), /vinculado a uma declaração/);
  await assert.rejects(db.upsertDestinatarios([{ nome: "Fábio", id: "1" }]), /Falha de rede/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "import_destinatarios");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].params.p_rows)), [{ id: "1", nome: "Fábio" }]);
});
