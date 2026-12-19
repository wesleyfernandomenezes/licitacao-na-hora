# Licitação na Hora (MVP local)

Coletor do PNCP + filtro genérico por CNPJ/CNAE e simulação de avisos no WhatsApp. Roda só na máquina local. Não cria contas, não publica nada e, por padrão, **não envia** mensagem à API da Meta. Marca própria — nada copiado de licitacerta.com.br nem de licitaguia.

**Banco:** SQLite (`data/licitacoes.sqlite`), com schema compatível com Postgres (`ON CONFLICT`, tipos simples). O servidor Postgres não estava instalado neste ambiente (sem permissão para `apt`), então o MVP usa o `node:sqlite` do Node 24.

## Preparar

```bash
cd /workspace/licitacoes/app
npm install
```

## 1. Coletor PNCP (um dia, todas as modalidades)

Baixa `GET https://pncp.gov.br/api/consulta/v1/contratacoes/publicacao` com `tamanhoPagina=50`, pagina, tenta de novo em 429/5xx, grava as páginas em `data/cache/pncp/` e faz upsert por `numeroControlePNCP`.

As modalidades vêm da tabela de domínio oficial: `https://pncp.gov.br/api/pncp/v1/modalidades` (cópia em `data/modalidades.json`).

```bash
npm run collect -- 2026-11-13
```

Rodar de novo o mesmo comando deve reutilizar o cache e não criar duplicatas.

No fim, o collect chama a coleta de itens (pule com `--no-items`). Ela busca os itens só das licitações do dia com prazo futuro, 4 em paralelo, com retry e cache em disco, e grava em `tender_items` (chave `numeroControlePNCP` + número do item) e `tender_items_fetch` (licitações já buscadas, inclusive com 0 itens). Rodar de novo pula o que já está no banco.

```bash
npm run collect-items -- 2026-11-13
```

O filtro e a consulta leem os itens do banco e só vão à API se faltar. A prova (totais da API × linhas no banco por modalidade) é impressa no final.

## 2. Termos CNAE (todas as subclasses)

Os termos saem das denominações oficiais da CNAE-Subclasses 2.3 (arquivo CONCLA em `data/official/cnae_subclasses_2_3_ods.zip`, convertido para `data/cnae-subclasses.json`), com remoção de stopwords, normalização/stemming simples e o ajuste curto em `data/overrides.json`.

```bash
npm run terms
```

## 3. Filtro por CNPJ

Consulta o CNPJ na BrasilAPI (com cache), junta CNAE principal e secundários, cruza com licitações cujo `dataEncerramentoProposta` ainda está no futuro e imprime o motivo de cada alerta (CNAE, termo, trecho). Filtros opcionais de UF e valor mínimo. Itens do PNCP só são buscados (e cacheados) para um conjunto limitado de candidatos.

O secundário só entra se estiver na mesma divisão da CNAE principal, no mapa curto de divisões próximas, ou na **mesma família de produto** (indústria 10–33 com atacado 46 ou varejo 47 do mesmo bem, e o inverso), conforme as denominações oficiais da CNAE. A CNAE principal pesa mais que as secundárias. Objetos de obra e de compra de material são tratados à parte.

```bash
npm run filter -- --cnpj 53113791000122
npm run filter -- --cnpj 53113791000122 --uf SP --min 10000
npm run filter -- --proof
```

`--proof` roda quatro CNPJs públicos de ramos diferentes (MRV, TOTVS, Cremer, Unilever Brasil).

Regras de termos e CNAE: trechos negados ("não financeiras", "não-elétricos") e cláusulas "exceto …" das denominações não geram termos. Qualificadores soltos (internacional, interestadual, atendimento) não contam como termo. Se a principal for holding/participação (64.6), ela não gera avisos: vale como principal o 1º secundário da divisão mais frequente, e os demais secundários seguem a regra normal de afinidade.

