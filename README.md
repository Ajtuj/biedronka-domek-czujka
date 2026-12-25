# Biedronka – czujka dostępności domku

Co minutę sprawdza, czy w home.biedronka.pl są dostępne **2 sztuki** domku
Palplay Maayan. Gdy są – wkłada je do koszyka gościa i wysyła powiadomienie,
po czym sam się wyłącza. Działa w GitHub Actions, więc komputer może być wyłączony.

## Ustawienia (Settings → Secrets and variables → Actions)

| Sekret | Do czego |
| --- | --- |
| `CART_COOKIE` | Ciasteczko koszyka z przeglądarki, w której będziesz kupować. Bez niego skrypt tylko powiadamia. |
| `NTFY_TOPIC` | Nazwa tematu w aplikacji [ntfy](https://ntfy.sh) – powiadomienia push na telefon. Opcjonalne. |

### Skąd wziąć `CART_COOKIE`

1. Otwórz https://home.biedronka.pl **bez logowania**.
2. F12 → Console → wklej i zatwierdź:
   `copy(document.cookie.match(/dwanonymous_[0-9a-f]+=[^;]+/)[0])`
3. Wartość jest w schowku – wklej ją jako sekret.

Ciasteczko jest ważne ok. 180 dni i działa tylko w tej przeglądarce. Nie czyść
w niej ciasteczek sklepu i nie loguj się przed otwarciem koszyka – logowanie
dopiero przy finalizacji zamówienia.

## Po powiadomieniu

Otwórz https://home.biedronka.pl/cart w tej samej przeglądarce i od razu zapłać –
koszyk nie rezerwuje towaru.

Żeby czuwać ponownie: zakładka Actions → „Biedronka - domek” → Enable workflow.
GitHub sam wyłącza harmonogram po 60 dniach bez zmian w repozytorium.

## Uruchomienie ręczne

```
node check.mjs
```

Inny produkt lub liczba sztuk: zmienne `PRODUCT_ID`, `PRODUCT_URL`, `QUANTITY`.
