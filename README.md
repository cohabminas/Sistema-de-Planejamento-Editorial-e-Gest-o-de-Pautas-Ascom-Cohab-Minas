# Planejamento Editorial • Ascom Cohab Minas

Sistema de planejamento editorial e gestão de pautas da **Assessoria de Comunicação Social da Cohab Minas**, com login, papéis de acesso e banco de dados no **Supabase**.

![favicon](apple-touch-icon.png)

---

## ✨ O que há nesta versão (2.0)

**Segurança**
- Login por e-mail e senha (cadastro público **desligado**: só o administrador cria contas)
- Três papéis: **Administrador** (tudo + usuários), **Editor** (cria e edita) e **Leitor** (só visualiza)
- **Verificação em duas etapas (2FA/TOTP)**, obrigatória para usar poderes de administrador
- Regras de acesso aplicadas **no banco** (Row Level Security). Mesmo quem alterar o JavaScript no navegador não consegue burlar as permissões
- **Log de auditoria gerado pelo servidor**, imutável (ninguém edita nem apaga)
- Senhas fortes (12+ caracteres, maiúscula, minúscula, número e símbolo)
- Bloqueio progressivo após 5 tentativas de login erradas
- Logout automático por inatividade (30 min, com aviso)
- Sessão encerra ao fechar a aba (a menos que marque "Manter conectado")
- Usuário desativado perde o acesso na hora
- Content Security Policy, proteção contra clickjacking e **nenhuma biblioteca carregada de CDN** (tudo hospedado no próprio projeto)
- Exportação Excel protegida contra injeção de fórmulas
- A chave secreta (`service_role`) fica só numa Edge Function no servidor

**Experiência de uso**
- Tela de login institucional, recuperação de senha e convite por e-mail
- Sincronização **ao vivo**: o que um colega altera aparece na hora para todos
- Calendário com botão **Hoje**, legenda de cores, feriados móveis (Carnaval, Sexta-feira Santa, Corpus Christi) e resumo do mês
- **Visão agenda automática no celular**
- Busca sem acento e aviso de resultados em outros meses
- Prioridades com filtro por status e destaque de pautas atrasadas
- Realizados agrupados por mês; log agrupado por dia, com ícones
- Modal da pauta mostra quem criou e quem editou por último
- Atalhos de teclado (`N` nova pauta, `/` busca, `T` hoje, `←` `→` meses, `1`–`6` abas, `Ctrl+Enter` salvar)
- Importação automática das pautas salvas no navegador pela versão antiga
- Relatório com indicador de pautas atrasadas e distribuição por responsável
- Favicon com o símbolo hexagonal da Cohab (adapta ao modo escuro)

---

## 🆕 Versão 3.2 — Canais, prioridade automática, calendário estável e lixeira

- **Canal de destino**: a pauta começa por “Para onde vai esta demanda?” (Instagram, Intranet, Facebook, LinkedIn, TikTok, YouTube, X, Bom Dia Cohab, Site Cohab, WhatsApp, Imprensa). Catálogo reutilizável em `assets/js/canais.js`. Pautas antigas sem canal continuam abrindo normalmente.
- **Prioridade automática** pelos dias até a data prevista (faixas padrão: urgente até 1 dia ou atrasada, alta até 3, média até 7, baixa acima disso). Administradores ajustam em Prioridades › Faixas de prioridade. “Pauta quente” é só categoria editorial.
- **Calendário (computador)**: todas as linhas com a mesma altura, espaço fixo para feriado e para o resumo de pontinhos por status, títulos em uma linha (completo ao passar o mouse/foco), “Mostrar mais/menos” e lista do dia abaixo da grade.
- **Feriados de Belo Horizonte**: nacionais, municipais (Lei 1.327/1967 — Paixão, Corpus Christi, 15/08, 08/12) e pontos facultativos do Estado (calendário 2026, Diário do Executivo 02/12/2025). Anos sem decreto aparecem como “previsto”.
- **Excluir e restaurar**: editores e administradores excluem qualquer pauta; ela vai para a Lixeira (aba Log), com quem excluiu e quando. Só quem criou (ou administrador com 2FA) restaura.
- **Formulários**: toda a equipe vê as respostas; ações: Arquivar, Tornar sugestão, Converter em pauta. Pautas do calendário podem ser movidas para Sugestões.
- **Relatórios** no menu “Relatórios” do topo e no menu do usuário.
- **Acesso**: só e-mails exatamente `@cohab.mg.gov.br` (bloqueado também no banco, por gatilho em `auth.users`). Para o “Esqueci minha senha” chegar a qualquer pessoa da equipe, configure SMTP próprio em Authentication › Emails › SMTP Settings.
- Banco: `supabase/migrations/011_canais_prioridade_lixeira_formularios_dominio.sql` (já incluída em `schema.sql`).

