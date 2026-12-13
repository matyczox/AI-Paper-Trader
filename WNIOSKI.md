# WNIOSKI.md — co już ustalono

Plik tylko do dopisywania. Zasady:

- Każdy wpis ma: datę, pytanie, wynik z liczbami, źródło lub polecenie, wniosek.
- Nie usuwaj ani nie przepisuj starych wpisów; korektę dopisz jako nowy wpis z odwołaniem do starego. Powód: historia ustaleń jest częścią dowodu.
- Wynik negatywny jest wynikiem. Powód: bez niego kolejna sesja powtórzy ten sam test.

## 2026-11-20

### Reguła cenowa nie ma przewagi
- Pytanie: czy reguła (zamknięcie powyżej maksimum poprzedniej sesji, SMH na plusie) daje nadwyżkę nad losowymi wejściami?
- Wynik: `test-koszyk`, 10 spółek, 2005–2026, nadwyżka nad betą × SMH, 5 sesji, koszt 0,1%: 4876 okazji w 1986 sesjach sygnału, średnia +0,132% (90% przedział +0,011% do +0,251%), mediana −0,070%, 44,7 percentyla wśród losowych wejść. Żadna spółka nie przekracza 95 percentyla (AMD 92,9; INTC 86,7; MU 83,9).
- Wniosek: reguła A to harmonogram okazji. Dodatnia średnia wynika z tego, że te spółki biły sektor niezależnie od dnia wejścia.

### Wcześniejszy test MU wobec SOXX
- Wynik: surowa różnica, bez bety: 650 okazji, +0,385%, 93,7 percentyla. Kontrola XLV wobec RSP: 667 okazji, +0,061%, 87,9 percentyla.
- Wniosek: test zastąpiony testem koszyka tą samą miarą co próby; nie cytuj +0,385% jako przewagi.

### Stop 2 × ATR nie spełnia kryterium
- Wynik: MU, 650 transakcji, 103 aktywacje: średni wynik niższy o 0,093 p.p. (90% przedział −0,211 do +0,022); najgorsze 10% lepsze o 7,9% przy wymaganych 25%.
- Wniosek: pomysł odłożony.

### Skupienie sygnałów w tych samych sesjach
- Wynik: korelacja wewnątrzsesyjna nadwyżki po becie −0,02 (20 lat) i ok. 0 (2 lata); dla surowych zwrotów ok. 0,33. Historycznie 60 okazji zbiera się w ok. 10 tygodni, 40 sesji sygnału w ok. 5 miesięcy.
- Wniosek: skupienie nie psuje miary z betą; dla miar surowych efektywna próba jest mniejsza.

### Moc testu
- Wynik: przy 45 przyjętych i 15 odrzuconych błąd różnicy średnich to ok. 2,2 p.p.
- Wniosek: próba 60/15 pozwala spojrzeć na wynik, nie rozstrzygnąć małego efektu.

### Dźwignia
- Wynik: przy średniej +0,385% i zmienności ok. 10% na 5 sesji kryterium Kelly'ego daje ok. 0,4 kapitału na pozycję.
- Wniosek: poniżej 1×, więc dźwignia nie ma uzasadnienia (uwaga: średnia +0,385% pochodzi z zastąpionego testu MU wobec SOXX).

### Turnieje „przegrany odpada”
- Wynik: przy tej wielkości próby wyłaniają szczęściarzy; w Alpha Arena (dwie edycje po ok. 2 tygodnie) zwycięzcy się nie powtórzyli. Źródła zewnętrzne z przeglądu (preprinty, bez niezależnych replikacji): FINSABER, StockBench, Profit Mirage. Wskazują, że przewagi agentów LLM słabną lub znikają po dacie odcięcia wiedzy modelu.
- Wniosek: turniej tylko w wersji z 2–3 pretendentami i kryterium z góry (BACKLOG, pozycja 13).

