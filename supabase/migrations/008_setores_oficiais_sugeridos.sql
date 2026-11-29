-- =============================================================================
-- 008 — Lista de gerências do formulário (a mesma do Google Forms) e setores
-- sugeridos por quem preenche ("adicionar meu setor"), aguardando aprovação.
-- =============================================================================
alter table public.setores add column if not exists sugerido boolean not null default false;

insert into public.setores (nome) values
 ('Presidência'),('Gabinete da Presidência'),('Vice-Presidência'),('Assessoria de Comunicação Social (ASCOM)'),
 ('Assessoria de Inovação'),('Diretoria de Habitação'),('Diretoria Administrativa'),('Diretoria de Engenharia e Desenvolvimento'),
 ('Procuradoria Jurídica'),('Tratamento de Dados Pessoais (LGPD)'),('Auditoria Interna'),('Escritório de Governança e Integridade'),
 ('Escritório de Projetos Estratégicos'),('Escritório de Processos e Indicadores'),('Gerência de Atração de Investimentos e Novos Negócios'),
 ('Gerência de Pessoas e Recursos Humanos'),('Gerência de Finanças'),('Gerência de Engenharia'),('Gerência de Patrimônio'),
 ('Gerência de Regularização'),('Gerência de Administração'),('Gerência de Contratos Habitacionais'),('Gerência de Gestão de Ativos'),
 ('Escritório de Atendimento Regional')
on conflict (nome) do nothing;
