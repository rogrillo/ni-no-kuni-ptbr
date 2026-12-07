<#
.SYNOPSIS
  Reconstrói a tradução de Ni no Kuni PT-BR a partir da sua cópia original do jogo.
.EXAMPLE
  .\nnk.ps1                      # tudo: extrair, candidato, conferir, payload, instaladores, testar
  .\nnk.ps1 textos -Recurso eva0010
  .\nnk.ps1 graficos -Pacote shopMenu
  .\nnk.ps1 texto exportar item_text
  .\nnk.ps1 ajuda
#>
param(
  [Parameter(Position = 0)][string]$Etapa = 'tudo',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Resto = @(),
  [string]$Jogo, [string]$Go, [string]$Recurso, [string]$Pacote, [string]$Instalador, [string]$Versao, [string]$Ator, [string]$Dist,
  [switch]$Baixar, [switch]$Historico, [switch]$Todas, [switch]$Manter
)
$ErrorActionPreference = 'Stop'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Error 'Node.js 22 ou mais novo não encontrado. Instale em https://nodejs.org e abra um novo terminal.'; exit 1 }
$argsList = @((Join-Path $PSScriptRoot 'ferramentas/nnk.mjs'), $Etapa) + $Resto
foreach ($p in @(@('jogo', $Jogo), @('go', $Go), @('recurso', $Recurso), @('pacote', $Pacote), @('instalador', $Instalador), @('versao', $Versao), @('ator', $Ator), @('dist', $Dist))) {
  if ($p[1]) { $argsList += @("--$($p[0])", $p[1]) }
}
if ($Baixar) { $argsList += '--baixar' }; if ($Historico) { $argsList += '--historico' }; if ($Todas) { $argsList += '--todas' }; if ($Manter) { $argsList += '--manter' }
& $node.Source @argsList
exit $LASTEXITCODE