**3.2.1** — a grade mostra a primeira demanda do dia em caixa completa e a linha de resumo (quantidade + bolinhas por status); “Mostrar mais / Mostrar menos” abre só a semana pedida; clicar no dia lista todas as demandas abaixo do calendário, uma embaixo da outra, em largura total. No cadastro, a Categorização fica numa caixa própria no topo (com Pauta quente/fria), seguida de 1 Identificação e Data, 2 Prioridade e Status (os quatro níveis, marcados sozinhos pela data), 3 Designação e 4 Briefing. Respostas de Formulários podem ser excluídas (migração `012_excluir_formularios.sql`). Relatórios saíram do menu do perfil e ficam no botão “Relatórios” do topo.

**3.2.2** — ao marcar os destinos, o formulário mostra os formatos de conteúdo de cada um (ex.: Instagram: Reels, Carrossel; YouTube: Vídeo, Shorts) e guarda tudo na mesma demanda (`pautas.formatos`, migração `013_formatos_por_destino.sql`). A lista de formatos de cada destino fica em `assets/js/canais.js`. A Categorização abre e fecha: recolhe sozinha quando todos os destinos têm formato e a pessoa segue para o resto do formulário, e mostra um resumo quando fechada. “Pauta quente / Pauta fria” voltou para a seção Classificação, Prioridade e Status.

**3.2.3** — grade com caixas de altura padrão e título em uma linha (reticências; título completo ao passar o mouse), mesmo espaçamento entre feriado, caixa, bolinhas e a borda do dia, e linha de resumo só com as bolinhas de status. O dia escolhido recebe o mesmo destaque suave do dia de hoje, sem rolar a página. A lista abaixo do calendário foi reorganizada (título, status e prioridade no topo; data, classificação, editoria e responsáveis em colunas; destinos com formatos; briefing). Textos explicativos repetidos saíram do cadastro.

**3.2.4 a 3.2.6** — a legenda acompanha a rolagem e tem rolagem própria; o menu de status dos cartões abre por cima do calendário; as explicações de Prioridade e Status na legenda ficam num ícone ⓘ. Na Categorização, o botão “+” cadastra um destino novo (ícone de etiqueta) e o “+” redondo de cada destino cadastra um formato novo; ficam salvos para toda a equipe (`canais_personalizados` e `formatos_personalizados`, migração `014_destinos_formatos_personalizados.sql`). Cadastro: editores e administradores; remoção: administradores (pelo banco).

**3.3.0** — animações e microinterações em todo o sistema (`assets/js/motion.js` + bloco “movimento” do CSS): menus, janelas, avisos e dicas entram e saem com curva de mola suave; o calendário anima o “Mostrar mais/menos”, a troca de mês e o destaque do dia escolhido; a Categorização abre e recolhe acompanhando a altura e os chips selecionados dão um leve “pulo”; listas animam a entrada de itens novos e o reposicionamento dos demais. Usa só `transform`/`opacity` sempre que possível e é desligado para quem ativa “reduzir movimento” no sistema.

**3.3.2** — a grade de destinos é fixa (11 destinos + “+” na 12ª posição). O destino ou formato criado pelo “+” vale só para aquela demanda e tem um “x” para tirar. As tabelas `canais_personalizados` e `formatos_personalizados` passam a guardar apenas o histórico de nomes já usados, que aparece como sugestão ao digitar (Tab ou → completa o nome).

**3.4.0** — na aba Log, a seção **Sugestões de categorização** lista os destinos e formatos já usados (quem registrou e quando) e permite que editores e administradores excluam cada um (migração 016). A exclusão só tira o nome do preenchimento automático (Tab): a linha fica marcada como removida e as demandas já cadastradas continuam iguais. Se o nome for usado de novo, a sugestão volta. Migração `015_sugestoes_categorizacao.sql` (funções `sugestao_registrar` e `sugestao_excluir`; remoção física bloqueada). O campo de destino novo usa o cinza dos destinos personalizados.

**3.5.0** - janela da demanda com o miolo rolável e o rodapé (Excluir, Mover para Sugestões, Cancelar, Salvar) sempre à vista, sem a página rolar por trás; no celular os botões ficam em duas linhas de mesmo tamanho e o campo de data não passa da caixa. Caixas de demanda com responsáveis e prioridade em ladrilhos do mesmo tamanho, alinhados à mesma borda dos ícones de destino. **Configurar prioridades** (aba Prioridades, só administradores): criar, editar, excluir e reordenar níveis (nome, cor, ícone, descrição, dias), escolher os critérios (prazo, classificação quente/fria, escolha manual na pauta), a regra quando mais de um se aplica e restaurar o padrão; vale para toda a equipe e fica no histórico. Filtro por prioridade na aba Prioridades. **Duplicar e Mover** pelo botão direito (ou pressionar e segurar no celular) sobre qualquer demanda, com calendário compacto. Migração `017_prioridades_configuraveis_e_acoes_rapidas.sql` (`prioridade_calcular`, `prioridade_config_salvar`, `prioridade_config_restaurar`, `pauta_duplicar`, `pauta_mover`; coluna `pautas.nivel_manual`; `config_prioridade.regras`).