### Źródła zewnętrzne
- Wheelie Investor: nie publikuje sprawdzalnych danych o podaży pamięci; ma publiczne boty na GitHubie (github.com/wheelieinvestor) bez pętli uczenia i bez weryfikowalnych wyników.
- Halal Trader: wpis z 9.11.2026 (SMH: odbicie 5–10%, potem test 421) zgodny kierunkowo z notowaniami (487 → maks. 517 → 400), ale bez terminu i warunku unieważnienia; brak zestawienia trafień i pudeł; większość wpisów płatna.
- Wniosek: traktować jako wyzwalacz sprawdzenia, nie jako źródło decyzji.

### Stan systemu
- Próba ma zero obserwacji; nic nie uruchamia się samo; automatyczny oceniający AI nie istnieje.

## 2026-11-21

### LONG i SHORT z kierunkowym warunkiem SMH oraz bez niego

Test `papier test-kierunki` obejmuje 10 spółek od 2005 r. do 20.11.2026 według dostępnych historii, po pięciu sesjach, na zmianie cen i po kosztach. Minus beta63 × SMH stosujemy do zwrotów w tej samej stronie co akcja. Short obejmuje 3% rocznej pożyczki. W porównaniu historycznym dywidendy są pominięte. Każdy kierunek badano osobno wobec 10 000 zestawów losowych wejść.

| Strona i warunek | Okazje | Dni sygnału | Śr. nadwyżka | Percentyl placebo |
|---|---:|---:|---:|---:|
| LONG, SMH na plusie | 4 876 | 1 986 | +0,132% | 44,7 |
| LONG, kierunek SMH dowolny | 5 289 | 2 570 | +0,129% | 44,6 |
| SHORT, SMH na minusie | 4 360 | 1 738 | −0,077% | 83,6 |
| SHORT, kierunek SMH dowolny | 4 846 | 2 344 | −0,049% | 96,3 |

Dla ostatniego wiersza 90% przedział blokowy to −0,162% do +0,069%. Wysoki percentyl odnosi się do losowych shortów, a przedział obejmuje zero. Kierunek SMH pozostaje kontekstem, bo ogranicza liczbę terminów decyzji. Wynik nie wykazuje samodzielnej przewagi strategii. Przyszła wersja v4 testuje także wybory AI i ręczne wtrącenia na tych samych okazjach.

### Historyczna powtórka sesji 13 listopada

Sygnały zamknięcia 13.11.2026, wejście na otwarciu 16.11 i wyjście na zamknięciu 20.11 po pięciu sesjach. Oceniano zanonimizowane wskaźniki do końca 13.11. Decyzje zapisano przed odsłonięciem osobnego archiwum wykonania. W próbie B wybrano short NBIS, long AVGO, gotówkę dla AMD i META. Na 10 000 USD po kosztach A +173,98 USD, B i B+ +75,11 USD, C +142,22 USD. B miało dwie pozycje wobec czterech w A/C. To techniczna powtórka jednej sesji, bez migawek newsów i konsensusu z tego dnia. Księga próby prowadzonej od 20.11 jest odrębna. Pełne dane w `powtorki/2026-11-13-22319f6c/wynik.md`.

### Tygodniowa powtórka głównego portfela AI

16–20.11.2026. GPT‑6.2 Sol na `xhigh`, 13 anonimowych spółek, pięć decyzji przed otwarciem i wybrane wiadomości z potwierdzonym czasem publikacji. Na 10 000 USD wynik netto wyniósł −4,52 USD. Trzy limity short MU wygasły. Dwa jednodniowe longi AVGO dały +29,23 i −33,75 USD. Dla środowego wejścia zwrot netto po 1 sesji wyniósł +1,33%, a hipotetyczne wyjście po 3 sesjach bez stopa dałoby −12,88%. W tym tygodniu brak pełnych par 1–3–5. Dwa wykonania pozwalają sprawdzić proces, a ocena przewagi wymaga dalszych obserwacji. [Raport i dane](./powtorki/2026-11-16-sol-xhigh-73ce36de/wynik.md)

