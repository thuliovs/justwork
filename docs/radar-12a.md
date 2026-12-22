# Etapa 12A — auditoria e decisões

Base auditada: `main` em `c46c2f9559c5fc80901ebadd58f800c31c5d3581`, árvore limpa antes das alterações. Consulta somente leitura: 2.938 jobs e 2.938 source listings, 26 fontes (25 ativas); 2.354 jobs `other`. Todos os jobs estavam `active`, nenhuma ação pessoal persistida e nenhuma descrição com menos de 100 caracteres. Portanto não há exemplos **reais** de vagas fechadas, avaliadas ou com descrição ausente; esses comportamentos são cobertos com dados de teste temporários e removidos após o teste.

Referência auditável: `test/fixtures/radar-audit.tsv` fixa IDs reais, rótulos humanos (`positive`, `negative`, `ambiguous`) e motivos sem copiar descrições. Há famílias, senioridades, geografia elegível/incerta/inelegível, `other` técnico, suporte, vendas e gestão. Os rótulos foram fixados antes de escrever as regras. Esta amostra foi escolhida intencionalmente para cobrir casos difíceis, não é uma amostra aleatória; exemplos vistos durante o desenho das regras não são prova de generalização. A base não contém a categoria de dados insuficientes pedida; apenas casos simulados podem verificar esse fallback. Rodar `npx tsx scripts/evaluate-radar.ts` para comparar as posições da amostra no ranking anterior e na fila nova.

Anteriormente, `src/lib/radar/repository.ts` colocava `saved` à frente, depois `eligible` e `uncertain`, seguidos de `first_seen_at`: não consultava função profissional, senioridade ou aplicação existente; não impunha status `active` nem `new`. Uma vaga de Sales Development Representative elegível podia assim aparecer em primeiro.

Agora o perfil e as regras ficam em `src/lib/radar/profile.ts` e `relevance.ts`. Título de função não-dev tem veto explícito; título de engenharia ou título técnico **com** responsabilidade de desenvolvimento fornecem a evidência principal. Família classificada é apenas um sinal adicional; stack pontua apenas após evidência de engenharia; Junior/Engineer II têm reforço, Senior e Staff/Principal são penalizados. Requisitos numéricos de anos são procurados exclusivamente no contexto de “years ... experience”, com exceção para “nice to have/preferred” próximo do requisito. Não há inferência de autorização de trabalho. Descrições escassas recebem penalização, nunca um bónus por ausência de sinais negativos. Números são **ordenação**, não probabilidades.

Na fila padrão, o mesmo predicado SQL serve à contagem e à página: `active`, sem candidatura, estado pessoal novo/ausente, geografia não inelegível e prioridade profissional alta/revisão. Prioridade, pontuação, geografia e recência são ordenadas em SQL antes de `LIMIT/OFFSET`; a seleção `all=1` dá acesso ao inventário completo e filtros manuais continuam disponíveis. O cálculo lê campos canónicos existentes, sem migration, escrita ou alteração de dados brutos, histórico, elegibilidade e ações pessoais.

Limitações: padrões regex em SQL e TypeScript partilham expressões e pesos, mas normalização HTML/whitespace pode divergir em textos extremos; uma vaga de engenharia de plataforma altamente especializada pode ainda subir por título e vocabulário de stack. A pesquisa por anos não distingue todos os formatos possíveis de diferenciais. A consulta ainda faz varredura regex das descrições em cada acesso (~3 mil linhas); se o volume aumentar muito, medir e considerar índice/derivação após evidência de gargalo. Não houve holdout independente nem casos reais fechados/incompletos. Atualização de segurança do Next.js e agendamento Linux ficam fora desta entrega.

## Avaliação da amostra (reproduzível)

`npx tsx scripts/evaluate-radar.ts`, avaliando apenas os IDs fixados, com `ambiguous` contado como não positivo no Top N, e recall de positivos com geografia não inelegível:

| Métrica | Antes (ranking antigo) | Depois (fila padrão) |
| --- | ---: | ---: |
| Precision@10 | 10% | 100% |
| Precision@20 | 25% | 100% |
| Recall dos positivos geograficamente disponíveis | 100% (inventário visível, sem filtro profissional) | 100% |
| Irrelevantes no Top 20 amostrado | 9 | 0 |
| Positivos da amostra fora da fila principal | n/a | 0 |

As primeiras posições reais da fila incluem Software Engineer II (Elastic), Junior Software Developer (Create IT), Software Engineer New Grad (SingleStore), Data API Engineer (Supabase) e Full-Stack Engineer (ElevenLabs). Em contraste, Sales Development Representative (Talkdesk), Support Engineer EMEA (Supabase), Engineering Manager (Supabase), Field Marketing Manager (Linear) e Talent Operations Coordinator (Supabase) ficam na prioridade baixa. A Sales elegível que liderava a amostra antiga deixou de entrar na fila padrão. Nos 2.938 jobs, o avaliador puro distribui 208 alta, 436 revisão, 2.294 baixa; a fila filtrada tem 362 vagas (inclui `uncertain` geográfico, exclui `ineligible`). Dentre as 2.354 `other`, 188 têm prioridade alta/revisão; não são descartadas pelo rótulo.

Falsos positivos e negativos **na amostra, na fila principal**: nenhum após o ajuste de limiar. Isso não significa ausência de erros nas 2.938 vagas: `other` especializado, experiência expressa fora dos formatos reconhecidos, e limitações geográficas permanecem casos para verificação manual. A amostra de desenvolvimento também foi usada na avaliação; é necessária validação independente antes de alegar generalização.