## 🆕 Versão 3.0 — Portal de pautas, respostas recebidas e disparos programados

**Portal público** — `https://cohabminas.github.io/Sistema-de-Planejamento-Editorial-e-Gest-o-de-Pautas-Ascom-Cohab-Minas/pautas/`
- Página própria (pasta `pautas/`), sem login, menu ou dados internos. Abre direto no celular e funciona ao atualizar a página (é um arquivo estático, compatível com o GitHub Pages).
- Etapas curtas: Identificação → tipo (agenda futura, ação realizada ou outra pauta) → perguntas só do caminho escolhido (05–23) → revisão com "Editar" → **Enviar pauta**. A confirmação só aparece depois que o servidor confirma a gravação. Há proteção contra clique duplo, mensagem de erro com "Tentar novamente" e rascunho guardado na aba.
- O campo de setor usa a lista oficial cadastrada em **Sugestões › Envios e agendamentos › Setores do formulário** (com a opção "Outro"). Enquanto a lista estiver vazia, a pessoa digita o setor. O sistema não inventa organograma.
- O e-mail de contato no aviso de privacidade é definido em `assets/js/config.js` (`ASCOM_EMAIL`). Enquanto estiver vazio, o texto diz apenas "procure a ASCOM".

**Aba Sugestões** agora tem três áreas: *Banco de ideias* (como antes), *Respostas recebidas* e *Envios e agendamentos* (só administradores).
- **Respostas recebidas:** as mais recentes aparecem primeiro, e as novas têm um destaque discreto. Há busca (título, nome, e-mail, setor) e filtros por tipo, status e período. A lista atualiza sozinha pelo canal do banco (sem rótulo "Ao vivo") e também pelo botão "Atualizar".
  - O detalhe mostra todas as respostas, links, contato, histórico e anotações internas. O relato original nunca é alterado.
  - Ações: *Em análise*, *Solicitar complemento*, *Arquivar*, *Encaminhar* e *Converter em pauta*. Na solicitação de complemento, o pedido fica registrado e o seu programa de e-mail abre a mensagem já escrita. No encaminhamento, você escolhe um usuário ativo e escreve uma orientação; a pessoa vê só a resposta e a orientação. Na conversão, o formulário de pauta abre preenchido e editável. A gravação é atômica, com o vínculo registrado, e a prioridade nunca vira urgente automaticamente; converter duas vezes é bloqueado.
  - Status: Nova, Em análise, Encaminhada, Convertida e Arquivada. Toda ação fica no histórico da resposta e no Log.
- **Envios e agendamentos:**
  - **E-mail e agendamento:** assunto, texto do e-mail padrão (editável, com `[BOTAO]`) e a lista de e-mails colada, sem cadastro de nomes.
    - Programação: *Enviar agora*, *Agendar uma vez*, *Semanal* (vários dias), *Quinzenal* ou *Mensal*. No mensal, você escolhe a regra para meses curtos: enviar no último dia ou pular aquele mês.
    - Os horários seguem o fuso de Brasília (America/Sao_Paulo), e as próximas 5 ocorrências aparecem antes de salvar.
    - Também dá para pré-visualizar o e-mail (HTML e texto), ver o formulário e enviar um teste para um endereço indicado.
    - Ações: salvar rascunho, ativar, pausar, retomar, editar, duplicar e cancelar. As alterações valem só para os próximos envios.
    - Antes de qualquer envio real aparece uma confirmação.
    - O histórico mostra cada execução e cada destinatário. "Reenviar só as falhas" também pede confirmação.
  - **Gerências do formulário:** a lista suspensa do formulário (já com as 24 do Google Forms). Quando alguém adiciona um setor que não está na lista, ele chega aqui para aprovar ou recusar.

### Como funciona por dentro
| Parte | Onde |
|---|---|
| Tabelas | `setores`, `contatos`, `contato_grupos`, `contato_grupo_membros`, `campanhas`, `campanha_destinatarios`, `campanha_execucoes`, `envios`, `pautas_recebidas`, `pauta_recebida_eventos`, `submissao_limites` (migrações `005`, `006`, `007`) |
| Envio público | Edge Function **`pautas-publicas`** (sem JWT). Valida cada tipo, tamanhos, e-mail, datas e horários. Ignora status, responsável ou vínculo vindos do navegador. Tem campo-isca anti-robô, tempo mínimo de preenchimento, limite por IP (5 envios em 10 min e 20 por hora, guardando só um hash diário do IP), idempotência (`submission_key`) e CORS restrito (`ALLOWED_ORIGINS`). As tabelas continuam **fechadas para visitantes** (RLS). |
| Painel | RPCs `pauta_recebida_status/nota/visualizar/encaminhar/converter` (exigem administrador com 2FA). O usuário designado só lê a resposta encaminhada a ele. |
| Disparos | Edge Function **`disparos`**: ações do painel exigem sessão + `is_admin()`; o ciclo automático exige o segredo do agendador (guardado no **Vault**). |
| Agendador | `pg_cron` roda `disparos-tick` **a cada 5 minutos**: `public.disparos_cron_tick()` → `pg_net` → `disparos`. Funciona com todos os computadores desligados. |