Kontrola wykonania na tych samych planach MU. Trzy hipotetyczne shorty od otwarcia do zamknięcia bez stopa i celu dały łącznie +359,64 USD po kosztach. Wejście na otwarciu z pierwotnym stopem i celem było możliwe dwa razy, z wynikiem łącznie +168,75 USD. W pierwszej sesji otwarcie było już poza celem. `papier plan-ai wejscia` zbiera oba porównania także wtedy, gdy właściwy limit wygasa.

### Historyczny test fundingu Hyperliquid XYZ

16–20.11.2026, 12 spółek i pięć sesji. Ranking 24-godzinnego fundingu względem własnych 14 wcześniejszych okien, z odcięciem o 09:00 ET. Short trzech najwyższych i long trzech najniższych od otwarcia do zamknięcia dał +0,10% netto. Odwrócenie kierunków dało −2,10%. Wynik zajął 67,4 percentyla wśród 50 000 losowych portfeli o tej samej ekspozycji. Pełny koszyk short zyskał +18,29% w tygodniu wyprzedaży. Dane nie dostarczyły historycznej liczby portfeli z dźwignią >1×. [Raport i dane](./powtorki/2026-11-16-funding-xyz/wynik.md)

Wcześniejszy tydzień 9–13.11.2026 na tym samym koszyku i tej samej regule dał −2,44% i 29,3 percentyla wśród losowych portfeli. Wariant odwrotny dał +0,36%. Znak wyniku przeszedł przez zero między tygodniami. Dane nie dają podstaw do automatycznego filtra kierunku na podstawie fundingu.


## 2026-11-21 — decyzje Sol xhigh z fundingiem w kontekście

Powtórka sesji 16–20.11.2026 w osobnym portfelu. GPT‑6.2 Sol xhigh na podstawie pięciu pakietów o 09:00 ET wyznaczył 8 planów, z których 7 wygasło. Jedyny wykonany long na NVDA za 1 500 USD zakończył się stopem i stratą 58,84 USD. Wynik tygodnia po kosztach to −0,59%. Funding był dostępny dla 12 z 13 spółek i miał udokumentowane znaczenie m.in. przy shortcie NBIS, longu MSFT i odpuszczeniu shorta SNDK. Brak historycznej liczby portfeli na dźwigni. Jeden tydzień i jedno wykonanie pozwalają ocenić przebieg próby. [Raport](./powtorki/2026-11-16-sol-xhigh-funding/wynik.md)


## 2026-11-21 — decyzje Sol xhigh na świecach 5-minutowych

Powtórka 16–20.11.2026 z 13 akcjami. Model wybierał terminy kontroli i warunki wybudzenia, a także decyzje o wejściu oraz zarządzanie pozycją. Zapisał 39 decyzji, w tym 33 w trakcie sesji, 24 zlecenia, 16 wykonanych transakcji, 7 zmian stopa i jedno zastąpienie oczekującego limitu. Wynik po kosztach −180,59 USD (−1,81%) z 10 000 USD. Przebieg z jednym sprawdzeniem dziennie zakończył się −58,84 USD. Weryfikacja odcięć czasowych, łańcucha decyzji i ponowne rozliczenie dały zgodny wynik. [Raport](./powtorki/2026-11-16-sol-xhigh-5m/wynik.md)


## 2026-11-21 — audyt danych i research Luna w powtórce 5-minutowej

W starym przebiegu 16–20.11.2026 Sol 20 razy na 39 kontroli nie dodał ani nie zmienił zlecenia i pięć razy zakończył obserwację na bieżącą sesję. Rynek, Korea i wybrane wiadomości mają ślad w uzasadnieniach. Funding był w pakiecie, ale nie wskazano go w uzasadnieniach. Pierwotny przebieg odbył się bez Luny.

