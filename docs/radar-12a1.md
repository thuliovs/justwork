# Etapa 12A.1 — estabilização, não uma nova etapa do roadmap

## Evidência e amostra independente

As alterações não commitadas da 12A foram preservadas. Antes de analisar qualquer score da nova amostra, foram selecionados e rotulados os **60 IDs novos** em `test/fixtures/radar-validation.tsv` (sem interseção com os 66 IDs da 12A). Seleção: 46 estratificados por títulos junior/II, engenharia geral, senior, `other` técnico/não técnico e funções híbridas/suporte; dez IDs ordenados por `md5(id || ':radar-12a1-random')` no universo `eligible`/`uncertain`; quatro IDs por `md5(id || ':radar-12a1-eligible')` no estrato `eligible`. A seleção aleatória ficou desequilibrada quanto à geografia (todos os dez primeiros eram `uncertain`), por isso acrescentámos explicitamente quatro `eligible`; não são uma amostra representativa da base. A seleção de `other`/híbridos inclui casos próximos do limiar **sem consultar scores**. Os motivos registram responsabilidade e requisitos, não apenas palavras no título. Nenhum rótulo foi mudado após a comparação.

Esta amostra contém 16 profissões de engenharia/desenvolvimento, 39 outras e cinco ambíguas; dos 16 positivos, oito têm senioridade inicial/não especificada, seis são Senior, um Principal e um estágio (que pode exigir matrícula). `eligible` e `uncertain` são estados **persistidos**, não inferências nossas. Não existe evidência nesta base para rotular casos reais sem descrição ou já fechados.

Comparação pós-implementação (`npx tsx scripts/evaluate-radar-validation.ts`):

| Métrica | Resultado |
| --- | ---: |
| Precision@10 **dentro da amostra ordenada** | 8/10 = 80% |
| Precision@20 **dentro da amostra** | Indefinida: somente 19/60 entram na fila |
| Precision entre os incluídos da amostra | 13/19 = 68,4% (ambíguos contam como não positivos) |
| Recall profissional da amostra | 13/16 = 81,3% (seniores/estágio incluídos no denominador) |
| Recall de positivos compatíveis com senioridade V1 | 8/8 = 100% |
| Falsos positivos na fila (todos prioridade **revisão**) | 4 |

Falsos positivos: Linear **Developer Relations** (posição 107; comunicação/comunidade), Cloudflare **VoidZero Developer Relations Engineer** (211; conteúdo e tutoriais), **Vulnerability Management Engineer** (316; scanning/triagem) e Canonical **Community Engineer** (329; iniciativas comunitárias). Há ainda dois casos ambíguos na fila, incluindo IAM Security Engineer. Não há falso negativo **de senioridade adequada** entre os oito positivos; os três positivos profissionais fora da fila são Senior/Principal e têm compatibilidade pessoal limitada. Entre os dois positivos `other` desta amostra, o Principal Java Engineer e o Senior Systems Engineer não entraram devido a senioridade/requisitos; IAM Security Engineer (`other`) foi recuperado apenas como **ambíguo**. Assim, os 188 `other` de alta/revisão no inventário não são prova de que a recuperação de `other` na amostra independente seja boa. Não ajustámos o classificador usando estes rótulos; são dívida conhecida.

### Top 20 real (diferente da Precision@20 da amostra)

Inspeção manual da página **real** após a ordenação final: Precision@10 profissional 10/10 e Precision@20 profissional 20/20; todos os vinte constam como `eligible` na classificação geográfica persistida. Os quatro primeiros são três Software Engineer II (Elastic, Portugal) e Junior Software Developer (Create IT, Lisboa); seguem-se Software Engineer Pipelines, Platform Engineer Database, Storage Platform Engineer e Data API Engineer (Supabase). Há também Full-Stack Engineer (ElevenLabs), Backend Software Engineer (Elastic, Node.js/TypeScript), Software Developer (Create IT) e Engineering Productivity Engineer (`other`, construção de ferramentas). Não aparecem Sales/RH/Marketing. Ressalvas: algumas vagas de plataforma usam stack mais especializada; alguns anúncios têm localização textual no Reino Unido mas justificativa de elegibilidade europeia/global; isso requer verificação manual e não altera o classificador geográfico. A ordenação põe `eligible` antes de `uncertain` **apenas dentro da mesma faixa profissional**; vagas incertas continuam na fila para revisão.

## Performance, consulta e integridade