Regras de envio:
- Os instantes ficam gravados em UTC, e a recorrência é calculada no fuso da campanha (`assets/js/agenda.js`, o mesmo código no navegador e no servidor).
- Cada execução é reservada de forma atômica, com execução única por campanha e horário, e guarda um retrato dos destinatários ativos e do texto daquele momento.
- O envio é individual, em lotes de 40, com chave de idempotência no provedor.
- Falha temporária: nova tentativa em 5, 10 e 20 minutos (máximo de 3). Rejeição definitiva: registrada, sem repetição.
- Um envio interrompido vira **"incerto"** e não é reenviado às cegas.
- **Ocorrência perdida** (servidor fora do ar por mais de 3 horas): não é disparada atrasada. A campanha mostra um aviso, e o administrador decide se envia manualmente.
- "Aceito pelo provedor" ≠ "entregue na caixa de entrada".

### ✉️ Disparos de e-mail — conectar a conta que envia
Para enviar e-mails, o sistema precisa de uma conta de envio. Não é preciso a TI: dá para fazer sozinho em cerca de 5 minutos.
**Enquanto ela não for conectada, nada é enviado** (e nada é simulado). O painel mostra um aviso amarelo.

1. Crie uma conta gratuita em **brevo.com** (até 300 e-mails por dia).
2. Em *Senders, Domains & Dedicated IPs › Senders*, adicione o e-mail que vai aparecer como remetente (ex.: o e-mail da ASCOM) e clique no link de confirmação que chega nele.
3. Em *SMTP & API › API Keys*, gere uma chave.
4. No Supabase, em *Edge Functions › Secrets*, cadastre:
   - `EMAIL_PROVIDER` = `brevo`
   - `EMAIL_API_KEY` = a chave gerada
   - `EMAIL_FROM` = o e-mail confirmado no passo 2
5. Abra **Sugestões › Envios e agendamentos**. O aviso fica verde. Use **Enviar teste** para o seu e-mail antes de programar.

Se os testes caírem no spam, peça à TI para autenticar o domínio no Brevo (SPF/DKIM). Isso melhora a entrega, mas não é obrigatório para começar.
O Resend também funciona (`EMAIL_PROVIDER` = `resend`), mas exige domínio verificado.

Nunca coloque chaves no `config.js`, no repositório nem no navegador.

### 📨 Envio coletivo, cópia e "Responder para" (v3.1)
Em **Sugestões › Envios › Configurações de envio** (só administradores):
- **Envio coletivo** (ligado por padrão): cada disparo vira **um único e-mail** com todos os endereços da lista no "Para" (em blocos de até 90, limite do Brevo de 99 destinatários por mensagem). Endereços repetidos entram uma vez só. Quem recebe vê os outros endereços e pode usar "Responder a todos".
- **Em cópia (Cc):** padrão `acs@cohab.mg.gov.br` (até 10). Só é usada no envio coletivo, para não gerar uma cópia por pessoa no envio separado.
- **Responder para (Reply-To):** padrão `acs@cohab.mg.gov.br`. As respostas vão para o Outlook institucional, mesmo o e-mail saindo pela conta do Google.
- Vale para envios agendados, recorrentes, "Enviar agora", reenvios e testes. Antes de "Enviar agora" ou "Ativar", a confirmação mostra o modo, a lista de destinatários, a cópia e o "Responder para".
- O histórico de cada disparo registra o modo, a cópia e o "Responder para" usados.
- O link do formulário é o mesmo para toda a campanha (não identifica a pessoa), então juntar os destinatários não expõe nada individual.
- O pedido de complemento (Respostas recebidas) abre o seu programa de e-mail já com a cópia configurada.

Os dados ficam na tabela `config_envio` (migração `009`). Conversas: o assunto de cada campanha é sempre o mesmo, o que ajuda o Gmail e o Outlook a agrupar as mensagens e respostas.

### Retenção (LGPD)
O portal coleta só nome, setor e e-mail institucional, além do conteúdo da pauta, para a finalidade informada na página. O controle anti-abuso guarda só um hash diário do IP, apagado após 1 dia. Defina com a Companhia o prazo de guarda das respostas arquivadas. Para apagar respostas antigas, um administrador pode rodar no SQL Editor, por exemplo: `delete from pautas_recebidas where status = 'arquivada' and enviado_em < now() - interval '2 years';`.

