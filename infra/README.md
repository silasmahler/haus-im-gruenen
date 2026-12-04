# Inquiry backend

`inquiry.yaml` is a CloudFormation stack with a Lambda Function URL (Node.js 22) that turns form POSTs into SES mails to the host.

Function URL: https://oc5gtsvhtqsgk6dudsuun5qk240erluc.lambda-url.eu-central-1.on.aws/

```sh
aws cloudformation deploy --region eu-central-1 --stack-name haus-im-gruenen-inquiry \
  --template-file infra/inquiry.yaml --capabilities CAPABILITY_IAM \
  --parameter-overrides Recipient=mail@ambergarten.com FeedbackRecipient=info@silas-mahler.de --tags Project=haus-im-gruenen
```

For tests, deploy with `Recipient=success@simulator.amazonses.com` (or `FeedbackRecipient=…` for the feedback route) and call the function with `aws lambda invoke`. Do not send test mails to the real recipient.

Request: `POST` JSON `{type:'urlaub'|'firma', name, company, email, phone, arrival, departure, guests, message, website, lang}`.
Required: name, email, arrival, departure (yyyy-mm-dd, departure >= arrival); company for `firma`. Guests: 1-3 (firma), 1-8 (urlaub), default 1.
`website` is a honeypot; if it is filled, the response is `{ok:true}` and no mail is sent.

Responses: `200 {ok:true}`, `400 {ok:false,error}` (e.g. `invalid:email`, `required:company`), `413` body > 10 KB (feedback: 32 KB), `405` non-POST, `500 {ok:false,error:'send_failed'}`.

## Feedback route (`/abstimmung`)

`POST` JSON `{type:'feedback', host, host_note, hero, hero_note, menu, menu_note, prices, cleaning, reviews, imprint, travel, other, website}`, all fields optional.
`host`, `hero`, `menu` must be `''`, `'ja'` or `'nein'` (else `400 invalid:<field>`); notes up to 2000 characters, text fields up to 4000.
The mail goes to `FeedbackRecipient` (default info@silas-mahler.de) with subject „Abstimmung Website: Antwort von Susanne“ and Reply-To `FeedbackReplyTo` (default mail@ambergarten.com). The inquiry route is unchanged.
The page reads `NEXT_PUBLIC_FEEDBACK_URL` (fallback `NEXT_PUBLIC_INQUIRY_URL`), so a preview build can enable it without activating the booking form.

## Belegungskalender (`infra/calendar/`, Stack `haus-im-gruenen-calendar`)

Eigener Stack neben der Anfrage-Lambda: DynamoDB-Tabelle, EventBridge-Regel (alle 15 Min. iCal-Import), SNS-Topic für Alarme und zwei Lambdas mit Function URL:

- `haus-im-gruenen-calendar` (Output `FunctionUrl`): Verwaltung, Login, Import; reservierte Concurrency 5.
- `haus-im-gruenen-calendar-public` (Output `PublicUrl`, `ROLE=public`, nur Lesezugriff): nur `/belegung` (60 s In-Memory-Cache) und `.ics`-Export, alles andere 404; eigene reservierte Concurrency 5. Eine Anfrageflut darauf sperrt Verwaltung und Import nicht aus. Die Haupt-Lambda beantwortet beide Routen weiterhin (alte Links bleiben gültig).

Die Website liest `NEXT_PUBLIC_CALENDAR_URL` (Verwaltung) und `NEXT_PUBLIC_CALENDAR_PUBLIC_URL` (öffentlicher Kalender, Fallback auf die erste); ohne sie zeigen /preise und /kontakt keinen Kalender und /verwaltung „noch nicht eingerichtet“.

Routen (`end` ist exklusiv = Abreisetag):

| Route | Zweck |
|---|---|
| `GET /belegung` | öffentlich, nur zusammengeführte belegte Zeiträume, keine Notizen/Quellen |
| `GET /ical/<token>/booking.ics` | Export für Booking.com: manuell + Traum-Ferienwohnungen |
| `GET /ical/<token>/traumferienwohnung.ics` | Export für Traum-Ferienwohnungen: manuell + Booking.com |
| `POST /login/code` `{email}` | Code per Mail (antwortet immer `ok`, auch für Adressen außerhalb der Allowlist) |
| `POST /login` `{email,code}` | liefert Session-Token |
| `GET /admin`, `POST /admin/bookings`, `DELETE /admin/bookings/<id>`, `POST /logout` | Verwaltung (Bearer-Token); importierte Buchungen sind schreibgeschützt |

Kein Echo: Jeder Export enthält nie die Buchungen des Portals, das ihn abruft.

Schutzregeln (Konstanten oben in `handler.js`, Tests in `calendar.test.mjs`):

- Leerer Feed: Liefert ein Portal 0 Termine, obwohl noch Buchungen gespeichert sind, bleiben sie stehen (`held`); erst beim 4. leeren Lauf hintereinander (~1 h) werden sie freigegeben.
- Fehlgeschlagener Abruf: letzte gültige Daten bleiben; nach 8 Fehlschlägen hintereinander (~2 h) Alarm.
- Alarm: eine Mail pro Störung über SNS an `AlertEmail` (Default info@silas-mahler.de, Abo muss einmal bestätigt werden); erst nach einem fehlerfreien Lauf kann wieder eine kommen.
- Login: höchstens 5 Code-Anforderungen und 10 Fehlversuche pro Adresse und Stunde (danach 429), zusätzlich 5 Versuche pro Code.
- Sitzung: 30 Tage, verlängert sich bei Benutzung (TTL höchstens einmal täglich neu gesetzt).

`deploy.sh` bettet den Code ohne Kommentarzeilen/Einrückung in beide Funktionen ein (CloudFormation-Limit 51.200 Bytes) und lässt die Tests vorher gegen Original und eingebettete Fassung laufen.
Das Export-Token liegt nicht im Repo (Stack-Parameter `ExportToken`, NoEcho).

Deploy: `AWS_PROFILE=kreinn-mfa infra/calendar/deploy.sh [Key=Value …]` – nicht angegebene Parameter behalten ihren Wert.
Sofort-Import: Lambda mit `{"importNow":true}` aufrufen.

Für den Echtbetrieb fehlt noch:

1. `AdminEmails=<Susannes Adresse>` (kommagetrennt, mehrere möglich).
2. `LoginDelivery=ses` und SES-Absender `SenderAddress` verifizieren. Im Testmodus (`log`) steht der Code nur im CloudWatch-Log `/aws/lambda/haus-im-gruenen-calendar` („LOGIN-CODE (Testmodus…“).
3. `FeedBooking=` / `FeedTraumferienwohnung=` mit den Export-Links der Portale (Booking: Extranet → Raten & Verfügbarkeit → Kalender synchronisieren; Traum-Ferienwohnungen: Inserat bearbeiten → Synchronisation → „Belegungsplan exportieren“).
4. Unsere beiden `.ics`-Links im jeweiligen Portal als Import eintragen (Booking importiert etwa alle 2 Stunden).
