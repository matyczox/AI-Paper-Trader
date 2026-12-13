# AI Paper Trader

Symulator transakcji na akcjach z panelem HTML. Porównuje decyzje AI z regułami mechanicznymi i wynikami sektora na wirtualnych środkach.

Symulowane zlecenia dotyczą wyłącznie akcji spółek. Indeksy, ETF-y i opcje giełdowe dostarczają kontekstu do analizy. Starsze eksperymenty w WNIOSKI.md dokumentują również wycofane źródła danych.

## Uruchomienie

Użyj Node.js 24. W katalogu projektu wyświetl listę poleceń, a następnie pobierz dane i wygeneruj panel.

~~~sh
node papier.mjs pomoc
node papier.mjs panel
~~~

Po pobraniu danych otwórz plik panel.html. Polecenie panel wymaga internetu i zapisuje lokalny stan symulacji. W Windows można też użyć papier.cmd.

Opis metody znajdziesz w [jak-to-dziala.html](jak-to-dziala.html). Repozytorium zawiera główną wersję aplikacji bez historii portfela, archiwów, kopii wariantów i lokalnych list obserwowanych.
## Silica · rynek USA

Panel działa z pliku HTML. Na ekranie startowym wybierz spółkę i zakres od tygodnia do roku. Obie linie pokazują zmianę od wspólnego zamknięcia. Zmiana obok ceny dotyczy jednej sesji. Kolor na mapie oznacza różnicę w punktach procentowych względem ETF-u. Zielony wynik jest możliwy również po spadku spółki, jeśli jej benchmark stracił więcej.

| Grupa | Akcje | Punkt odniesienia |
| --- | --- | --- |
| GPU, ASIC, sieci, pamięci i produkcja układów | NVDA, AMD, AVGO, MRVL, MU, SNDK, INTC | SMH |
| Chmura i platformy | MSFT, META, GOOGL, NBIS | QQQ |
| Zasilanie i chłodzenie | VRT, GEV | SPY |

