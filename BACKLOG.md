# BACKLOG.md — hipotezy, dane i porządki

Żywy dokument. Zasady projektu: `AGENTS.md`. To, co już rozstrzygnięto: `WNIOSKI.md`.

## Zasady prowadzenia

- Statusy: aktywna, czeka, w teście historycznym, w próbie, rozstrzygnięta, odrzucona.
- Jednocześnie najwyżej pięć hipotez ze statusem „aktywna”. Powód: każda dodatkowa hipoteza na tych samych danych zwiększa szansę fałszywego trafienia.
- Każda hipoteza ma: treść, miarę, wymaganą próbę, test historyczny, kryterium odrzucenia, potrzebne dane. Powód: bez kryterium odrzucenia zapisanego z góry hipotezy nie da się obalić.
- Hipotezę rozstrzygniętą lub odrzuconą przenosi się do `WNIOSKI.md` (z datą i liczbami) i usuwa stąd. Powód: backlog ma zostać listą rzeczy do zrobienia.
- Przy zmianie statusu dopisz datę w nawiasie. Nie zmieniaj kolejności bez powodu: kolejność oznacza priorytet.
- Nowe dane dopisuj tylko z odnośnikiem do hipotezy, której służą.

## Hipotezy

### Popularność pozycji na akcjach i zachowanie MU po otwarciu — próba prospektywna od 23.11.2026

Jeżeli na koniec poprzedniej sesji co najmniej dwie trzecie zleceń na MU w publicznej próbce Fidelity przypada na kupno, a dzienny zwrot MU jest niższy od SMH, Sol prognozuje prawdopodobieństwo słabszego zwrotu MU niż SMH od otwarcia kolejnej sesji do zamknięcia jej pierwszych 12 świec pięciominutowych. Gdy MU jest poza rankingiem, pomiar zleceń jest niedostępny.

- Dane odcinamy o 09:15 czasu Nowego Jorku. Bazowy Sol prognozuje to samo zdarzenie w każdej sesji. W sesjach kwalifikujących się oba dodatkowe ramiona dostają wspólne dane o pozycjonowaniu, a trzecie także pytania o możliwe zachowania grup. Odpowiedzi są zapisywane przed otwarciem. Brier liczymy na tych samych sesjach z trzema terminowymi prognozami i kompletem świec.
- Oddzielnie Arena porównuje rzeczywiste decyzje trzech papierowych portfeli przez całą sesję według swojego protokołu kosztów i awansu. Hipotezę o dodatkowej wartości symulacji ocenia porównanie wariantu z symulacją do wariantu z samymi obserwacjami.
- Obserwacje zaczynają się w chwili pobrania. Wdrożenie zweryfikowano na kopii. Archiwum zgłoszeń z tamtych dni jest potrzebne do wiarygodnego testu historycznego.

### 1. Oceniający AI — status: w próbie (czeka na uruchomienie)
AI ocenia każdą okazję przed otwarciem (przyjmij/odrzuć, prawdopodobieństwo, powód, źródła); to jest próba B. Kod jest gotowy (pole author, polecenie `pakiet-oceny`, instrukcja `OCENIAJACY.md`), próba ma zero obserwacji i zero ocen; automatyczne uruchamianie co noc jest nieustawione, więc oceny AI powstają na żądanie.
- Miara i próba: jak w werdykcie (60 rozliczonych okazji, 15 odrzuceń, 40 sesji sygnału, odrzucenia w 10 sesjach).
- Kryterium odrzucenia: po zebraniu pełnej próby różnica przyjęte − odrzucone niedodatnia, albo p > 0,10, albo różnica niedodatnia po usunięciu jednej najbardziej wpływowej transakcji (czyli werdykt „nie wykazano”).
- Wymaga: uruchamiania agenta oceniającego (na żądanie; automatyczne co noc nieustawione, właściciel jeszcze nie zdecydował).

