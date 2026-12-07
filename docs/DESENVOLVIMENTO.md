# Desenvolvimento

Este guia mostra como reconstruir a tradução a partir da sua cópia original do jogo, corrigir textos e gráficos, testar e preparar uma versão. O repositório não contém arquivos do jogo. Tudo que vem do jogo é lido da sua instalação Steam e fica em `trabalho/`, que o Git ignora.

## Arquitetura

```
traducao/textos/        613 tabelas (uma por recurso de texto): só as entradas traduzidas, em português
traducao/excecoes-tokens.json   397 exceções de tags conferidas por hash do texto
traducao/glossario.csv  termos e decisões de terminologia
traducao/livro/         textos e especificações de regiões do Compêndio do Mago (referência; ver limitações)
graficos/especificacoes/  composição das texturas dos menus (motor 2)
graficos/copias-3p.json   palavras copiadas da arte oficial em espanhol (blocos BC7)
graficos/receitas.json    base de cada um dos 19 pacotes gráficos
referencia/originais.json         SHA-256 dos 706 originais usados (build 4428219, inglês)
referencia/beta-0.1.0-beta.2.manifest.json   manifesto da beta vigente (627 arquivos)
referencia/beta-0.1.0-beta.1.manifest.json   manifesto da beta 1 (625 arquivos; o instalador novo atualiza a partir dela)
ferramentas/nnk.mjs     orquestrador (etapas abaixo)
ferramentas/lib/        TEXT_CFG, pacotes HP10, BC7, fontes, composição de glifos, payload, testes do instalador
ferramentas/livro/lib/  ferramentas do Compêndio (BC3, papel, atlas de glifos)
instalador/             instalador transacional em Go (Windows e Linux/Steam Deck)
tests/                  testes sintéticos (Node) — os do instalador ficam em instalador/*_test.go
nnk.ps1                 atalho PowerShell para o orquestrador
```

O fluxo é: originais → candidato (`trabalho/candidato/files`) → conferência com a beta → payload (diferenças XOR comprimidas e manifesto) → instaladores → teste do instalador numa cópia temporária.

### Formato das tabelas de texto

Cada arquivo em `traducao/textos/<caminho do recurso>.json` tem o SHA-256 do original e do resultado da beta e a lista `entradas`:

```json
{ "i": 12, "pt": "Poção", "refs": ["ITEM_TEXT_INFO:1234:1/3"], "estado": "needs_review", "revisao": "ai", "ator": "..." }
```

`i` é o índice no conjunto de strings do recurso original. Entradas ausentes ficam em inglês. `layout` (só em 2 tabelas) acrescenta strings e redireciona referências quando um texto inglês compartilhado precisa de duas traduções. Tags como `<A>`, `<->` ou `%d` precisam continuar iguais às do original; as exceções conferidas ficam em `excecoes-tokens.json` e valem só para o texto exato.

Estados: `ai_draft` (rascunho), `needs_review` (revisado por IA, sem revisão humana), `reviewed` (revisado). Nenhuma string está aprovada em jogo como definitiva.

## Dependências

| Ferramenta | Versão | Para quê |
|---|---|---|
| Ni no Kuni: Wrath of the White Witch Remastered (Steam) | build **4428219**, idioma **English**, arquivos originais | fonte de todos os recursos |
| Node.js | 22 ou mais novo; **24.22.1** para reproduzir os instaladores byte a byte | ferramentas e orquestrador |
| Go | **1.25.5** | instaladores (só nas etapas `instaladores` e `testar`) |
| Git | qualquer recente | clonar e contribuir |
| PowerShell | 5.1 ou 7 | `nnk.ps1` (no Linux, use `node ferramentas/nnk.mjs`) |

Espaço: cerca de 10 GB livres para `trabalho/` (originais, candidato, livro e payload).

Os originais precisam estar limpos. Se a tradução estiver instalada, o `extrair` recusa os arquivos alterados; use **Restaurar original** no instalador ou aponte `-Jogo` para outra cópia original. As ferramentas só leem a instalação do jogo.