### Reverter (rollback)
As migrações são aditivas. Para desligar: `select cron.unschedule('disparos-tick');`. Para remover o módulo, apague as Edge Functions `disparos` e `pautas-publicas` e as tabelas listadas acima. O restante do sistema não depende delas.

## 🆕 Versão 2.7

- **Celular, Lista ou Mês:** um seletor ao lado de "Legenda" alterna entre a lista e a grade do mês. Na grade, como no Google Agenda e no Calendário do iPhone, cada dia mostra pontinhos na cor do status das pautas (o anel indica feriado). Ao tocar num dia, as pautas aparecem logo abaixo, com o botão "+ Pauta". O formato escolhido fica salvo no aparelho.
- **Deslizar para trocar de mês:** na grade do celular e em telas de toque, deslizar para a esquerda ou para a direita passa para o mês seguinte ou anterior, com uma transição suave.
- **Navegação no fim do calendário:** no computador e na grade do celular há "Anterior" e "Próximo" no rodapé do calendário, e não é mais preciso voltar ao topo. Ao trocar de mês por ali, a página sobe até o início do mês novo.

## 🆕 Versão 2.6

- **Agenda no celular:** a lista não fica mais presa em um mês só. No topo, o botão "Carregar mês anterior" mostra os meses passados, e a tela continua no mesmo ponto em que você estava. No fim da lista, o próximo mês carrega sozinho conforme você rola, um mês por vez, e também há um botão "Carregar próximo mês". Cada mês tem um título ("Novembro 2026"), e um mês sem pautas mostra um atalho para criar a primeira. Escolher mês e ano no seletor volta a lista para o mês escolhido. O limite é de 24 meses para cada lado.

## 🆕 Versão 2.5

- **Seleção no formulário:** as opções de prioridade não têm mais contorno branco em volta do ícone. Pauta quente selecionada ganha borda e fundo suave laranja, e pauta fria, borda e fundo azul-claro.
- **Status "ao vivo":** a bolinha do status selecionado pulsa como um indicador "ao vivo", no formulário e no filtro da aba Prioridades. Para quem ativou "reduzir movimento" no sistema, a animação fica desligada.

## 🆕 Versão 2.4

- **Pauta fria:** ganhou um floco de neve azul-claro, menor e mais discreto que a chama da pauta quente, para que a quente continue em destaque.
- **Aba Usuários:** as três etiquetas de papel viraram o botão "Legenda", no mesmo padrão do calendário. O seletor de papel mostra o ícone e o nome do papel escolhido (coroa para Administrador, lápis para Editor e olho para Leitor), tanto na tabela quanto no cadastro.

## 🆕 Versão 2.3

- **Legenda enxuta:** cada informação tem um formato próprio, em vez de 10 cores soltas. Prioridade vira um ícone de barras de sinal (1, 2 ou 3 barras) e um quadrado "!" para urgente. Pauta quente ganha uma chama ao lado do título, e a fria, que é o padrão, fica sem ícone. O status já vem escrito no card e mantém a cor da barra lateral. A legenda completa fica no botão "Legenda", e todo ícone mostra o significado ao passar o mouse ou tocar. Isso segue a WCAG 1.4.1: a cor nunca é o único jeito de entender a informação.
- **Privacidade (LGPD):** os dispositivos confiáveis não guardam mais o IP. A coluna foi removida (migração `004_remove_ip_dispositivos.sql`), e a Edge Function `admin-users` v4 não lê mais o IP. As senhas continuam em bcrypt (hash de mão única), e os códigos de dispositivo, em SHA-256.

## 🆕 Versão 2.2

