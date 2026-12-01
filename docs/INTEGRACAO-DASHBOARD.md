# Rastro: integração no dashboard interno (Next.js)

> Documento para o time do dashboard e para a IA que vai implementar.
> Pode colar o arquivo inteiro na IA.

## 1. Objetivo
Mostrar no dashboard interno os **KPIs principais da "Visão geral" do Rastro** (analytics próprio da Big Wave) de cada site, com a comparação ao período anterior.

## 2. Regras que não podem ser quebradas
1. **A chave nunca vai para o navegador.** Chame a API **só no servidor**: Route Handler, Server Component ou Server Action.
   - ❌ Proibido: `NEXT_PUBLIC_RASTRO_READ_KEY`, `fetch` da API do Rastro em `"use client"`, chave no código ou no repositório.
2. A chave fica só em variável de ambiente (`.env.local` e nas variáveis do host: Vercel ou o que for usado).
3. A API é **só leitura** e devolve só números agregados. Não existe endpoint de escrita, de replay nem de dados de pessoas.
4. Use cache (sugestão: 5 minutos). Os números não mudam segundo a segundo.

## 3. Configuração
```bash
# .env.local (não commitar)
RASTRO_API_URL=https://nswcjgthfvgrlwbujcrz.supabase.co/functions/v1/rastro
RASTRO_READ_KEY=<pedir ao Walisson; não enviar por chat aberto>
```

## 4. Autenticação
Toda requisição leva o header:
```
x-rastro-key: <RASTRO_READ_KEY>
```
Erros:
| Status | Quando | `body` |
|---|---|---|
| 401 | chave ausente ou errada | `{ "error": "chave inválida" }` |
| 404 | site não existe | `{ "error": "site não encontrado" }` |
| 400 | parâmetro inválido (data, site vazio) | `{ "error": "..." }` |
| 503 | API de leitura desligada no servidor | `{ "error": "API de leitura desativada ..." }` |
| 500 | erro interno | `{ "error": "erro interno: ..." }` |

## 5. Endpoints

### `GET /stats/sites`
Lista os sites disponíveis.
```json
{ "sites": [ { "id": "uuid", "name": "Dunamiscon", "domains": ["dunamiscon.com.br"] } ] }
```

### `GET /stats/overview`
| Parâmetro | Obrigatório | Formato | Padrão |
|---|---|---|---|
| `site` | sim | **nome** do site (sem diferença de maiúsculas) **ou** `id` (uuid) | — |
| `from` | não | data ISO 8601 (`2026-10-01T00:00:00-03:00`) | 30 dias antes de `to` |
| `to` | não | data ISO 8601 | agora |
| `device` | não | `desktop` \| `mobile` \| `tablet` | todos |

O **período anterior** é calculado sozinho: é o intervalo de mesmo tamanho imediatamente antes de `from`.

Exemplo: `GET /stats/overview?site=Dunamiscon&from=2026-10-14T00:00:00-03:00&to=2026-10-28T00:00:00-03:00`

Resposta (os números são só exemplo):
```json
{
  "site": { "id": "uuid", "name": "Dunamiscon", "domains": ["dunamiscon.com.br"],
            "goal": "https://www.e-inscricao.com/event/dunamismovement/dnmscon26", "goal_label": "Clicou na Ticketeria" },
  "period": { "from": "2026-10-14T03:00:00.000Z", "to": "2026-10-28T03:00:00.000Z", "device": "all" },
  "previous_period": { "from": "2026-09-30T03:00:00.000Z", "to": "2026-10-14T03:00:00.000Z" },
  "kpis": {
    "sessions": 18600, "visitors": 17200, "pageviews": 19800,
    "conversion": 0.208, "conversions": 3869,
    "avg_duration_ms": 61000, "bounce": 0.61,
    "scroll_pct": 51.3, "activity": 0.51,
    "rage_sessions": 0.04, "error_sessions": 0.08,
    "new_visitors": 0.79, "pages_per_session": 1.07
  },
  "previous": { "...": "mesmos campos, ou valores 0/null se não houver dados" },
  "generated_at": "2026-10-28T19:30:00.000Z"
}
```

## 6. Significado e formatação de cada KPI
| Campo | Rótulo no dashboard | Unidade na API | Como exibir | Melhor quando |
|---|---|---|---|---|
| `sessions` | Sessões | inteiro | `18.600` | ↑ |
| `visitors` | Visitantes | inteiro (pessoas únicas) | `17.200` | ↑ |
| `pageviews` | Pageviews | inteiro | `19.800` | ↑ |
| `conversion` | usar `site.goal_label` (ex.: "Clicou na Ticketeria") | fração 0–1 | `20,8%` | ↑ |
| `conversions` | (opcional) Conversões | inteiro | `3.869` | ↑ |
| `avg_duration_ms` | Duração média | milissegundos (tempo com a aba visível) | `1min 01s` | ↑ |
| `bounce` | Taxa de rejeição | fração 0–1 | `61%` | **↓** |
| `scroll_pct` | Scroll médio | **já em %** (0–100), pode ser `null` | `51%` | ↑ |
| `activity` | Taxa de atividade | fração 0–1, pode ser `null` | `51%` | ↑ |
| `rage_sessions` | Sessões com rage click | fração 0–1 | `4,0%` | **↓** (alerta se > 5%) |
| `error_sessions` | Sessões com erro JS | fração 0–1 | `8,3%` | **↓** (alerta se > 5%) |
| `new_visitors` | (opcional) Visitantes novos | fração 0–1 | `79%` | — |
| `pages_per_session` | (opcional) Páginas por sessão | decimal | `1,07` | — |