## Do zero

```powershell
git clone https://github.com/rogrillo/ni-no-kuni-ptbr.git
cd ni-no-kuni-ptbr
.\nnk.ps1 ambiente
.\nnk.ps1            # tudo: extrair, candidato, conferir, payload, instaladores, testar
```

Se o jogo não for encontrado automaticamente: `.\nnk.ps1 -Jogo "D:\SteamLibrary\steamapps\common\Ni no Kuni Wrath of the White Witch Remastered"`. Se o Go não estiver no PATH: `-Go C:\go\bin\go.exe`.

O Compêndio vem da diferença publicada na beta 1 (ver limitações); a beta 2 não altera o livro. Por padrão a etapa `livro` baixa o instalador da release `v0.1.0-beta.1` e confere o SHA-256; se você já tem o EXE, use `-Instalador <arquivo>`.

Resultado esperado sem mudanças: `Conferência com a beta 0.1.0-beta.2: 627/627 idênticos`, manifesto `23e0a7e9…` e `Teste isolado: OK`.

### Etapas

| Comando | O que faz |
|---|---|
| `.\nnk.ps1 extrair` | copia e confere os 706 originais em `trabalho/originais` |
| `.\nnk.ps1 textos [-Recurso eva0010]` | reconstrói os recursos de texto |
| `.\nnk.ps1 fontes` | acentos das duas fontes |
| `.\nnk.ps1 graficos [-Pacote shopMenu]` | recompõe as texturas dos menus (cerca de 2–4 min no total) |
| `.\nnk.ps1 livro [-Instalador <exe>]` | Compêndio a partir da diferença publicada |
| `.\nnk.ps1 candidato` | textos + fontes + gráficos + livro |
| `.\nnk.ps1 conferir` | compara com a beta (sai com código 3 se houver diferença) |
| `.\nnk.ps1 payload` | gera `trabalho/payload-NN` |
| `.\nnk.ps1 instaladores [-Versao 0.1.0-beta.2]` | gera `trabalho/dist-NN` |
| `.\nnk.ps1 testar [-Dist <pasta>] [-Manter]` | instala, verifica e restaura numa cópia temporária |
| `.\nnk.ps1 simular -Jogo <pasta>` | roda o instalador gerado em modo de simulação |
| `.\nnk.ps1 instalar|verificar|restaurar|recuperar -Jogo <pasta>` | roda o instalador gerado no seu jogo; ele mostra o plano e pede confirmação |

As etapas são incrementais: `trabalho/candidato/estado.json` guarda a chave de cada saída (tabela, especificação e versão das ferramentas), e só o que mudou é refeito.

## Corrigir uma tradução

1. Exporte uma planilha: `.\nnk.ps1 texto exportar item_text` (o filtro é parte do caminho do recurso). Ela traz o inglês, lido da sua cópia local, e o português. Use `-Todas` para incluir as strings ainda sem tradução.
2. Edite só a coluna `portugues` (UTF-8). Não mexa nas tags.
3. Importe: `.\nnk.ps1 texto importar trabalho\edicao\item_text.csv -Ator seu-usuario`. A importação valida as tags e recusa a planilha inteira se houver erro. As linhas alteradas passam a `needs_review` com o seu nome em `ator`.
4. Reconstrua e teste: `.\nnk.ps1 textos`, depois `.\nnk.ps1 payload`, `.\nnk.ps1 instaladores` e `.\nnk.ps1 testar`. Para ver no jogo, `.\nnk.ps1 instalar -Jogo <pasta>`.

Também é possível editar o JSON da tabela diretamente. Respeite o orçamento visual: a tradução deve caber no mesmo espaço do inglês, principalmente em menus e rótulos. Consulte `traducao/glossario.csv` antes de traduzir nomes e termos.

## Alterar gráficos