### 3. Filtr reżimu „kiedy nie wchodzić” — status: aktywna
Brak nowych wejść, gdy VIX > VIX3M, albo SMH poniżej SMA 200, albo mniej niż 3 z 10 spółek powyżej SMA 50.
- Każdy warunek testowany osobno na historii od 2005 r.
- Miara: surowy zwrot wobec gotówki. Nadwyżka nad betą celowo usuwa ruch rynku, więc nie nagrodzi decyzji o niewchodzeniu.
- Uwaga: surowe zwroty w tej samej sesji są skorelowane (ok. 0,33), więc efektywna próba jest mniej więcej o połowę mniejsza.
- Kryterium odrzucenia: wynik filtra nie mieści się w najlepszych 10% losowych filtrów o tej samej częstości blokowania.
- Dane: klasyfikacja reżimu dnia zapisywana przed otwarciem.

### 4. „Dobre wiadomości są sprzedawane” — status: aktywna
Licznik przypadków z ostatnich 20 sesji, w których spółka z koszyka pobiła konsensus, a jej nadwyżka po sesji była ujemna. Hipoteza: wysoki licznik poprzedza słabsze wyniki wejść.
- Dane: konsensus zapisany przed wynikami, daty wyników z SEC.
- Kryterium odrzucenia: brak monotonicznej zależności wyniku wejść od licznika w teście historycznym względem losowych przypisań.

### 5. Karty zdarzeń — status: aktywna
Dla istotnego zdarzenia ranking 10 spółek od najbardziej poszkodowanej do największego beneficjenta, zapisany przed następnym otwarciem. Rozliczenie: korelacja rang z nadwyżką po 5 sesjach.
- Dodatkowy kontekst zdarzeń: publiczne zmiany udziałów z SEC i Nasdaq oraz odczyty fundingu i open interest dla dostępnych kontraktów Hyperliquid XYZ.
- Przykład formatu (niezweryfikowany, tylko ilustracja): ustawa o kosztach energii centrów danych.
- Kryterium odrzucenia: średnia korelacja rang niedodatnia po co najmniej 10 zdarzeniach.

### 6. Wariant D, para — status: czeka
Długa spółka, krótki SMH o wartości beta × pozycja; zarabia tylko na wyborze spółki.

### 7. Lustrzana reguła na spadki — status: w próbie (gotowa do uruchomienia, 21.11.2026)
Zamknięcie poniżej minimum poprzedniej sesji tworzy kandydaturę short bez wymogu spadku SMH. C bierze referencyjną krótką pozycję na SMH; odrębna para z pkt 6 pozostaje hipotezą. Wyniki z i bez potwierdzenia SMH są w `test-kierunki.json` i `WNIOSKI.md`. Przyszły pomiar zachowuje wspólne progi i pokazuje kierunki oddzielnie.

### 8. Wyniki kwartalne w oknie transakcji — status: czeka
Czy okazje przechodzące przez publikację wyników zachowują się inaczej. Pole `spansEarnings` jest już zbierane. Dane: kalendarz dat wyników z porą publikacji.

### 9. Prognozy przed wynikami wobec konsensusu — status: czeka
Kilka miar na spółkę (EPS, marża brutto, zapasy, nakłady). Kryterium: po 30 prognozach błąd nie gorszy od konsensusu i pokrycie przedziałów zbliżone do deklarowanego.
- Pierwsza prognoza: MU, skorygowany EPS za Q1 FY2027, rozliczenie 17 grudnia 2026 r.
- Do sprawdzenia przed zapisem: czy przedział ±1 USD wokół guidance nie jest za wąski (policzyć niespodzianki z ośmiu ostatnich kwartałów).

### 10. Teza o nadpodaży pamięci po 2027 r. — status: czeka
Własny horyzont (kwartały): warianty znormalizowanego EPS MU z wagami i z góry zapisanymi obserwacjami zmieniającymi wariant. Brakuje wariantu prawdziwego dna (0–30 USD).

### 11. Rozliczanie zewnętrznych prognoz — status: czeka
Prognozy zewnętrzne (np. autorów z Substacka) tym samym rejestrem co własne: poziom, kierunek, termin, zapis w dniu publikacji.