Narzędzie powtórki podaje teraz względny wolumen w tej samej porze, poprzedni Fear & Greed, dodatkowe datowane komunikaty i reakcje cen względem SMH. Przy decyzji o skończeniu sesji model rozstrzyga los oczekujących zleceń. W teście o 09:45 ET GPT‑6 Luna przeanalizowała zamrożony pakiet S05, Sol zapisał wykorzystanie jej oceny, pozostał w gotówce i wyznaczył kontrolę o 09:55. Symulator odrzucił news z przyszłości oraz niepasujący pakiet badacza. Odtworzenie 39 zapisanych decyzji w nowym narzędziu dało 16 wykonań i ten sam kapitał 9 819,41 USD. [Zapis testu](./powtorki/2026-11-21-audyt-5m.json)


## 2026-11-21 — Sol xhigh koordynuje Lunę max

GPT‑6.2 Sol uruchomił GPT‑6 Luna z reasoning `max` w teście na zamrożonym pakiecie Nebiusa z 09:45 ET. Dziennik obu wykonań potwierdził modele i ustawienia `xhigh` oraz `max`. Luna oceniła, że 0,93× zwykłego wolumenu z dwóch wiarygodnych świec nie potwierdza zwiększonego obrotu. Sol wybrał dalszą obserwację bez wejścia. Test obejmował jedną decyzję.


## 2026-11-21 — Micron: czy otwarcie→zamknięcie ma przewidywalną zależność? (pierwsze badanie wyszukiwarki wzorców)

- Pytanie: czy któraś z dziewięciu reguł dla MU (otwarcie→zamknięcie tej samej sesji: long, short, z ruchem wczoraj, przeciw ruchowi wczoraj, z luką, przeciw luce, te dwie ostatnie tylko przy |luce| ≥ 2%; do tego odniesienie nocne: zamknięcie→otwarcie następnej sesji) przeżywa uczciwy test na 20 latach?
- Wynik: `papier wzorce test wzorce-badania/mu-otwarcie-zamkniecie.json --zapisz`, 5507 sesji MU (2005-01-03 – 2026-11-20), koszt 0,10% za stronę, short z pożyczką 3% rocznie, odkrycie 2005–2019, sprawdzenie od 2020, próg placebo w odkryciu 99,44 (0,05 / 9 reguł). Przeżyło 0 z 9. Średnia netto na transakcję (odkrycie / sprawdzenie), percentyl placebo (odkrycie / sprawdzenie), podokresy dodatnie:

| Reguła | Transakcje | Netto odkrycie | Netto sprawdzenie | Placebo | Podokresy + |
|---|---:|---:|---:|---:|---:|
| 1 long codziennie | 5443 | −0,267% | −0,160% | 50 / 50 | 0/4 |
| 2 short codziennie | 5443 | −0,141% | −0,248% | 50 / 50 | 0/4 |
| 3 z ruchem wczoraj | 5385 | −0,107% | −0,309% | 50 / 50 | 0/4 |
| 4 przeciw ruchowi wczoraj | 5385 | −0,301% | −0,099% | 50 / 50 | 1/4 |
| 5 z luką | 5245 | −0,145% | −0,183% | 50 / 50 | 0/4 |
| 6 przeciw luce | 5245 | −0,263% | −0,225% | 50 / 50 | 0/4 |
| 7 z luką przy \|luce\| ≥ 2% | 966 | +0,125% | −0,078% | 86,8 / 85,9 | 1/4 |
| 8 przeciw luce przy \|luce\| ≥ 2% | 966 | −0,534% | −0,330% | 18,0 / 36,6 | 0/4 |
| 9 noc, long | 5442 | −0,035% | −0,040% | 50 / 50 | 1/4 |