**Variação × período anterior:** `delta = (atual - anterior) / anterior`.
- Não exibir se `anterior` for `0`, `null` ou não existir.
- Para `bounce`, `rage_sessions` e `error_sessions` a cor é **invertida**: subir é ruim (vermelho), cair é bom (verde).
- Formato pt-BR: vírgula decimal, ponto nos milhares, `Intl.NumberFormat('pt-BR')`.

## 7. Implementação sugerida (Next.js App Router, TypeScript)

```ts
// lib/rastro.ts (só servidor)
import 'server-only';

export type RastroKpis = {
  sessions: number; visitors: number; pageviews: number;
  conversion: number | null; conversions: number;
  avg_duration_ms: number | null; bounce: number | null;
  scroll_pct: number | null; activity: number | null;
  rage_sessions: number | null; error_sessions: number | null;
  new_visitors: number | null; pages_per_session: number | null;
};
export type RastroOverview = {
  site: { id: string; name: string; domains: string[]; goal: string | null; goal_label: string | null };
  period: { from: string; to: string; device: string };
  previous_period: { from: string; to: string };
  kpis: RastroKpis; previous: RastroKpis; generated_at: string;
};

export async function getRastroOverview(site: string, opts: { from?: string; to?: string; device?: 'desktop' | 'mobile' | 'tablet' } = {}) {
  const qs = new URLSearchParams({ site, ...(opts.from && { from: opts.from }), ...(opts.to && { to: opts.to }), ...(opts.device && { device: opts.device }) });
  const res = await fetch(`${process.env.RASTRO_API_URL}/stats/overview?${qs}`, {
    headers: { 'x-rastro-key': process.env.RASTRO_READ_KEY! },
    next: { revalidate: 300 },
  });
  if (!res.ok) throw new Error(`Rastro ${res.status}: ${(await res.json().catch(() => ({}))).error ?? 'erro'}`);
  return (await res.json()) as RastroOverview;
}
```

- **Server Component:** chame `await getRastroOverview('Dunamiscon')` direto na página.
- **Se o front precisar buscar do cliente** (filtro de período, por exemplo), crie um Route Handler próprio, como `app/api/rastro/overview/route.ts`, que chama `getRastroOverview` no servidor e devolve o JSON. Proteja esse handler com o mesmo login do dashboard. **O cliente nunca chama o Supabase direto.**

## 8. Comportamento de UI esperado
- Grade de cards, um por KPI da tabela acima (os 10 primeiros, sem os opcionais), na mesma ordem.
- Cada card mostra: rótulo, valor formatado e a variação em % com cor (verde ou vermelho, com a lógica invertida onde indicado).
- Seletor de site (via `/stats/sites`) e de período: 7, 14 ou 30 dias.
- **Estados:** carregando (skeleton), erro ("Não foi possível carregar os dados do Rastro") e sem dados (`sessions = 0`: "Sem visitas no período").
- Rodapé discreto: "Fonte: Rastro · atualizado há X min" (usar `generated_at`).

## 9. Checklist de aceite
- [ ] A chave não aparece no bundle do navegador (procurar `x-rastro-key` e a chave em *View Source* ou na aba Network do DevTools: não pode haver requisição do navegador para `supabase.co/functions/v1/rastro`).
- [ ] `.env.local` está no `.gitignore`.
- [ ] Valores batem com o painel do Rastro para o mesmo site, período e dispositivo.
- [ ] Rejeição, rage e erro mostram a variação com cor invertida.
- [ ] Os erros 401, 404 e 500 aparecem como estado de erro, sem quebrar a página.
- [ ] Cache ativo (no máximo 1 chamada a cada 5 min por site e período).

## 10. Prompt pronto para a IA
> Implemente no nosso dashboard Next.js (App Router, TypeScript) um bloco "Rastro: Visão geral" seguindo exatamente o documento `INTEGRACAO-DASHBOARD.md`. Regras obrigatórias: a chave `RASTRO_READ_KEY` só pode ser usada no servidor (arquivo com `import 'server-only'`), nunca com prefixo `NEXT_PUBLIC_` nem em componente client. Use `fetch` com `next: { revalidate: 300 }`. Crie `lib/rastro.ts` com os tipos e a função `getRastroOverview` da seção 7, um componente de cards com a formatação pt-BR e a lógica de cor da seção 6, o seletor de site e de período da seção 8 e os estados de carregando, erro e vazio. Se precisar buscar do cliente, crie um Route Handler interno protegido pelo login do dashboard que chama a função no servidor. No fim, confira o checklist da seção 9 e me diga quais arquivos criou ou alterou.

## Contato
Dúvidas sobre a API ou pedido de chave: Walisson (Big Wave Media).