### 12. Wariant z dźwignią 2× — status: czeka
Te same transakcje, tylko na papierze i dopiero po wykazaniu przewagi bez dźwigni. Powód: właściciel nie lubi dźwigni, a Kelly przy dotychczasowych wynikach daje poniżej 1× (patrz `WNIOSKI.md`).

### 13. Turniej wariantów — status: czeka
Najwyżej 2–3 pretendentów różniących się jedną rzeczą, na tych samych okazjach, z kryterium zapisanym wcześniej; przegrany zostaje w archiwum z wynikiem. To nie jest populacja „zabijanych” agentów; powód w `WNIOSKI.md`.

### 14. Wzorce w trakcie sesji (godziny wejścia i wyjścia) — status: czeka
Reguły z wejściem lub wyjściem o konkretnej godzinie sesji (np. wejście o 10:00 ET, wyjście o 15:30 ET) wymagają historii świec 5-minutowych, której wyszukiwarka wzorców (`wzorce.mjs`, dzienne świece) nie ma. Do sprawdzenia, gdy archiwum świec sędziego (`arena/swiece`) obejmie co najmniej 60 sesji; do tego czasu nie zapisuj takich reguł w `wzorce-badania/`.
- Kryterium odrzucenia: ten sam protokół co dla reguł dziennych (odkrycie, sprawdzenie, placebo, rejestr), z progiem zależnym od liczby reguł w badaniu.
- Dane: świece 5 min z `arena/swiece/` (po 60 sesjach).

## Dane (każda pozycja z hipotezą, do której jest przypięta)

- Ceny kontraktowe i spot pamięci z TrendForce, wpisywane ręcznie z datą i linkiem (hipoteza 10).
- Zapasy i nakłady kwartalne z plików SEC (hipotezy 10, 9).
- Nakłady Microsoftu, Mety, Alphabetu i Amazona oraz miesięczne przychody TSMC (popyt; hipoteza 10).
- Eksport półprzewodników Korei (hipoteza 10).
- Własna dzienna historia konsensusu, w tym nowe pola: rozrzut prognoz i liczba rewizji (hipotezy 4, 9).
- Kalendarz przyszłych dat wyników z porą publikacji (hipoteza 8).
- Klasyfikacja reżimu dnia zapisywana przed otwarciem (hipoteza 3).

## Technika i porządek

- Codzienne automatyczne uruchamianie panelu (nieustawione, czeka na zgodę właściciela).
- Czytelny komunikat błędu w `substack-obserwuj` przy nieistniejącym kanale.
- `fundamenty`, `filingi` (oraz `news` i `przeglad`) bez argumentów obejmują nadal 5 spółek (`researchSymbols` w `papier.mjs`) zamiast 10.
- Sprawdzić zakładkę Analiza w panelu z 10 spółkami.
- Przetestować polecenie `ocena` z konsoli od początku do końca (na kopii folderu).
- Obejrzeć w przeglądarce nowe wiersze postępu.
- Filtr słów kluczowych dla konta @Polymarket na X.
- Czytanie publicznych notatek Substacka.
- Twarde limity w kodzie i plik-flaga pauzy (pomysły z cudzych botów).
- Zadbać o brak limitu współbieżności w `news()`.
- Arena: wydzielić dekodowanie świec 5 min (`decodeBars` w `intraday-feed.mjs`) do pliku chronionego. Dziś pretendent mógłby zmienić dane cenowe używane przez silnik; sędzia sprawdza tylko zgodność cen zapisu ze wspólnymi świecami (informacyjnie).
- Arena: zaplanować cykliczne `papier arena ocen` (co kilka sesji, bo Yahoo oddaje 5 dni świec 5 min) i `papier arena uruchom` przy starcie dnia.
- Testy `test-oceniajacy.mjs` i `test-zdarzenia-proby.mjs` w scratchpadzie zawierają przestarzałe oczekiwania (owner/B+, `submissionTime`); naprawić albo usunąć.