Precisão (rodada 2): o texto da licitação passa por `prepareText` (palavras com hífen viram uma só, como "pré-hospitalar"; "não X" e "exceto …" saem). Objeto de papel desconhecido só aceita palavra solta da CNAE principal efetiva; de secundária, só termo de 2+ palavras. "Prestação de serviços" antes de "aquisição" faz o objeto contar como serviço. Classe com várias subclasses só empresta frases, não palavras soltas (papelaria não herda "livros"). Adjetivo sozinho (hospitalar, odontológico, elétrico) não é termo — só conta dentro de frase. Objeto de cerimônia, solenidade ou homenagem (ou buffet de confraternização) não gera alerta. Refeição pronta e coffee break contam como serviço; a divisão 56 soma os termos coffee break, refeições e buffet. O termo precisa casar no núcleo do objeto (o que se compra ou contrata, antes de "para"/"destinado a"/"para atender"); "visando a execução" e "para o fornecimento/aquisição" não se cortam. Match só no complemento só cai quando o núcleo tem papel claro e diferente do CNAE (combustível; limpeza de fossa/esgoto; obra quando o CNAE não é de obra; serviço vs bens e o inverso). Núcleo vago ou do mesmo papel passa. Limpeza de fossa, caixa de gordura, boca de lobo ou esgoto não é limpeza em prédios. O radical trata materiais/instrumentais ( -ais → -al ). Cabeçalho "Portal de Compras Públicas" ou "LICITANET" não entra no objeto. Licitações repetidas (mesmo CNPJ do órgão, mesmo objeto normalizado nos 200 primeiros caracteres e mesmo valor) contam uma vez. O alerta forte do lembrete usa a principal efetiva (holding → secundário).

`npx tsx src/run10.ts` roda 10 CNPJs de ramos diferentes (5 primeiros avisos de cada). Estado final em `data/baselines/final-filtro-2026-11-14.txt` e `data/teste-10-cnpjs.txt`.

## 4. WhatsApp em modo simulado

O módulo `src/send.ts` monta o JSON de `POST https://graph.facebook.com/v26.0/{PHONE_NUMBER_ID}/messages` com `type: template`, no formato da documentação oficial de *utility templates* da Meta (parâmetros nomeados). A versão `v26.0` é a que aparece nos exemplos oficiais desses endpoints em 2026.

Há dois modelos UTILITY, em `pt_BR`, prontos para submeter depois (não agora) em `data/whatsapp/templates/`:

- `resumo_diario.json` — um resumo por dia útil (quantidade, um destaque e botão para a lista)
- `prazo_proposta.json` — lembrete no dia anterior ao encerramento da proposta (próximo dia útil)

O texto é informativo, sem linguagem promocional. O corpo fixo usa *negrito* e um emoji discreto por linha de dado; as quebras de linha ficam no template, não nos parâmetros. A lista completa usa o placeholder `https://app.licitacaonahora.com.br/l/{codigo}` (o painel ainda não existe). O lembrete aponta para o edital no PNCP.

Dias úteis: sábado, domingo e feriados nacionais brasileiros são pulados no resumo diário. O lembrete sai quando um alerta da empresa tem `dataEncerramentoProposta` no próximo dia útil.

```bash
DRY_RUN=1 npm run send -- --date 2026-11-13
npm run send -- --date 2026-11-13 --cnpj 08343492000120
npm run send -- --date 2026-11-13 --force-reminder
```

Com `DRY_RUN=1` (o padrão) ou sem `WHATSAPP_TOKEN`, nada é enviado: o payload e um texto legível vão para `data/outbox/<data>/<cnpj>-<diario|lembrete>.json` e `.txt`. O caminho de envio real leria só `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` e `WHATSAPP_WABA_ID` do ambiente e **não deve ser executado** neste MVP.

## 5. Consulta local (só localhost)

