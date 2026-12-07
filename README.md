# Ni no Kuni em português do Brasil

Tradução de fãs de **Ni no Kuni: Wrath of the White Witch Remastered** para PC, pela Sujeira Technologies.

Acompanhe a jornada de Oliver em português, das conversas com os moradores às histórias do **Compêndio do Mago**. Traduzimos também menus, caçadas, magias, descrições de itens e comandos de batalha. Nas páginas do livro, recompusemos o texto para acompanhar as ilustrações, as runas e as molduras originais.

**[Baixar a beta 2](https://github.com/rogrillo/ni-no-kuni-ptbr/releases/tag/v0.1.0-beta.2)** · [Novidades](instalador/NOVIDADES.txt) · [Instalação](#instalação) · [17 capturas do jogo](GALERIA.md) · [Relatar um problema](https://github.com/rogrillo/ni-no-kuni-ptbr/issues/new/choose)

[![Tela inicial com Novo jogo, Continuar e Opções](imagens/previas/inicio.jpg)](imagens/inicio.png)

## Download

Você precisa do [jogo original na Steam](https://store.steampowered.com/app/798460/), na build **4428219**, com o idioma configurado como **English**. Mantenha essa opção mesmo depois de instalar a tradução.

| Plataforma | Instalador da versão 0.1.0-beta.2 | Testes |
|---|---|---|
| Windows 64 bits | [Baixar EXE](https://github.com/rogrillo/ni-no-kuni-ptbr/releases/download/v0.1.0-beta.2/ninokuni-ptbr-0.1.0-beta.2-windows-x64.exe) | Instalação e atualização testadas em cópia isolada |
| Steam Deck e Linux x86-64 | [Baixar TAR.GZ](https://github.com/rogrillo/ni-no-kuni-ptbr/releases/download/v0.1.0-beta.2/ninokuni-ptbr-0.1.0-beta.2-linux-x64-gui.tar.gz) | Mesma janela gráfica da beta 1, aprovada no Steam Deck |

O instalador funciona offline e cria um backup dos originais. Reserve **4,0 GiB** livres na unidade do jogo. O EXE do Windows está sem assinatura digital. Para conferir o download, consulte os [hashes SHA-256](https://github.com/rogrillo/ni-no-kuni-ptbr/releases/download/v0.1.0-beta.2/SHA256SUMS). A [beta 1](https://github.com/rogrillo/ni-no-kuni-ptbr/releases/tag/v0.1.0-beta.1) continua disponível.

No Steam Deck, a instalação pela janela gráfica foi aprovada. A partida e a restauração no Deck ainda aguardam relatos. Conte como foi pelas [Issues](https://github.com/rogrillo/ni-no-kuni-ptbr/issues/new/choose).

## Já instalou a beta 1?

Não precisa restaurar antes. Feche o jogo, abra o instalador da beta 2 e escolha **Simular instalação**: a mensagem deve dizer que vai atualizar da 0.1.0-beta.1 para a 0.1.0-beta.2. Depois escolha **Instalar** e, ao fim, **Verificar** (**627/627**). O instalador restaura os originais pelo backup da beta 1 e instala a beta 2 com um backup novo. Saves e configurações não são tocados.

O backup da beta 1 fica guardado em `.nnk-ptbr-beta/encerrada-<id>` dentro da pasta do jogo. Depois de verificar a beta 2, você pode apagar essa pasta para liberar cerca de 1,9 GiB. Não apague `.nnk-ptbr-beta/ativa`.

## A tradução em jogo

Clique nas imagens para ler os textos em tamanho original.

| Diálogos | Batalha |
|:---:|:---:|
| [![O miauprietário recebe Oliver na hospedaria](imagens/previas/hospedaria.jpg)](imagens/hospedaria.png) | [![Oliver escolhe a magia Túnel de Vento durante o combate](imagens/previas/batalha.jpg)](imagens/batalha.png) |

| Magias de Oliver | Familiares |
|:---:|:---:|
| [![Descrição e custo de Mão Curativa](imagens/previas/magias.jpg)](imagens/magias.png) | [![Equipamento e truques do familiar Sujeira](imagens/previas/sujeira.jpg)](imagens/sujeira.png) |

| Diário de Caçadas | Bolsa sem Fundo |
|:---:|:---:|
| [![Objetivo e recompensa da caçada Perdendo o Pavio](imagens/previas/diario.jpg)](imagens/diario.png) | [![Descrição de um acessório no inventário](imagens/previas/bolsa.jpg)](imagens/bolsa.png) |

| Compêndio do Mago | Criaturas do Compêndio |
|:---:|:---:|
| [![Índice ilustrado dos sete capítulos do Compêndio do Mago](imagens/previas/compendio.jpg)](imagens/compendio.png) | [![Página ilustrada do Guardião da Floresta](imagens/previas/criaturas.jpg)](imagens/criaturas.png) |

[Ver a galeria completa, incluindo lojas, tutoriais e resultados de batalha →](GALERIA.md)

## Instalação

Feche o jogo e aguarde a Steam concluir os downloads. Comece com os arquivos originais da versão em inglês.

### Windows

Abra o arquivo `.exe` com dois cliques. O menu funciona por números. Abra o instalador novamente para cada operação.

### Steam Deck e Linux

No Deck, entre no **modo Desktop**. Extraia todo o `.tar.gz` em uma pasta própria dentro de Downloads. Abra `instalar.sh` e escolha **Executar** se o gerenciador perguntar. A janela usa KDialog ou Zenity.

Se o script abrir como texto, abra um terminal na pasta extraída e rode `bash instalar.sh`. Para usar o menu de texto diretamente, rode `bash instalar.sh --terminal`.

### Nos dois sistemas

1. Escolha **Simular instalação** e confira a pasta detectada. Se precisar localizar o jogo, selecione a pasta dele dentro de `steamapps/common`. No Deck, ela também pode estar no microSD.
2. Escolha **Instalar** e confirme. Aguarde a conclusão antes de abrir o jogo.
3. Escolha **Verificar**. O resultado esperado é **627/627**.
4. Abra o jogo pela Steam. A tela inicial deve mostrar **Novo jogo**, **Continuar**, **Opções** e **Sair do jogo**.

## Como voltar ao inglês

Feche o jogo, abra o instalador e escolha **Restaurar original** (na janela do Deck, **Restaurar jogo original**). Reserve **2,1 GiB** livres para essa operação. Depois, use **Verificar** para conferir os originais.

Preserve a pasta oculta `.nnk-ptbr-beta` dentro da instalação. Ela guarda o backup. Se uma operação for interrompida, use **Recuperar**. Consulte o [guia de instalação e solução de problemas](docs/INSTALACAO.md) para conferir o download ou resolver conflitos.

## O que esperar da beta

A revisão continua durante a campanha. Você pode encontrar frases que precisam de contexto, textos cortados e elementos gráficos em inglês. Mantivemos os nomes das espécies de familiares para facilitar a identificação no jogo. Alguns títulos de saves antigos também podem aparecer no idioma em que foram gravados.

Encontrou algo? Conte onde aconteceu e, se puder, envie uma captura. Para uma fala, ajuda saber quem estava conversando. Para o Compêndio, indique a página. [Enviar correção ou relatar falha](https://github.com/rogrillo/ni-no-kuni-ptbr/issues/new/choose)

## Desenvolvimento

O código das ferramentas e dos instaladores, as traduções em formato editável, o glossário e as especificações gráficas estão neste repositório. Com a sua cópia original do jogo, um comando reconstrói a tradução e os instaladores:

```powershell
git clone https://github.com/rogrillo/ni-no-kuni-ptbr.git
cd ni-no-kuni-ptbr
.\nnk.ps1
```

Nenhum arquivo do jogo é distribuído aqui. O Compêndio do Mago ainda é reconstruído a partir da diferença publicada na beta. Consulte o [guia de desenvolvimento](docs/DESENVOLVIMENTO.md) para a arquitetura, as dependências, a correção de textos e gráficos e os testes. Para contribuir, veja [CONTRIBUTING.md](CONTRIBUTING.md). A licença ainda está em definição.

## Créditos

**Sujeira Technologies** · Projeto independente de fãs. Usamos ferramentas próprias de extração e composição, tradução assistida por IA, revisão e testes dentro do jogo.

Ni no Kuni, seus personagens, ilustrações e demais elementos pertencem aos respectivos titulares. Esta tradução é gratuita e não oficial. [Sobre o projeto](AVISO.md)
