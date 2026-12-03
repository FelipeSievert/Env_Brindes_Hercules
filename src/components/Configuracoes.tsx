import { useState } from "react";
import type { Configuracoes as ConfigType } from "../types";
import CompanySettings from "./CompanySettings";
import GmailIntegrationSettings from "./GmailIntegrationSettings";
import PersonalSettings from "./PersonalSettings";
import type { GmailOAuthOutcome } from "../lib/gmailIntegration";

const areas = [
  { id: "empresa", label: "Empresa" },
  { id: "pessoal", label: "Pessoal" },
  { id: "gmail", label: "Gmail" },
] as const;

interface Props {
  config: ConfigType;
  onSave: (value: ConfigType) => Promise<void>;
  canManageGmail: boolean;
  gmailOAuthOutcome: GmailOAuthOutcome | null;
}

export default function Configuracoes({ config, onSave, canManageGmail, gmailOAuthOutcome }: Props) {
  const [selectedArea, setSelectedArea] = useState<typeof areas[number]["id"]>(
    canManageGmail && gmailOAuthOutcome ? "gmail" : "empresa",
  );
  const area = selectedArea === "gmail" && !canManageGmail ? "empresa" : selectedArea;
  return <div className="p-4 md:p-8 space-y-6 max-w-3xl">
    <div><h1 className="text-2xl font-semibold text-[#1E293B]">Configurações</h1><p className="text-sm text-[#64748B] mt-1">Dados da empresa e da sua conta.</p></div>
    <nav aria-label="Áreas de configurações" className="flex flex-wrap gap-2 border-b border-[#DDE3EC] pb-3">
      {areas.filter(({ id }) => canManageGmail || id !== "gmail").map(({ id, label }) => (
        <button key={id} type="button" aria-pressed={area === id} onClick={() => setSelectedArea(id)}
          className={`px-5 py-2 rounded text-sm ${area === id ? "bg-[#1A3A6B] text-white" : "bg-white border text-[#475569]"}`}>
          {label}
        </button>
      ))}
    </nav>
    <section aria-label="Configurações da empresa" hidden={area !== "empresa"}>
      <CompanySettings config={config} onSave={onSave} />
    </section>
    <section aria-label="Configurações pessoais" hidden={area !== "pessoal"}>
      <PersonalSettings />
    </section>
    {area === "gmail" && <GmailIntegrationSettings oauthOutcome={gmailOAuthOutcome} />}
  </div>;
}