- Kontrola sektorowa (te same reguły 1–6 na samym SMH, tylko na kopii, bez rejestru): wszystkie średnie netto ujemne, od −0,08% do −0,33% na transakcję, 0 z 4 podokresów dodatnich w każdej regule. Koszt 0,2% za obrót w jednej sesji jest większy niż średni ruch SMH od otwarcia do zamknięcia (+0,015% brutto), więc żadna reguła dzienna na SMH nie ma szans na dodatni wynik netto.
- Kontrola sensu danych: MU, średnio na sesję: otwarcie→zamknięcie −0,039%, noc +0,164%, suma +0,125%, zamknięcie→zamknięcie +0,127% (różnica 0,002 p.p. to składnik iloczynowy). Cały dzienny dryf MU leży w nocy, nie w sesji.
- Zastrzeżenie do liczb placebo: reguły bez warunków (1–6 i 9) biorą każdy dostępny dzień, więc losowania placebo są identyczne z regułą i percentyl wynosi 50 z konstrukcji. Te reguły nie mogły przejść progu placebo; są odniesieniem. Informację niosą tu średnie netto, wszystkie ujemne w obu okresach. Jedyne reguły z prawdziwym placebo to 7 i 8. Okres sprawdzenia nie jest w pełni czysty, bo modele AI znają historię do daty odcięcia wiedzy; ostatecznym sędzią jest próba od dziś w arenie.
- Wniosek: sama kontynuacja lub odwrócenie wczorajszego ruchu i luki nie daje MU dodatniego wyniku netto od otwarcia do zamknięcia. Reguła 7 (kontynuacja dużej luki) jest jedyna z dodatnią średnią w odkryciu (+0,125%), ale jej percentyl placebo 86,8 nie dochodzi do 99,44, a w sprawdzeniu średnia jest ujemna (−0,078%); wygląda na przypadek. Nie powtarzać tego badania z poprawionymi progami luki; kolejna wersja to nowa reguła i liczy się do rejestru (`papier wzorce rejestr`: 0 z 9).


## 2026-11-21 — korekta protokołu placebo (v2) i ponowna ocena badania MU

- Wada v1: placebo losowało tyle samo dni z dostępnych i brało kierunek z reguły, więc dla reguł bez warunków zbiór placebo był identyczny z regułą i percentyl wynosił 50 z konstrukcji. Reguły 1–6 i 9 z badania MU nie mogły przejść niezależnie od przewagi, a informację niosły tylko średnie netto.
- Protokół v2 (`protocol.version`): (1) reguła z warunkami: jak dotąd, losowe dni z tym samym kierunkiem; (2) kierunkowa bez warunków (z/przeciw ruchowi wczoraj, z/przeciw luce): te same dni i czas trzymania, kierunki przetasowane między transakcjami (zachowana liczba longów i shortów), 5000 tasowań, stałe ziarno; (3) stały kierunek bez warunków (long, short, noc): placebo nie dotyczy, w odkryciu wymagana dolna granica 90% bootstrapu średniej netto > 0, w sprawdzeniu średnia netto > 0. Reszta werdyktu bez zmian (próg 99,44 w odkryciu, 90 w sprawdzeniu, 3 z 4 podokresów, bez najlepszego roku).
- Hashe reguł się nie zmieniły, więc MU nie liczy się drugi raz: `papier wzorce test wzorce-badania/mu-otwarcie-zamkniecie.json --zapisz --korekta` dopisał 9 zdarzeń „korekta” (wersja v2, odnośnik do poprzedniego wpisu); stare wpisy zostają. Rejestr: nadal 0 z 9 (każda reguła liczona raz, według najnowszego werdyktu).
- Nowe wyniki MU (odkrycie / sprawdzenie; percentyl albo dolna granica 90% bootstrapu średniej netto):

