# KOVVOO PASKOO

Oman porukan arvostelusivu osoitteessa https://hupari.net/kovvoo/: pelit, leffat, sarjat, musa.
Asteikko 1–5: Ripulia, Dogshit, Perus paska, Kovvoo, KOVAA PASKAA. Erillinen projekti NHL-sivusta (repo SimoKorp/nhl-teksti-tv):
oma repo, oma Cloudflare Worker `kovvoo`, oma julkaisu.

## Rakenne
- `public/kovvoo/index.html` – koko sivu (hash-reititys: #/, #/i/<laji>:<id>, #/u/<nimi>, #/a/<arvion id> = pitkä juttu).
- `src/index.js` – worker: API polussa /kovvoo/api/… ja sivun tiedostot. Rajapinnat kuvattu tiedoston alussa.
- `schema.sql` – D1-kanta `kovvoo` (binding KOVVOO): users, invites, items, reviews, meta. Uudet sarakkeet (headline, body) ja
  meta-taulu lisätään vanhaan kantaan itsestään (`ensureSchema`).
- Osoite: hupari.net on NHL-workerin custom domain; NHL-worker välittää /kovvoo/-polut tälle workerille service bindingillä
  (`KOVVOO_APP` NHL:n wrangler.tomlissa). Tähän repoon tehdyt muutokset eivät vaadi NHL-workerin julkaisua.

## Kirjautuminen
Vain kutsukoodilla (`?invite=KOODI`), jäsen voi luoda 20 kertakäyttöistä koodia. Tunnus selaimessa (Bearer), kannassa SHA-256.
Oma kirjautumislinkki toiselle laitteelle: #login=<tunnus>. Ensimmäinen koodi ilman kutsujaa:
`npx wrangler d1 execute kovvoo --remote --command "INSERT INTO invites (code, created) VALUES ('KOODI', 0)"`.

## Haku ja avaimet (secretit tälle workerille)
TMDB (`TMDB_KEY`), IGDB (`IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET` = Twitch-sovellus), Deezer (ei avainta).
`npx wrangler secret put TMDB_KEY` jne.

## Pitkät jutut
Arviossa lyhyt `text` (ingressi/perustelu, max 800) + vapaaehtoinen `headline` ja `body` (max 40 000). Kevyt muotoilu sivun `md()`:
kappaleet, ## väliotsikko, > nosto, - lista, **lihava**, *kursiivi*. Kovaa paskaa -lista = keskiarvo ≥ 3,5, Hall of Shame < 2,5.

## Ajo ja julkaisu
- Paikallisesti: `npm install`, `npx wrangler d1 execute kovvoo --local --file=schema.sql`, `npx wrangler dev`
  → http://localhost:8787/kovvoo/ (secretit tiedostoon `.dev.vars`).
- Julkaisu: `npx wrangler deploy`.
