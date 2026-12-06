# Leitor de Inglês

App para ler textos em inglês, consultar palavras e montar um vocabulário para revisão,
no celular e no computador.

- **Site:** pasta `docs/`, publicada pelo GitHub Pages
- **Dados:** Supabase (tabelas `ingles_textos`, `ingles_palavras`, `ingles_contextos`), com login
- **Estrutura do banco:** `supabase/schema.sql`

## Como usar

1. Abra o site e entre com seu e-mail e senha (usuário criado em Supabase → Authentication).
2. **Textos:** envie um `.txt` ou use **✎ Colar texto**. Eles são numerados na ordem em que entram.
3. No leitor:
   - **Toque/clique** numa palavra → tradução (PT), significado em inglês, pronúncia 🔊 e a frase de contexto.
   - **Expressões:** selecione várias palavras (no celular, aparece o botão *Traduzir seleção*)
     ou use **＋ ← palavra / palavra → ＋** no painel para ampliar a expressão.
   - **★ Salvar** guarda tradução, significado, notas e a frase onde você encontrou o termo.
4. Palavras salvas ficam **marcadas em amarelo** (expressões em verde) em *qualquer* texto,
   inclusive em flexões simples (plural, -ed, -ing). Toque nelas para ver o significado.
5. **Vocabulário:** busca, edição, contextos e "aprendida". **Revisar:** flashcards com contexto.

## Rotina de estudo

- **Hoje** (tela inicial): sequência de dias, meta diária, revisões pendentes e previsão dos próximos dias.
- **Revisar**: repetição espaçada (Errei / Difícil / Bom / Fácil). Cada palavra volta no dia certo.
- **Leitura**: ▶ Ouvir lê o texto frase a frase (velocidade ajustável; "repetir junto" pausa para *shadowing*).
  ◌ Novas destaca palavras que você ainda não conhece; "Terminei" marca as restantes como conhecidas,
  e cada texto mostra o **% conhecido** (ideal: 95% ou mais).
- **Exercícios**: completar, criar frases, traduzir PT → EN e ditado.
- **Adicionar textos**: .txt, colar texto, importar por link (via r.jina.ai) ou, no Android com o app
  instalado, *Compartilhar → Leitor*.

## Atualizações do banco

Execute no SQL Editor do Supabase, em ordem: `supabase/schema.sql`, `002-classes-e-frases.sql`,
`003-repeticao-espacada.sql`.

## Rodar no computador sem publicar

```
python -m http.server 8000 -d docs
```
e abra http://localhost:8000 (usa os mesmos dados do Supabase).

## Observações

- Traduções: MyMemory · Definições: Free Dictionary API (gratuitas; ficam em cache no navegador).
- A chave em `docs/config.js` é a *publishable*: ela foi feita para ficar pública. Os dados são
  protegidos pelas regras de Row Level Security. Nunca coloque a chave `service_role`/secret aqui.
- Verbos irregulares (*make → made*) não são ligados automaticamente.
- `server.py`, `static/` e `iniciar.bat` são a primeira versão (local, com SQLite) e não são usados pelo site.
