# Marco Zero permanente do Perfil Financeiro

## Objetivo e limite
Acompanhar clientes permanentemente a partir da ativação, abandonando a reconstrução dos resultados anteriores. **Nesta etapa, somente planejar: não implementar nem ativar.** Rota do Dia, distribuição financeira dos pagamentos, caixa, parcelas, saldos e operações ficam integralmente fora da alteração.

## Diagnóstico do código atual
- `fetchClientProfileData` já faz uma busca compartilhada e paginada para as três abas; pode ser reutilizado.
- Resumo reconstrói origens/importações/antecessores; cortar eventos por data não cria base inicial segura.
- Contratos usa antecessores; filtrar por ativos faria quitados desaparecerem.
- Pagamentos usa distribuição real; `computeBehavioralPunctuality` permanece isolada e precisa aceitar base inicial, em vez de exigir cobertura desde a origem.
- `profileEventsAt` já oferece a regra temporal compartilhada para estornos.

**Recomendação:** fotografia permanente + interpretação comum às três abas.

## 1. Ativação e fotografia inicial
Início único com data local, instante e versão, fixado na ativação autorizada; não nesta conversa/primeira abertura.

Guardar exclusivamente para análise:
- Contratos com status `open`/`overdue` na ativação, identificados por cliente/empresa/trabalhador. Saldo inconsistente gera aviso, nunca correção ou exclusão silenciosa.
- `remaining_balance` inicial, valores contratuais vigentes e composição pendente de juros/capital **somente se comprovável sem reconstrução antiga**; caso contrário, divisão desconhecida.
- Calendário disponível, datas originais comprovadas, valores vigentes, condição parcial/quitada das parcelas e evidência utilizada. Uma fotografia atual não prova calendário original desconhecido.
- Data/vínculo do contrato e fronteira inequívoca das operações incorporadas, inclusive no dia da ativação.

Fotografia imutável, sem movimentar dinheiro/alterar saldos, recapturar ou duplicar a base.

## 2. Contratos acompanhados permanentemente
- Incluir contratos fotografados e contratos efetivamente registrados depois da ativação, mesmo com data financeira retroativa ou atualmente encerrados.
- Renovações/renegociações posteriores continuam pelo vínculo explícito. O primeiro contrato acompanhado vira a raiz analítica do ciclo; antecessores anteriores não contribuem para indicadores.
- Novos empréstimos independentes iniciam ciclos; clientes novos começam no primeiro empréstimo.
- Quitados, renovados, renegociados e cancelados acompanhados permanecem identificáveis na linha do tempo; seus efeitos financeiros seguem os registros existentes.
- Encerrados antes da ativação ficam fora das três abas e dos filtros, mas não são apagados. Não reclassificar um sucessor antigo como dinheiro novo.
- Manter ciclos estáveis ao filtrar; inclusão não depende do status atual.

## 3. Resumo: dívida inicial ≠ dinheiro novo
Separar claramente:
- **Dívida no início do acompanhamento:** fotografia, podendo conter juros; não é dinheiro novo nem recebimento.
- **Total emprestado desde o início:** novos empréstimos + dinheiro adicional efetivamente liberado em renovações/renegociações posteriores.
- **Total pago, juros e multas desde o início:** recebimentos posteriores. Não incluir pré-pagamentos importados, absorção, descontos ou juros apenas contratados.
- **Dinheiro emprestado recuperado desde o início:** somente a parte identificável dos recebimentos posteriores.
- **Quanto ainda deve:** saldo atual dos contratos acompanhados, explicitamente fora do período histórico, sem calcular ou gravar saldo alternativo no empréstimo.

Reutilizar juros-primeiro com base conhecida; nos contratos iniciais, partir da base capturada sem antecessores. Absorção transfere a base uma vez, sem gerar capital/recebimento. Base desconhecida propaga confiança parcial/indisponível.

**Percentual e comparação:** juros recebidos de dívidas antigas não podem ser divididos apenas pelo dinheiro novo. Recomendo uma base comparável nomeada **capital pendente inicial comprovado + dinheiro novo emprestado**, distinta de dívida inicial e de “Total emprestado desde o início”. Sem capital inicial comprovado, o percentual do ciclo misto fica inconclusivo; mínimos/máximos apenas quando demonstráveis. Ciclos inteiramente novos mantêm a comparação usual. Reutilizar o gráfico, sem duplicá-lo.

