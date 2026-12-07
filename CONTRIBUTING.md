# Como contribuir

Obrigado por ajudar a tradução. Relatos pelas [Issues](https://github.com/rogrillo/ni-no-kuni-ptbr/issues/new/choose) já ajudam muito: diga onde aconteceu, quem falava e, se puder, anexe uma captura.

## Pull requests

1. Prepare o ambiente pelo [guia de desenvolvimento](docs/DESENVOLVIMENTO.md).
2. Faça a correção em `traducao/` (textos) ou `graficos/` (texturas). Use `.\nnk.ps1 texto exportar` e `texto importar` para editar em planilha.
3. Rode `node --test tests/*.test.mjs` e `.\nnk.ps1 candidato`. Para mudanças em gráficos ou no instalador, rode também `.\nnk.ps1 testar`.
4. Abra o PR explicando onde o texto aparece no jogo e por que a mudança melhora a tradução.

## Regras

- **Nada do jogo no repositório:** não envie arquivos do jogo, texto inglês extraído, capturas de cenas inteiras, saves ou executáveis. O `.gitignore` bloqueia as extensões mais comuns, mas confira o diff.
- **Tags intactas:** `<A>`, `<->`, `%d` e outros códigos precisam continuar iguais.
- **Orçamento visual:** a tradução deve caber no espaço do texto original.
- **Glossário:** siga `traducao/glossario.csv`. Para propor um termo novo, abra uma Issue.
- **Nomes próprios:** nomes de personagens e espécies de familiares só mudam com discussão prévia.
- **Revisão:** sua alteração entra como `needs_review` com o seu `ator`. A aprovação final é dos mantenedores, depois de conferir no jogo.
- O PR não deve alterar tags, anexos de releases publicadas nem `referencia/`.

A licença do projeto ainda está em definição. Ao enviar uma contribuição, você concorda que ela seja distribuída com a tradução nos termos que vierem a ser definidos.