Sobe um servidor `node:http` em `127.0.0.1:3000`. A landing está em `public/` (`/`, `/styles.css`, `/app.js`) e a Política de Privacidade (rascunho) em `/privacidade`. A consulta mostra o nome fantasia ou a razão social em caixa normal e no máximo 1 exemplo por órgão. A consulta grátis é `GET /api/consulta?cnpj=`, com ou sem máscara. O CNPJ é validado (dígitos verificadores), o ramo vem da BrasilAPI e o filtro já existente devolve o total de licitações abertas que batem e 3 exemplos. Sem link do edital e sem a lista completa.

```bash
npm run web
```

Não publica nada. Para parar, interrompa o processo.

## 6. Painel do cliente (parte 1 — login por link mágico)

Só em localhost. O assinante pede um link no e-mail, abre, e entra no `/painel`. Ainda não há lista de licitações (parte 2) nem pagamento.

Tabelas `subscribers`, `login_tokens` e `sessions` no mesmo SQLite (schema compatível com Postgres). O token de login é aleatório (32 bytes); no banco fica só o SHA-256.

```bash
npm run sub:add -- --cnpj 08343492000120 --email mrv@example.com
npm run web
```

`sub:add` é idempotente e grava a assinatura com status `teste`. Sem pagamento.

`POST /entrar` com o e-mail: se houver assinatura `teste` ou `ativo`, gera um token de uso único (15 min) e "envia" o e-mail com `sendMail()` — hoje só escreve um `.txt` em `data/mail-outbox/` e registra no log, com o link `http://127.0.0.1:3000/entrar/confirmar?t=...`. A resposta é sempre a mesma ("Se o e-mail tiver assinatura, enviamos o link."), para não revelar quem é assinante. Há um limite de 5 pedidos a cada 15 minutos, por e-mail e por IP.

`GET /entrar/confirmar?t=` valida o hash, a validade e o uso único, abre uma sessão de 30 dias (cookie `lnh_sessao`, HttpOnly, SameSite=Lax; Secure só fora de localhost) e redireciona para `/painel`. Token vencido ou usado mostra uma página para pedir outro. `/painel` exige sessão; sem ela, redireciona para `/entrar`. `POST /sair` apaga a sessão (protegido por checagem de Origin/Referer).

A landing ganhou o link "Entrar" no cabeçalho. Trocar o envio por um provedor real é só reescrever `sendMail()`. Não crie conta em nenhum serviço de e-mail.

A prova desta parte está em `data/teste-painel-parte1.txt`. Prints provisórios: `prints/entrar-mobile.png` e `prints/painel-mobile.png`.

## 7. Painel do cliente (parte 2 — lista, filtros e preferências)

`/painel` (com sessão) lista os avisos da empresa do assinante, vindos do mesmo `filterCompany` (prazo futuro, America/Sao_Paulo): órgão, UF, valor, prazo dd/mm/aaaa com os dias que faltam, categoria, motivo, objeto e "Abrir edital" no PNCP. A sessão só vê a empresa da própria assinatura.

Filtros pela querystring (funcionam sem JS): `cat` (papel + divisão CNAE do aviso, ex.: `goods-32` = "Bens · Divisão 32 — …", várias), `uf` (várias), `min` (valor mínimo), `ordem=relevancia|prazo`, `pagina` (20 por página). Contador "X de Y avisos" e estado vazio com "Limpar filtros". No celular os filtros ficam num `details` recolhido; o único JS abre o bloco em telas largas.

"Salvar como padrão" (`POST /painel/padrao`, checagem de Origin) grava categorias, UFs e valor mínimo em `subscriber_prefs`; o painel abre com eles (`/painel?f=1` limpa). O `send`/dry-run aplica as mesmas preferências na contagem e no destaque do resumo. A regra fica numa função só, `aplicarFiltros()` em `src/painel.ts`, usada pelo painel e pelo send.

A prova está em `data/teste-painel-parte2.txt`.