As texturas dos menus são compostas com letras da arte oficial (inglês, espanhol, francês, italiano e alemão) pelo motor de `ferramentas/lib/texture-localize.mjs`. Cada operação em `graficos/especificacoes/*.json` diz a textura, o retângulo do sprite, o texto em português e os textos oficiais do mesmo sprite (`langs`) que servem de fonte para as letras.

1. Edite a operação (por exemplo, o campo do texto) ou acrescente uma nova.
2. `.\nnk.ps1 graficos -Pacote <nome>`: se uma operação não sair fiel, ela fica pendente e a etapa falha com o nome dela.
3. Confira no jogo com `testar` e `instalar`.

Opções avançadas do motor 2 (`runs`, `heal`, `fit`, `opaque`, `alphaRebuild` etc.) estão comentadas no código. Elementos funcionais (menus, comandos, atributos) devem ficar legíveis em português; elementos artísticos (logotipos, efeitos tipográficos, arte dos minijogos do cassino) podem ficar no original.

## Testes

```powershell
node --test tests/*.test.mjs          # sintéticos, segundos
cd instalador; go vet ./...; go test ./...   # instalador (fixtures temporários)
.\nnk.ps1 testar                      # instalador gerado, cópia temporária com os seus originais
```

Os testes nunca escrevem na instalação do jogo.

## Nova versão

1. Altere a constante `version` em `instalador/payload.go` e use a mesma em `-Versao`. Atualize `previousVersion`/`previousPin` em `instalador/upgrade.go` e as constantes de `ferramentas/lib/base.mjs` para que o instalador novo atualize a versão anterior.
2. `.\nnk.ps1 candidato`, `payload`, `instaladores -Versao <v>` e `testar`.
3. Teste no jogo, no Windows e no Steam Deck.
4. Publique com uma **tag nova** e anexe os cinco arquivos de `trabalho/dist-NN` (EXE, TAR.GZ, LEIA-ME, NOVIDADES e SHA256SUMS). Não altere tags nem anexos já publicados.

### Reprodução byte a byte

- **Beta 2 (vigente):** os 627 arquivos traduzidos e o manifesto (`23e0a7e9…`) se reproduzem com Node 22+ e os originais da build 4428219; os cinco anexos saem idênticos com `instaladores` (Go 1.25.5 e o zlib do Node 24.22.1, porque o payload comprimido entra no executável).
- **Beta 1:** use um checkout da tag `v0.1.0-beta.1` do código (commit `3eec5d4`): `tudo` reproduz os 625 arquivos e o manifesto (`272cf8aa…`), o TAR.GZ (`86ad72a8…`) e o LEIA-ME (`499c904c…`); `instaladores -Historico` reproduz o EXE publicado (`690ca5c2…`) pela receita de `instalador/receita-4abc`. Na árvore atual, `-Historico` usa as fontes congeladas de `instalador/receita-beta1` e exige o payload da beta 1 (`-Payload`).

## Issues e pull requests

- Falhas de tradução e de instalação: use os modelos em [Issues](https://github.com/rogrillo/ni-no-kuni-ptbr/issues/new/choose).
- Pull requests: veja [CONTRIBUTING.md](../CONTRIBUTING.md).

## Limitações conhecidas

- **Compêndio do Mago:** as páginas foram compostas a partir de transcrições do texto inglês do livro, que não são publicadas por serem conteúdo do jogo. A etapa `livro` reconstrói o livro traduzido a partir da diferença binária publicada no instalador da beta 1. Os textos em português e as especificações das regiões estão em `traducao/livro` para consulta e revisão, e as ferramentas estão em `ferramentas/livro`, mas a recomposição de páginas a partir deste repositório ainda não é possível. Correções no livro devem ser relatadas em Issue.
- **Histórico editorial:** catálogos com o texto inglês, histórico de revisões e evidências de playtest ficam no repositório privado do projeto. As tabelas públicas trazem o estado atual de cada string.
- **Licença:** ainda não definida. Até lá, nenhuma licença é concedida sobre os materiais deste repositório além do que a lei permite.