Método: PostgreSQL local com 2.938 vagas, página 1 de 20, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`, uma execução de aquecimento + cinco medições por consulta em uma conexão; planos completos temporários em `/tmp/opencode/radar-before-plan.jsonl` e `/tmp/opencode/radar-final-explain.json`. As medições de relógio da aplicação incluem transporte, Drizzle e transformação TS. Variam com aquecimento/cache e carga da máquina; não são garantia de latência.

| Plano | Planejamento | Execução (cinco medições, ms) | Cache de buffers (hits) |
| --- | ---: | --- | ---: |
| Antes: count separado | 0,3–0,9 ms | 2449, 1311, 987, 972, 980 | 21.632 |
| Antes: page20 separada | 0,6–1,9 ms | 1565, 1564, 1567, 1556, 1560 | 34.988 |
| Depois: count + page20 **na mesma consulta** | 6–13 ms | 1573, 1349, 826, 640, 637 | 2.671 |

Anteriormente, a varredura sequencial dos 2.938 jobs e avaliações repetidas de regex/HTML consumiam quase todo o tempo; `count` e página recalculavam a prioridade, e `sort` era pequeno (~2 ms). O PostgreSQL preferiu seq scan aos índices por quase todas as vagas estarem ativas e pela seletividade insuficiente dos índices existentes; os `NOT EXISTS` sobre tabelas vazias têm custo negligenciável. `source_listings` só é consultado para vinte IDs via índice, em cerca de milissegundos. Não há indício de índice novo necessário.

Agora o título filtra candidatos **antes** do HTML/regex, `base` materializa 627 candidatos (normalização uma vez), `candidates` materializa score uma vez, e `visible` é reutilizado para contagem e paginação com desempate por ID. O score e a prioridade usam a mesma expressão compartilhada na consulta geral e no classificador TS; `source_listings` é acessado só depois de `LIMIT/OFFSET`. A consulta manual do inventário completo passou de cerca de 12 s para cerca de 4–5 s no ensaio local; é ainda uma limitação. A consulta principal em SQL ficou em 0,64–1,57 s conforme aquecimento (mediana 0,83 s neste ensaio); no processo Node foram observados ~0,5–1,5 s após início. A meta de **menos de 1 s não é estável em execução fria**, embora atingida em medições quentes; persistir resultados ou criar índices agora seria uma complexidade não justificada para 2.938 vagas.

SQL e TypeScript divergiam em nove scores da base por tags HTML/quebras de linha em requisitos/`preferred`, incluindo um Product Security Engineer com prioridade diferente. A normalização foi centralizada no SQL e materializada antes do score: **0 divergências entre 2.938 jobs**, e testes representativos cobrem HTML/entidades, espaços, maiúsculas, Unicode, anos obrigatórios/preferidos, títulos com níveis múltiplos, `other` e descrição ausente. As consultas de ranking são somente leitura; a suite usa inserções temporárias com limpeza. Após os testes: 2.938 jobs, 2.938 listings, 26 fontes (25 ativas), zero ações/candidaturas e zero empresas de teste remanescentes. Checksum atual de `(listing.id, content_hash)` ordenados: `3da19bc1255ab0df1103426cd5d9042a`; não havia checksum anterior, logo não afirmamos prova criptográfica retrospectiva. Nenhuma migration, índice ou conector foi alterado.

## Segurança isolada

O [comunicado oficial de 15/12/2026](https://nextjs.org/blog/december-2026-security-release) indica `next@16.4.3` como afetado (faixa 16.0.0–16.5.1) e **16.5.2** como corrigido (npm audit sugere 16.5.3). Ex.: [GHSA-8887-pcm3-cj28 / CVE-2026-154800](https://github.com/vercel/next.js/security/advisories/GHSA-8887-pcm3-cj28), DoS de alta severidade em otimização de TIFF de origem controlada; [GHSA-7v27-pfr2-q832 / CVE-2026-154799](https://github.com/vercel/next.js/security/advisories/GHSA-7v27-pfr2-q832), PNG; há ainda advisories altos para `distDir` inseguro, cadeia de redirect de Server Actions e streaming HEAD. O JustWork usa `next.config.ts` vazio, não tem `next/image`, imagem de utilizador, `distDir` público, streaming route handler ou cadeia de redirecionamento externa (a Server Action redireciona para `/jobs/:id`); estas **pré-condições específicas não foram encontradas**. Mesmo assim a dependência vulnerável exige atualização isolada **antes de exposição pública**, preferencialmente para 16.5.3 ou superior corrigida; não foi atualizada aqui. `npm audit` também aponta alertas transitivos fora do escopo (inclusive um crítico em `cross-spawn`); avaliar separadamente, sem `npm audit fix --force`.

## Pendências

- Melhorar a precisão da faixa de revisão para Developer Relations, comunidade e segurança operacional **com novos casos de desenvolvimento e outro holdout**, não ajustando/revalidando nos mesmos 60 IDs.
- Auditar `uncertain` de vagas país-específicas e elegibilidade de estágios sem inferir autorização de trabalho.
- Inventário completo continua mais lento que a fila principal; medir novamente quando o volume crescer.
- Atualizar Next.js e investigar dependências vulneráveis numa correção de segurança separada; sem alteração de agendamento Linux nesta tarefa.
