# Instalação e solução de problemas

[Voltar ao passo a passo](../README.md#instalação) · [Arquivos da beta 1](https://github.com/rogrillo/ni-no-kuni-ptbr/releases/tag/v0.1.0-beta.1)

## Conferir o download

Baixe o instalador da sua plataforma e `SHA256SUMS` da mesma versão. Abra o terminal na pasta dos downloads.

**Windows, no PowerShell**

```powershell
Get-FileHash .\ninokuni-ptbr-0.1.0-beta.1-windows-x64.exe -Algorithm SHA256
Get-Content .\SHA256SUMS
```

Compare os 64 caracteres com a linha do EXE. Maiúsculas e minúsculas são equivalentes.

**Steam Deck ou Linux**

```bash
sha256sum --ignore-missing -c SHA256SUMS
```

Confira se a linha do TAR.GZ indica sucesso. Se o hash divergir, baixe o arquivo novamente.

## O instalador não encontrou o jogo

Na biblioteca Steam, abra as propriedades do jogo e procure a opção de navegar pelos arquivos instalados. Selecione essa pasta no instalador. Ela contém o executável do jogo e a pasta `data`. No Deck, use a biblioteca física da Steam, inclusive quando o jogo estiver no microSD.

## Nada aparece ao abrir no Deck

Extraia os três arquivos juntos em uma pasta local. No Dolphin, abra o terminal nessa pasta e execute `bash instalar.sh --terminal`. Se houver erro de permissão, confira em Propriedades se o arquivo `ninokuni-ptbr` pode ser executado. Se a unidade bloquear execução, extraia o pacote em Downloads na pasta pessoal. O jogo pode ficar no microSD.

## A versão ou os arquivos são incompatíveis

Confira o idioma English, a build 4428219 e se a Steam terminou de atualizar. O instalador confere cada arquivo antes da troca. Se houver outra tradução ou mod que altere os mesmos arquivos, use o procedimento de restauração dele. Se a Steam tiver mudado a build, consulte as versões compatíveis na página do projeto.

## A instalação foi interrompida

Feche o jogo e use **Recuperar**. Guarde a pasta `.nnk-ptbr-beta`, inclusive se a recuperação falhar. Se houver conflito, anote a mensagem completa e a etapa em que ocorreu. A restauração concluída mantém o histórico do backup na pasta do instalador dentro do jogo.

## Um texto ainda aparece em inglês

Se for o título de um save antigo, ele pode ter sido gravado no idioma anterior. Para diálogos, menus ou páginas do livro, envie a localização e uma imagem. Remova dados pessoais de capturas e mensagens de erro antes de enviar.

[Relatar um problema](https://github.com/rogrillo/ni-no-kuni-ptbr/issues/new/choose)