## 4. Pagamentos: pontualidade independente
Adaptar a função isolada existente para receber condição inicial explícita, mantendo toda a simulação em memória:
- Vencimentos anteriores não entram no percentual ou na contagem de impontualidade. Pendências anteriores aparecem como **já existentes no início**, sem alterar suas datas.
- Elas podem receber excedentes depois da obrigação do dia, em ordem antiga; não podem consumir primeiro o pagamento do dia nem virar antecipação futura.
- Obrigações futuras já cobertas no início não exigem segundo pagamento. Valores/datas não comprovados ficam indisponíveis, sem antecipações antigas inventadas.
- Recebimentos posteriores: obrigação do dia primeiro, excedente para pendências, depois antecipações; após o último vencimento, recuperação das pendências restantes.
- Preservar integral, parcial, falta no vencimento, ausência, antecipação e recuperação posterior. Hoje permanece aberto; só vencimentos encerrados avaliáveis entram no percentual.
- Multas, descontos e absorção não cumprem obrigações. Dinheiro recebido na renovação/renegociação conta uma vez quando separado e vinculado; o encerramento encerra obrigações futuras sem simular pagamento por absorção.
- Na tela, distinguir **cumprimento dos vencimentos acompanhados** de quitação real das parcelas. Falta simulada não é saldo devedor nem saldo financeiro.

A fotografia dispensa recebimentos anteriores, não provas de calendário/valores/cobertura posteriores.

## 5. Datas, filtros e exceções
Reutilizar “Sobre os dados deste cliente” para mostrar:
1. Cadastro: `clients.created_at`.
2. Primeiro empréstimo registrado encontrado, inclusive anterior ao Marco Zero: informação descritiva, não resultado reconstruído.
3. Início do acompanhamento; cliente novo sem contrato: “Aguardando primeiro empréstimo”.
4. Primeiro contrato acompanhado, distinguindo sua data original da entrada no acompanhamento.


- “Todo o histórico” passa a significar **desde o início do acompanhamento**. Períodos anteriores não mostram resultados antigos; períodos cruzando o início informam o corte. Validar datas reais e preservar a aba escolhida.
- Preservar base e eventos desde a ativação ao filtrar; não reiniciar juros/antecipações.
- Identificar operações posteriores pela fronteira de ativação; valores do período usam `cash_date`, não apenas `created_at`.
- Operação registrada depois com data financeira anterior: ajuste pós-ativação referente à condição inicial, destacado separadamente, sem inventar recebimento dentro do período acompanhado.
- Estorno de pagamento posterior: regra temporal compartilhada. Estorno posterior de operação anterior: ajuste da condição inicial, **não recebimento negativo novo**; fotografia intacta. Divisão sem evidência continua desconhecida.
- Edições, descontos, cancelamentos e reagendamentos posteriores: ler evidências existentes; sem prova, sinalizar a parte afetada. Não aplicar valores atuais ao passado como se fossem originais.

## 6. Estrutura técnica mínima proposta
**Persistência exclusiva do Perfil:**
- Duas tabelas: ativação/versionamento e bases iniciais por contrato (únicas por ativação + contrato, com escopo indexado). Calendário/evidências no payload; nenhuma tabela por indicador/parcela simulada.
- Escrita somente na ativação autorizada, por função administrativa própria. Leitura autenticada com isolamento existente; sem edição/exclusão pelo navegador. Transferências seguem o acesso atual, sem duplicar base ou expor o antigo escopo.
- Captura em uma transação com barreira breve contra escritas concorrentes e fronteira dos eventos incorporados. Planejar janela curta de ativação, sem alterar funções operacionais.
- Novos contratos pelos registros existentes, incluindo encerrados; sem gravação por pagamento/disparadores operacionais. Exclusões físicas/lacunas serão sinalizadas, não reconstruídas.
- Uma migração futura com concessões explícitas e RLS nas novas tabelas. Não executar nesta etapa.

**Código somente do Perfil:**
- Um resolvedor compartilhado de escopo/base do Marco Zero.
- `client-profile-data.ts`: base, cadastro, calendário/evidências e eventos posteriores, paginados e isolados.
- Funções financeiras, de contratos e cobertura: escopo acompanhado, sem reconstruções antigas.
- `client-behavioral-punctuality.ts`: condição inicial; a página passa a usar essa função para pontualidade. Adaptar `PaymentProfileView`, sem fingir equivalência entre indicadores novos e antigos.
- Reutilizar página/componentes, explicações, confiança e comparação; operações/Rota/caixa ficam fora.

## 7. Validação e sequência
1. Implementar desativado. Ativação exige autorização separada; aprovar o plano não ativa.
2. Testar fronteira no mesmo dia, concorrência/rollback/idempotência, ativos iniciais, encerrados excluídos e acompanhados mantidos após quitação.
3. Testar centavos, bases desconhecidas, dinheiro novo, absorção, multas, descontos, parciais, antecipações e atrasos iniciais sem penalização.
4. Testar ciclo + período, estornos temporais e de operações anteriores, registros retroativos, alterações sem evidência e isolamento/transferências.
5. Conferir prévia por leitura com clientes reais, incluindo Patrícia: os antigos R$ 5.400/20% não são o resultado-alvo da nova visão; comparar base aos contratos ativos e indicadores somente às operações posteriores.
6. Conferir celular e reabertura sem recriar a fotografia.

**Verificado:** código lido; 45 testes existentes passaram (38 de pontualidade, 7 de estornos), não validam o Marco Zero ainda inexistente. Sem mudanças no aplicativo/dados, ativação ou consulta real nesta etapa.
