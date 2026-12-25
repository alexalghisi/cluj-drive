# Cluj Drive

Joc 3D open-world în browser, pe harta reală a centrului Cluj-Napoca. Străzile, clădirile, parcurile, copacii și Someșul vin din [OpenStreetMap](https://www.openstreetmap.org/copyright); merge pe telefon, tabletă și PC, fără instalare.

**Joacă acum: https://alexalghisi.github.io/cluj-drive/**

![Cluj Drive ziua](docs/preview.jpg)

![Cluj Drive noaptea](docs/night.jpg)

## Ce poți face

- mergi pe jos sau alergi pe străzile reale (numele străzii apare pe ecran)
- urci în orice mașină, parcată sau din trafic, și conduci
- faci livrări la locuri reale din oraș (cafenele, muzee, hoteluri) pentru bani
- aduni bonusuri de pe străzi; minimapa îți arată unde ești și unde e livrarea
- ciclu zi/noapte: apus, stele, ferestre și felinare aprinse, faruri; tasta `T` (sau atingi ceasul) sare 3 ore
- pietoni pe trotuare, trafic, umbre, reflexii, acoperișuri de țiglă
- mașini sedan, hatchback și SUV cu roți care se învârt și virează; copaci cu frunziș, ramuri și scoarță

## Controale

| | PC | Telefon |
|---|---|---|
| Mers / condus | `W A S D` sau săgeți | joystick stânga |
| Alergare | `Shift` | automat |
| Urcă / coboară | `F` | butonul albastru |
| Frână | `Space` | butonul roșu |
| Schimbă ora | `T` | atinge ceasul |
| Cameră | trage cu mouse-ul, rotița = zoom | trage pe ecran |

## Rulare locală

```bash
npm start            # http://localhost:8080
npm test             # teste unitare (parsare hartă, geometrie, graf de străzi)
npm i --no-save puppeteer-core && npm run e2e   # test end-to-end în Chrome headless
```

Fără pas de build: ES modules + [three.js](https://threejs.org) inclus în `vendor/`.

## Cum funcționează

- `src/geo.js` – proiecție lat/lon → metri, parsare Overpass JSON, coliziuni, graful de străzi
- `src/world.js` – construiește orașul în câteva mesh-uri comasate (puține draw calls, ok pe telefon)
- `src/game.js` – jucător, mașini, trafic, livrări, HUD, controale tastatură + touch

Harta se descarcă o dată din Overpass API și rămâne în cache-ul browserului. Dacă există `data/cluj.json`, se folosește acela.

## Limitări cunoscute

Terenul este plat (fără relief), clădirile sunt volume simple cu înălțimi din OSM, iar jocul este single-player.

Date hartă © contribuitorii OpenStreetMap (ODbL). Cod: MIT.