| Reguła | Typ placebo | Odkrycie | Sprawdzenie | Werdykt |
|---|---|---:|---:|---|
| 1 long codziennie | nie dotyczy | dolna −0,326% | średnia −0,160% | odpada |
| 2 short codziennie | nie dotyczy | dolna −0,200% | średnia −0,248% | odpada |
| 3 z ruchem wczoraj | tasowanie kierunków | 99,4 | 49,3 | odpada |
| 4 przeciw ruchowi wczoraj | tasowanie kierunków | 0,6 | 50,7 | odpada |
| 5 z luką | tasowanie kierunków | 65,6 | 42,5 | odpada |
| 6 przeciw luce | tasowanie kierunków | 34,4 | 57,5 | odpada |
| 7 z luką przy \|luce\| ≥ 2% | losowe dni | 86,8 | 85,9 | odpada |
| 8 przeciw luce przy \|luce\| ≥ 2% | losowe dni | 18,0 | 36,6 | odpada |
| 9 noc, long | nie dotyczy | dolna −0,077% | średnia −0,040% | odpada |

- Kontrola SMH (te same reguły 1–6, tylko kopia, bez rejestru): 0 z 6. Stały kierunek: dolne granice −0,21% i −0,25%. Ciekawostka: „przeciw ruchowi wczoraj” na SMH trafia w kierunek lepiej niż przypadek (percentyl 96,5 w odkryciu i 99,8 w sprawdzeniu), ale średnia netto jest ujemna (−0,16% i −0,08%), bo koszt 0,2% za obrót zjada przewagę; odpada przez średnią netto i podokresy (0 z 4).
- Czy wniosek się zmienił: nie. Wszystkie dziewięć reguł dalej odpada, a nowe werdykty mają teraz uczciwe uzasadnienia: wszystkie średnie netto są ujemne w obu okresach, więc żadna reguła nie mogłaby przejść także bez placebo. Jedyna reguła z percentylem blisko progu to „z ruchem wczoraj” (99,4 przy wymaganym 99,44 w odkryciu), ale ma ujemną średnią netto i 49,3 w sprawdzeniu, więc to przypadek. Reguła 7 bez zmian (86,8 / 85,9).

## 2026-11-22 · SuperTrend TheRealDrip2Rip na 5 minutach

Pytanie dotyczyło kierunku najbliższej godziny po potwierdzonej zmianie trendu. Sprawdziliśmy ustawienia autora z wersji 1.0 na 13 amerykańskich spółkach portfela od 19 października do 20 listopada 2026 (25 sesji). Wejście następuje na otwarciu następnej świecy i wyjście na zamknięciu dwunastej. Uwzględniliśmy wyłącznie kompletne godziny w regularnej sesji i jedną pozycję naraz na spółkę. Koszt wynosi 0,10% w każdą stronę, koszt pożyczki przy krótkiej sprzedaży 3% rocznie za jeden dzień.

Adaptacyjny wskaźnik dał 357 wejść. Średnio na wejście wynik wyniósł −0,182% brutto i −0,387% netto, a 39,5% wejść skończyło się zyskiem netto. Dla 42 sygnałów z etykietą A średnia netto wyniosła −0,463%. Przy stałym ATR(14) × 3,5 i jednym zamknięciu potwierdzającym zmianę 378 wejść przyniosło średnio −0,316% netto. W 2000 losowaniach kierunków w obrębie każdej spółki, z zachowaniem godzin i liczebności stron adaptacyjnego sygnału, mediana średniego wyniku wyniosła −0,143% netto.

W tej próbie kupowanie lub sprzedawanie na każdej potwierdzonej zmianie koloru z wyjściem po godzinie przyniosło stratę. Obserwacje na spółkach z jednego sektora są skorelowane. Osobnego zastosowania jako filtra lub ruchomego stopa ten pomiar nie rozstrzyga. [Publikacja i kod Pine](https://www.tradingview.com/script/4UaDaKOX-SuperTrend/)

[Zapis pomiaru](wzorce-badania/supertrend-5m/pomiar.json). Odtworzenie ze zarchiwizowanych świec działa poleceniem `node wzorce-badania/supertrend-5m/odtworz.mjs`.
