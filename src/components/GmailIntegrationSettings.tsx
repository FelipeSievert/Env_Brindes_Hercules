import { useEffect, useState } from "react";
import {
  callGmailAdmin,
  startGmailOAuth,
  type GmailDiagnostics,
  type GmailOAuthOutcome,
  type GmailPendingItem,
  type GmailStatus,
} from "../lib/gmailIntegration";

const statusLabels: Record<GmailStatus, string> = {
  connected: "Conectada",
  reauthorization_required: "Reconexão necessária",
  temporary_error: "Falha temporária",
  configuration_error: "Erro de configuração",
  disconnected: "Desconectada",
};

const pendingLabels: Record<string, string> = {
  pendente: "Pendente",
  erro: "Com erro",
  incerto: "Resultado incerto",
  enviando: "Em processamento",
};

const buttonClass = "rounded border border-[#DDE3EC] px-3 py-2 text-sm font-medium text-[#1A3A6B] disabled:opacity-50";
const primaryClass = "rounded bg-[#1A3A6B] px-3 py-2 text-sm font-medium text-white disabled:opacity-50";
const dateFormat = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});

function formatDate(value: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? dateFormat.format(date) : "—";
}

function Details({ diagnostics }: { diagnostics: GmailDiagnostics }) {
  const fields = [
    ["Conta remetente", diagnostics.sender || "—"],
    ["Última verificação", formatDate(diagnostics.lastCheckedAt)],
    ["Última renovação", formatDate(diagnostics.lastRefreshAt)],
    ["Último envio confirmado", formatDate(diagnostics.lastSentAt)],
    ["Código do último erro", diagnostics.lastErrorCode || "—"],
    ["Próxima tentativa", formatDate(diagnostics.nextAttemptAt)],
  ];
  return <>
    <dl className="grid gap-3 sm:grid-cols-3">
      {([
        ["Pendentes", diagnostics.counts.pending],
        ["Com erro", diagnostics.counts.error],
        ["Resultado incerto", diagnostics.counts.uncertain],
      ] as const).map(([label, value]) => (
        <div key={label} className="rounded bg-[#F1F4F8] px-3 py-2.5">
          <dt className="text-xs text-[#475569]">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
    <dl className="grid gap-3 sm:grid-cols-2">
      {fields.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-[#475569]">{label}</dt>
          <dd className="break-words text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  </>;
}

function PendingList({ items }: { items: GmailPendingItem[] }) {
  return <section className="space-y-2" aria-labelledby="gmail-pending-heading">
    <h3 id="gmail-pending-heading" className="text-sm font-semibold">Pendências de envio</h3>
    {items.length ? (
      <div className="overflow-x-auto rounded border border-[#DDE3EC]">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#F1F4F8] text-[#475569]">
            <tr>
              <th scope="col" className="p-2">Tipo</th>
              <th scope="col" className="p-2">Situação</th>
              <th scope="col" className="p-2">Tentativas</th>
              <th scope="col" className="p-2">Próxima tentativa</th>
              <th scope="col" className="p-2">Código do erro</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={`${item.kind}:${item.id}`} className="border-t border-[#DDE3EC]">
                <td className="p-2">{item.kind === "tracking" ? "Rastreamento" : "Lembrete"}</td>
                <td className="p-2">{pendingLabels[item.status] ?? item.status}</td>
                <td className="p-2 tabular-nums">{item.attempts}</td>
                <td className="p-2">{formatDate(item.nextAttemptAt)}</td>
                <td className="p-2">{item.lastErrorCode || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : <p className="text-sm text-[#475569]">Nenhuma pendência encontrada.</p>}
  </section>;
}

export default function GmailIntegrationSettings({ oauthOutcome }: { oauthOutcome: GmailOAuthOutcome | null }) {
  const [diagnostics, setDiagnostics] = useState<GmailDiagnostics | null>(null);
  const [pending, setPending] = useState<GmailPendingItem[] | null>(null);
  const [review, setReview] = useState<{ count: number; confirmation: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void callGmailAdmin("status")
      .then((data) => { if (active) setDiagnostics(data); })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : "Não foi possível consultar o Gmail.");
      })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setFeedback("");
    setReview(null);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível consultar o Gmail.");
    } finally {
      setBusy(false);
    }
  }

  async function previewReprocessing() {
    const preview = await callGmailAdmin("reprocess-preview");
    if (preview.count > 0 && preview.confirmation) {
      setReview({ count: preview.count, confirmation: preview.confirmation });
    } else {
      setFeedback("Nenhuma mensagem elegível para reprocessamento.");
    }
  }

  async function reprocess(confirmation: string) {
    const result = await callGmailAdmin("reprocess", confirmation);
    const attempted = `${result.attempted} ${result.attempted === 1 ? "tentativa" : "tentativas"}`;
    const sent = `${result.sent} ${result.sent === 1 ? "envio confirmado" : "envios confirmados"}`;
    setFeedback(`${attempted}. ${sent}.`);
    const [updated, pendingPage] = await Promise.all([
      callGmailAdmin("status"),
      pending ? callGmailAdmin("pending") : null,
    ]);
    setDiagnostics(updated);
    if (pendingPage) setPending(pendingPage.items);
  }

  const verified = diagnostics?.status === "connected" && Boolean(diagnostics.lastRefreshAt);

  return <section aria-labelledby="gmail-settings-heading" className="space-y-4 rounded border border-[#DDE3EC] bg-white p-4 text-[#1E293B] sm:p-5">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="gmail-settings-heading" className="text-lg font-semibold">Integração Gmail</h2>
      {diagnostics && <span className={`rounded px-2.5 py-1 text-xs font-semibold ${verified ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900"}`}>
        {diagnostics.status === "connected" && !verified ? "Aguardando verificação" : statusLabels[diagnostics.status]}
      </span>}
    </header>

    {oauthOutcome === "connected" && diagnostics?.status === "connected" && <p role="status" className="text-sm text-emerald-800">O Google concluiu a autorização.</p>}
    {oauthOutcome === "error" && <p role="alert" className="text-sm text-red-700">A autorização do Google não foi concluída.</p>}
    {busy && <p role="status" className="text-sm text-[#475569]">Processando a solicitação ao Gmail…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {feedback && <p role="status" className="text-sm text-[#475569]">{feedback}</p>}
    {diagnostics && <Details diagnostics={diagnostics} />}

    <div className="flex flex-wrap gap-2">
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(async () => {
        setDiagnostics(await callGmailAdmin("verify"));
        setFeedback("Verificação concluída sem enviar e-mails.");
      })}>Verificar conexão</button>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(async () => {
        window.location.assign((await startGmailOAuth()).href);
      })}>{diagnostics?.status === "disconnected" ? "Conectar Gmail" : "Reconectar Gmail"}</button>
      <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(async () => {
        setPending((await callGmailAdmin("pending")).items);
      })}>Consultar pendências</button>
      <button type="button" className={buttonClass} disabled={busy || !verified}
        onClick={() => void run(previewReprocessing)}>Revisar reprocessamento</button>
    </div>

    {review && <div role="group" aria-labelledby="gmail-confirmation-label" className="space-y-2 rounded border border-amber-200 bg-amber-50 p-3">
      <p id="gmail-confirmation-label" role="status" className="text-sm text-amber-950">
        {review.count === 1 ? "1 mensagem pode ser enviada agora." : `${review.count} mensagens podem ser enviadas agora.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryClass} onClick={() => void run(() => reprocess(review.confirmation))}>Confirmar reprocessamento</button>
        <button type="button" className={buttonClass} onClick={() => setReview(null)}>Cancelar</button>
      </div>
    </div>}
    {pending && <PendingList items={pending} />}
  </section>;
}