## 8. Painel do cliente (parte 3 — bateria final e prints)

```bash
python3 scripts/teste-painel.py
```

Sobe o servidor local (com `LOGIN_RATE_MAX=50` só nessa execução, para os vários logins de teste não baterem no limite de 5 pedidos a cada 15 min), roda login (link usado, vencido, e-mail sem assinatura), os 4 CNPJs de teste (painel sem filtro = `npm run filter`; com UF ou valor mínimo = contagem independente de `scripts/dump-avisos.ts`), isolamento entre assinantes, CSRF e preferências no dry-run de 13/11. Grava `data/teste-painel-parte3.txt` com PASSOU/FALHOU por caso e para o servidor.

**Rota só de dev para prints:** `GET /dev/login?email=...&next=/painel...` abre sessão direto para uma assinatura existente. Ela só existe com `DEV_LOGIN=1` e com o servidor em 127.0.0.1; sem isso, a rota responde 404. `next` precisa começar com `/painel`. Nunca ligue `DEV_LOGIN` fora da máquina local.

```bash
DEV_LOGIN=1 npm run web
google-chrome --headless=new --window-size=390,1500 --screenshot=prints/painel-mobile.png \
  "http://127.0.0.1:3000/dev/login?email=cremer@example.com&next=%2Fpainel%3Ff%3D1"
```

`#abrir-filtros` no fim da URL abre o bloco de filtros no celular. Prints em `prints/`: entrar-desktop, entrar-mobile, link-enviado-mobile, link-invalido-mobile, painel-desktop, painel-mobile, painel-filtros-mobile, painel-vazio-mobile.


## 9. Cobrança (parte 1 — módulo, modo de teste)

Só local. Nenhuma conta criada, nenhuma API de pagamento chamada. Interface única em `src/billing/index.ts`: `createCustomer`, `createSubscription(subscriberId, plano, método)` (`pix` | `pix_automatico` | `cartao`), `getCheckout` (QR/código Pix ou URL da página segura do provedor), `cancelSubscription`, `refundPayment`, `parseWebhook` e `handleWebhook`.

- **Fake (padrão):** Pix e Pix Automático com QR gerado localmente (pacote `qrcode`) e código `TESTE-PIX-…-NAO-PAGUE`; cartão só devolve uma URL de página de teste com aprovar/recusar (a página entra na parte 2). Nunca coletamos número de cartão.
- **Asaas (`src/billing/asaas.ts`):** escrito pela doc pública, **não testado contra a API**. Só com `BILLING_PROVIDER=asaas`, `ASAAS_API_KEY` e `ASAAS_BASE_URL` (webhook: `ASAAS_WEBHOOK_TOKEN` no header `asaas-access-token`). Cartão usa a fatura hospedada (`invoiceUrl`). Os links da doc estão no topo do arquivo.
- **Tabelas:** `plans` (mensal 2990/mês, anual 24900/ano, `bonus_pdf` marcador), `subscriptions`, `payments`, `webhook_events` (chave `provider` + `event_id`), ligadas a `subscribers`.
- **Regras (`src/billing/domain.ts`):** `transition()` (pago → ativa + período + assinante `ativo`; recusado/vencido → em atraso; cancelar → `cancel_at_period_end`, acesso até o fim; reembolso → encerra na hora), `refundDecision()` (até 7 dias corridos: total; depois, mensal nunca; anual segue `ANNUAL_REFUND_AFTER_7D=nenhum|proporcional`, padrão `nenhum`, aprovado pelo Wesley: o anual usa até o fim do ano pago; `proporcional` fica como opção) e `hasAccess()`, que o `/painel` usa (`teste` continua com acesso).
- **Webhook:** `POST /webhooks/billing/:provider`. No fake, header `x-billing-secret` = `BILLING_WEBHOOK_SECRET`. Evento repetido não reprocessa; evento que falhou pode ser reenviado.