Korea pozostaje źródłem kontekstu dla pamięci. Silnik handluje wyłącznie wirtualnymi akcjami z koszyka USA. Historyczne kryteria prób i kolejność kodów S01–S13 pozostają zachowane. Kalendarz [NYSE](https://www.nyse.com/trade/hours-calendars) obejmuje planowane zamknięcia w latach 2026–2028. Poza nimi obowiązuje przybliżenie poniedziałek–piątek. Dane dzienne uznajemy za gotowe godzinę po zamknięciu. Stan panelu pochodzi z ostatniej wygenerowanej migawki.

### Opcje i raporty

Po utworzeniu panelu polecenie `node papier.mjs usa stan` wyświetla pokrycie i wiek danych. Klucze podawaj przez zmienne środowiskowe. Nie zapisuj ich w repozytorium.

* `node papier.mjs usa pobierz NVDA` pobiera jedną próbkę w trakcie sesji. Wymaga MASSIVE_API_KEY i dostępu do [łańcucha](https://massive.com/docs/rest/options/snapshots/option-chain-snapshot), [transakcji](https://massive.com/docs/rest/options/trades-quotes/trades) oraz [kwotowań](https://massive.com/docs/rest/options/trades-quotes/quotes). Dostawca może naliczać opłaty. Odśwież panel po zapisie. Próbki trafiają do lokalnego opcje-usa.jsonl.
* Gamma brutto to suma gamma × liczba otwartych kontraktów × 100 × cena akcji² × 0,01. Zakres obejmuje standardowe kontrakty do 30 dni. Moduł pokazuje osiem największych poziomów. Call minus put to scenariusz umowny. Brakuje danych o faktycznych pozycjach dealerów.
* Analiza przepływu obejmuje maksymalnie pięć kontraktów o najwyższym dziennym wolumenie, ostatnie pięć minut i premie od 100 tys. USD. Maksymalnie 1000 transakcji na kontrakt, do 12 prób odczytu kwotowania. Bid i ask są oszacowaniem strony transakcji. Wieloelementowe strategie nie są rekonstruowane. Opóźniona cena bazowa lub niepełna strona transakcji wyklucza próbkę z pakietu AI.
* `node papier.mjs usa reakcje` porównuje akcję z ETF-em po 5, 15, 30 i 60 minutach od rozpoczęcia następnej pełnej świecy po odczycie. Potrzebne jest archiwum portfel-5m/swiece. Braki pozostają puste. To różnice stóp zwrotu przed kosztami.
* `node papier.mjs usa telegram` wysyła pojedyncze podsumowanie ostatniej zakończonej sesji na TELEGRAM_CHAT_ID przez TELEGRAM_BOT_TOKEN. Sprawdź odbiorcę przed wywołaniem. Moduł nie czyta kanałów.

### Arena

Wersja główna jest punktem odniesienia bez nowego źródła opcji. Dla nowych pretendentów ze współdzielonymi danymi identyfikator wybiera zakres eksperymentu. Utworzenie wariantu i start pozostają oddzielnymi operacjami.

| ID wariantu | Dostęp do próbki |
| --- | --- |
| usa-flow | Transakcje |
| usa-gamma | Trzy największe poziomy gamma |
| usa-razem | Oba źródła |
| usa-regula | Reguła bez modelu, tylko dla półprzewodników |

Reguła kontrolna symuluje za 500 USD jedną pozycję do końca sesji przy dużej transakcji call po ask i dodatniej różnicy względem SMH. Pola 0,5 i 0% są neutralnymi wartościami technicznymi. Nie stanowią skalibrowanej prognozy. Warianty nie uruchamiają się przy otwarciu panelu. Limit Areny to trzech aktywnych pretendentów. Po zmianie chronionych plików stara próba wymaga nowej, niezależnej serii. Nie mieszaj wyników między wersjami.

### Testy

`node --test --test-concurrency=2 test-*.mjs` uruchamia zestaw offline na Node.js 24. Testy korzystają z syntetycznych świec. Dodatkowa powtórka K9 wymaga prywatnego zestawu plików historycznych.

### Korea i skaner obserwacyjny

Sekcja Korea obejmuje KOSPI, Samsung Electronics i SK hynix. Obowiązuje strefa Asia/Seoul. Zamknięcia dzienne są dopuszczane godzinę po standardowym zamknięciu KRX. Porównanie z indeksem wymaga dwóch zgodnych dat. Odczyty starsze niż 96 godzin są pomijane przy tworzeniu kontekstu. Panel pokazuje datę sesji i oznacza różnicę między migawkami z Korei i USA. Model nie może składać zleceń na instrumenty koreańskie.

Wskaźnik zgodności rynku USA wymaga danych SPY, QQQ, SMH i siedmiu spółek. Zgodny wzrost lub spadek oznacza wspólny kierunek trzech ETF-ów i większości spółek. To opis obserwacji bez prognozy i bez zmiany strategii.

Skaner jest domyślnie wyłączony. Nie startuje z panelem, harmonogramem ani symulatorem. Osobny tryb skaner-usa.mjs z argumentem --sesja wymaga Node 24, klucza MASSIVE_API_KEY oraz uprawnień do łańcucha, transakcji i kwotowań opcji USA w czasie rzeczywistym. Dostawca może naliczać opłaty. Skaner nie wysyła wiadomości ani zleceń. Przy zamknięciu rynku kończy pracę.

Zakres to maksymalnie 120 najaktywniejszych standardowych kontraktów na każdą z siedmiu spółek, do 30 dni do wygaśnięcia. Co około cztery minuty następuje ponowne pobranie łańcucha i subskrypcja. W trakcie zmiany mogą wystąpić przerwy. Dane nie obejmują całego rynku. Próg premii to 100 tys. USD. Seria oznacza co najmniej dwie duże transakcje tego samego kontraktu w oknie do pięciu minut. Strona agresora jest przybliżona na podstawie kwotowań sprzed transakcji. Warunki wykonania są przechowywane, ale strategie wielonogowe nie są rekonstruowane.

Zmiany stanu i transakcje są zapisywane lokalnie w skaner-alerty.jsonl oraz skaner-zdarzenia.jsonl. Przycisk w Opcjach odczytuje wyłącznie lokalny skaner-panel.js. Po 30 sekundach bez aktualizacji odczyt należy traktować jako historyczny. Ten moduł jest oddzielony od testowanych wariantów Areny. Pozostają one przy ręcznych próbkach REST. Brak danych nie jest sygnałem.

Dokumentacja dostawcy obejmuje [transakcje](https://massive.com/docs/websocket/options/trades) i [kwotowania](https://massive.com/docs/websocket/options/quotes). Standardowe godziny notowań określa [KRX](https://global.krx.co.kr/contents/GLB/06/0602/0602010201/GLB0602010201T1.jsp).
