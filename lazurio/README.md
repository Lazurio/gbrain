# gbrain pro Lazurio: jak fork držíme a vydáváme

`Lazurio/gbrain` je fork [`garrytan/gbrain`](https://github.com/garrytan/gbrain).
Lazurio z něj instaluje paměťový server do Osobního Prostředí. Fork drží
**přesné stabilní vydání upstreamu a nad ním overlay Lazuria**. Overlay je
v této složce `lazurio/` a v malé sadě oprav kódu gbrainu, kterou upstream
ještě nemá (tabulka níže). Každá oprava je jeden commit s vlastními testy
a s návrhem pro upstream, aby fork nikdy nebránil převzetí novějšího upstreamu.

## Co fork přidává

| Cesta | Proč |
| --- | --- |
| `lazurio/README.md` | Tento postup. |
| `lazurio/fork-check.sh` | Ověří, že commit je přesný upstream tag a k němu jen overlay, opravy ze seznamu a verze vydání. |
| `lazurio/package-diff.sh`, `lazurio/package-diff.test.sh` | Pravidlo kontroly forku pro `package.json` (smí se lišit jen řádek s verzí) a jeho test. |
| `lazurio/patches.list` | Seznam oprav kódu: předmět commitu a soubory, které smí měnit. |
| `lazurio/workflows.list` | Workflow upstreamu, která jsou ve forku vypnutá. |
| `lazurio/test.sh` | Spustí testy oprav a testy upstreamu, které načítají změněné zdroje. |
| `lazurio/ci-bun.sh` | Nainstaluje na runner Bun ve verzi CI upstreamu, ověřený otiskem. |
| `.github/workflows/lazurio-check.yml`, `.github/workflows/lazurio-upstream-check.yml` | Kontroly v GitHub Actions (oddíl GitHub Actions). |
| `lazurio/upstream-check.sh` | Přenese opravy na novější upstream tag a skončí chybou, když se nepřenesou čistě. |
| `lazurio/upgrade-test/` | Zkouška přechodu mozku ze starého vydání na nové, na smyšlených datech. |

### Opravy kódu

| Oprava (předmět commitu) | Proč | Upstream |
| --- | --- | --- |
| `embed --stale: hand the drain to a resident PGLite owner (writer_embed_stale)` | Lazurio dopočítává hledání podle významu, zatímco server běží. Bez opravy `embed --stale` při běžícím serveru skončí `pglite_busy`, a paměť se musí zastavit. Server spouští běh stejně jako CLI: se souhlasem a stropem útraty, s průchodem obrázků a s rozpočtem času z CLI. | návrh PR připravený, odeslání čeká na slovo |
| `embeddings enable: record the model and width in the database plane too` | Mozek založený bez embeddingů a zapnutý později odmítal počítat vektory faktů (v databázi zůstal výchozí model). | návrh issue připravený, odeslání čeká na slovo |
| `embeddings enable: a brain whose vectors are all stamped with the model passes the identity check` | Mozek zapnutý dřívějším vydáním už má vektory stránek, ale v databázi výchozí model, takže opakované `enable` se stejným modelem končilo `embedding_model_mismatch` a fakta se nikdy nedopočítala. Rozhoduje teď označení modelu u každého vektoru; jiný nebo smíšený model se dál odmítne. | patří k návrhu issue výše |
| `embed --stale: install an unmetered page every N chunks (GBRAIN_EMBED_STALE_INSTALL_EVERY)` | `embed --stale` ukládá vektory stránky až po celé stránce. Když běh skončí rozpočtem uprostřed stránky, zahodí všechno, co pro ni spočítal, a další běh začne stejnou stránku od první části. S pomalým místním modelem a stránkou větší, než rozpočet stihne, tak žádný běh nic neuloží (Lazurio/LazurioPlatform#1298). S proměnnou se stránka bez měřené útraty ukládá po N částech, takže konec rozpočtu zahodí jen rozpočítanou dávku. Bez proměnné se chování nemění. Běh, který server spouští za CLI, dostane nastavení CLI, stejně jako rozpočet; CLI bez proměnné ukládá po celé stránce, i když ji má server. Stránka se souhrny (`per_chunk_synopsis`) dokončená po dávkách přejde na titulkovou úroveň, až když ji podle uloženého původu vektorů mají všechny její části. | návrh issue čeká na slovo |

Opravu zapisuj sem i do `lazurio/patches.list`, i s důvodem a s odkazem na
upstream issue nebo PR. Když upstream stejnou věc opraví, oprava z overlaye
odejde v další synchronizaci: smaž její řádek a commit už se nepřenese. Tak
skončil i první commit forku (stdout pod MCP stdio, #1): upstream ho opravil
sám.

## Opravy a novější upstream

Opravy nesmí bránit převzetí novějšího upstreamu. Platí proto:

1. **Malé a oddělené.** Každá oprava je jeden commit nad upstreamem. Mění jen
   soubory, které má ve svém řádku `lazurio/patches.list`, a nese vlastní
   testy. Commit, který by měnil víc, `upstream-check.sh` odmítne.
2. **Kontrola přenosu.** Před každým vydáním a pokaždé, když upstream povýší
   nové stabilní vydání, spusť
   `lazurio/upstream-check.sh v<současná verze> v<nová verze> --test`. Ten
   v dočasném worktree nad novým tagem přenese opravy cherry-pickem v pořadí
   ze seznamu a spustí jejich testy. Musí skončit `ok`.
3. **Když se oprava nepřenese,** je to nález pro review, ne věc k tichému
   vyřešení. Buď ji uprav nad novým upstreamem (nový commit se stejným
   předmětem), nebo ověř, jestli ji upstream mezitím nahradil, a smaž ji.
4. **Přechod na novější upstream** je běžná synchronizace (oddíl Vydání):
   merge nového tagu do `master`. Opravy jsou commity v historii `master`,
   takže je merge přenese. Kontrola přenosu předem ukáže, jestli při tom
   vznikne konflikt.
5. **Verze vydání.** Vydání s opravami nese ve `package.json` verzi
   `<upstream verze>-lazurio.<N>`, aby Lazurio poznalo nový pin i na stejném
   upstreamu. Je to jediná povolená změna `package.json` a není součástí sady
   oprav, při každém vydání se zapíše znovu.

## Které vydání bereme

Bereme jen vydání, které upstream povýšil do stabilního kanálu, tedy tag
`v<verze>` se stejnojmenným tagem `stable-v<verze>` na stejném commitu
(`docs/STABILITY.md` upstreamu). Alfa vydání (GitHub pre-release) nebereme.
Nemusí to být nejnovější stabilní vydání: přednost má to, které prošlo
zkouškou přechodu.

## Vydání

1. **Větev.** Z `master` založ `lazurio/sync-v<verze>` a slouč do ní upstream
   tag merge commitem (`git merge --no-ff v<verze>`). Overlay zůstává jen
   v `lazurio/`, takže by merge neměl mít konflikty. Pokud je má, je to nález
   pro review, ne věc k tichému vyřešení.
2. **Kontrola forku.** `lazurio/fork-check.sh v<verze>` musí skončit `ok`,
   a to ještě před pushem větve. Když ohlásí nové workflow upstreamu, pokračuj
   podle oddílu Když upstream workflow přidá nebo přejmenuje.
   Když fork nese opravy kódu, musí projít i
   `lazurio/upstream-check.sh v<verze> v<nejnovější stabilní verze> --test`.
   První z nich a testy pouští v pull requestu i `Lazurio check`.
3. **Zkouška přechodu.** Do prázdné složky mimo repozitář spusť
   `lazurio/upgrade-test/run.sh <složka> github:Lazurio/gbrain#<předchozí tag> github:Lazurio/gbrain#lazurio/sync-v<verze>`.
   Skript postaví mozek na předchozím vydání tak, jak ho zakládá Lazurio
   (PGLite bez embeddingů, vault jako git checkout s pushem, klíče z admin
   API), naplní ho smyšlenými stránkami, odkazy a fakty a převede ho. Musí
   skončit `PASS`. Zkouška hlídá počty a ID, `recall`, `remember`, klíče a jejich
   scopy, rozhraní nástrojů MCP (žádný nástroj ani parametr nesmí zmizet nebo
   se zpřísnit), to, že přechod nesáhne na soubory vaultu, push po zápisu,
   start starého vydání nad migrovanou databází a obnovu ze zálohy.
4. **Pull request** do `master` popiš výstupy obou kontrol, verzí schématu
   databáze před přechodem a po něm a riziky. Review a merge řídí pravidla
   Organizace LazurioDevelopment (review `agentrozjedemeai`). Merge je jen
   merge commit, nikdy squash ani rebase: historie upstreamu musí zůstat
   předkem `master`.
5. **Tag.** Po merge vytvoř na merge commitu v `master` anotovaný tag
   `v<verze>-lazurio.<N>`. N začíná na 1 a roste, když se na stejném upstream
   vydání změní overlay. `lazurio/fork-check.sh v<verze> v<verze>-lazurio.<N>`
   musí projít i na tagu. Tag je neměnný: existující tagy se nepřesouvají ani
   nemažou a do `master` se nic nepushuje silou.
6. **Pin.** Lazurio připíná vydání přesným tagem, commitem a verzí. Změna pinu
   jde vlastním pull requestem a nasazuje se po ringech, nejdřív na zkušební
   Organizaci. Před přechodem každého Prostředí se zálohuje `~/.gbrain`
   a checkout vaultu.

## GitHub Actions

Ve forku smějí běžet jen dvě workflow, obě naše:

| Workflow | Kdy běží | Co dělá |
| --- | --- | --- |
| `lazurio-check.yml` | každý pull request do `master`, push do `master`, tag vydání, ručně pro jeden commit | Ověří, že jsou workflow upstreamu vypnutá, spustí `fork-check.sh`, typovou kontrolu a `lazurio/test.sh`: vlastní testy oprav a každý unit test upstreamu, který načítá zdroj změněný opravou. Úloha `Lazurio check` je povinná, bez ní se do `master` neslučuje. |
| `lazurio-upstream-check.yml` | denně, ručně | Přenese opravy na nejnovější stabilní upstream a pustí tam jejich testy. Pro sloučení povinná není: nové vydání upstreamu nesmí zastavit nesouvisející změnu. |

Celou sadu testů upstream pouští na svém tagu sám, na vlastních strojích. Fork
ji neopakuje a hlídá to, co proti tomu tagu mění.

Aby se nerozběhla workflow upstreamu, která vydávají, povyšují, zapisují nebo
pálí čas, platí tři věci zároveň:

1. **Actions forku povolují jen akce vlastní organizace** (`allowed_actions:
   local_only`). Každé workflow upstreamu, které vydává nebo zapisuje obsah,
   začíná cizí akcí, takže se nespustí, ani když ho někdo omylem zapne. Naše
   workflow proto žádné `uses:` nemají.
2. **Každé workflow upstreamu je v Actions vypnuté.** Seznam je
   v `lazurio/workflows.list`.
3. **Kontrola to hlídá.** `fork-check.sh` skončí chybou na souboru, který není
   náš ani v seznamu, a `lazurio-check.yml` na workflow, které je zapnuté.

Soubory upstreamu nemažeme: každá synchronizace by kvůli nim měla konflikt
a čtou je i testy upstreamu.

### Když upstream workflow přidá nebo přejmenuje

Nové workflow je pro GitHub zapnuté a může se spustit dřív, než ho jde
vypnout: pushem synchronizační větve, otevřením pull requestu nebo sloučením.
`local_only` ho nezastaví, když má úlohu na runneru GitHubu (`ubuntu-*`,
`macos-*`, `windows-*`) jen s kroky `run:` nebo s místní akcí
`./.github/actions/…`. Celá synchronizace proto proběhne s vypnutými Actions.
Postup platí vždy, i když workflow vypadá neškodně:

1. **Před pushem** spusť `lazurio/fork-check.sh v<verze>`. Nové workflow vypíše
   jménem. Soubor přidej do `lazurio/workflows.list` a do pull requestu napiš,
   na co se spouští (`on:`), kde běží (`runs-on`), jaká má práva a jestli má
   úlohu bez cizí akce.
2. **Vypni Actions**
   (`gh api -X PUT repos/Lazurio/gbrain/actions/permissions -F enabled=false`),
   teprve pak větev pushni a otevři pull request. Stejně udělej každý další
   push do něj.
3. **Povinnou kontrolu spusť ručně.** Zapni Actions s omezením
   (`-F enabled=true -f allowed_actions=local_only`) a pusť jen ji:
   `gh workflow run lazurio-check.yml -R Lazurio/gbrain --ref lazurio/sync-v<verze>`.
   Běží na posledním commitu větve, takže platí i pro pull request. Události
   z doby, kdy byly Actions vypnuté, GitHub zpětně nespouští. Dokud běží, na
   pull request nesahej (push, štítek, zavření ani otevření).
4. **Před sloučením Actions zase vypni** a sluč.
5. **Nové workflow zakaž, dokud jsou Actions vypnuté:**
   `gh api -X PUT repos/Lazurio/gbrain/actions/workflows/<soubor>/disable`.
   Když to GitHub při vypnutých Actions odmítne, zapni je s `local_only`
   a workflow zakaž hned dalším příkazem.
6. **Zapni Actions** s `local_only` a přečti stav zpátky: aktivní smí být jen
   `lazurio-*.yml` a `gh run list -R Lazurio/gbrain` nesmí ukázat běh ničeho
   jiného. Zbloudilý běh zruš (`gh run cancel`).

### Vypnutí Actions (cesta zpět)

Když se něco rozběhne nebo kontrola brání práci:

1. `gh api -X PUT repos/Lazurio/gbrain/actions/permissions -F enabled=false`.
   Nic dalšího se nespustí. Běžící běhy zruš přes `gh run list` a
   `gh run cancel`.
2. Má-li fork zůstat bez Actions déle, odeber i ruleset, který na `master`
   vyžaduje `Lazurio check`, jinak nepůjde sloučit nic:
   `gh api repos/Lazurio/gbrain/rulesets` ukáže jeho číslo,
   `gh api -X DELETE repos/Lazurio/gbrain/rulesets/<číslo>` ho smaže. Kontroly
   pak zase spouští ten, kdo vydání připravuje, a výstup dá do pull requestu.
3. Zpátky se Actions zapínají vždy s `allowed_actions=local_only` a vrací se
   i ruleset.

### Ruční běhy

**Kontrola jednoho commitu,** třeba toho, který Lazurio připíná:
`gh workflow run lazurio-check.yml -R Lazurio/gbrain -f commit=<celé SHA>`.
Commit vydání se kontroluje sám při pushi tagu, takže pin má zelený běh přímo
na svém commitu.

Ve veřejném repozitáři GitHub po 60 dnech bez aktivity vypne workflow
s plánem. Týká se to jen `lazurio-upstream-check.yml`; před vydáním ho proto
spusť ručně, nebo pusť `upstream-check.sh` sám.

## Cesta zpět

Migrace schématu jsou jen dopředné. Starší gbrain nad novějším schématem podle
upstreamu dál čte a běží, jen odmítne schéma znovu zakládat (`client_behind`).
Zkouška přechodu to u každého vydání ověřuje, ale spoléhat se na to nedá.
Pojistkou je záloha `~/.gbrain` a vaultu pořízená před přechodem: zastavit
server, vrátit zálohu, nainstalovat předchozí tag a server spustit.