```bash
npm run test:cobranca   # saída em data/teste-cobranca-parte1.txt
```

## 10. Cobrança (parte 2 — checkout, painel e rotina diária)

Só local, provedor fake, nenhuma chamada de rede para pagamento. Todas as telas mostram a faixa "Modo de teste: nenhum pagamento real". Os POSTs checam Origin/Referer (CSRF).

Rotas (`src/checkout.ts`):
- `GET /assinar?plano=mensal|anual&cnpj=` — escolha do plano (bônus do PDF anual como marcador amarelo), CNPJ validado com nome pela BrasilAPI (`GET /api/empresa?cnpj=`), e-mail, forma de pagamento (Pix, Pix Automático ou cartão) e garantia de 7 dias. Os botões "Assinar" da landing e o bloco travado da consulta (com o CNPJ preenchido) levam para cá.
- `POST /assinar` — e-mail ou CNPJ com assinatura ativa não duplica: a tela oferece "Entrar". Pix → `/assinar/pix/:id` (QR e código de teste, "Copiar", "Simular pagamento", polling em `GET /api/assinatura/:id`). Pix Automático → `/assinar/autorizar/:id` (autorização simulada) → mesmo caminho. Cartão → `/teste/pagamento/:id`, uma página de teste com Aprovar/Recusar e sem campos de cartão. Recusado → `/assinar/recusado/:id` com "Tentar de novo".
- "Simular pagamento" (só fake) chama o webhook real por HTTP local (`POST /webhooks/billing/fake` com `x-billing-secret`).
- Pago → `/assinar/sucesso/:id`. A assinatura e o assinante ficam ativos, e o e-mail com o link mágico vai para `data/mail-outbox/`.
- Painel, "Minha assinatura": plano, status, próxima cobrança ou fim do acesso. `POST /painel/assinatura/cancelar` mantém o acesso até o fim do período. `POST /painel/assinatura/reembolso` só vale até 7 dias: reembolso total, o acesso acaba e um e-mail local é enviado. Depois disso aparece a regra (anual: `ANNUAL_REFUND_AFTER_7D`). As duas ações exigem `confirmar=1`.

Rotina diária:

```bash
npm run billing:daily -- --hoje 2026-12-11
```

- 3 dias antes da renovação, grava o aviso por e-mail local. No cartão e no Pix Automático o texto diz "vamos cobrar". No Pix avulso diz "gere o Pix" e cria a nova cobrança pendente.
- Grava também o WhatsApp em dry-run em `data/outbox/<data>/<cnpj>-aviso_vencimento.json` (template `data/whatsapp/templates/aviso_vencimento.json`, não aprovado, não enviado). A tabela `billing_notices` impede repetir o aviso.
- Cobrança pendente com prazo vencido passa a vencida, e a assinatura fica em atraso.
- Assinatura cancelada encerra no fim do período.

Prova: `npm run web` e, em outro terminal, `python3 scripts/fluxo-checkout.py` (saída em `data/teste-checkout-parte2.txt`).

## 11. Cobrança (parte 3 — bateria completa e prints)

```bash
python3 scripts/teste-cobranca-parte3.py   # saída em data/teste-cobranca-parte3.txt
```

A bateria copia o banco para `/tmp`, sobe o servidor local (`DEV_LOGIN=1`, provedor fake), roda os casos e para o servidor. Para simular a passagem do tempo, recua datas só nessa cópia ou usa `billing:daily --hoje`. O servidor sobe duas vezes, com `ANNUAL_REFUND_AFTER_7D=nenhum` e com `proporcional`.

Casos cobertos:
- mensal e anual × Pix, Pix Automático e cartão, até o `/painel` pelo link mágico;
- cartão recusado;
- webhook duplicado (sem efeito duplo) e webhook com segredo errado (401);
- cancelamento (acesso até o fim do período, depois encerra);
- reembolso no dia 6 e no dia 8, nas duas políticas;
- aviso de renovação sem duplicar;
- cobrança vencida → em atraso → bloqueio;
- acesso ao `/painel` em cada estado.