- **Prioridade por nível:** as posições numéricas (#1, #2, #3) viraram etiquetas coloridas — **Baixa** (azul), **Média** (amarelo), **Alta** (laranja) e **Urgente** (vermelho). A etiqueta fica por último no card, mostra o nome ao passar o mouse e pode ser trocada direto na aba Prioridades. A lista é ordenada por nível e depois por data. Na migração, as 3 primeiras demandas ativas viraram "Alta" e as demais "Média"; a coluna numérica antiga foi mantida no banco.
- **Caixas de texto e cards:** o briefing tem altura mínima, cresce com o texto e só redimensiona na vertical. Nos cards do calendário, status e etiquetas quebram linha em vez de cortar o texto, e o título usa até 2 linhas. Validado de 320 px a 1920 px, nos temas claro e escuro.
- **2 etapas / dispositivo confiável:** os arquivos agora são carregados com versão (`?v=2.2.0`), então o navegador não usa mais uma cópia antiga do sistema (essa era a causa de o "lembrar por 30 dias" ser ignorado). Se o registro do dispositivo falhar, aparece um aviso em vez de falhar em silêncio. Remover um cadastro de 2FA **não concluído** não apaga mais os dispositivos confiáveis. A confiança continua após fechar o navegador ou sair da conta; só se perde em modo anônimo ou se o navegador estiver configurado para apagar os dados do site ao fechar.
- **Tema:** o claro é o padrão; o escuro fica em *menu do usuário → Tema escuro*.
- **Banco:** rode `supabase/migrations/003_prioridade_niveis_dispositivos.sql` em bancos criados antes da v2.2 (já incluída no `schema.sql`).

## 🆕 Versão 2.1

- **Usuários novos já entram ativos** e com o papel escolhido no cadastro (Leitor, Editor ou Administrador).
- **Senha temporária gerada pelo sistema** (padrão): funciona sem e-mail. A senha aparece uma única vez para o administrador repassar, e no primeiro acesso a pessoa é obrigada a criar a própria senha. Até trocar, ela não acessa nenhum dado (regra aplicada no banco).
- **Dispositivos confiáveis**: ao digitar o código de 2 etapas, marque "Confiar neste dispositivo". Por 30 dias o código não é pedido de novo nele, **exceto em situações de risco** (veja abaixo).
- **Tema escuro** em tons de cinza, com botão discreto no topo (e na tela de login). A preferência fica salva no navegador e na conta.
- **Interface mais limpa**: sem aviso de importação da versão antiga, sem botão "Hoje", sem indicador "Ao vivo" (a sincronização continua automática) e sem contadores espalhados. Números e indicadores ficam **só no Relatório**, que ganhou "Em andamento", "Média por semana", "Próximos 7 dias", "Sugestões no banco" e "Por responsável".
- **Calendário**: seletores de mês e ano com o mesmo tamanho, num único controle alinhado.

### Quando o código de 2 etapas volta a ser pedido (situações de risco)
| Situação | O que acontece |
|---|---|
| Dispositivo novo ou não marcado como confiável | Pede o código |
| Passaram-se 30 dias | Pede o código e renova a confiança |
| Navegador ou sistema diferente no mesmo aparelho | Pede o código |
| Senha alterada ou redefinida | Todos os dispositivos deixam de ser confiáveis |
| 2FA removido ou redefinido | Todos os dispositivos deixam de ser confiáveis |
| Usuário desativado ou com papel alterado | Todos os dispositivos deixam de ser confiáveis |
| "Sair de todos os dispositivos" ou remoção em "Minha conta" | Deixa de ser confiável |

A confiança é verificada **no servidor** (token secreto guardado só como hash, vinculado à sessão). Copiar o navegador de outra pessoa não basta: também é preciso a senha.

---

## ✉️ E-mails: por que não chegavam e como resolver

O Supabase vem com um servidor de e-mail **só para testes**, que:
1. **só entrega para quem é membro da equipe do projeto no Supabase** (outros endereços são recusados), e
2. tem **limite muito baixo por hora** (o erro "email rate limit exceeded").

Por isso convites e "Esqueci minha senha" não chegavam. **A solução definitiva é configurar um SMTP próprio**:

1. Escolha um serviço de envio. Opções compatíveis: o e-mail institucional da Cohab (peça à TI os dados de SMTP), **Brevo** ou **Resend** (ambos com plano gratuito), Amazon SES, SendGrid, Postmark ou ZeptoMail.
2. Para não cair no spam, a TI deve configurar **SPF, DKIM e DMARC** do domínio de envio (ex.: `nao-responda@cohab.mg.gov.br`).
3. No Supabase: **Authentication → Emails → SMTP Settings → Enable custom SMTP** e preencha host, porta (587), usuário, senha, remetente e nome ("Ascom Cohab Minas").
4. Depois, em **Authentication → Rate Limits**, ajuste "emails por hora" (o padrão com SMTP próprio é 30).
5. Opcional: em **Authentication → Emails → Templates**, traduza os e-mails para português.

**Enquanto o SMTP não estiver configurado**, use **Senha temporária** (aba Usuários → ícone da chave → "Gerar senha temporária"). Não depende de e-mail.

---

## 📱 Recuperação por SMS ou WhatsApp (avaliação)

**É possível**, com limitações:

- O Supabase envia códigos por **SMS** via Twilio, MessageBird, Vonage ou TextLocal, e por **WhatsApp somente via Twilio** (ou Twilio Verify).
- **Custo por mensagem** (cobrado pelo provedor) e exige conta paga no Twilio. Para WhatsApp, o número remetente precisa ser aprovado pela Meta.
- Cada usuário precisaria cadastrar e confirmar o celular.
- SMS é considerado um fator **mais fraco** que o app autenticador (risco de troca de chip/SIM swap), então serviria para *recuperar acesso*, não para substituir o 2FA.

**Recomendação:** para uma equipe pequena, a **senha temporária gerada pelo administrador** (já implementada) resolve a recuperação sem custo e sem depender de e-mail. Se a equipe crescer, vale ativar SMTP próprio primeiro; SMS/WhatsApp só se houver demanda real, via Twilio Verify.

---

## 📁 Estrutura

```
├── index.html                  → aplicação
├── favicon.svg / .ico / .png   → ícones com o hexágono Cohab
├── manifest.webmanifest
├── _headers                    → cabeçalhos de segurança (Netlify / Cloudflare Pages)
├── assets/
│   ├── js/config.js            → ⚠️ SUAS CHAVES DO SUPABASE (editar)
│   ├── js/app.js               → lógica do sistema
│   ├── css/app.css             → estilo compilado (Tailwind)
│   ├── fonts/                  → Inter
│   └── vendor/                 → supabase-js e Font Awesome (locais)
├── supabase/
│   ├── schema.sql              → banco completo (instalação do zero)
│   ├── migrations/002_*.sql    → atualização da v2.0 para a v2.1 (bancos já existentes)
│   └── functions/admin-users/  → Edge Function de gestão de usuários
├── src/input.css + tailwind.config.js + package.json → só para recompilar o CSS
```

---

## 🚀 Passo a passo de instalação

### 1. Criar o projeto no Supabase
1. Acesse [supabase.com](https://supabase.com) → **New project**.
2. Região recomendada: **South America (São Paulo)**.
3. Guarde a senha do banco num gerenciador de senhas.

### 2. Criar as tabelas e regras de segurança
1. No painel do projeto: **SQL Editor → New query**.
2. Abra `supabase/schema.sql`, copie **todo** o conteúdo, cole e clique em **Run**.
3. Deve aparecer *Success*. (Pode rodar de novo sem problema.)

### 3. Configurar a autenticação (importante!)
Em **Authentication**:

| Onde | O que fazer |
|---|---|
| **Sign In / Providers → Email** | Desative **"Allow new users to sign up"** ← essencial; mantenha **"Confirm email"** ativo |
| **Sign In / Providers → Email → Password** | Tamanho mínimo **12** e exigir *lowercase, uppercase, digits and symbols* |
| **Attack Protection** | Ative **Leaked password protection** (se o plano permitir) e, se quiser, **CAPTCHA** |
| **Multi-Factor** | Confirme que **TOTP (App Authenticator)** está habilitado |
| **URL Configuration** | **Site URL** = endereço onde o sistema vai ficar (ex.: `https://SEU-USUARIO.github.io/NOME-DO-REPO/`). Em **Redirect URLs** adicione esse mesmo endereço e `http://localhost:5500/**` para testes |
| **SMTP Settings** (recomendado) | Configure um e-mail próprio. O e-mail padrão do Supabase envia poucas mensagens por hora; sem SMTP, prefira criar usuários com **senha temporária** |

### 4. Criar o primeiro administrador
1. **Authentication → Users → Add user → Create new user**: informe seu e-mail e uma senha forte, marque **Auto Confirm User**.
2. No **SQL Editor**, rode (trocando o e-mail e o nome):
   ```sql
   update public.profiles set role = 'admin', nome = 'Davi Caetano'
   where email = 'seu.email@cohab.mg.gov.br';
   ```
3. Depois de entrar no sistema, vá em **Minha conta → Ativar 2FA** e escaneie o QR Code com Google Authenticator, Microsoft Authenticator ou Authy. Sem 2FA o administrador funciona como Editor.

> 💡 Cadastre **dois administradores** com 2FA. Se um perder o celular, o outro redefine o 2FA dele pela aba **Usuários**.

### 5. Publicar a Edge Function `admin-users` (criar/desativar/excluir usuários)
**Pelo painel (mais fácil):**
1. **Edge Functions → Deploy a new function → Via Editor**.
2. Nome: `admin-users` (exatamente assim).
3. Apague o código de exemplo, cole o conteúdo de `supabase/functions/admin-users/index.ts` e clique em **Deploy**.
4. **Edge Functions → Secrets → Add new secret**:
   - Name: `ALLOWED_ORIGINS`
   - Value: a origem do site, **sem caminho**, ex.: `https://SEU-USUARIO.github.io` (para várias, separe por vírgula: `https://SEU-USUARIO.github.io,http://localhost:5500`)

**Ou pela linha de comando:**
```bash
npm i -g supabase
supabase login
supabase link --project-ref SEU_PROJECT_REF
supabase functions deploy admin-users
supabase secrets set ALLOWED_ORIGINS="https://SEU-USUARIO.github.io"
```

### 6. Colocar as chaves no sistema
1. **Project Settings → API Keys** (ou **Data API**).
2. Abra `assets/js/config.js` e preencha:
   ```js
   SUPABASE_URL: 'https://xxxxxxxx.supabase.co',
   SUPABASE_ANON_KEY: 'eyJhbGciOi...'   // chave "anon public" ou "publishable"
   ```
3. ⚠️ **Nunca** use a chave `service_role` / `secret` nesse arquivo.

### 7. Testar no computador
O sistema precisa rodar por um servidor (abrir o `index.html` com duplo clique não funciona com o login). Com o Node instalado, na pasta do projeto:
```bash
npx serve -l 5500 .
```
Acesse `http://localhost:5500`. Alternativa: extensão **Live Server** do VS Code (porta 5500).

---

## 🐙 Como anexar ao GitHub

### Opção A — pelo navegador (sem instalar nada)
1. Entre no GitHub e clique em **New repository** (ou abra o repositório da Cohab, se você tiver permissão de escrita).
   - Nome sugerido: `planejamento-editorial-cohab`
   - Para usar o GitHub Pages gratuito, o repositório precisa ser **Public**. Não há risco: o código não contém segredos; a segurança está no Supabase.
2. Descompacte o ZIP no computador.
3. No repositório: **Add file → Upload files**.
4. Abra a pasta descompactada, selecione **todo o conteúdo de dentro dela** (não a pasta em si, nem o .zip) e arraste para a página. As subpastas (`assets`, `supabase`, `src`) vão junto.
5. Escreva uma mensagem como `Versão 2.0 com login e Supabase` e clique em **Commit changes**.
6. **Settings → Pages → Build and deployment**: Source **Deploy from a branch**, Branch **main** / **/(root)** → **Save**.
7. Em 1–2 minutos o endereço aparece no topo da página de Pages. Use-o nos passos 3 (URL Configuration) e 5 (`ALLOWED_ORIGINS`) do Supabase.

### Opção B — pelo terminal (Git)
```bash
cd caminho/da/pasta-descompactada
git init
git add .
git commit -m "Versão 2.0 com login, papéis e Supabase"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/planejamento-editorial-cohab.git
git push -u origin main
```

### Sobre o repositório `cohabminas/...`
Ele pertence à conta/organização **cohabminas**. Para enviar direto para ele, peça ao dono que adicione seu usuário em **Settings → Collaborators** (ou como membro da organização). Outra opção é criar o repositório na sua conta (Opção A ou B) e depois transferi-lo em **Settings → Danger Zone → Transfer**.

### Hospedagem com segurança extra (opcional)
O GitHub Pages não permite cabeçalhos HTTP personalizados. Se publicar no **Netlify** ou **Cloudflare Pages** (ambos gratuitos e conectam ao GitHub), o arquivo `_headers` já ativa HSTS, bloqueio de iframe, CSP completa e outras proteções automaticamente.

---

## 👥 Papéis e permissões

| Ação | Leitor | Editor | Admin (com 2FA) |
|---|:-:|:-:|:-:|
| Ver calendário, prioridades, realizados, sugestões, log | ✅ | ✅ | ✅ |
| Criar/editar pautas, mudar status, reordenar | — | ✅ | ✅ |
| Criar/agendar/remover sugestões, notas no log | — | ✅ | ✅ |
| Excluir pautas | — | — | ✅ |
| Criar, desativar, excluir usuários, mudar papéis | — | — | ✅ |
| Gerar senha temporária, redefinir 2FA ou remover dispositivos confiáveis de outra pessoa | — | — | ✅ |
| Alterar o próprio papel | — | — | — (bloqueado) |

---

## 🆘 Emergências

**Único administrador perdeu o celular do 2FA**
No SQL Editor do Supabase:
```sql
-- 1) libera temporariamente o admin sem 2FA
create or replace function public.mfa_required_for_admin() returns boolean language sql immutable as $$ select false $$;
-- 2) apague o fator antigo: Authentication → Users → (usuário) → remova o MFA factor
-- 3) entre, reative o 2FA em "Minha conta" e volte a exigir:
create or replace function public.mfa_required_for_admin() returns boolean language sql immutable as $$ select true $$;
```

**Suspeita de conta comprometida**
Aba **Usuários → desativar** a pessoa (encerra as sessões na hora). Depois, redefina senha e 2FA.

**Tela "Conexão com o Supabase não configurada"**
Faltou preencher `assets/js/config.js`.

**"Função admin-users indisponível"**
A Edge Function não foi publicada (passo 5) ou `ALLOWED_ORIGINS` não contém o endereço do site.

---

## 🎨 Alterar o visual (opcional, para desenvolvedores)
O CSS é pré-compilado. Se mudar classes do Tailwind no HTML/JS:
```bash
npm install
npm run build:css
```

---

Assessoria de Comunicação Social • Cohab Minas
Rod. Papa João Paulo II, 4001 – 14º andar (Prédio Gerais), Belo Horizonte – MG
