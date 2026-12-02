import { useEffect, type ReactNode } from "react"
import { ArrowRight, Boxes, FileText, Gift, Mail, Users } from "lucide-react"
import herculesH from "../assets/hercules-h.svg"

const pages = [
  { path: "/sobre", title: "Sobre o sistema", label: "Sobre" },
  {
    path: "/privacidade",
    title: "Política de Privacidade",
    label: "Privacidade",
  },
  { path: "/termos", title: "Termos de Serviço", label: "Termos" },
] as const

type PublicPagePath = typeof pages[number]["path"]

export function getPublicPage(pathname: string) {
  return (
    pages.find(({ path }) => path === pathname.replace(/\/$/, "")) ?? pages[0]
  )
}

const linkFocus =
  "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4"
const primaryLink =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-[#254b83] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
const appName = "Hércules — Gestão de Brindes"

function PublicNavigation({
  active,
  footer = false,
}: {
  active: PublicPagePath
  footer?: boolean
}) {
  return (
    <nav
      aria-label={footer ? "Navegação no rodapé" : "Navegação institucional"}
      className="flex flex-wrap items-center gap-x-5 gap-y-1"
    >
      {pages.map(({ path, title, label }) => (
        <a
          key={path}
          href={path}
          aria-current={active === path ? "page" : undefined}
          className={`inline-flex min-h-11 items-center py-1 text-sm font-medium underline-offset-4 hover:underline ${linkFocus} ${
            active === path
              ? "font-semibold text-primary underline"
              : "text-[#475569]"
          }`}
        >
          {footer ? title : label}
        </a>
      ))}
    </nav>
  )
}

const features = [
  {
    icon: Gift,
    title: "Gestão de brindes",
    description: "Cadastre brindes corporativos e registre as saídas.",
  },
  {
    icon: Boxes,
    title: "Controle de estoque",
    description: "Acompanhe saldos e movimentações por item.",
  },
  {
    icon: Users,
    title: "Destinatários e responsáveis",
    description:
      "Organize os dados de entrega e os contatos responsáveis pelas remessas.",
  },
  {
    icon: FileText,
    title: "Declarações de conteúdo",
    description: "Emita declarações para acompanhar os brindes enviados.",
  },
] as const

function About() {
  return (
    <>
      <section className="overflow-hidden rounded-xl border border-primary bg-primary px-6 py-10 text-white sm:px-12 sm:py-16">
        <h1 className="max-w-[16ch] text-4xl leading-tight font-bold tracking-tight sm:text-6xl">
          {appName}
        </h1>
        <p className="mt-5 max-w-xl text-base leading-7 text-[#e8effa] sm:text-lg">
          Sistema corporativo da Hércules para organizar o envio de brindes, do
          controle de estoque ao acompanhamento das remessas.
        </p>
        <a
          href="/"
          className={`mt-7 inline-flex min-h-11 items-center gap-2 rounded-md bg-white px-4 text-sm font-semibold text-primary hover:bg-[#eef2f7] ${linkFocus}`}
        >
          Acessar o sistema <ArrowRight aria-hidden="true" size={17} />
        </a>
        <p className="mt-3 text-sm text-[#dce8fa]">
          Acesso para funcionários convidados pelo administrador.
        </p>
      </section>

      <section className="mt-12" aria-labelledby="recursos">
        <h2
          id="recursos"
          className="mb-5 text-2xl font-bold text-primary sm:text-3xl"
        >
          O que o sistema faz
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {features.map(({ icon: Icon, title, description }) => (
            <li
              key={title}
              className="rounded-lg border border-border bg-card p-5"
            >
              <Icon
                className="mb-4 text-primary"
                aria-hidden="true"
                size={25}
              />
              <h3 className="text-lg font-semibold text-foreground">{title}</h3>
              <p className="mt-2 text-sm leading-6 text-[#475569]">
                {description}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section
        className="mt-8 rounded-lg border border-border bg-card p-6 sm:p-8"
        aria-labelledby="integracao-gmail"
      >
        <div className="flex gap-4">
          <Mail
            className="mt-1 shrink-0 text-primary"
            aria-hidden="true"
            size={25}
          />
          <div className="space-y-3">
            <h2
              id="integracao-gmail"
              className="text-2xl font-bold text-primary"
            >
              Notificações de rastreamento
            </h2>
            <p className="max-w-3xl text-sm leading-6 text-[#475569] sm:text-base">
              Um administrador autoriza uma conta remetente pelo Google. A
              integração usa a API do Gmail para enviar avisos de rastreamento
              com a declaração em PDF e, quando habilitado, lembretes de
              remessas sem código de rastreio.
            </p>
            <a
              href="/privacidade#gmail"
              className={`inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 ${linkFocus}`}
            >
              Como a integração usa os dados do Gmail
            </a>
          </div>
        </div>
      </section>
    </>
  )
}

function LegalSection({
  id,
  title,
  children,
}: {
  id?: string
  title: string
  children: ReactNode
}) {
  return (
    <section id={id} className="scroll-mt-4 border-t border-border pt-5">
      <h2 className="text-xl font-semibold text-primary sm:text-2xl">
        {title}
      </h2>
      <div className="mt-2 space-y-3 text-sm leading-7 text-[#334155] sm:text-base">
        {children}
      </div>
    </section>
  )
}

const legalLink = `font-semibold text-primary break-words underline underline-offset-4 ${linkFocus}`

function Privacy() {
  return (
    <>
      <LegalSection title="Responsável pelo tratamento e finalidade">
        <p>
          O sistema é usado pela Hércules para administrar brindes corporativos,
          registrar movimentações de estoque, emitir declarações de conteúdo e
          acompanhar as remessas. A empresa deverá confirmar a identificação
          jurídica do controlador e o canal oficial de privacidade antes de
          aprovar esta política.
        </p>
      </LegalSection>
      <LegalSection title="Dados tratados">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>Usuários e responsáveis.</strong> Nome, e-mail, cadastro de
            acesso, perfil de permissões e registros de autoria das operações.
            Usuários podem cadastrar uma imagem de assinatura para uso em
            declarações.
          </li>
          <li>
            <strong>Destinatários.</strong> Nome, CPF ou CNPJ quando informado,
            endereço de entrega, categorias internas e nome da pessoa a cujos
            cuidados a remessa é encaminhada, quando indicado.
          </li>
          <li>
            <strong>Remessas e comunicações.</strong> Dados do remetente e
            destinatário, brindes e itens, datas, código de rastreamento,
            mensagem, endereços de e-mail do destinatário da notificação e da
            cópia, quando houver, e histórico de envio. A declaração pode
            incluir uma cópia da assinatura usada na sua emissão.
          </li>
        </ul>
      </LegalSection>
      <LegalSection id="gmail" title="Integração com o Gmail">
        <p>
          O administrador inicia a autorização OAuth, e a conta Google remetente
          consente com o acesso. A permissão{" "}
          <code className="break-all text-[0.92em]">
            https://www.googleapis.com/auth/gmail.send
          </code>{" "}
          se limita ao envio de mensagens. A atualização da integração em
          revisão acrescenta as permissões <code>openid</code> e{" "}
          <code>email</code> para verificar o endereço da conta Google e
          confirmar que ele corresponde ao remetente autorizado.
        </p>
        <p>
          Para enviar uma notificação, o sistema entrega ao Gmail o endereço do
          remetente, os endereços destinados ao envio e à cópia, a mensagem e a
          declaração em PDF, quando aplicável. Os lembretes habilitados podem
          incluir o nome do destinatário da remessa, a cidade, o estado e a data
          de envio.
        </p>
        <p>
          O endereço da conta remetente e a credencial de renovação são
          armazenados no servidor. Os tokens temporários de acesso permitem
          realizar os envios autorizados. A revogação bloqueia novos envios até
          que a conta seja autorizada novamente. Para revogar, acesse{" "}
          <a
            className={legalLink}
            href="https://myaccount.google.com/connections"
          >
            Conexões com terceiros na Conta Google
          </a>
          .
        </p>
      </LegalSection>
      <LegalSection title="Uso de dados do Google">
        <p>
          O sistema usa os dados recebidos das APIs do Google para renovar o
          acesso e transmitir notificações de remessa aos endereços associados à
          operação. Na versão em revisão, a integração também usa os dados da
          autorização para verificar a conta remetente. Esse uso segue os
          requisitos de Uso Limitado da{" "}
          <a
            className={legalLink}
            href="https://developers.google.com/terms/api-services-user-data-policy"
          >
            Política de Dados de Usuários dos Serviços de API do Google
          </a>
          .
        </p>
      </LegalSection>
      <LegalSection title="Acesso e proteção">
        <p>
          O acesso à área interna depende de convite, autenticação e situação
          ativa no sistema. As permissões distinguem operadores e
          administradores. As políticas de acesso por linha do banco de dados
          (RLS) restringem o acesso a registros conforme o tipo de dado,
          incluindo o acesso de cada usuário à própria assinatura salva. As
          declarações e outros registros operacionais são compartilhados com
          usuários autorizados conforme as regras de trabalho da aplicação.
        </p>
        <p>
          A comunicação entre o navegador e os serviços de produção usa HTTPS. O
          acesso às credenciais do Gmail é restrito ao backend autorizado. A
          interface pode carregar fontes do Google Fonts quando o navegador
          permite a conexão.
        </p>
      </LegalSection>
      <LegalSection title="Retenção e direitos dos titulares">
        <p>
          A empresa deverá confirmar os prazos e critérios de retenção por tipo
          de dado, considerando a finalidade operacional, a guarda de documentos
          e as obrigações legais aplicáveis. Usuários podem remover a imagem de
          assinatura salva para uso futuro. As declarações já assinadas guardam
          a imagem usada na emissão.
        </p>
        <p>
          Os titulares podem solicitar confirmação de tratamento, acesso,
          correção e, quando cabível nos termos da LGPD, anonimização, bloqueio
          ou exclusão de dados pessoais e informações sobre compartilhamento.
          Enquanto o canal oficial de privacidade é confirmado, usuários com
          acesso podem procurar o administrador do sistema para encaminhar
          solicitações.
        </p>
      </LegalSection>
    </>
  )
}

function Terms() {
  return (
    <>
      <LegalSection title="Finalidade e acesso">
        <p>
          O sistema destina-se à gestão de brindes, estoque e remessas da
          Hércules. O acesso à área interna é reservado a funcionários
          convidados com conta ativa. Use as funcionalidades conforme as
          atribuições e permissões concedidas pela empresa.
        </p>
      </LegalSection>
      <LegalSection title="Responsabilidades dos usuários">
        <p>
          Proteja as credenciais de acesso, mantenha a conta individual e
          comunique suspeitas de comprometimento ao administrador. Confira dados
          de destinatários, quantidades, documentos e códigos antes de registrar
          operações ou enviar notificações.
        </p>
      </LegalSection>
      <LegalSection title="Informações corporativas e dados pessoais">
        <p>
          Utilize as informações de remessas, documentos, destinatários e
          responsáveis para as finalidades autorizadas. Encaminhe mensagens e
          declarações apenas às pessoas que precisam dessas informações para
          realizar a operação. Consulte a{" "}
          <a className={legalLink} href="/privacidade">
            Política de Privacidade
          </a>{" "}
          para saber como os dados são tratados.
        </p>
      </LegalSection>
      <LegalSection title="Restrições de utilização">
        <p>
          É proibido compartilhar credenciais, usar contas de terceiros, tentar
          acessar funções fora do perfil atribuído ou utilizar o sistema para
          comunicações alheias à operação de brindes.
        </p>
      </LegalSection>
      <LegalSection title="Disponibilidade e integrações">
        <p>
          O sistema pode ficar temporariamente indisponível por manutenção ou
          falhas de infraestrutura. O envio de mensagens depende do Gmail e de
          autorização válida da conta remetente. Quando houver falha de envio,
          consulte o histórico e siga a orientação administrativa antes de
          solicitar novo processamento.
        </p>
      </LegalSection>
      <LegalSection title="Administração e contato">
        <p>
          Os administradores gerenciam convites, perfis de acesso, configurações
          da operação e a autorização do Gmail. Usuários podem procurar o
          administrador do sistema para suporte. O contato institucional deverá
          ser confirmado pela empresa antes da adoção oficial dos termos.
        </p>
      </LegalSection>
    </>
  )
}

export default function PublicPages({ page }: { page: typeof pages[number] }) {
  useEffect(() => {
    document.title = `${page.title} | ${appName}`
    if (window.location.hash === "#gmail")
      document.getElementById("gmail")?.scrollIntoView()
  }, [page])

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <a
        href="#conteudo"
        className="sr-only z-10 rounded bg-white p-3 font-semibold text-primary focus-visible:not-sr-only focus-visible:absolute focus-visible:top-2 focus-visible:left-2"
      >
        Ir para o conteúdo
      </a>
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <a
            href="/sobre"
            className={`flex items-center gap-3 text-primary ${linkFocus}`}
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-md bg-primary">
              <img src={herculesH} alt="" width="28" height="28" />
            </span>
            <span className="font-['Outfit'] text-lg font-bold">Hércules</span>
          </a>
          <PublicNavigation active={page.path} />
          <a href="/" className={primaryLink}>
            Entrar no sistema
          </a>
        </div>
      </header>

      <main
        id="conteudo"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-12"
      >
        {page.path === "/sobre" ? (
          <About />
        ) : (
          <article className="mx-auto max-w-3xl rounded-lg border border-border bg-card px-5 py-7 sm:px-10 sm:py-10">
            <h1 className="text-3xl font-bold text-primary sm:text-4xl">
              {page.title}
            </h1>
            <p className="mt-4 rounded-md border border-[#d9e3f0] bg-secondary px-4 py-3 text-sm leading-6 text-[#334155]">
              <strong>Minuta em revisão.</strong> A adoção oficial depende de
              aprovação da Hércules.
            </p>
            <div className="mt-7 space-y-6">
              {page.path === "/privacidade" ? <Privacy /> : <Terms />}
            </div>
          </article>
        )}
      </main>

      <footer className="border-t border-border bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 px-4 py-3 sm:px-6">
          <p className="py-2 text-sm font-medium text-[#475569]">{appName}</p>
          <PublicNavigation active={page.path} footer />
        </div>
      </footer>
    </div>
  )
}