Prints em `prints/` (`-desktop` 1280 e `-mobile` 390): assinar, pix, cartao-teste, recusado, sucesso, minha-assinatura-ativa e minha-assinatura-cancelada.

## 12. Textos de cobrança (copy-cobranca.md)

Os e-mails de cobrança estão em `src/billing/emails.ts`, com o texto de `copy-cobranca.md`: reembolso aprovado, aviso de renovação (cartão e Pix Automático), pagamento vencido e cancelamento confirmado. Todos são gravados só em `data/mail-outbox/`.
- `fill()` lança erro se sobrar alguma `{chave}`. Só `[A CONFIRMAR: link do WhatsApp]` fica literal.

No checkout, a nota de renovação depende do plano. A caixa "Li e concordo…" (`aceite=1`) começa desmarcada, e o servidor recusa o envio sem ela com 400.

## 13. Atendimento, troca de pagamento, reativar, carência e termos

- **Cancelar pelo atendimento:** `npm run sub:cancel -- (--cnpj X | --email Y) --por "atendente" [--motivo "..."]`. Tem o mesmo efeito do botão do painel: acesso até o fim do período e e-mail "Cancelamento confirmado" no outbox.
  - Fica registrado em `cancellations`: quem cancelou, quando, o canal (`painel` ou `atendimento`) e o motivo.
  - Rodar de novo não duplica o registro nem o e-mail. Sem assinatura ativa, o comando sai com erro (exit 1).
  - A função `cancelar()` em `src/billing/cancel.ts` serve para o painel, o atendimento e, no futuro, a palavra-chave do WhatsApp (não implementada).
- **Trocar forma de pagamento:** `/painel/assinatura/pagamento`, com CSRF e confirmação. Com a assinatura ativa, vale para a próxima cobrança. Em atraso, gera uma cobrança pendente no novo método; paga, a assinatura volta a ativa. No cartão, usa a página de teste do fake. Abre mesmo sem acesso ao painel.
- **Reativar:** `/painel/assinatura/reativar`. Cancelada e ainda no período, volta a renovar sem cobrar nada. Encerrada ou reembolsada, leva ao `/assinar` com e-mail e CNPJ preenchidos.
- **Provedores:** `reactivateSubscription`, `changePaymentMethod` e `createCharge` estão no fake. No Asaas são só esqueleto, marcado NÃO TESTADO.
- **Carência:** `GRACE_DAYS` (padrão 3, aprovado pelo Wesley). O `hasAccess` considera fim do período + carência, e o e-mail de vencido mostra essa data em `{data_fim_carencia}`.
- **Termos:** `GET /termos` lê `/workspace/licitacoes/copy-termos.md` (outro caminho com `LNH_TERMOS_PATH`). Os marcadores `[..]` saem em amarelo e a seção "Notas para o dono" não aparece. Sem o arquivo, a página mostra "Termos de Uso em preparação". O link está no rodapé e na caixa de concordância.
- **E-mails:** seguem `copy-cobranca.md` v3, com aviso 3a (cartão e Pix Automático) e 3b (Pix avulso). Só `[A CONFIRMAR: link do WhatsApp]` fica literal.

## Coleta diária do PNCP (dias úteis)

Script: `scripts/coleta-diaria.sh` (idempotente, com `flock`, log em `logs/coleta-diaria.log`).
Coleta o dia de hoje em America/Sao_Paulo e, de manhã em dia útil, também o dia anterior.
Este box não tem cron/crontab; no servidor, instale esta linha (`crontab -e`, relógio em UTC):

    0 9 * * 1-5 /workspace/licitacoes/app/scripts/coleta-diaria.sh

09:00 UTC = 06:00 em Brasília, antes do e-mail das 07:00.
