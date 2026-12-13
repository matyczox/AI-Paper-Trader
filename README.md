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
